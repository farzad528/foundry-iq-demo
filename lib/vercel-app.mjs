import { randomUUID } from 'node:crypto';
import { HttpError, MAX_REQUEST_BYTES, MAX_RESPONSE_BYTES, readBounded } from './protocol.mjs';
import { sanitize } from './normalize.mjs';
import { prepareComparison, runComparison, studioScenarios } from './studio.mjs';
import { industryCatalog, industryById, industryScenarios, industryBinding, runIndustryComparison, prepareIndustryComparison, GRAPH_SCENARIOS } from './industry.mjs';
import { industryGraphBinding, industryGraphProfile, GRAPH_TIMEOUT_MS } from './industry-graph.mjs';
import { graphSourceLinks, zavaGraphProfile } from './native-graph.mjs';
import { answerReviewFor, reviewedEvidenceNote } from './evidence-note.mjs';
import { documentLanguages, validDocumentLanguage } from '../config/studio-languages.mjs';
import {
  LIVE_SCENARIOS, PER_CALL_TIMEOUT_MS, COMPARISON_BUDGET_MS, MAX_SEARCH_CALLS_PER_COMPARISON, MAX_LIVE_IN_FLIGHT_PER_INSTANCE,
  internalEnvironment, attestedMetadata, searchOnlyFetch, attemptBudget, disabledScenarios, disabledIndustries, graphServiceStatus, GRAPH_NOT_CONFIGURED,
  searchCredentialEnv,
} from './search-adapter.mjs';
import { createTokenProvider } from './managed-identity.mjs';
import { rateLimitSettings, clientAddress, clientBucket, createRateLimiter } from './rate-limit.mjs';

const SECURITY_HEADERS = Object.freeze({
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob:; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
});
const noNetwork = () => { throw new HttpError(503, 'studio_capability_unavailable', 'This request may not contact Foundry IQ.'); };
// Server file-system paths (Windows drives, Vercel/Lambda task roots, file URLs) never belong in a client payload.
const INTERNAL_PATH = /\b[A-Za-z]:\\[^\s"'<>]+|file:\/\/[^\s"'<>]+|(?<![\w.:/])\/(?:var\/task|vercel\/path\d*|tmp|home|Users|opt|private)\/[^\s"'<>]*/g;
const scrubPaths = (value, depth = 0) => depth > 24 ? value
  : typeof value === 'string' ? value.replace(INTERNAL_PATH, '[internal path removed]')
    : Array.isArray(value) ? value.map(item => scrubPaths(item, depth + 1))
      : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, scrubPaths(item, depth + 1)]))
        : value;
const hostOf = value => { try { return new URL(value).host || undefined; } catch { return undefined; } };

/**
 * Stateless handler for the Studio API (Vercel Functions, or scripts/serve.mjs on Azure App Service). Live mode sends only
 * Azure AI Search docs/search POSTs with the server-side query key or a managed identity token; schema checks use the private
 * attestation bundle compiled into the build.
 */
export function createVercelApp({ liveConfig, attestations, recorded = { entries: {} }, notes = { entries: {} }, industries = { enabled: [] },
  fetchUpstream = (...args) => fetch(...args), fetchIdentity = (...args) => fetch(...args), clock = () => Date.now(),
  log = event => console.log(JSON.stringify(event)), limits = {}, build } = {}) {
  const settings = { perCallMs: PER_CALL_TIMEOUT_MS, budgetMs: COMPARISON_BUDGET_MS,
    maxCalls: MAX_SEARCH_CALLS_PER_COMPARISON, maxInFlight: MAX_LIVE_IN_FLIGHT_PER_INSTANCE, ...limits };
  // Per-instance state: the managed identity token cache and the optional per-client rate limit.
  const tokens = createTokenProvider({ fetchImpl: fetchIdentity, clock });
  const limiter = createRateLimiter({ clock });
  const credential = status => status.identity ? { bearerToken: signal => tokens.getToken(status.identity, signal) } : {};
  const liveConfigText = JSON.stringify(liveConfig);
  // Which build is serving (commit and build time, compiled in at build time), so a deployment or rollback can be verified.
  const buildIdentity = publicBuildIdentity(build);
  const metadata = attestedMetadata(attestations);
  const indexes = attestations.entries.map(entry => entry.index);
  const allScenarios = [liveConfig.scenarios, ...Object.values(liveConfig.languages || {}).map(locale => locale.scenarios)];
  // Native graph and topic bindings (S08/S09): preview API, ~10 s per call, and graph indexes accept graph queries only.
  const nativeBindings = allScenarios.flatMap(scenarios => ['S08', 'S09'].map(id => scenarios?.[id]).filter(config => config?.nativeGraph));
  const graphIndexes = [...new Set(nativeBindings.map(config => config.nativeGraph.graphIndex).filter(Boolean))];
  const timeouts = Object.fromEntries(nativeBindings.flatMap(config => [config.index, config.nativeGraph.graphIndex, config.nativeGraph.topicIndex]
    .filter(Boolean).map(index => [index, config.nativeGraph.timeoutMs])));
  // Only S07 (native agentic), S11 (image vector queries) and the native S08/S09 indexes may use the preview Search API.
  // Industry demos compiled into this build (behind build configuration); each needs a valid private binding.
  const enabledIndustries = (industries.enabled || []).filter(id => industryById(id) && industryBinding(industries.bindings, id));
  const industryBindings = Object.fromEntries(enabledIndustries.map(id => [id, industryBinding(industries.bindings, id)]));
  const previewIndexes = [...allScenarios.flatMap(scenarios => [scenarios?.S07?.index, scenarios?.S11?.index]).filter(Boolean),
    ...nativeBindings.flatMap(config => [config.index, config.nativeGraph.topicIndex].filter(Boolean)),
    ...Object.values(industryBindings).map(binding => binding.index)];
  const industryList = enabledIndustries.length ? [industryCatalog.zava, ...enabledIndustries.map(industryById)]
    .map(({ id, label, short, group, blurb }) => ({ id, label, short, group, blurb })) : [];
  const industryDescriptor = id => {
    const item = id === 'zava' ? industryCatalog.zava : industryById(id);
    return { id: item.id, label: item.label, short: item.short, group: item.group, blurb: item.blurb, sources: item.sources,
      ...(id === 'zava' ? { languages: documentLanguages.map(entry => entry.code ?? entry) } : { languages: ['en'], englishOnly: true, sourceHosts: item.sourceHosts, facetLabels: item.facetLabels || {},
        dataNote: item.dataNote || 'Public U.S. government data', status: item.status }) };
  };
  const knownIndustry = id => id === 'zava' || enabledIndustries.includes(id);
  // Industry S08/S09 run on a dedicated graph Search service. They need the optional graph variables (for the attested
  // service) and a private industry graph binding; otherwise they stay in a visible not-configured state. Zava S08/S09 use the main service.
  const graphBindings = Object.fromEntries(enabledIndustries.map(id => [id, industryGraphBinding(industries.graph, id)]).filter(([, binding]) => binding));
  const graphMetadata = Object.keys(graphBindings).length ? attestedMetadata(industries.graph.attestations) : null;
  const graphHost = industries.graph?.service ? `${industries.graph.service}.search.windows.net` : null;
  const graphIndexList = Object.values(graphBindings).flatMap(binding => [binding.content, binding.graph, binding.topic]);
  const industryGraphAvailable = (rawEnv, id) => {
    const status = graphServiceStatus(rawEnv);
    return status.ready && !!graphBindings[id] && new URL(status.origin).host === graphHost;
  };
  const graphRuntime = (rawEnv, id) => {
    const status = graphServiceStatus(rawEnv);
    return { env: { AZURE_SEARCH_ENDPOINT: `${status.origin}/`, ...searchCredentialEnv(status) }, apiVersion: industries.graph.apiVersion,
      metadata: graphMetadata, binding: graphBindings[id], profile: industryGraphProfile(id),
      fetchUpstream: searchOnlyFetch(fetchUpstream, status.origin, graphIndexList, GRAPH_TIMEOUT_MS,
        Object.values(graphBindings).flatMap(binding => [binding.content, binding.topic]), { graphIndexes: Object.values(graphBindings).map(binding => binding.graph),
          ...credential(status) }) };
  };
  let inFlight = 0;
  // Recorded Sample: verified Live responses (request IDs removed) replayed for curated non-English examples. Never a Live fallback.
  const recordings = new Map(Object.entries(recorded.entries || {}));
  // Zava keys are "language|scenario|query"; industry keys add an "industry|" prefix.
  const recordKey = (industry, language, scenarioId, query) => `${industry && industry !== 'zava' ? `${industry}|` : ''}${language ?? 'en'}|${scenarioId}|${String(query ?? '').trim()}`;
  const recordedFor = (industry, language, scenarioId) => [...recordings.values()].filter(entry => (entry.industry || 'zava') === industry
    && entry.language === language && entry.scenarioId === scenarioId);
  // Lead each scenario with curated examples whose reviewed recording shows a BEFORE gap (any label other than
  // "No material gap"): both the first example and the default query. Examples are only reordered, never added or
  // relabeled; without such a review the order is unchanged.
  const reviewedGap = (scenario, industry, language, query) => {
    const label = query ? notes.entries?.[recordKey(industry, language, scenario.id, query)]?.[10]?.label : undefined;
    return Boolean(label && label !== 'No material gap');
  };
  const leadWithReviewedGap = (scenario, industry, language) => {
    const presets = scenario.demoPresets || [];
    // An image-only example (S11) is recorded and reviewed under the scenario's image-only query.
    const gap = preset => reviewedGap(scenario, industry, language, preset.query || (preset.image ? scenario.imageOnlyQuery : undefined));
    const index = presets.findIndex(gap);
    if (index < 0) return scenario;
    const lead = presets[index];
    const reordered = index === 0 ? presets : [lead, ...presets.filter((_, i) => i !== index)];
    // The default query is the opening run. It stays when its own review shows a gap (S11 opens on text while its first
    // example is the bundled image); otherwise it becomes the first gap-reviewed example that has a query.
    const sampleQuery = reviewedGap(scenario, industry, language, scenario.sampleQuery) && (!lead.query || lead.query === scenario.sampleQuery)
      ? scenario.sampleQuery : reordered.find(preset => preset.query && gap(preset))?.query ?? scenario.sampleQuery;
    if (index === 0 && sampleQuery === scenario.sampleQuery) return scenario;
    const opening = reordered.find(preset => preset.query === sampleQuery);
    return { ...scenario, sampleQuery, demoPresets: reordered,
      ...(scenario.queries?.includes(sampleQuery) ? { queries: [sampleQuery, ...scenario.queries.filter(query => query !== sampleQuery)] } : {}),
      ...(scenario.id === 'S06' && opening?.boostSubtype ? { defaultBoostSubtype: opening.boostSubtype } : {}) };
  };
  // Curated examples belong to one demo: a request that pairs an industry with another demo's example (for example a stale
  // page after an industry switch) is rejected rather than run as free text. Owners come from the recorded Zava examples
  // and each enabled industry's presets.
  const exampleOwners = new Map();
  const ownExample = (query, owner) => {
    const text = String(query ?? '').trim();
    if (text) exampleOwners.set(text, (exampleOwners.get(text) || new Set()).add(owner));
  };
  for (const entry of recordings.values()) ownExample(entry.query, entry.industry || 'zava');
  for (const id of enabledIndustries) for (const presets of Object.values(industryById(id).presets || {})) for (const preset of presets) ownExample(preset.query, id);
  const exampleMismatch = (id, query) => {
    const owners = exampleOwners.get(String(query ?? '').trim());
    if (!owners || owners.has(id)) return undefined;
    const owner = [...owners].find(knownIndustry) || [...owners][0];
    return owner === 'zava' ? industryCatalog.zava.label : industryById(owner)?.label || owner;
  };
  const withNote = (result, body) => {
    const key = recordKey(body.industry, body.language, result.scenarioId, result.query);
    const note = reviewedEvidenceNote(result, body, recordings.get(key), notes.entries[key], notes.imageDigests, dateOf(recordings.get(key)),
      notes.highlights?.[key], answerReviewFor(notes.answers, key));
    return note ? { ...result, note } : result;
  };
  // An entry recorded later than the file's date carries its own recordedAt, so every replay shows when it was captured.
  const dateOf = entry => entry?.recordedAt || recorded.recordedAt;
  const labelFor = date => `Recorded Sample: Live Foundry IQ responses captured on ${date}; replayed without sending a query.`;
  const recordedLabel = labelFor(recorded.recordedAt);
  const latest = entries => entries.map(dateOf).sort().at(-1) || recorded.recordedAt;
  function replayRecorded(body) {
    const allowed = ['industry', 'scenarioId', 'mode', 'query', 'topK', 'options', 'language'];
    if (!body || typeof body !== 'object' || Object.keys(body).some(key => !allowed.includes(key))) {
      throw new HttpError(400, 'recorded_sample_invalid', 'Recorded Sample replays bundled examples only. Switch to Live to search with your own image or options.');
    }
    const entry = typeof body.query === 'string' && recordings.get(recordKey(body.industry, body.language, body.scenarioId, body.query));
    if (!entry) throw new HttpError(400, 'recorded_sample_unavailable', 'Recorded Sample replays only the curated examples for this language. Pick an example, or switch to Live for free-text questions.');
    const topK = body.topK ?? 10;
    if (![5, 10].includes(topK)) throw new HttpError(400, 'recorded_sample_topk', 'Recorded Sample was captured with 10 evidence per arm. Choose 5 or 10, or switch to Live.');
    const options = body.options ?? {};
    if (typeof options !== 'object' || Object.keys(options).some(key => key !== 'boostSubtype')
      || (options.boostSubtype !== undefined && options.boostSubtype !== entry.boostSubtype)) {
      throw new HttpError(400, 'recorded_sample_options', `Recorded Sample was captured with the ${entry.boostSubtype || 'default'} settings. Switch to Live to try other boosts.`);
    }
    const result = structuredClone(entry.result);
    for (const side of ['baseline', 'enhanced']) {
      const arm = result[side];
      if (!arm) continue;
      // Recordings predate path source links: add them from the same public source map the Live arm uses.
      if (arm.graph?.kind === 'native' && !arm.graph.sourceLinks) {
        const profile = body.industry && body.industry !== 'zava' ? industryGraphProfile(body.industry) : zavaGraphProfile;
        if (profile) arm.graph.sourceLinks = graphSourceLinks(arm.graph.statements, profile);
      }
      arm.hits = (arm.hits || []).slice(0, topK);
      arm.citations = (arm.citations || []).slice(0, topK);
      arm.trace = { ...arm.trace, steps: [`Recorded Live response from ${dateOf(entry)}, replayed without an Azure request. Timings are from the recording.`, ...(arm.trace?.steps || [])] };
    }
    return { ...result, runId: `recorded-${body.industry && body.industry !== 'zava' ? `${body.industry}-` : ''}${body.language ?? 'en'}-${body.scenarioId}`, mode: 'sample', sample: true,
      recorded: { recordedAt: dateOf(entry), source: 'Live Foundry IQ response recorded from this deployment; request IDs removed.', ...(entry.image ? { image: entry.image } : {}) } };
  }

  const publicScenarios = (context, language, rawEnv = {}) => studioScenarios(context.env, language).map(item => {
    const industryPaused = industryList.length && disabledIndustries(rawEnv.LIVE_DISABLED_INDUSTRIES, enabledIndustries).set.has('zava');
    const paused = disabledScenarios(rawEnv.LIVE_DISABLED_SCENARIOS).set.has(item.id) || industryPaused;
    const enabled = context.status.ready && LIVE_SCENARIOS.includes(item.id) && item.liveAvailable && !paused;
    const nativePdf = item.id === 'S10' && item.extractionProvider === 'azureContentUnderstanding';
    const customPdf = item.id === 'S10' && !nativePdf;
    const reason = enabled
      ? customPdf ? 'Custom pre-extracted index retrieval only; Content Understanding is not executed.' : 'Live Foundry IQ retrieval from this server; no Sample fallback.'
      : !context.status.ready ? context.status.reason
        : paused ? `Live ${item.id} is paused by the operator (${industryPaused ? 'LIVE_DISABLED_INDUSTRIES' : 'LIVE_DISABLED_SCENARIOS'}). Sample results are never substituted.` : item.live.reason;
    const recordedQueries = recordedFor('zava', language, item.id).map(entry => entry.query);
    // Recorded Sample replays these same Live comparisons, so both modes describe the Live behavior.
    return { ...leadWithReviewedGap(item, 'zava', language), liveAvailable: enabled,
      ...(recordedQueries.length ? { description: item.liveDescription, difference: item.liveDescription,
        sample: { available: true, label: recordedLabel, curatedQueries: recordedQueries, recorded: { recordedAt: recorded.recordedAt } } } : {}),
      status: enabled ? customPdf ? 'custom_retrieval_verified' : 'live_verified' : item.status,
      ...(nativePdf ? { nativeTreatment: { provider: 'Azure Content Understanding', status: enabled ? 'verified' : 'unverified', extractionTiming: 'ingestion, not query time' } }
        : customPdf ? { nativeTreatment: { provider: 'Azure Content Understanding', status: 'blocked', reason: 'Custom pre-extracted example.' } } : {}),
      live: { ...item.live, available: enabled, status: enabled ? customPdf ? 'custom_preextracted_index_retrieval_verified' : 'actual_retrieval_verified' : 'unavailable', reason } };
  });

  // Industry catalog: applicable scenarios only, English only, recorded Sample for curated examples, Live per binding and pause lists.
  const industryPublicScenarios = (context, id, rawEnv = {}) => {
    const item = industryById(id);
    const pausedIndustries = disabledIndustries(rawEnv.LIVE_DISABLED_INDUSTRIES, enabledIndustries);
    return industryScenarios(item).map(scenario => {
      if (GRAPH_SCENARIOS.includes(scenario.id) && !industryGraphAvailable(rawEnv, id)) {
        return { ...scenario, demoPresets: [], queries: [], sampleQuery: '', liveAvailable: false, status: 'not_configured', limits: GRAPH_NOT_CONFIGURED,
          sample: { available: false, label: 'Recorded Sample isn’t available for graph search in this industry yet.', curatedQueries: [] },
          live: { available: false, status: 'not_configured', reason: GRAPH_NOT_CONFIGURED } };
      }
      const pausedScenario = disabledScenarios(rawEnv.LIVE_DISABLED_SCENARIOS).set.has(scenario.id);
      const pausedIndustry = pausedIndustries.set.has(id);
      const enabled = context.status.ready && !pausedScenario && !pausedIndustry;
      const reason = enabled ? 'Live Foundry IQ retrieval from this server; no Sample fallback.'
        : !context.status.ready ? context.status.reason
          : pausedIndustry ? `Live ${item.short} is paused by the operator (LIVE_DISABLED_INDUSTRIES). Sample results are never substituted.`
            : `Live ${scenario.id} is paused by the operator (LIVE_DISABLED_SCENARIOS). Sample results are never substituted.`;
      const recordedEntries = recordedFor(id, 'en', scenario.id), recordedQueries = recordedEntries.map(entry => entry.query), recordedDate = latest(recordedEntries);
      return { ...leadWithReviewedGap(scenario, id, 'en'), liveAvailable: enabled, status: enabled ? 'live_verified' : 'sample_only',
        ...(scenario.id === 'S11' && enabled ? { acceptedInputTypes: ['text', 'image-inline'], input: ['text', 'image-inline'],
          imageInput: { maxBytes: 40960, mimeTypes: ['image/jpeg', 'image/png', 'image/webp'], ephemeral: true } } : {}),
        sample: recordedQueries.length ? { available: true, label: labelFor(recordedDate), curatedQueries: recordedQueries, recorded: { recordedAt: recordedDate } }
          : { available: false, label: 'Recorded Sample is not available for this industry yet; use Live data.', curatedQueries: [] },
        live: { available: enabled, status: enabled ? 'actual_retrieval_verified' : 'unavailable', reason } };
    });
  };

  return {
    /** host: { remoteAddress, trustForwarded } from scripts/serve.mjs; Vercel passes none, and its own headers identify the client. */
    async handle(route, request, rawEnv = {}, host = {}) {
      const requestId = randomUUID();
      const started = performance.now();
      const context = internalEnvironment(rawEnv, liveConfigText, attestations.service);
      const rate = rateLimitSettings(rawEnv);
      // Keys, the identity header and the Search hostnames are redacted from every payload; index/binding names remain as intended provenance.
      const secrets = [context.env.AZURE_SEARCH_API_KEY, rawEnv.AZURE_SEARCH_QUERY_KEY, hostOf(rawEnv.AZURE_SEARCH_ENDPOINT),
        rawEnv.AZURE_SEARCH_GRAPH_QUERY_KEY, hostOf(rawEnv.AZURE_SEARCH_GRAPH_ENDPOINT), rawEnv.IDENTITY_HEADER].filter(value => typeof value === 'string' && value.trim().length >= 4);
      const url = new URL(request.url);
      const headers = { ...SECURITY_HEADERS, 'X-Request-Id': requestId, ...(url.protocol === 'https:' ? { 'Strict-Transport-Security': 'max-age=31536000' } : {}) };
      let status = 500;
      let errorCode;
      let mode;
      let industry;
      let scenarioId;
      let language;
      let executionStatus;
      let timer;
      let counted = false;
      const respond = (body, responseStatus = 200, extra = {}, assessmentInput) => {
        status = responseStatus;
        const payload = scrubPaths(sanitize(body, secrets));
        const text = JSON.stringify(assessmentInput ? withNote(payload, assessmentInput) : payload);
        if (Buffer.byteLength(text) > MAX_RESPONSE_BYTES * 3) {
          status = 502;
          return Response.json({ error: 'The normalized response exceeded the application output bound.', errorCode: 'response_too_large', requestId }, { status, headers });
        }
        return new Response(text, { status, headers: { ...headers, 'Content-Type': 'application/json', ...extra } });
      };
      try {
        if (route === 'health' || route === 'scenarios') {
          if (request.method !== 'GET') { headers.Allow = 'GET'; throw new HttpError(405, 'method_not_allowed', 'Method not allowed.'); }
          if (route === 'health') {
            return respond({ status: 'ok', live: context.status.ready ? 'configured' : context.status.code,
              ...(context.status.ready ? { searchAuth: context.status.identity ? 'managed_identity' : 'query_key' } : { reason: context.status.reason }),
              upstream: 'Foundry IQ docs/search and graph queries only',
              ...(industryList.length ? { industryGraph: enabledIndustries.some(id => industryGraphAvailable(rawEnv, id)) ? 'configured' : 'not_configured' } : {}),
              ...(rate.enabled ? { rateLimit: { path: '/api/demo/', requestsPerMinute: rate.limit, per: 'client IP' } } : {}),
              ...(buildIdentity ? { build: buildIdentity } : {}), requestId });
          }
          language = url.searchParams.get('language') ?? 'en';
          if (!validDocumentLanguage(language)) throw new HttpError(400, 'invalid_document_language', 'Select a supported document language.');
          const industry = url.searchParams.get('industry') ?? 'zava';
          if (!knownIndustry(industry)) throw new HttpError(400, 'invalid_industry', 'Select a supported industry.');
          const shared = industryList.length ? { industry: industryDescriptor(industry), industries: industryList } : {};
          if (industry !== 'zava') {
            if (language !== 'en') throw new HttpError(400, 'invalid_document_language', 'This industry demo is English-only.');
            const items = industryPublicScenarios(context, industry, rawEnv);
            return respond({ scenarios: items, language: 'en', documentLanguages, ...shared,
              defaultMode: items.some(item => item.sample.available) && !context.status.ready ? 'sample' : 'live' });
          }
          return respond({ scenarios: publicScenarios(context, language, rawEnv), language, documentLanguages, ...shared,
            defaultMode: language !== 'en' || context.status.ready ? 'live' : 'sample' });
        }
        if (!['prepare', 'run'].includes(route)) throw new HttpError(404, 'not_found', 'Not found.');
        // Like the Vercel Firewall rule: every /api/demo/ request counts, before any parsing. The address is never logged.
        if (rate.enabled) {
          const wait = limiter.take(clientBucket(clientAddress(request.headers, host)), rate.limit);
          if (wait) throw new HttpError(429, 'rate_limited', `Too many requests from this network in the last minute. Wait ${wait} seconds, then Search again.`, { retryAfter: wait });
        }
        if (request.method !== 'POST') { headers.Allow = 'POST'; throw new HttpError(405, 'method_not_allowed', 'Method not allowed.'); }
        const supplied = request.headers.get('origin');
        if ((supplied && supplied !== url.origin) || request.headers.get('sec-fetch-site') === 'cross-site') {
          throw new HttpError(403, 'cross_origin', 'Cross-origin requests are not accepted.');
        }
        if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get('content-type') || '')) throw new HttpError(415, 'unsupported_media_type', 'Use Content-Type: application/json.');
        if (request.headers.get('content-encoding') && request.headers.get('content-encoding') !== 'identity') throw new HttpError(415, 'unsupported_encoding', 'Compressed request bodies are not supported.');
        const length = request.headers.get('content-length');
        if (length && (!/^\d+$/.test(length) || Number(length) > MAX_REQUEST_BYTES)) throw new HttpError(413, 'body_too_large', 'Request too large.');
        const readSignal = AbortSignal.any([request.signal, AbortSignal.timeout(10000)]);
        let body;
        try {
          body = JSON.parse(await readBounded(request.body, MAX_REQUEST_BYTES, readSignal));
        } catch (error) {
          if (error instanceof SyntaxError) throw new HttpError(400, 'invalid_json', 'Invalid request JSON.');
          if (readSignal.aborted && !request.signal.aborted) throw new HttpError(408, 'body_timeout', 'The request body took too long to arrive.');
          throw error;
        }
        mode = ['sample', 'live'].includes(body?.mode) ? body.mode : undefined;
        scenarioId = typeof body?.scenarioId === 'string' && /^S(?:0[1-9]|1[01])$/.test(body.scenarioId) ? body.scenarioId : undefined;
        language = body?.language ?? 'en';
        if (!validDocumentLanguage(language)) { language = undefined; throw new HttpError(400, 'invalid_document_language', 'Select a supported document language.'); }
        industry = body?.industry ?? 'zava';
        if (typeof industry !== 'string' || !knownIndustry(industry)) { industry = undefined; throw new HttpError(400, 'invalid_industry', 'Select a supported industry.'); }
        // The Zava path is unchanged: an explicit "zava" industry is the default demo.
        if (industry === 'zava' && body && typeof body === 'object') delete body.industry;
        const isIndustry = industry !== 'zava';
        const otherDemo = exampleMismatch(industry, body?.query);
        if (otherDemo) {
          const current = isIndustry ? industryById(industry).label : industryCatalog.zava.label;
          throw new HttpError(400, 'studio_example_other_industry', `This example belongs to the ${otherDemo} demo, not ${current}. Reload the page, then pick an example for the selected industry.`);
        }
        // Industry graph scenarios fail closed on their own; every other scenario keeps working.
        if (isIndustry && GRAPH_SCENARIOS.includes(scenarioId) && industryById(industry).scenarios.includes(scenarioId) && !industryGraphAvailable(rawEnv, industry)) {
          throw new HttpError(503, 'studio_graph_not_configured', GRAPH_NOT_CONFIGURED);
        }
        timer = new AbortController();
        const timeout = setTimeout(() => timer.abort(new DOMException('Comparison budget elapsed', 'TimeoutError')), settings.budgetMs);
        timeout.unref?.();
        timer.signal.addEventListener('abort', () => clearTimeout(timeout), { once: true });
        const signal = AbortSignal.any([request.signal, timer.signal]);
        if (mode === 'live') {
          if (!context.status.ready) throw new HttpError(503, context.status.code, context.status.reason);
          const item = scenarioId && (isIndustry ? industryPublicScenarios(context, industry, rawEnv) : publicScenarios(context, language, rawEnv)).find(entry => entry.id === scenarioId);
          if (item && !item.liveAvailable) throw new HttpError(503, 'studio_live_unavailable', item.live.reason);
          if (route === 'run') {
            if (inFlight >= settings.maxInFlight) throw new HttpError(503, 'live_busy', 'The live demo is busy. Wait a few seconds, then Search again.', { retryAfter: 5 });
            inFlight += 1;
            counted = true;
          }
        }
        const graphFor = isIndustry && GRAPH_SCENARIOS.includes(scenarioId) && industryGraphAvailable(rawEnv, industry) ? graphRuntime(rawEnv, industry) : undefined;
        if (route === 'prepare' && isIndustry) {
          return respond(await prepareIndustryComparison(body, { env: context.env, metadata, signal, bindings: industries.bindings, graph: graphFor, ...attemptBudget(0) }));
        }
        if (route === 'prepare') {
          // Attested metadata only: preparation never contacts Azure.
          const result = await prepareComparison(body, { env: context.env, signal, fetchUpstream: noNetwork, metadata,
            ...attemptBudget(0), schemaCache: new Map(), availability: async () => ({}) });
          return respond(result);
        }
        const live = mode === 'live';
        if (route === 'run' && mode === 'sample' && recordedFor(industry, isIndustry ? 'en' : language, scenarioId).length) {
          const replay = replayRecorded(body);
          executionStatus = replay.executionStatus;
          return respond(replay, 200, {}, body);
        }
        const budget = attemptBudget(settings.maxCalls);
        if (isIndustry) {
          const result = await runIndustryComparison(body, { env: context.env, signal, requestId, metadata, bindings: industries.bindings, graph: live ? graphFor : undefined,
            fetchUpstream: live ? searchOnlyFetch(fetchUpstream, context.status.origin, indexes, settings.perCallMs, previewIndexes, { graphIndexes, timeouts, ...credential(context.status) }) : noNetwork,
            reserveAttempt: budget.reserveAttempt, releaseAttempt: budget.releaseAttempt });
          signal.throwIfAborted();
          executionStatus = result.executionStatus;
          return respond(result, 200, {}, body);
        }
        const result = await runComparison(body, { env: live ? context.env : {}, signal, requestId, metadata: live ? metadata : undefined,
          fetchUpstream: live ? searchOnlyFetch(fetchUpstream, context.status.origin, indexes, settings.perCallMs, previewIndexes, { graphIndexes, timeouts, ...credential(context.status) }) : noNetwork,
          reserveAttempt: budget.reserveAttempt, releaseAttempt: budget.releaseAttempt });
        signal.throwIfAborted();
        executionStatus = result.executionStatus;
        return respond(result, 200, {}, body);
      } catch (error) {
        let failure = error;
        if (request.signal.aborted) failure = new HttpError(499, 'request_cancelled', 'The client cancelled this comparison.');
        else if (timer?.signal.aborted) failure = new HttpError(504, 'comparison_timeout', 'The comparison time budget expired. No Sample results were substituted.');
        if (!(failure instanceof HttpError)) failure = new HttpError(500, 'internal_error', 'The comparison could not complete. Use the request ID when contacting the operator.');
        errorCode = failure.code;
        // Every app-level 429 carries Retry-After (the Vercel Firewall's own 429 cannot be customized).
        const retryAfter = Number.isInteger(failure.details?.retryAfter) ? failure.details.retryAfter : failure.status === 429 ? 60 : undefined;
        return respond({ error: failure.message, errorCode, requestId, ...(retryAfter ? { retryAfter } : {}) },
          failure.status, retryAfter ? { 'Retry-After': String(retryAfter) } : {});
      } finally {
        if (counted) inFlight -= 1;
        timer?.abort();
        // Allowlisted telemetry only: never questions, answers, passages, cookies, IPs or credentials.
        log(Object.fromEntries(Object.entries({ event: 'studio', route, requestId, mode, industry, scenarioId, language, status, errorCode, executionStatus,
          elapsedMs: Math.round(performance.now() - started) }).filter(([, value]) => value !== undefined)));
      }
    },
  };
}

/** The build identity /api/health reports: only a 40-character commit, a dirty flag and an ISO build time, nothing else. */
export function publicBuildIdentity(build) {
  if (!build || typeof build !== 'object') return undefined;
  const commit = /^[0-9a-f]{40}$/.test(build.commit ?? '') ? build.commit : 'unknown';
  const builtAt = typeof build.builtAt === 'string' && !Number.isNaN(Date.parse(build.builtAt)) ? new Date(build.builtAt).toISOString() : undefined;
  return { commit, ...(build.dirty === true ? { dirty: true } : {}), ...(builtAt ? { builtAt } : {}) };
}
