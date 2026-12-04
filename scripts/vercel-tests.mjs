import test from 'node:test';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import assert from 'node:assert/strict';
import { createVercelApp, publicBuildIdentity } from '../lib/vercel-app.mjs';
import { answerReviewFor, comparisonEvidenceDigest, evidenceHighlightProblems, evidenceNoteProblems, expectedAnswerProblems, reviewedEvidenceNote } from '../lib/evidence-note.mjs';
import { liveStatus, searchOnlyFetch, attemptBudget, attestedMetadata, disabledScenarios, disabledIndustries, graphServiceStatus, LIVE_SCENARIOS } from '../lib/search-adapter.mjs';
import { transformBindings, reduceAttestations, industryBindingsFrom, checkIndustryCatalog, aboutWithDataSources, industryRecordingProblems, pageWithIndustries, industryGraphFrom, industryGraphPresetProblems, API_ROUTES, apiEntry, rootApiEntry, rootVercelConfig, vercelConfig, VERCEL_PRODUCTION_HOST, AZURE_APP_ORIGIN, shippedRecordings, buildIdentity } from './build-vercel.mjs';
import { packPrivateBundle, unpackPrivateBundle, buildEnvironment, buildStamp, MAX_BUNDLE_CHARS } from './vercel-build.mjs';
import { industryCatalog, industryById, filterFields, isFacet, BASE_FILTER } from '../lib/industry.mjs';
import { SEARCH_API_VERSION, AGENTIC_SEARCH_API_VERSION } from '../config/studio-live.mjs';
import { illustrationPng } from './generate-studio.mjs';
import { retryAfterSeconds, studioScenarios } from '../lib/studio.mjs';
import { imageOnlyQuery } from '../config/studio-languages.mjs';
import { displayText, notConfigured, passageView, repairMojibake, frontMatter, METADATA_ONLY, snippetRanges } from '../assets/display.mjs';
import { sanitize, safeUrl } from '../lib/normalize.mjs';
import { readBounded } from '../lib/protocol.mjs';
import { entityGraphModel, fitGraphView, layoutEntityGraph, moveGraphView, packCircles, topicMapModel, layoutTopicMap } from '../assets/graph-viz.mjs';
import { challenges, evidenceVerdict, featureGuide, story } from '../assets/studio-guide.mjs';

const KEY = 'QueryKeyForTestsOnly0123456789abcdefABCDEF';
const ENDPOINT = 'https://foundry-iq-demos.search.windows.net';
const ORIGIN = 'https://studio.example.test';
const env = (patch = {}) => ({ LIVE_ENABLED: 'true', AZURE_SEARCH_ENDPOINT: ENDPOINT, AZURE_SEARCH_QUERY_KEY: KEY, ...patch });
const vector = { field: 'contentVector', profile: 'zava-text-profile', vectorizer: 'zava-text-vectorizer', deployment: 'embed',
  model: 'text-embedding-3-small', modelVersion: '1', dimensions: 6 };
const attestation = { checkedAt: '2026-11-24', region: 'westcentralus', evidenceVersion: 'test-v1' };
const liveConfig = { datasetVersion: 'zava-studio-2026-01', resourceVersion: 'test-v1', languages: {}, scenarios: {
  S01: { index: 'zava-studio-products', indexETag: '"e1"', attestation, synonymMaps: ['zava-studio-synonyms'] },
  S02: { index: 'zava-studio-products', indexETag: '"e1"', attestation, vector },
  S07: { index: 'zava-studio-support', indexETag: '"e2"', attestation, vector,
    answer: { deployment: 'answer', modelVersion: '1', instructionsVersion: 'studio-grounded-answer-v1', reasoningEffort: 'none' },
    agentic: { apiVersion: '2026-11-01-preview', maxRuntimeInSeconds: 30, knowledgeRetrievalPlan: 'free' } },
  S11: { index: 'zava-studio-images-vision', indexETag: '"e3"', attestation, image: { provider: 'azureVision', field: 'imageVector',
    profile: 'zava-image-profile', model: 'azure-vision-multimodal', modelVersion: '2023-04-15', dimensions: 1024,
    corpus: { model: 'azure-vision-multimodal', modelVersion: '2023-04-15', dimensions: 1024, manifestHash: 'a'.repeat(64) } } },
} };
const productsSchema = () => ({ name: 'zava-studio-products',
  description: 'Zava Studio synthetic dataset zava-studio-2026-01; encoder=text-embedding-3-small@1; dimensions=6',
  fields: [
    { name: 'id', type: 'Edm.String', key: true, sortable: true, filterable: true },
    ...['title', 'content'].map(name => ({ name, type: 'Edm.String', searchable: true, synonymMaps: ['zava-studio-synonyms'] })),
    { name: 'url', type: 'Edm.String' }, { name: 'scope', type: 'Edm.String', filterable: true },
    { name: 'contentVector', type: 'Collection(Edm.Single)', searchable: true, dimensions: 6, vectorSearchProfile: 'zava-text-profile' },
  ],
  vectorSearch: { profiles: [{ name: 'zava-text-profile', algorithm: 'hnsw', vectorizer: 'zava-text-vectorizer' }], algorithms: [{ name: 'hnsw', kind: 'hnsw' }],
    vectorizers: [{ name: 'zava-text-vectorizer', kind: 'azureOpenAI', azureOpenAIParameters: {
      resourceUri: 'https://embed-account.openai.azure.com', deploymentId: 'embed', modelName: 'text-embedding-3-small', authIdentity: null } }] } });
const attestations = (schema = productsSchema(), etag = '"e1"', extra = []) => ({ service: 'foundry-iq-demos', apiVersion: SEARCH_API_VERSION,
  entries: [{ index: 'zava-studio-products', etag, schema }, ...extra] });
const searchResponse = () => new Response(JSON.stringify({ '@odata.count': 1, value: [{ id: 'DRILL-1001', title: 'Compact hammer drill',
  content: 'Light hammer drill for brick.', url: '/samples/zava-catalog.csv', scope: 'public', '@search.score': 2.5 }] }),
{ status: 200, headers: { 'content-type': 'application/json', 'request-id': 'svc-request-1' } });
function harness({ handler = async () => searchResponse(), schema, etag, limits, config = liveConfig, extra = [], industries, recorded, notes, fetchIdentity } = {}) {
  const calls = [];
  const logs = [];
  const app = createVercelApp({ liveConfig: config, attestations: attestations(schema, etag, extra), limits, log: event => logs.push(event), industries, recorded, notes, fetchIdentity,
    fetchUpstream: async (url, init) => { calls.push({ url, init }); return handler(url, init); } });
  return { app, calls, logs };
}
const post = (route, body, headers = {}) => new Request(`${ORIGIN}/api/demo/${route}`, { method: 'POST',
  headers: { 'content-type': 'application/json', origin: ORIGIN, ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) });
const liveBody = (scenarioId = 'S02', patch = {}) => ({ scenarioId, mode: 'live', query: 'A lightweight tool for making holes in brick walls', ...patch });

test('kill switch and missing or invalid variables fail closed with clear, value-free messages', () => {
  assert.match(liveStatus({}).reason, /LIVE_ENABLED/);
  assert.equal(liveStatus({ LIVE_ENABLED: 'false', AZURE_SEARCH_ENDPOINT: ENDPOINT, AZURE_SEARCH_QUERY_KEY: KEY }).code, 'live_disabled');
  assert.match(liveStatus({ LIVE_ENABLED: 'true' }).reason, /AZURE_SEARCH_ENDPOINT and AZURE_SEARCH_QUERY_KEY/);
  assert.match(liveStatus(env({ AZURE_SEARCH_QUERY_KEY: ' ' })).reason, /missing AZURE_SEARCH_QUERY_KEY/);
  assert.equal(liveStatus(env({ AZURE_SEARCH_ENDPOINT: 'https://other.search.windows.net' }), 'foundry-iq-demos').code, 'live_not_configured');
  assert.equal(liveStatus(env({ AZURE_SEARCH_ENDPOINT: 'http://foundry-iq-demos.search.windows.net' })).ready, false);
  const invalid = liveStatus(env({ AZURE_SEARCH_QUERY_KEY: 'bad key!' }));
  assert.equal(invalid.ready, false);
  assert.ok(!invalid.reason.includes('bad key!'));
  assert.equal(liveStatus(env(), 'foundry-iq-demos').ready, true);
});

test('scenario catalog gates S07 without Standard retrieval and S11 without a Search image vectorizer', async () => {
  const { app } = harness();
  const ready = await (await app.handle('scenarios', new Request(`${ORIGIN}/api/scenarios`), env())).json();
  const byId = Object.fromEntries(ready.scenarios.map(item => [item.id, item]));
  assert.equal(ready.defaultMode, 'live');
  assert.equal(byId.S01.liveAvailable, true);
  assert.equal(byId.S02.liveAvailable, true);
  assert.equal(byId.S07.liveAvailable, false);
  assert.match(byId.S07.live.reason, /Standard Knowledge Retrieval/);
  assert.equal(byId.S11.liveAvailable, false);
  assert.match(byId.S11.live.reason, /image-embedding encoder/);
  assert.equal(LIVE_SCENARIOS.length, 11);
  assert.ok(!JSON.stringify(ready).includes(KEY));
  const paused = await (await app.handle('scenarios', new Request(`${ORIGIN}/api/scenarios`), env({ LIVE_ENABLED: undefined }))).json();
  assert.equal(paused.defaultMode, 'sample');
  assert.ok(paused.scenarios.every(item => !item.liveAvailable && /LIVE_ENABLED/.test(item.live.reason)));
  const french = await (await app.handle('scenarios', new Request(`${ORIGIN}/api/scenarios?language=fr`), env())).json();
  assert.ok(french.scenarios.every(item => !item.liveAvailable));
  const health = await (await app.handle('health', new Request(`${ORIGIN}/healthz`), env({ AZURE_SEARCH_QUERY_KEY: undefined }))).json();
  assert.equal(health.live, 'live_not_configured');
});

test('live run sends only docs/search POSTs with the query key and integrated text vectors', async () => {
  const { app, calls, logs } = harness();
  const response = await app.handle('run', post('run', liveBody()), env());
  const result = await response.json();
  assert.equal(response.status, 200);
  assert.equal(result.executionStatus, 'success');
  assert.equal(calls.length, 2);
  for (const { url, init } of calls) {
    assert.equal(init.method, 'POST');
    assert.equal(url, `${ENDPOINT}/indexes/zava-studio-products/docs/search?api-version=${SEARCH_API_VERSION}`);
    assert.equal(init.headers['api-key'], KEY);
    assert.equal(init.headers.Authorization, undefined);
  }
  const vectorRequest = calls.map(call => JSON.parse(call.init.body)).find(body => body.vectorQueries);
  assert.equal(vectorRequest.vectorQueries[0].kind, 'text');
  assert.equal(vectorRequest.vectorQueries[0].vector, undefined);
  assert.deepEqual(result.enhanced.citations, [{ id: 'DRILL-1001', sourceId: 'DRILL-1001', url: '/samples/zava-catalog.csv' }]);
  assert.equal(result.enhanced.hits[0].sourceId, 'DRILL-1001');
  assert.equal(result.enhanced.trace.requestId, 'svc-request-1');
  assert.equal(result.enhanced.trace.configuration.queryEmbedding.integrated, true);
  assert.match(result.enhanced.trace.steps.join(' '), /bundled private attestation/);
  const text = JSON.stringify(result);
  assert.ok(!text.includes(KEY));
  assert.ok(!JSON.stringify(logs).includes(KEY) && !JSON.stringify(logs).includes('brick'));
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.match(response.headers.get('content-security-policy'), /default-src 'none'/);
});

test('preparation uses attested metadata only and never contacts Azure', async () => {
  const { app, calls } = harness();
  const plan = await (await app.handle('prepare', post('prepare', liveBody()), env())).json();
  assert.equal(plan.ready, true);
  assert.equal(calls.length, 0);
  const drifted = harness({ etag: '"changed"' });
  const result = await (await drifted.app.handle('run', post('run', liveBody()), env())).json();
  assert.equal(result.executionStatus, 'error');
  assert.equal(result.baseline.error.code, 'studio_schema_unverified');
  assert.equal(drifted.calls.length, 0);
  const keyed = productsSchema();
  keyed.vectorSearch.vectorizers[0].azureOpenAIParameters.apiKey = 'embedded';
  const withKey = harness({ schema: keyed });
  assert.equal((await (await withKey.app.handle('run', post('run', liveBody()), env())).json()).baseline.error.code, 'studio_schema_unverified');
  assert.equal(withKey.calls.length, 0);
});

test('gated scenarios, kill switch and missing variables reject Live without any upstream call', async () => {
  const { app, calls } = harness();
  for (const [body, variables, code] of [
    [liveBody('S07', { query: 'My drill battery stopped charging after 45 days. Can I return it?' }), env(), 'studio_live_unavailable'],
    [liveBody('S11', { query: 'blue cotton bucket hat' }), env(), 'studio_live_unavailable'],
    [liveBody(), env({ LIVE_ENABLED: 'false' }), 'live_disabled'],
    [liveBody(), env({ AZURE_SEARCH_QUERY_KEY: '' }), 'live_not_configured'],
  ]) {
    for (const route of ['prepare', 'run']) {
      const response = await app.handle(route, post(route, body), variables);
      assert.equal(response.status, 503);
      assert.equal((await response.json()).errorCode, code);
    }
  }
  assert.equal(calls.length, 0);
  const sample = await (await app.handle('run', post('run', { scenarioId: 'S07', mode: 'sample', query: 'My drill battery stopped charging after 45 days. Can I return it?' }), env())).json();
  assert.equal(sample.mode, 'sample');
  assert.equal(calls.length, 0);
});

test('request, question and top-K bounds plus origin and media checks hold before Azure', async () => {
  const { app, calls } = harness();
  const status = async (request, route = 'run') => (await app.handle(route, request, env())).status;
  assert.equal(await status(post('run', liveBody('S02', { topK: 7 }))), 400);
  assert.equal(await status(post('run', liveBody('S02', { query: 'x'.repeat(8001) }))), 400);
  assert.equal(await status(post('run', liveBody('S02', { query: 'x'.repeat(70000) }))), 413);
  assert.equal(await status(post('run', liveBody(), { origin: 'https://evil.example' })), 403);
  assert.equal(await status(post('run', liveBody(), { 'content-type': 'text/plain' })), 415);
  assert.equal(await status(post('run', '{bad json')), 400);
  assert.equal(await status(new Request(`${ORIGIN}/api/demo/run`), 'run'), 405);
  assert.equal(await status(post('run', liveBody(), {}), 'download'), 404);
  assert.equal(calls.length, 0);
});

test('per-call timeout fails each arm once without retries or fallback', async () => {
  const { app, calls } = harness({ limits: { perCallMs: 30 },
    handler: (url, init) => new Promise((resolve, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true })) });
  const result = await (await app.handle('run', post('run', liveBody()), env())).json();
  assert.equal(result.executionStatus, 'error');
  assert.equal(result.baseline.error.code, 'studio_upstream_timeout');
  assert.equal(result.enhanced.error.code, 'studio_upstream_timeout');
  assert.deepEqual(result.enhanced.hits, []);
  assert.equal(calls.length, 2);
});

test('per-instance live concurrency cap returns 503 with Retry-After', async () => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const { app } = harness({ limits: { maxInFlight: 1 }, handler: async () => { await gate; return searchResponse(); } });
  const first = app.handle('run', post('run', liveBody()), env());
  await new Promise(resolve => setTimeout(resolve, 20));
  const busy = await app.handle('run', post('run', liveBody()), env());
  assert.equal(busy.status, 503);
  assert.equal(busy.headers.get('retry-after'), '5');
  release();
  assert.equal((await first).status, 200);
  assert.equal((await app.handle('run', post('run', liveBody()), env())).status, 200);
});

test('Search-only fetch guard, attempt budget and attestation lookup reject everything else', async () => {
  const seen = [];
  const guarded = searchOnlyFetch(async url => { seen.push(url); return searchResponse(); }, ENDPOINT, ['zava-studio-products'], 1000);
  const init = { method: 'POST', body: '{}' };
  await guarded(`${ENDPOINT}/indexes/zava-studio-products/docs/search?api-version=${SEARCH_API_VERSION}`, init);
  for (const [url, options] of [
    ['https://embed-account.openai.azure.com/openai/deployments/embed/embeddings?api-version=2024-10-21', init],
    [`${ENDPOINT}/indexes/zava-studio-products?api-version=${SEARCH_API_VERSION}`, { method: 'GET' }],
    [`${ENDPOINT}/indexes/zava-studio-products/docs/search?api-version=2026-11-01-preview`, init],
    [`${ENDPOINT}/knowledgebases('kb')/retrieve?api-version=2026-08-01-preview`, init],
    [`${ENDPOINT}/indexes/other-index/docs/search?api-version=${SEARCH_API_VERSION}`, init],
  ]) assert.throws(() => guarded(url, options), error => error.code === 'studio_capability_unavailable');
  assert.equal(seen.length, 1);
  const budget = attemptBudget(2);
  budget.reserveAttempt(); budget.reserveAttempt();
  assert.throws(() => budget.reserveAttempt(), error => error.code === 'studio_attempt_budget');
  const metadata = attestedMetadata(attestations());
  assert.equal(metadata(`/indexes/zava-studio-products?api-version=${SEARCH_API_VERSION}`).etag, '"e1"');
  assert.throws(() => metadata(`/indexes/unknown?api-version=${SEARCH_API_VERSION}`), error => error.code === 'studio_schema_unverified');
});

test('build transform pins Search vectorizer bindings to attested ETags and rejects unexplained drift', () => {
  const bindings = { datasetVersion: 'zava-studio-2026-01', resourceVersion: 'v1', scenarios: {
    S02: { index: 'zava-studio-products', indexETag: '"old"', attestation, vector: { ...vector, provider: 'serverAzureOpenAI', vectorizer: 'server-entra-text' } },
    S05: { index: 'zava-studio-support', indexETag: '"s1"', attestation },
    S09: { index: 'zava-studio-support', indexETag: '"s1"', projectionIndex: 'zava-studio-topics', projectionIndexETag: '"t1"', attestation },
  }, languages: {} };
  const full = { service: 'foundry-iq-demos', apiVersion: SEARCH_API_VERSION, capture: { vectorizerUpdate: { changedIndexes: ['zava-studio-products'] } },
    entries: [{ index: 'zava-studio-products', etag: '"new"', schema: {} }, { index: 'zava-studio-support', etag: '"s1"', schema: {} },
      { index: 'zava-studio-topics', etag: '"t1"', schema: {} }, { index: 'zava-studio-unused', etag: '"u"', schema: {}, usages: [] },
      { index: 'fiq-content', etag: '"c1"', schema: {} }, { index: 'fiq-topics', etag: '"tp1"', schema: {} }] };
  assert.throws(() => transformBindings(bindings, full), /STUDIO_PRIVATE_GRAPH/);
  const graph = { dataset: 'zava-retail-en', language: 'en', apiVersion: '2026-11-01-preview', contentIndex: 'fiq-content', graphIndex: 'fiq-graph',
    topicIndex: 'fiq-topics', semanticConfiguration: 'fiq-semantic', vectorField: 'snippet_vector', timeoutMs: 10000, checkedAt: '2026-11-25' };
  const { config, used } = transformBindings(bindings, full, graph);
  // The old custom topic projection is replaced by the native topic-graph binding, pinned to attested ETags.
  assert.deepEqual(config.scenarios.S09, { index: 'fiq-content', indexETag: '"c1"', attestation: { checkedAt: '2026-11-25', region: 'westcentralus', evidenceVersion: 'foundry-iq-graph-v1' },
    nativeGraph: { dataset: 'zava-retail-en', language: 'en', apiVersion: '2026-11-01-preview', vectorField: 'snippet_vector', timeoutMs: 10000, topicIndex: 'fiq-topics', topicIndexETag: '"tp1"' } });
  assert.ok(!used.has('zava-studio-topics'));
  assert.equal(config.scenarios.S02.indexETag, '"new"');
  assert.equal(config.scenarios.S02.vector.provider, undefined);
  assert.equal(config.scenarios.S02.vector.vectorizer, 'zava-text-vectorizer');
  assert.equal(bindings.scenarios.S02.vector.provider, 'serverAzureOpenAI');
  assert.deepEqual(reduceAttestations(full, used).entries.map(entry => entry.index), ['zava-studio-products', 'zava-studio-support', 'fiq-content', 'fiq-topics']);
  full.entries[1].etag = '"drifted"';
  assert.throws(() => transformBindings(bindings, full, graph), /Unexpected ETag drift/);
  assert.throws(() => transformBindings({ ...bindings, scenarios: { S08: {} } }, full, graph), /No schema attestation for bound index fiq-graph/);
});

const imageSchema = () => ({ name: 'zava-studio-images-vision', fields: [
  { name: 'id', type: 'Edm.String', key: true, filterable: true }, ...['title', 'content'].map(name => ({ name, type: 'Edm.String', searchable: true })),
  { name: 'url', type: 'Edm.String' }, { name: 'scope', type: 'Edm.String', filterable: true }, { name: 'thumbnailUrl', type: 'Edm.String' },
  ...['imageModel', 'imageModelVersion', 'imageManifestHash'].map(name => ({ name, type: 'Edm.String', filterable: true })),
  { name: 'imageDimensions', type: 'Edm.Int32', filterable: true },
  { name: 'imageVector', type: 'Collection(Edm.Single)', searchable: true, dimensions: 1024, vectorSearchProfile: 'zava-image-profile' },
], vectorSearch: { profiles: [{ name: 'zava-image-profile', algorithm: 'hnsw', vectorizer: 'zava-image-vectorizer' }], algorithms: [{ name: 'hnsw', kind: 'hnsw' }],
  vectorizers: [{ name: 'zava-image-vectorizer', kind: 'aiServicesVision', aiServicesVisionParameters: {
    resourceUri: 'https://vision-test.cognitiveservices.azure.com', modelVersion: '2023-04-15', authIdentity: null } }] } });
const searchVersion = url => new URL(url).searchParams.get('api-version');
const json = (body, requestId = 'svc-request-2') => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json', 'request-id': requestId } });

test('S07 runs evidence-only native agentic retrieval on the preview API with safe diagnostics', async () => {
  const config = structuredClone(liveConfig);
  config.scenarios.S07.agentic = { apiVersion: AGENTIC_SEARCH_API_VERSION, maxRuntimeInSeconds: 10, knowledgeRetrievalPlan: 'standard' };
  delete config.scenarios.S07.answer;
  const support = { ...productsSchema(), name: 'zava-studio-support' };
  const doc = id => ({ id, title: id, content: 'Return policy evidence.', url: '/samples/zava-support.md', scope: 'public', '@search.score': 1 });
  const { app, calls } = harness({ config, extra: [{ index: 'zava-studio-support', etag: '"e2"', schema: support }],
    handler: async (url, init) => JSON.parse(init.body).queryType === 'agentic'
      ? json({ value: [doc('POL-RET-2026-01'), doc('WAR-BAT-2026-01')], '@search.debug': { agentic: { terminationReason: 'modelStopped',
        subQueries: [{ iteration: 1, search: 'battery   return policy after 45 days' }, { iteration: 2, search: `warranty ${'x'.repeat(300)}` },
          ...Array.from({ length: 11 }, (_, i) => ({ iteration: 2, search: `extra ${i}` }))], usage: { agenticPlanningTokens: 12, reasoningTokens: 8 } } } }, 'agentic-request')
      : json({ value: [doc('CASE-001')] }) });
  const result = await (await app.handle('run', post('run', liveBody('S07', { query: 'My drill battery stopped charging after 45 days. Can I return it?' })), env())).json();
  assert.equal(result.executionStatus, 'success');
  assert.equal(calls.length, 2);
  const agentic = calls.find(call => JSON.parse(call.init.body).queryType === 'agentic');
  assert.equal(searchVersion(agentic.url), AGENTIC_SEARCH_API_VERSION);
  assert.equal(JSON.parse(agentic.init.body).agenticOptions.maxRuntimeInSeconds, 10);
  assert.equal(searchVersion(calls.find(call => call !== agentic).url), SEARCH_API_VERSION);
  assert.deepEqual(result.enhanced.citations.map(c => c.id), ['POL-RET-2026-01', 'WAR-BAT-2026-01']);
  assert.equal(result.enhanced.trace.configuration.agenticSearch.terminationReason, 'modelStopped');
  // Sub-queries are the model's follow-up searches: shown with their turn, whitespace-normalized and bounded.
  const agenticTrace = result.enhanced.trace.configuration.agenticSearch;
  assert.equal(agenticTrace.subQueryCount, 13);
  assert.equal(agenticTrace.subQueries.length, 10);
  assert.deepEqual(agenticTrace.subQueries[0], { iteration: 1, search: 'battery return policy after 45 days' });
  assert.equal(agenticTrace.subQueries[1].iteration, 2);
  assert.ok(agenticTrace.subQueries[1].search.length <= 201 && agenticTrace.subQueries[1].search.endsWith('…'));
  const loggedQueries = result.enhanced.apiLog[0].response.body['@search.debug'].agentic.subQueries;
  assert.equal(loggedQueries[0].search, 'battery   return policy after 45 days');
  assert.equal(loggedQueries.length, 13);
  assert.match(result.comparison.intendedDifference, /Evidence only/);
  assert.equal(result.enhanced.answer, undefined);
});

test('S11 sends imageBinary or text-to-image vector queries through the Search vectorizer only', async () => {
  const config = structuredClone(liveConfig);
  config.scenarios.S11.image.vectorizer = 'zava-image-vectorizer';
  const hat = { id: 'HAT-001', title: 'Blue hat', content: 'Blue cotton bucket hat', url: '/samples/zava-hat-blue.svg', scope: 'public',
    thumbnailUrl: '/samples/zava-hat-blue.png', imageModel: 'azure-vision-multimodal', imageModelVersion: '2023-04-15', imageDimensions: 1024,
    imageManifestHash: 'a'.repeat(64), '@search.score': 0.9 };
  const { app, calls } = harness({ config, extra: [{ index: 'zava-studio-images-vision', etag: '"e3"', schema: imageSchema() }], handler: async () => json({ value: [hat] }) });
  const png = illustrationPng(0).toString('base64');
  const withImage = await (await app.handle('run', post('run', liveBody('S11', { query: 'Image-only reference search', imageInput: { mimeType: 'image/png', base64: png } })), env())).json();
  assert.equal(withImage.executionStatus, 'success');
  const vectorCall = calls.find(call => JSON.parse(call.init.body).vectorQueries);
  assert.equal(searchVersion(vectorCall.url), AGENTIC_SEARCH_API_VERSION);
  assert.deepEqual(Object.keys(JSON.parse(vectorCall.init.body).vectorQueries[0]).sort(), ['base64Image', 'exhaustive', 'fields', 'k', 'kind']);
  assert.equal(JSON.parse(vectorCall.init.body).vectorQueries[0].kind, 'imageBinary');
  assert.equal(JSON.parse(vectorCall.init.body).vectorQueries[0].base64Image, png);
  assert.ok(!JSON.stringify(withImage).includes(png));
  assert.ok(calls.every(call => new URL(call.url).origin === ENDPOINT));
  calls.length = 0;
  const textOnly = await (await app.handle('run', post('run', liveBody('S11', { query: 'blue cotton bucket hat' })), env())).json();
  assert.equal(textOnly.executionStatus, 'success');
  assert.deepEqual(JSON.parse(calls.find(call => JSON.parse(call.init.body).vectorQueries).init.body).vectorQueries[0],
    { kind: 'text', text: 'blue cotton bucket hat', fields: 'imageVector', k: 10, exhaustive: true });
  const keyed = imageSchema();
  keyed.vectorSearch.vectorizers[0].aiServicesVisionParameters.apiKey = 'embedded';
  const rejected = harness({ config, extra: [{ index: 'zava-studio-images-vision', etag: '"e3"', schema: keyed }] });
  assert.equal((await (await rejected.app.handle('run', post('run', liveBody('S11', { query: 'blue hat' })), env())).json()).enhanced.error.code, 'studio_schema_unverified');
  assert.equal(rejected.calls.length, 0);
});

test('LIVE_DISABLED_SCENARIOS pauses chosen scenarios and invalid values fail closed', async () => {
  assert.deepEqual([...disabledScenarios(' s07, S11 ').set], ['S07', 'S11']);
  assert.equal(disabledScenarios('S99').ok, false);
  const { app, calls } = harness();
  const catalog = await (await app.handle('scenarios', new Request(`${ORIGIN}/api/scenarios`), env({ LIVE_DISABLED_SCENARIOS: 'S02' }))).json();
  const byId = Object.fromEntries(catalog.scenarios.map(item => [item.id, item]));
  assert.equal(byId.S01.liveAvailable, true);
  assert.equal(byId.S02.liveAvailable, false);
  assert.match(byId.S02.live.reason, /LIVE_DISABLED_SCENARIOS/);
  const paused = await app.handle('run', post('run', liveBody('S02')), env({ LIVE_DISABLED_SCENARIOS: 'S02' }));
  assert.equal(paused.status, 503);
  assert.equal((await paused.json()).errorCode, 'studio_live_unavailable');
  const invalid = await app.handle('run', post('run', liveBody('S01', { query: 'DCD796' })), env({ LIVE_DISABLED_SCENARIOS: 'S1' }));
  assert.equal(invalid.status, 503);
  assert.equal((await invalid.json()).errorCode, 'live_not_configured');
  assert.equal(calls.length, 0);
});

test('preview Search API is allowed only for preview-bound indexes', () => {
  const guarded = searchOnlyFetch(async () => searchResponse(), ENDPOINT, ['zava-studio-products', 'zava-studio-support'], 1000, ['zava-studio-support']);
  const init = { method: 'POST', body: '{}' };
  assert.doesNotThrow(() => guarded(`${ENDPOINT}/indexes/zava-studio-support/docs/search?api-version=${AGENTIC_SEARCH_API_VERSION}`, init));
  assert.throws(() => guarded(`${ENDPOINT}/indexes/zava-studio-products/docs/search?api-version=${AGENTIC_SEARCH_API_VERSION}`, init),
    error => error.code === 'studio_capability_unavailable');
  assert.throws(() => guarded(`${ENDPOINT}/indexes/zava-studio-support/docs/search?api-version=${SEARCH_API_VERSION}&x=1`, init),
    error => error.code === 'studio_capability_unavailable');
});

test('recorded Sample replays curated non-English examples without Azure and never for free text', async () => {
  const arm = side => ({ status: 'success', kind: side, hits: Array.from({ length: 10 }, (_, i) => ({ id: `DOC-${i}`, sourceId: `DOC-${i}`, rank: i + 1 })),
    citations: Array.from({ length: 10 }, (_, i) => ({ id: `DOC-${i}`, sourceId: `DOC-${i}`, url: '/samples/zava-catalog-fr.csv' })), trace: { steps: ['Live step'] } });
  const recorded = { recordedAt: '2026-11-24', entries: { 'fr|S02|Un outil léger': { language: 'fr', scenarioId: 'S02', query: 'Un outil léger', topK: 10,
    result: { mode: 'live', scenarioId: 'S02', query: 'Un outil léger', executionStatus: 'success', baseline: arm('lexical'), enhanced: arm('vector'), comparison: {} } } } };
  const calls = [];
  const app = createVercelApp({ liveConfig, attestations: attestations(), recorded, log: () => {}, fetchUpstream: async (...args) => { calls.push(args); return searchResponse(); } });
  const catalog = await (await app.handle('scenarios', new Request(`${ORIGIN}/api/scenarios?language=fr`), env())).json();
  const s02 = catalog.scenarios.find(item => item.id === 'S02');
  assert.equal(s02.sample.available, true);
  assert.deepEqual(s02.sample.curatedQueries, ['Un outil léger']);
  assert.match(s02.sample.label, /Recorded Sample.*2026-11-24/);
  const body = { scenarioId: 'S02', mode: 'sample', language: 'fr', query: ' Un outil léger ' };
  const replay = await (await app.handle('run', post('run', { ...body, topK: 5 }), env())).json();
  assert.equal(replay.mode, 'sample');
  assert.equal(replay.recorded.recordedAt, '2026-11-24');
  assert.equal(replay.enhanced.hits.length, 5);
  assert.equal(replay.enhanced.citations.length, 5);
  assert.match(replay.enhanced.trace.steps[0], /Recorded Live response from 2026-11-24/);
  for (const [patch, code] of [[{ query: 'texte libre' }, 'recorded_sample_unavailable'], [{ topK: 20 }, 'recorded_sample_topk'],
    [{ options: { boostSubtype: 'freshness' } }, 'recorded_sample_options'], [{ imageInput: { mimeType: 'image/png', base64: 'AAAA' } }, 'recorded_sample_invalid']]) {
    const response = await app.handle('run', post('run', { ...body, ...patch }), env());
    assert.equal(response.status, 400);
    assert.equal((await response.json()).errorCode, code);
  }
  const paused = await (await app.handle('run', post('run', body), env({ LIVE_ENABLED: 'false' }))).json();
  assert.equal(paused.recorded.recordedAt, '2026-11-24');
  assert.equal(calls.length, 0);
});

test('assessment requires the same reviewed evidence, not just the same question or document ID', async () => {
  const body = liveBody();
  const run = async (app, input = body) => (await app.handle('run', post('run', input), env())).json();
  const original = await run(harness().app);
  const key = `en|${body.scenarioId}|${body.query}`;
  const entry = { language: 'en', scenarioId: body.scenarioId, query: body.query, result: original };
  const reviewed = { label: 'No material gap', text: 'Both arms return a brick-drilling passage.' };
  const evidence = comparisonEvidenceDigest(original, 10);
  const recorded = { recordedAt: '2026-11-25', entries: { [key]: entry } };
  const { id, snippet } = original.enhanced.hits[0];
  const highlights = { enhanced: [{ rank: 1, id, spans: [snippet] }] };
  const notes = { entries: { [key]: { 5: null, 10: { ...reviewed, evidence } } }, highlights: { [key]: highlights } };
  let changed = false;
  const { app } = harness({ recorded, notes, handler: async () => {
    const raw = await searchResponse().json();
    raw.value[0]['@search.score'] = 9;
    if (changed) raw.value[0].content = 'Hammer drill for wood only.';
    return Response.json(raw);
  } });
  assert.deepEqual((await run(app)).note, { ...reviewed, source: 'Evidence reviewed against the 2026-11-25 Live recording',
    highlights: { baseline: [], ...highlights },
    expected: { kind: 'excerpts', sources: [{ id, sourceId: id, title: 'Compact hammer drill', url: '/samples/zava-catalog.csv', spans: [snippet] }] } });
  assert.equal((await run(app, { ...body, query: 'Unreviewed text' })).note, undefined);
  assert.equal((await run(app, { ...body, topK: 5 })).note, undefined, 'this count was explicitly unassessed');
  changed = true;
  assert.equal((await run(app)).note, undefined, 'the same source ID cannot establish different passage text');
  const sample = await run(app, { ...body, mode: 'sample' });
  assert.equal(sample.note.text, reviewed.text, 'changed Live evidence does not change Sample');
  assert.equal((await run(app, { ...body, mode: 'sample', topK: 5 })).note, undefined);
  assert.deepEqual(sample.enhanced.apiLog, original.enhanced.apiLog);
});

test('snippet marks require a unique verbatim match that survives display cleanup', () => {
  const hit = { snippet: '---\ntitle: Internal title\n---\n**Isolate lot A.** Check lot B. Check lot B.' };
  const { text, ranges } = snippetRanges(hit, ['Internal title', '**Isolate lot A.**', 'Isolate lot A.', 'lot A.', 'Check lot B.'], { englishOnly: true });
  assert.deepEqual(ranges.map(({ start, end }) => text.slice(start, end)), ['Isolate lot A.']);
  assert.equal(snippetRanges({ snippet: 'Hold  for review.' }, ['Hold for review.']).ranges.length, 0, 'display cleanup cannot create a reviewed literal');
});

test('assessment distinguishes the bundled query image from a different image', () => {
  const png = illustrationPng(0);
  const body = { topK: 10, imageInput: { mimeType: 'image/png', base64: png.toString('base64') } };
  const arm = { status: 'success', hits: [], citations: [] };
  const result = { mode: 'live', executionStatus: 'success', baseline: arm, enhanced: arm };
  const entry = { image: 'zava-hat-blue', result };
  const { imageDigests } = JSON.parse(readFileSync(new URL('../config/studio-notes.json', import.meta.url), 'utf8'));
  const assessments = { 10: { label: 'Missing evidence', text: 'A note.', evidence: comparisonEvidenceDigest(result) } };
  const assess = input => reviewedEvidenceNote(result, input, entry, assessments, imageDigests, '2026-11-25');
  assert.ok(assess(body));
  assert.equal(assess({ topK: 10 }), undefined);
  assert.equal(assess({ ...body, imageInput: { ...body.imageInput, base64: illustrationPng(1).toString('base64') } }), undefined);
});

test('responses redact keys, the Search hostname and server paths while keeping index provenance', async () => {
  const leaky = `key ${KEY} host foundry-iq-demos.search.windows.net path C:\\Users\\op\\private\\studio-live-config.json task /var/task/server/private-data.mjs`;
  const { app } = harness({ handler: async () => new Response(JSON.stringify({ '@odata.count': 1, value: [{ id: 'DRILL-1001', title: 'Compact hammer drill',
    content: leaky, url: 'https://user:pw@foundry-iq-demos.search.windows.net/x?api-key=abc', scope: 'public', '@search.score': 2.5 }] }),
  { status: 200, headers: { 'content-type': 'application/json', 'request-id': 'svc-request-1' } }) });
  const response = await app.handle('run', post('run', liveBody()), env());
  const text = await response.text();
  assert.equal(response.status, 200);
  for (const forbidden of [KEY, 'foundry-iq-demos.search.windows.net', 'user:pw', 'api-key=abc', 'C:\\\\Users', '/var/task', 'private-data.mjs', 'studio-live-config.json']) {
    assert.ok(!text.includes(forbidden), `response must not include ${forbidden}`);
  }
  assert.match(text, /zava-studio-products/);
  assert.match(text, /\[internal path removed\]/);
});

test('Search throttling reaches the arm with a bounded Retry-After and is never retried', async () => {
  assert.deepEqual(['7', '600', '0', null, 'Wed, 21 Oct 2015 07:28:00 GMT'].map(retryAfterSeconds), [7, 60, 1, 10, 10]);
  const { app, calls } = harness({ handler: async () => new Response('{}', { status: 429, headers: { 'retry-after': '7' } }) });
  const result = await (await app.handle('run', post('run', liveBody()), env())).json();
  assert.ok(calls.length <= 2);
  for (const side of ['baseline', 'enhanced']) {
    assert.equal(result[side].error.code, 'studio_upstream_throttled');
    assert.equal(result[side].error.retryAfter, 7);
  }
});

test('S10 labels the flattened-text limitation as a note, not a grounded answer', async () => {
  const { app, calls } = harness();
  const result = await (await app.handle('run', post('run', { scenarioId: 'S10', mode: 'sample',
    query: 'What is the maximum concrete drilling diameter of model DCD796?' }), env())).json();
  assert.equal(calls.length, 0);
  assert.equal(result.baseline.answerKind, 'note');
  assert.match(result.baseline.answer, /row association/);
  assert.equal(result.enhanced.answerKind, undefined);
  assert.match(result.enhanced.answer, /DCD796/);
});

// Wording from earlier builds (local fixtures, gated S07/S11, App Service and Blob ledger) that no longer matches the
// shipped behavior. Negated mentions such as "no generated answers" remain accurate and are allowed.
const STALE_COPY = [
  [/\bNOT\b/, 'all-caps NOT'],
  [/\bKB\b/, 'KB jargon'],
  [/\bAzure CU\b|\bCU (?:Read|Layout)\b/, 'Content Understanding abbreviation'],
  [/\bfixtures?\b/i, 'fixture wording'],
  [/arbitrary image understanding|fixed original illustrat|illustrative/i, 'fixed-illustration Sample claim'],
  [/explicitly unsupported|unsupported until|uploads are unsupported/i, 'stale upload claim'],
  [/compatible (?:corpus|query|image)? ?encoder|until [^.]*configured|\bnot configured\b/i, 'encoder-not-configured claim'],
  [/App Service|ledger|\bBlob\b|managed identity|\bquota\b/i, 'retired App Service architecture'],
  [/Standard Knowledge Retrieval (?:is )?required|requires (?:paid )?Standard/i, 'S07 gated claim'],
  [/remains blocked|readiness (?:guarantee|evidence)|not been verified/i, 'blocked or unverified claim'],
  [/\bcanonical\b|\bdurable\b/i, 'developer wording'],
  [/(?<!\bno |neither arm )generat(?:ed|es) (?:an )?answers?/i, 'generated-answer claim'],
];
const staleIn = text => STALE_COPY.filter(([pattern]) => pattern.test(text)).map(([, name]) => name);

test('catalog copy in every language describes shipped behavior in both modes, not earlier builds', async () => {
  const languages = ['en', 'fr', 'es', 'ja', 'de'];
  const ids = Array.from({ length: 11 }, (_, i) => `S${String(i + 1).padStart(2, '0')}`);
  const entries = Object.fromEntries(languages.flatMap(language => ids.map(id => [`${language}|${id}|q`,
    { language, scenarioId: id, query: 'q', topK: 10, result: {} }])));
  const app = createVercelApp({ liveConfig, attestations: attestations(), recorded: { recordedAt: '2026-11-25', entries }, log: () => {},
    fetchUpstream: async () => { throw new Error('The catalog must not contact Azure.'); } });
  for (const language of languages) {
    const { scenarios } = await (await app.handle('scenarios', new Request(`${ORIGIN}/api/scenarios?language=${language}`), env())).json();
    assert.equal(scenarios.length, 11);
    for (const item of scenarios) {
      assert.equal(item.description, item.liveDescription, `${language} ${item.id}: recorded Sample replays Live, so both modes share one description`);
      assert.equal(typeof item.limits, 'string');
      const shown = [item.title, item.description, item.difference, item.liveDescription, item.limits, item.sample.label,
        ...(item.sampleImages || []).map(image => image.label), ...(item.demoPresets || []).map(preset => preset.label),
        ...(item.liveAvailable ? [item.live.reason] : [])];
      for (const copy of shown) assert.deepEqual(staleIn(copy), [], `${language} ${item.id}: ${copy}`);
    }
    const s11 = scenarios.find(item => item.id === 'S11');
    assert.match(s11.description, /image/);
    assert.ok(!/fixed|only the bundled/i.test(s11.limits), s11.limits);
  }
});

test('recorded Sample narration, client and pages carry no stale claims', () => {
  const recordedFile = JSON.parse(readFileSync(new URL('../config/studio-recorded.json', import.meta.url), 'utf8'));
  for (const entry of Object.values(recordedFile.entries)) {
    const narration = [entry.result.comparison?.intendedDifference,
      ...['baseline', 'enhanced'].flatMap(side => [entry.result[side]?.label, ...(entry.result[side]?.trace?.steps || [])])].filter(Boolean);
    for (const copy of narration) assert.deepEqual(staleIn(copy), [], `${entry.language} ${entry.scenarioId}: ${copy}`);
  }
  for (const file of ['assets/client.mjs', 'assets/graph-viz.mjs', 'assets/header.mjs', 'page.html', 'about.html', '404.html']) {
    const source = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8').replace(/^\s*\/\/.*$/gm, '');
    assert.deepEqual(staleIn(source), [], file);
  }
  const client = readFileSync(new URL('../assets/client.mjs', import.meta.url), 'utf8');
  assert.match(client, /Switch to Live data to search with your own PNG, JPEG or WebP image \(up to 40 KiB\)/);
  assert.doesNotMatch(client, /liveDescriptions\s*=/, 'descriptions come from the server catalog only');
});

test('API log records every upstream call per arm with the host placeholder, bounded bodies and no credentials', async () => {
  const doc = { id: 'DRILL-1001', title: 'Compact hammer drill', content: 'x'.repeat(2000), url: '/samples/zava-catalog.csv', scope: 'public',
    category: 'drill', price: 129, contentVector: Array.from({ length: 12 }, (_, i) => i / 10), '@search.score': 2.5, '@search.rerankerScore': 3.1 };
  const { app } = harness({ handler: async () => new Response(JSON.stringify({ '@odata.context': `${ENDPOINT}/indexes('zava-studio-products')/$metadata#docs(*)`, value: [doc] }),
    { status: 200, headers: { 'content-type': 'application/json', 'request-id': 'svc-request-1', 'elapsed-time': '12', 'x-internal': 'internal-header-value' } }) });
  const result = await (await app.handle('run', post('run', liveBody()), env())).json();
  for (const side of ['baseline', 'enhanced']) {
    const [call, ...rest] = result[side].apiLog;
    assert.equal(rest.length, 0);
    assert.equal(call.method, 'POST');
    assert.equal(call.url, `https://<your-search-service>.search.windows.net/indexes/zava-studio-products/docs/search?api-version=${SEARCH_API_VERSION}`);
    assert.equal(call.request.body.search ?? call.request.body.vectorQueries[0].text, 'A lightweight tool for making holes in brick walls');
    assert.equal(call.response.status, 200);
    assert.ok(Number.isInteger(call.response.latencyMs));
    assert.deepEqual(call.response.headers, { 'request-id': 'svc-request-1', 'elapsed-time': '12', 'content-type': 'application/json' });
    assert.match(call.response.body.value[0].content, /… \[2000 characters\]$/);
    assert.equal(call.response.body.value[0].contentVector, '[vector omitted: 12 numbers]');
    assert.match(call.response.body['@odata.context'], /^https:\/\/<your-search-service>\.search\.windows\.net\/indexes/);
  }
  const hit = result.enhanced.hits[0];
  assert.equal(hit.document.category, 'drill');
  assert.equal(hit.document.contentVector, undefined);
  assert.equal(hit.search.rerankerScore, 3.1);
  const logs = JSON.stringify([result.baseline.apiLog, result.enhanced.apiLog]);
  for (const forbidden of [KEY, 'foundry-iq-demos', 'api-key', 'internal-header-value']) assert.ok(!logs.includes(forbidden), forbidden);
  assert.ok(!JSON.stringify(result).includes(KEY));

  const config = structuredClone(liveConfig);
  config.scenarios.S11.image.vectorizer = 'zava-image-vectorizer';
  const hat = { id: 'HAT-001', title: 'Blue hat', content: 'Blue cotton bucket hat', url: '/samples/zava-hat-blue.svg', scope: 'public',
    thumbnailUrl: '/samples/zava-hat-blue.png', imageModel: 'azure-vision-multimodal', imageModelVersion: '2023-04-15', imageDimensions: 1024,
    imageManifestHash: 'a'.repeat(64), '@search.score': 0.9 };
  const image = harness({ config, extra: [{ index: 'zava-studio-images-vision', etag: '"e3"', schema: imageSchema() }],
    handler: async () => json({ value: [hat] }) });
  const png = illustrationPng(0);
  const withImage = await (await image.app.handle('run', post('run', liveBody('S11', { query: 'Image-only reference search',
    imageInput: { mimeType: 'image/png', base64: png.toString('base64') } })), env())).json();
  const vectorQuery = withImage.enhanced.apiLog[0].request.body.vectorQueries[0];
  assert.equal(vectorQuery.kind, 'imageBinary');
  assert.equal(vectorQuery.base64Image, `[image bytes omitted: ${png.length} bytes]`);
});

test('visible copy says Foundry IQ; Azure product names appear only in title, meta and the first About mention', async () => {
  const read = file => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
  const app = createVercelApp({ liveConfig, attestations: attestations(), log: () => {} });
  // Visible catalog copy: titles, descriptions, limits, Sample labels, examples, notes and Live reasons (all languages).
  const visible = scenario => [scenario.title, scenario.description, scenario.liveDescription, scenario.difference, scenario.limits, scenario.sample?.label,
    scenario.live?.reason, ...(scenario.demoPresets || []).flatMap(preset => [preset.label, preset.hint]), ...(scenario.sampleImages || []).map(image => image.label)];
  for (const language of ['en', 'fr', 'es', 'ja', 'de']) {
    const catalog = await (await app.handle('scenarios', new Request(`${ORIGIN}/api/scenarios?language=${language}`), env())).json();
    assert.ok(!JSON.stringify(catalog).includes('Azure AI Search'), language);
    for (const scenario of catalog.scenarios) for (const copy of visible(scenario)) assert.doesNotMatch(String(copy ?? ''), /\bAzure\b/, `${language} ${scenario.id}: ${copy}`);
  }
  const { app: industryApp } = industryHarness({ enabled: industryCatalog.industries.map(item => item.id) });
  for (const item of industryCatalog.industries) {
    const catalog = await (await industryApp.handle('scenarios', new Request(`${ORIGIN}/api/scenarios?industry=${item.id}`), env())).json();
    for (const scenario of catalog.scenarios) for (const copy of visible(scenario)) assert.doesNotMatch(String(copy ?? ''), /\bAzure\b/, `${item.id} ${scenario.id}: ${copy}`);
    assert.doesNotMatch(`${item.label} ${item.blurb}`, /\bAzure\b/, item.id);
  }
  // Visible page text: no Azure product names outside the head, except About’s first mention.
  const text = html => html.replace(/<head>[\s\S]*?<\/head>/, '').replace(/<[^>]+>/g, ' ');
  for (const file of ['page.html', '404.html']) assert.doesNotMatch(text(read(file)), /\bAzure\b/, file);
  assert.equal(text(read('about.html')).match(/\bAzure\b/g)?.length, 1, 'About names Azure once: Foundry IQ (Azure AI Search)');
  const strings = /(['`])[^'`\n]*\bAzure\b[^'`\n]*\1/;
  for (const file of ['assets/client.mjs', 'assets/graph-viz.mjs', 'assets/header.mjs', 'assets/about.mjs', 'assets/display.mjs']) {
    const code = read(file).split(/\r?\n/).filter(line => !/^\s*(\/\/|\*|\/\*)/.test(line)).join('\n');
    assert.doesNotMatch(code, strings, file);
  }
  for (const file of ['lib/vercel-app.mjs', 'lib/industry.mjs', 'lib/search-adapter.mjs']) assert.doesNotMatch(read(file), /HttpError\([^)]*\bAzure\b/, `${file}: error messages are shown to visitors`);
  const body = html => html.replace(/<head>[\s\S]*?<\/head>/, '').replace(/<[^>]+>/g, ' ');
  for (const file of ['page.html', '404.html']) assert.ok(!body(read(file)).includes('Azure AI Search'), file);
  assert.match(read('page.html').match(/<head>[\s\S]*?<\/head>/)[0], /Foundry IQ \(Azure AI Search\)/);
  const about = body(read('about.html'));
  assert.equal(about.split('Azure AI Search').length - 1, 1, 'About names Azure AI Search once');
  assert.ok(about.includes('Foundry IQ (Azure AI Search)'));
  // Client strings, server messages and score labels (comments excluded).
  const literal = /(['`])[^'`\n]*Azure AI Search[^'`\n]*\1/;
  for (const file of ['assets/client.mjs', 'assets/graph-viz.mjs', 'assets/header.mjs', 'assets/about.mjs', 'lib/studio.mjs', 'lib/vercel-app.mjs', 'lib/search-adapter.mjs', 'lib/industry.mjs', 'config/studio-scenarios.mjs']) {
    const code = read(file).split(/\r?\n/).filter(line => !/^\s*(\/\/|\*|\/\*)/.test(line)).join('\n');
    assert.doesNotMatch(code, literal, file);
  }
  assert.ok(!read('config/studio-recorded.json').includes('Azure AI Search'), 'recorded narration');
});

// Native Foundry IQ entity graph (S08) and topic graph (S09): Search reads only, GQL from the server-side allowlist.
const graphConfig = JSON.parse(readFileSync(new URL('../config/studio-graph.json', import.meta.url), 'utf8'));
const nativeBinding = { dataset: 'zava-retail-en', language: 'en', apiVersion: AGENTIC_SEARCH_API_VERSION, vectorField: 'snippet_vector', timeoutMs: 10000 };
const nativeConfig = () => {
  const config = structuredClone(liveConfig);
  config.scenarios.S08 = { index: 'fiq-content', indexETag: '"c1"', attestation, nativeGraph: { ...nativeBinding, graphIndex: 'fiq-graph', graphIndexETag: '"g1"', semanticConfiguration: 'fiq-semantic' } };
  config.scenarios.S09 = { index: 'fiq-content', indexETag: '"c1"', attestation, nativeGraph: { ...nativeBinding, topicIndex: 'fiq-topics', topicIndexETag: '"t1"' } };
  config.languages = { fr: { resourceVersion: 'test-fr', scenarios: { S08: structuredClone(config.scenarios.S08) } } };
  return config;
};
const stringField = (name, extra = {}) => ({ name, type: 'Edm.String', retrievable: true, ...extra });
const nativeSchemas = () => [
  { index: 'fiq-content', etag: '"c1"', schema: { name: 'fiq-content', fields: [stringField('uid', { key: true }), stringField('snippet', { searchable: true }),
    { name: 'snippet_vector', type: 'Collection(Edm.Single)', searchable: true, retrievable: true, dimensions: 1536, vectorSearchProfile: 'p' }],
  semantic: { configurations: [{ name: 'fiq-semantic' }] }, vectorSearch: { profiles: [{ name: 'p', algorithm: 'a', vectorizer: 'v' }], algorithms: [],
    vectorizers: [{ name: 'v', kind: 'azureOpenAI', azureOpenAIParameters: { apiKey: null, authIdentity: null } }] } } },
  { index: 'fiq-graph', etag: '"g1"', schema: { name: 'fiq-graph', fields: [stringField('id', { key: true })], graphProfile: { kind: 'edgeList', provenanceIndexName: 'fiq-content' } } },
  { index: 'fiq-topics', etag: '"t1"', schema: { name: 'fiq-topics', fields: [...['subject_id', 'predicate', 'object_id', 'object_string'].map(name => stringField(name, { filterable: true })),
    { name: 'object_double', type: 'Edm.Double', retrievable: true }] } },
];
// Passage IDs are base64 storage URLs in the real service; the API log must show short hashes instead.
const opaque = id => `ce6718ce47b8_aHR0cHM6Ly9leGFtcGxlc3RvcmFnZS5ibG9iLmNvcmUud2luZG93cy5uZXQvemF2YS9${id}_pages_0`;
const passage = (id, title, body, extra = {}) => ({ uid: opaque(id), snippet: `# ${id} — ${title}\n\nSource ID: ${id}\nPublisher: Zava Retail (fictional)\nRecord type: support knowledge\n\n${body}`, ...extra });
const topicRows = () => {
  const rows = [];
  for (const node of graphConfig.topics.hierarchy) {
    if (!node.parent) rows.push({ subject_id: 'topicgraph:topicgraph-topic', predicate: 'HasRootTopic', object_id: node.id, object_string: null, object_double: null });
    for (const child of node.children || []) rows.push({ subject_id: node.id, predicate: 'HasSubTopic', object_id: child, object_string: null, object_double: null });
    rows.push({ subject_id: node.id, predicate: 'prop:title', object_id: '', object_string: node.title, object_double: null });
    rows.push({ subject_id: node.id, predicate: 'prop:proportion', object_id: '', object_string: null, object_double: node.proportion });
  }
  return rows;
};
function nativeHarness({ graphRows, topics = topicRows(), config = nativeConfig() } = {}) {
  return harness({ config, extra: nativeSchemas(), handler: async (url, init) => {
    const body = JSON.parse(init.body);
    if (url.includes('search.graph')) {
      const rows = graphRows ? graphRows(body.gql) : [{ drill: 'DRILL-1001', battery: 'BAT-18V-A', cell: 'CELL-B17', supplier: 'SUP-017', incident: 'INC-2026-017',
        lot: 'LOT-2407-A', policy: 'POL-RECALL-v2', handle: 'gqlref:opaque', '@search.graphProvenance': { kind: 'hydrate', evidenceCount: { value: 2 },
          evidence: [{ edgeId: `${opaque('BOM-2026-01')}_raw_triples_0`, chunkId: opaque('BOM-2026-01'), confidence: { edge: 0 } }, { edgeId: 'e2', chunkId: opaque('INC-2026-017') }] } }];
      return json({ '@odata.count': rows.length, value: rows, '@search.graphStats': { executionMode: 'execute', queryCount: 2, documentsFetched: 7, totalMs: 9 },
        '@search.graphDiagnostics': [{ code: 'Graph.Execution.Summary', severity: 'info', message: `Returned ${rows.length} rows.` }],
        '@search.graphProvenanceDocuments': { [opaque('BOM-2026-01')]: passage('BOM-2026-01', 'Sourced battery bill of materials', 'DRILL-1001 uses BAT-18V-A.'),
          [opaque('INC-2026-017')]: passage('INC-2026-017', 'Battery incident', 'Defect B-17 affects LOT-2407-A.') } }, 'graph-request');
    }
    if (url.includes('fiq-topics')) return json({ value: topics });
    return json({ value: [passage('DRILL-1006', 'Label printer', 'Not a drill.', { '@search.score': 0.03, '@search.rerankerScore': 2.1 }),
      passage('HAT-002', 'Red bucket hat', 'Cotton hat.', { '@search.score': 0.02, '@search.rerankerScore': 1.4 })] });
  } });
}

test('S08 runs allowlisted native graph queries with hydrated, cited paths; plain retrieval is hybrid plus semantic ranker', async () => {
  const preset = graphConfig.s08[0];
  const { app, calls } = nativeHarness();
  const result = await (await app.handle('run', post('run', liveBody('S08', { query: preset.question })), env())).json();
  assert.equal(result.executionStatus, 'success');
  assert.equal(calls.length, 1 + preset.statements.length);
  const before = calls.find(call => call.url.includes('/indexes/fiq-content/docs/search'));
  assert.equal(before.url, `${ENDPOINT}/indexes/fiq-content/docs/search?api-version=${AGENTIC_SEARCH_API_VERSION}`);
  assert.deepEqual(JSON.parse(before.init.body), { search: preset.question, top: 5, select: 'uid,snippet', queryType: 'semantic', semanticConfiguration: 'fiq-semantic',
    vectorQueries: [{ kind: 'text', text: preset.question, fields: 'snippet_vector', k: 50 }] });
  const graph = calls.find(call => call.url.includes('search.graph'));
  assert.equal(graph.url, `${ENDPOINT}/indexes('fiq-graph')/docs/search.graph?api-version=${AGENTIC_SEARCH_API_VERSION}`);
  assert.equal(graph.init.headers['api-key'], KEY);
  assert.deepEqual(JSON.parse(graph.init.body), { gql: preset.statements[0].gql, provenance: { kind: 'hydrate', hydrateDocuments: { select: 'uid,snippet' } },
    includeDiagnostics: true, includeStatistics: true });
  const statement = result.enhanced.graph.statements[0];
  assert.equal(result.enhanced.graph.kind, 'native');
  assert.equal(statement.outcome, 'rows');
  assert.equal(statement.rows[0].values.handle, undefined, 'gqlref handles are never shown');
  assert.deepEqual(statement.rows[0].sources, ['BOM-2026-01', 'INC-2026-017']);
  assert.deepEqual(statement.hops[0], { from: 'drill', relation: 'uses battery', to: 'battery' });
  assert.ok(statement.hops.some(hop => hop.from === 'policy' && hop.relation === 'applies to lot'));
  assert.deepEqual(result.enhanced.hits.map(hit => [hit.id, hit.title, hit.url, hit.citedBy]), [['BOM-2026-01', 'Sourced battery bill of materials', '/samples/zava-support.md', 1],
    ['INC-2026-017', 'Battery incident', '/samples/zava-support.md', 1]]);
  assert.deepEqual(result.baseline.hits.map(hit => [hit.id, hit.score, hit.document.Publisher]), [['DRILL-1006', 2.1, 'Zava Retail (fictional)'], ['HAT-002', 1.4, 'Zava Retail (fictional)']]);
  assert.equal(result.baseline.graph, undefined);
  // The API log shows the executed GQL, with opaque storage-derived IDs shortened to hashes.
  const log = JSON.stringify(result.enhanced.apiLog);
  assert.equal(result.enhanced.apiLog[0].request.body.gql, preset.statements[0].gql);
  assert.ok(log.includes('[id ') && !log.includes('aHR0cHM6Ly9') && !log.includes(KEY) && !log.includes('foundry-iq-demos'));
  assert.ok(!JSON.stringify(result).includes('aHR0cHM6Ly9'));
});

test('S08 proves absence with an expected zero-row statement and runs free text without a graph query', async () => {
  const preset = graphConfig.s08.find(item => item.statements.some(statement => statement.expectRows === 0));
  const absent = preset.statements.find(statement => statement.expectRows === 0);
  const { app, calls } = nativeHarness({ graphRows: gql => gql === absent.gql ? [] : [{ bulletin: 'SUP-BUL-017', unaffectedCell: 'CELL-X10' }] });
  const result = await (await app.handle('run', post('run', liveBody('S08', { query: preset.question })), env())).json();
  assert.equal(calls.length, 1 + preset.statements.length);
  assert.ok(calls.length <= 4, 'within the per-comparison Search budget');
  assert.deepEqual(result.enhanced.graph.statements.map(statement => statement.outcome), preset.statements.map(statement => statement.expectRows === 0 ? 'absence' : 'rows'));
  const free = nativeHarness();
  const freeResult = await (await free.app.handle('run', post('run', liveBody('S08', { query: 'Which drills use CELL-B17?' })), env())).json();
  assert.equal(free.calls.length, 1);
  assert.ok(!free.calls.some(call => call.url.includes('search.graph')));
  assert.equal(freeResult.enhanced.curatedOnly, true);
  assert.match(freeResult.enhanced.answer, /curated questions/);
  assert.deepEqual(freeResult.enhanced.apiLog, []);
  // GQL is never accepted from the browser.
  const injected = await free.app.handle('run', post('run', liveBody('S08', { query: preset.question, gql: 'MATCH (n:`Product`) RETURN n' })), env());
  assert.equal(injected.status, 400);
});

test('S09 compares topic diversification off and on without the semantic ranker and reads the native theme hierarchy', async () => {
  const preset = graphConfig.s09.find(item => item.kind === 'facet-coverage');
  const { app, calls } = nativeHarness();
  const result = await (await app.handle('run', post('run', liveBody('S09', { query: preset.question })), env())).json();
  assert.equal(result.executionStatus, 'success');
  assert.equal(calls.length, 3);
  const bodies = calls.map(call => [call.url, JSON.parse(call.init.body)]);
  const kinds = bodies.filter(([url]) => url.includes('fiq-content')).map(([, body]) => body.vectorQueries[0].topicGraph.kind).sort();
  assert.deepEqual(kinds, ['balanced', 'none']);
  assert.ok(bodies.every(([, body]) => body.queryType === undefined));
  const topic = bodies.find(([url]) => url.includes('fiq-topics'));
  assert.deepEqual(topic[1], { search: '*', top: 1000, filter: "predicate ne 'HasCentroidVector'", select: 'subject_id,predicate,object_id,object_string,object_double' });
  assert.deepEqual(result.enhanced.topics.hierarchy.map(root => [root.title, root.children.length]),
    graphConfig.topics.hierarchy.filter(node => !node.parent).sort((a, b) => a.id.localeCompare(b.id)).map(node => [node.title, node.children.length]));
  assert.equal(result.baseline.topics, undefined);
  for (const side of ['baseline', 'enhanced']) assert.equal(result[side].topicCoverage.total, graphConfig.topics.leaves.length);
  assert.equal(result.enhanced.hits[0].topic.title, graphConfig.topics.leaves.find(leaf => leaf.id === graphConfig.topics.leafOfSource['DRILL-1006']).title);
  const changed = nativeHarness({ topics: topicRows().map(row => row.predicate === 'prop:title' && row.subject_id === 'topic:5' ? { ...row, object_string: 'Renamed' } : row) });
  const drift = await (await changed.app.handle('run', post('run', liveBody('S09', { query: preset.question })), env())).json();
  assert.equal(drift.enhanced.status, 'error');
  assert.equal(drift.enhanced.error.code, 'studio_topic_generation_changed');
});

test('native graph routing: graph indexes accept graph queries only, on the preview API, with a short per-call timeout', async () => {
  const seen = [];
  const hanging = (url, init) => new Promise((resolve, reject) => { seen.push(url); init.signal.addEventListener('abort', () => reject(init.signal.reason)); });
  const guarded = searchOnlyFetch(hanging, ENDPOINT, ['fiq-graph', 'fiq-content'], 45000, ['fiq-content'], { graphIndexes: ['fiq-graph'], timeouts: { 'fiq-graph': 30 } });
  const init = { method: 'POST', body: '{}' };
  for (const url of [`${ENDPOINT}/indexes/fiq-graph/docs/search?api-version=${AGENTIC_SEARCH_API_VERSION}`,
    `${ENDPOINT}/indexes('fiq-graph')/docs/search.graph?api-version=${SEARCH_API_VERSION}`,
    `${ENDPOINT}/indexes('fiq-content')/docs/search.graph?api-version=${AGENTIC_SEARCH_API_VERSION}`]) {
    assert.throws(() => guarded(url, init), error => error.code === 'studio_capability_unavailable', url);
  }
  const started = Date.now();
  await assert.rejects(guarded(`${ENDPOINT}/indexes('fiq-graph')/docs/search.graph?api-version=${AGENTIC_SEARCH_API_VERSION}`, init), error => error.code === 'studio_upstream_timeout');
  assert.ok(Date.now() - started < 5000);
  assert.equal(seen.length, 1);
});

test('S08/S09 honor LIVE_DISABLED_SCENARIOS, and other languages use the English graph with a visible note', async () => {
  const { app, calls } = nativeHarness();
  const catalog = await (await app.handle('scenarios', new Request(`${ORIGIN}/api/scenarios`), env({ LIVE_DISABLED_SCENARIOS: 'S08,S09' }))).json();
  const byId = Object.fromEntries(catalog.scenarios.map(item => [item.id, item]));
  assert.equal(byId.S08.liveAvailable, false);
  assert.equal(byId.S09.liveAvailable, false);
  const paused = await app.handle('run', post('run', liveBody('S08', { query: graphConfig.s08[0].question })), env({ LIVE_DISABLED_SCENARIOS: 'S08' }));
  assert.equal(paused.status, 503);
  assert.equal(calls.length, 0);
  const french = await (await app.handle('scenarios', new Request(`${ORIGIN}/api/scenarios?language=fr`), env())).json();
  const s08 = french.scenarios.find(item => item.id === 'S08');
  assert.equal(s08.liveAvailable, true);
  assert.match(s08.liveDescription, /English Zava content/);
  const run = await (await app.handle('run', post('run', liveBody('S08', { query: graphConfig.s08[1].question, language: 'fr' })), env())).json();
  assert.equal(run.executionStatus, 'success');
  assert.match(run.enhanced.trace.steps.join(' '), /English Zava content/);
});


test('every showcase preset retains its recorded retrieval evidence', () => {
  const load = file => JSON.parse(readFileSync(new URL(`../config/${file}`, import.meta.url), 'utf8'));
  const { presets } = load('studio-presets.json');
  const recordedFile = load('studio-recorded.json');
  const ids = hit => [hit?.id, hit?.sourceId];
  const ndcg3 = (arm, preset) => {
    let dcg = 0;
    (arm.hits || []).slice(0, 3).forEach((hit, i) => {
      if (ids(hit).some(id => preset.relevant.includes(id))) dcg += 1 / Math.log2(i + 2);
      if (ids(hit).some(id => (preset.forbidden || []).includes(id))) dcg -= 1 / Math.log2(i + 2);
    });
    const ideal = Array.from({ length: Math.min(3, preset.relevant.length) }, (_, i) => 1 / Math.log2(i + 2)).reduce((a, b) => a + b, 0);
    return dcg / ideal;
  };
  let checked = 0;
  for (const [language, byScenario] of Object.entries(presets)) {
    for (const [scenarioId, list] of Object.entries(byScenario)) {
      assert.equal(list.length, 4, `${language} ${scenarioId}`);
      for (const preset of list) {
        const key = `${language}|${scenarioId}|${(preset.query || imageOnlyQuery(language)).trim()}`;
        const entry = recordedFile.entries[key];
        assert.ok(entry, `recorded: ${key}`);
        assert.equal(entry.boostSubtype, scenarioId === 'S06' ? preset.boostSubtype : undefined, key);
        const { baseline, enhanced } = entry.result;
        assert.ok(baseline.apiLog?.length && enhanced.apiLog?.length, `API log: ${key}`);
        if (preset.criterion === 'graph') {
          // Native entity graph: every statement meets its expectation (rows, or proof of absence) and no distractor appears.
          const statements = enhanced.graph?.kind === 'native' ? enhanced.graph.statements : [];
          assert.ok(statements.length && !baseline.graph, key);
          assert.ok(statements.every(statement => statement.expectRows === 0 ? statement.outcome === 'absence' : statement.rows.length > 0), key);
          const values = statements.flatMap(statement => statement.rows.flatMap(row => Object.values(row.values)));
          assert.ok(!(preset.forbidden || []).some(id => values.includes(id)), `${key}: no distractors`);
          assert.equal(enhanced.apiLog.length, statements.length, key);
        } else if (preset.criterion === 'topics') {
          const after = enhanced.topicCoverage?.covered?.length, before = baseline.topicCoverage?.covered?.length;
          assert.ok(enhanced.topics?.kind === 'native' && enhanced.topics.hierarchy.length && !baseline.topics, key);
          assert.ok(preset.topicKind === 'corpus-themes' ? after >= before : after > before, `${key}: themes ${after} vs ${before}`);
        }
        else if (preset.criterion === 'row') assert.ok(Number.isInteger(enhanced.hits[0]?.row) && !Number.isInteger(baseline.hits?.[0]?.row), key);
        else {
          const delta = ndcg3(enhanced, preset) - ndcg3(baseline, preset);
          assert.ok(delta >= 0.15, `${key}: AFTER must clearly win (delta ${delta.toFixed(2)})`);
          assert.ok(ids(enhanced.hits[0]).some(id => preset.relevant.includes(id)), `${key}: AFTER #1 must be relevant`);
        }
        if (scenarioId === 'S07') {
          // The displayed agentic plan must match the raw response.
          const agentic = enhanced.trace.configuration.agenticSearch;
          const logged = enhanced.apiLog[0].response.body['@search.debug'].agentic.subQueries;
          assert.equal(agentic.subQueryCount, logged.length, key);
          assert.deepEqual(agentic.subQueries.map(query => query.iteration), logged.slice(0, 10).map(query => query.iteration), key);
          assert.ok(logged.every(query => typeof query.search === 'string' && !query.search.includes('omitted')), `${key}: sub-query text shown`);
          if (preset === list[0]) assert.ok(agentic.subQueryCount > 0, `${key}: the first S07 preset must show agentic planning`);
        }
        checked++;
      }
    }
  }
  assert.equal(checked, 220);
});

test('recorded comparisons pin each evidence count and use that count’s review in Sample', async () => {
  const load = name => JSON.parse(readFileSync(new URL(`../config/studio-${name}.json`, import.meta.url), 'utf8'));
  const recorded = load('recorded'), notes = load('notes');
  assert.deepEqual(Object.keys(notes.entries).sort(), Object.keys(recorded.entries).sort());
  assert.deepEqual(evidenceNoteProblems(notes, recorded), []);
  assert.deepEqual(evidenceHighlightProblems(notes, recorded, snippetRanges), []);
  const entry = Object.entries(recorded.entries).find(([key]) => key.startsWith('en|S10|'));
  const [key, capture] = entry;
  capture.result.enhanced.hits[0].coordinates.cells[1].content = '16';
  assert.equal(evidenceNoteProblems(notes, { entries: { [key]: capture } }).length, 2, 'replacing a table cell invalidates both reviews');
  const query = 'I need a drill for concrete, not a label printer';
  const rerank = `en|S04|${query}`;
  const { app } = harness({ notes, recorded: { ...recorded, entries: { [rerank]: recorded.entries[rerank] } } });
  const replay = async topK => (await app.handle('run', post('run', { query, scenarioId: 'S04', mode: 'sample', topK }), env())).json();
  const ten = await replay(10), five = await replay(5);
  assert.equal(ten.note.label, 'Buried evidence');
  assert.match(ten.note.text, /sixth/);
  assert.equal(five.note.label, 'Missing evidence');
  assert.match(five.note.text, /first five/);
  assert.deepEqual(ten.note.highlights.baseline.map(item => item.rank), [2, 6]);
  assert.deepEqual(five.note.highlights.baseline.map(item => item.rank), [2]);
  assert.deepEqual(five.note.highlights.enhanced.map(item => item.rank), [1]);
  const wrongRank = structuredClone(notes.highlights[rerank]);
  wrongRank.baseline[0].rank--;
  assert.match(evidenceHighlightProblems({ ...notes, highlights: { [rerank]: wrongRank } }, recorded, snippetRanges)[0], /must match literal text/);
});

// Industry demos: public U.S. government corpora compiled in by build configuration; English only; filters, facets,
// scoring profiles and S10 documents come only from the server-side preset allowlist in config/studio-industries.json.
const facetFields = id => [...new Set([...Object.values(industryById(id).presets).flat().flatMap(preset => preset.facets || []),
  ...(industryById(id).defaults?.S05?.facets || [])].map(facet => facet.split(',')[0]))];
// Facet and preset-filter fields are filterable (and facetable) in the test schema, as in the real indexes.
const shapedFields = id => [...new Set([...facetFields(id), ...Object.values(industryById(id).presets).flat().flatMap(preset => filterFields(preset.filter))])]
  .filter(name => !['publishedDate', 'scope', 'variant', 'sourceHash', 'extractionAnalyzer'].includes(name));
const industrySchema = id => ({ name: `foundry-iq-${id}`, fields: [
  { name: 'id', type: 'Edm.String', key: true, searchable: true, filterable: true, analyzer: 'keyword' }, stringField('sourceId', { filterable: true }),
  ...['title', 'content'].map(name => ({ name, type: 'Edm.String', searchable: true, analyzer: 'en.lucene', synonymMaps: ['zava-studio-synonyms'] })),
  ...['titlePlain', 'contentPlain'].map(name => ({ name, type: 'Edm.String', searchable: true, retrievable: false, analyzer: 'standard.lucene' })),
  stringField('url'), ...['scope', 'variant', 'sourceHash', 'extractionAnalyzer'].map(name => stringField(name, { filterable: true })),
  ...['agency', 'publisher', 'license', 'docType', 'chunkType', 'coordinates'].filter(name => !shapedFields(id).includes(name)).map(name => stringField(name)),
  ...shapedFields(id).map(name => stringField(name, { filterable: true, facetable: true })),
  { name: 'publishedDate', type: 'Edm.DateTimeOffset', retrievable: true, filterable: true, facetable: true },
  ...['page', 'row'].map(name => ({ name, type: 'Edm.Int32', retrievable: true })),
  { name: 'contentVector', type: 'Collection(Edm.Single)', searchable: true, retrievable: false, dimensions: 1536, vectorSearchProfile: `${id}-profile` }],
  semantic: { configurations: [{ name: `${id}-semantic` }] }, scoringProfiles: industryById(id).boostSubtypes.map(boost => ({ name: `${id}-${boost}` })),
  vectorSearch: { profiles: [{ name: `${id}-profile`, algorithm: 'hnsw', vectorizer: `${id}-text-vectorizer` }], algorithms: [{ name: 'hnsw', kind: 'hnsw' }],
    vectorizers: [{ name: `${id}-text-vectorizer`, kind: 'azureOpenAI', azureOpenAIParameters: { resourceUri: 'https://embed-account.openai.azure.com',
      deploymentId: 'embed', modelName: 'text-embedding-3-small', apiKey: null, authIdentity: null } }] } });
const industryEntries = ids => ids.map(id => ({ index: `foundry-iq-${id}`, etag: `"${id}-1"`, schema: industrySchema(id) }));
const privateIndustryBinding = ids => ({ industries: Object.fromEntries(ids.map(id => [id, { index: `foundry-iq-${id}`, semanticConfiguration: `${id}-semantic`,
  vectorField: 'contentVector', scoringProfiles: Object.fromEntries(industryById(id).boostSubtypes.map(boost => [boost, `${id}-${boost}`])) }])) });
const industryDoc = (id, extra = {}) => ({ id, sourceId: id.split('#')[0], title: `Title ${id}`, content: `Evidence ${id}`, scope: 'public',
  url: 'https://dailymed.nlm.nih.gov/dailymed/fda/label.pdf', agency: 'FDA', publishedDate: '2025-03-01T00:00:00Z', license: 'CC0 1.0', '@search.score': 1.2, ...extra });
// Responds like Search for each request shape the industry arms send.
const industryHandler = async (url, init) => {
  const body = JSON.parse(init.body);
  const analyzer = /extractionAnalyzer eq '([^']+)'/.exec(body.filter || '')?.[1];
  if (analyzer) return json({ value: [industryDoc('PDF-1#p2', { extractionAnalyzer: analyzer, page: 2, chunkType: 'text' })] });
  if (body.semanticQuery) return json({ value: ['DOC-2', 'DOC-1'].map(id => industryDoc(id, { '@search.rerankerScore': id === 'DOC-2' ? 3.2 : 2.1 })) });
  if (body.queryType === 'agentic') return json({ value: [industryDoc('DOC-2')], '@search.debug': { agentic: { terminationReason: 'modelStopped',
    subQueries: [{ iteration: 1, search: 'renal dosing adjustment' }], usage: { agenticPlanningTokens: 9 } } } });
  return json({ value: [industryDoc('DOC-1'), industryDoc('DOC-2', { url: 'https://evil.example/phish' })], ...(body.facets ? { '@search.facets': { agency: [{ value: 'FDA', count: 2 }] } } : {}) });
};
function industryHarness({ enabled = ['healthcare', 'retail'], handler = industryHandler, recorded, notes, graph } = {}) {
  const bindings = industryBindingsFrom(privateIndustryBinding(enabled), attestations(undefined, undefined, industryEntries(enabled)), enabled);
  return harness({ extra: industryEntries(enabled), industries: { enabled, bindings, graph }, handler, recorded, notes });
}
const catalogFor = async (app, query = '', patch = {}) => app.handle('scenarios', new Request(`${ORIGIN}/api/scenarios${query}`), env(patch));
const industryBody = (scenarioId, patch = {}) => ({ industry: 'healthcare', scenarioId, mode: 'live', query: 'kidney dosing for metformin', ...patch });

test('reviewed answers and citations survive replay for every dataset, locale and count', async () => {
  const load = name => JSON.parse(readFileSync(new URL(`../config/studio-${name}.json`, import.meta.url), 'utf8'));
  const recorded = load('recorded'), notes = { ...load('notes'), answers: load('answers') };
  assert.deepEqual(expectedAnswerProblems(notes, recorded), []);
  const enabled = industryCatalog.industries.map(item => item.id);
  const graphIndustries = enabled.filter(gData);
  const graph = { service: new URL(G_ENDPOINT).hostname.split('.')[0], apiVersion: AGENTIC_SEARCH_API_VERSION,
    industries: Object.fromEntries(graphIndustries.map(id => [id, gBinding(id)])),
    attestations: { apiVersion: SEARCH_API_VERSION, entries: graphIndustries.flatMap(gSchemas) } };
  const { app, calls } = industryHarness({ enabled, recorded, notes, graph });
  const kinds = new Set();
  for (const [key, entry] of Object.entries(recorded.entries)) for (const topK of [5, 10]) {
    const body = { industry: entry.industry || 'zava', scenarioId: entry.scenarioId, language: entry.language, mode: 'sample', query: entry.query, topK };
    const response = await app.handle('run', post('run', body), gEnv());
    assert.equal(response.status, 200, `${key} (${topK})`);
    const { note } = await response.json();
    assert.ok(note?.expected, `${key} (${topK})`);
    const expected = note.expected;
    kinds.add(expected.kind);
    for (const ref of expected.sources || []) {
      const source = entry.result.enhanced.hits.find(hit => hit.id === ref.id && hit.sourceId === ref.sourceId);
      assert.ok(source, key);
      assert.ok((ref.spans || []).every(span => source.snippet.includes(span)), key);
    }
    if (notes.answers[key]) assert.equal(expected.text, notes.answers[key].text, key);
  }
  assert.deepEqual(kinds, new Set(['answer', 'excerpts', 'paths', 'themes']));
  assert.equal(calls.length, 0);

  const graphKey = `en|S08|${story[1].query}`;
  const graphReview = notes.answers[graphKey];
  for (const invalid of [{ ...graphReview, sources: ['NOT-RETURNED'] }, { ...graphReview, hops: [['NOT-CITED']] }]) {
    assert.ok(expectedAnswerProblems({ ...notes, answers: { ...notes.answers, [graphKey]: invalid } }, recorded)
      .some(problem => problem.startsWith(graphKey)));
  }
  const policyKey = `en|S07|${story[0].query}`;
  const policy = recorded.entries[policyKey];
  const changed = structuredClone(policy.result);
  changed.enhanced.hits[0].snippet += ' Different evidence.';
  assert.equal(reviewedEvidenceNote(changed, { topK: 10 }, policy, notes.entries[policyKey], notes.imageDigests,
    recorded.recordedAt, notes.highlights[policyKey], notes.answers[policyKey])?.label, undefined);
});

test('S08 evidence digest ignores per-run graph timings but not graph rows or sources', () => {
  const load = name => JSON.parse(readFileSync(new URL(`../config/studio-${name}.json`, import.meta.url), 'utf8'));
  const recorded = load('recorded'), notes = { ...load('notes'), answers: load('answers') };
  const key = `en|S08|${story[1].query}`;
  const entry = recorded.entries[key];
  const live = structuredClone({ ...entry.result, mode: 'live' });
  for (const statement of live.enhanced.graph.statements) {
    statement.latencyMs += 917;
    statement.stats = { ...statement.stats, totalMs: 4321, searchMs: 99, planningMs: 7, documentsFetched: statement.stats.documentsFetched + 3 };
  }
  assert.equal(comparisonEvidenceDigest(live, 10), comparisonEvidenceDigest(entry.result, 10));
  const assess = result => reviewedEvidenceNote(result, { topK: 10 }, entry, notes.entries[key], notes.imageDigests,
    recorded.recordedAt, notes.highlights?.[key], answerReviewFor(notes.answers, key));
  const reviewed = assess(live);
  assert.equal(reviewed.label, notes.entries[key][10].label, 'a timing-only Live difference keeps the reviewed verdict');
  assert.equal(reviewed.expected.kind, 'answer');
  for (const change of [
    result => { result.enhanced.graph.statements[0].rows[0].sources.pop(); },
    result => { result.enhanced.graph.statements[0].rows[0].values[result.enhanced.graph.statements[0].columns[0]] = 'OTHER'; },
    result => { result.enhanced.graph.statements[0].rows.pop(); },
  ]) {
    const changed = structuredClone(live);
    change(changed);
    assert.notEqual(comparisonEvidenceDigest(changed, 10), comparisonEvidenceDigest(entry.result, 10));
    assert.equal(assess(changed)?.label, undefined, 'changed graph evidence never carries the reviewed verdict');
    assert.notEqual(assess(changed)?.expected?.kind, 'answer', 'changed graph rows no longer support the reviewed answer');
  }
  // An unrelated difference (an extra BEFORE passage) drops the verdict but keeps the still-supported answer.
  const unrelated = structuredClone(live);
  unrelated.baseline.hits.push({ ...unrelated.baseline.hits.at(-1), id: 'UNREVIEWED', sourceId: 'UNREVIEWED', snippet: 'Unreviewed passage.' });
  assert.equal(assess(unrelated).label, undefined);
  assert.equal(assess(unrelated).expected.kind, 'answer');
  assert.equal(assess(unrelated).expected.text, answerReviewFor(notes.answers, key).text);
});

test('Live shows the expected answer and marks when their own checks pass, without the verdict', () => {
  const load = name => JSON.parse(readFileSync(new URL(`../config/studio-${name}.json`, import.meta.url), 'utf8'));
  const recorded = load('recorded'), notes = { ...load('notes'), answers: load('answers') };
  const key = `en|S07|${story[0].query}`;
  const entry = recorded.entries[key];
  const assess = result => reviewedEvidenceNote(result, { topK: 10 }, entry, notes.entries[key], notes.imageDigests,
    recorded.recordedAt, notes.highlights[key], notes.answers[key]);
  const live = structuredClone({ ...entry.result, mode: 'live' });
  // Same reviewed passages, but an unreviewed passage is appended: the digest no longer matches.
  live.baseline.hits.push({ ...live.baseline.hits.at(-1), id: 'UNREVIEWED', sourceId: 'UNREVIEWED', snippet: 'Unreviewed passage.' });
  assert.notEqual(comparisonEvidenceDigest(live), notes.entries[key][10].evidence);
  const partial = assess(live);
  assert.equal(partial.label, undefined);
  assert.equal(partial.text, undefined);
  assert.equal(partial.expected.kind, 'answer');
  assert.equal(partial.expected.text, notes.answers[key].text);
  assert.ok(partial.highlights.enhanced.length);
  assert.match(partial.source, /^Expected answer and evidence marks reviewed against/);
  assert.equal(assess({ ...live, mode: 'sample' }), undefined, 'only Live results get the partial note');
  const missing = structuredClone(live);
  for (const side of ['baseline', 'enhanced']) missing[side].hits = missing[side].hits.map(hit => ({ ...hit, id: `X-${hit.id}`, sourceId: `X-${hit.sourceId}` }));
  assert.equal(assess(missing), undefined, 'without the reviewed sources nothing is shown');
  // A cited passage whose text changed under the same source ID no longer supports the reviewed answer.
  const cited = new Set(notes.answers[key].sources);
  const rewritten = structuredClone(live);
  rewritten.enhanced.hits.find(hit => cited.has(hit.sourceId)).snippet = 'Rewritten passage with different guidance.';
  assert.notEqual(assess(rewritten)?.expected?.kind, 'answer');
  // A change to an uncited AFTER passage leaves the answer's support intact.
  const uncited = structuredClone(live);
  const other = uncited.enhanced.hits.find(hit => !cited.has(hit.sourceId));
  assert.ok(other, 'the recording has an uncited AFTER passage');
  other.snippet += ' Unrelated change.';
  assert.equal(assess(uncited).expected.kind, 'answer');
  assert.equal(assess(uncited).expected.text, notes.answers[key].text);
});

test('Live keeps a topic answer only while its referenced topic shares are unchanged', () => {
  const load = name => JSON.parse(readFileSync(new URL(`../config/studio-${name}.json`, import.meta.url), 'utf8'));
  const recorded = load('recorded'), notes = { ...load('notes'), answers: load('answers') };
  const key = Object.keys(notes.answers).find(item => item.startsWith('en|S09|') && notes.answers[item].topics && recorded.entries[item]);
  const entry = recorded.entries[key];
  const assess = result => reviewedEvidenceNote(result, { topK: 10 }, entry, notes.entries[key], notes.imageDigests,
    recorded.recordedAt, notes.highlights?.[key], notes.answers[key]);
  const live = structuredClone({ ...entry.result, mode: 'live' });
  live.baseline.hits.push({ ...live.baseline.hits.at(-1), id: 'UNREVIEWED', sourceId: 'UNREVIEWED', snippet: 'Unreviewed passage.' });
  assert.equal(assess(live).label, undefined);
  assert.equal(assess(live).expected.kind, 'answer', 'an unrelated difference keeps the topic answer');
  const titles = new Set(notes.answers[key].topics);
  const shifted = structuredClone(live);
  const walk = items => items.flatMap(item => [item, ...walk(item.children || [])]);
  walk(shifted.enhanced.topics.hierarchy).find(topic => titles.has(topic.title)).proportion += 0.1;
  assert.equal(assess(shifted)?.expected, undefined, 'a changed share no longer supports the reviewed percentages');
});

test('the evidence verdict distinguishes rank changes, ties and visible part coverage', () => {
  const mark = (id, part) => ({ id, title: id, spans: [id], part });
  const verdict = (baseline, enhanced, parts) => evidenceVerdict({ baseline: new Map(baseline), enhanced: new Map(enhanced) }, parts);
  const policy = mark('Policy'), caseStudy = mark('Case');
  const rank = verdict([[1, caseStudy], [6, policy]], [[0, policy], [1, caseStudy]]);
  assert.deepEqual(rank.before.ranks, [2, 7]);
  assert.deepEqual(rank.after.ranks, [1, 2]);
  assert.deepEqual(rank.changes, [{ title: 'Policy', before: 7, after: 1 }]);
  assert.match(verdict([[0, policy]], [[2, policy]]).takeaway, /^BEFORE puts/);
  assert.match(verdict([[0, policy]], [[0, caseStudy]]).takeaway, /same rank/);
  assert.match(verdict([], []).takeaway, /No ranked snippet/);
  const parts = verdict([[0, mark('Part one', 1)]], [[1, mark('Part one', 1)], [3, mark('Part two', 2)]], 3);
  assert.deepEqual([parts.before.covered, parts.after.covered], [1, 2]);
  assert.match(parts.takeaway, /^AFTER surfaces more/);
  assert.deepEqual(challenges.flatMap(([, ids]) => ids).sort(), Object.keys(featureGuide).sort());
});

test('every shipped dataset and document language that offers S07 has recorded examples', async () => {
  const recorded = JSON.parse(readFileSync(new URL('../config/studio-recorded.json', import.meta.url), 'utf8'));
  const enabled = industryCatalog.industries.map(item => item.id);
  const { app, calls } = industryHarness({ enabled, recorded });
  const destinations = [...['en', 'fr', 'es', 'de', 'ja'].map(language => `?language=${language}`),
    ...industryCatalog.industries.filter(item => !item.scenarios || item.scenarios.includes('S07')).map(item => `?industry=${item.id}`)];
  for (const destination of destinations) {
    const response = await catalogFor(app, destination, { LIVE_ENABLED: 'false' });
    assert.equal(response.status, 200, destination);
    const { scenarios } = await response.json();
    const agentic = scenarios.find(item => item.id === 'S07');
    assert.ok(agentic?.sample?.recorded, destination);
    assert.equal(agentic.demoPresets.length, 4, destination);
    assert.ok(agentic.demoPresets.every(preset => agentic.sample.curatedQueries.includes(preset.query)), destination);
  }
  assert.equal(calls.length, 0);
});

test('industries are off by default; when built in, each lists only its applicable English scenarios and Zava is unchanged', async () => {
  const off = harness().app;
  assert.equal((await (await catalogFor(off)).json()).industries, undefined);
  assert.equal((await catalogFor(off, '?industry=healthcare')).status, 400);
  const { app, calls } = industryHarness();
  const zava = await (await catalogFor(app)).json();
  assert.deepEqual(zava.industries.map(item => item.id), ['zava', 'healthcare', 'retail']);
  assert.equal(zava.industry.id, 'zava');
  assert.equal(zava.scenarios.length, 11);
  assert.ok(zava.industry.languages.includes('ja'));
  const healthcare = await (await catalogFor(app, '?industry=healthcare')).json();
  const item = industryById('healthcare');
  assert.deepEqual(healthcare.scenarios.map(scenario => scenario.id), item.scenarios);
  assert.ok(!healthcare.scenarios.some(scenario => scenario.id === 'S11'), 'image search uses the Zava store');
  for (const id of ['S08', 'S09']) {
    const graph = healthcare.scenarios.find(scenario => scenario.id === id);
    assert.equal(graph.live.status, 'not_configured', id);
    assert.equal(graph.liveAvailable, false, id);
    assert.equal(graph.sample.available, false, id);
    assert.deepEqual(graph.demoPresets, [], id);
    assert.match(graph.live.reason, /Graph search isn’t configured for this industry yet/, id);
  }
  const ready = healthcare.scenarios.filter(scenario => !['S08', 'S09'].includes(scenario.id));
  assert.equal(healthcare.industry.englishOnly, true);
  assert.deepEqual(healthcare.industry.sourceHosts, item.sourceHosts);
  assert.equal(healthcare.defaultMode, 'live');
  assert.ok(ready.every(scenario => scenario.liveAvailable && !scenario.sample.available && scenario.language === 'en'));
  const s06 = healthcare.scenarios.find(scenario => scenario.id === 'S06');
  assert.deepEqual(s06.boostSubtypes, item.boostSubtypes);
  const s03 = healthcare.scenarios.find(scenario => scenario.id === 'S03');
  assert.deepEqual(s03.demoPresets.map(preset => preset.query), item.presets.S03.map(preset => preset.query));
  assert.ok(s03.demoPresets.every(preset => !preset.note), 'the catalog must not prejudge result evidence');
  assert.ok(!JSON.stringify(healthcare).includes(item.presets.S03.find(preset => preset.filter).filter), 'preset filters stay on the server');
  const retail = await (await catalogFor(app, '?industry=retail')).json();
  assert.deepEqual(retail.scenarios.map(scenario => scenario.id), industryById('retail').scenarios);
  assert.ok(!retail.scenarios.some(scenario => scenario.id === 'S10'), 'the recall corpus has no PDFs');
  for (const query of ['?industry=healthcare&language=fr', '?industry=energy', '?industry=..%2Fzava']) assert.equal((await catalogFor(app, query)).status, 400, query);
  for (const scenario of [...healthcare.scenarios, ...retail.scenarios]) {
    for (const copy of [scenario.title, scenario.description, scenario.limits, scenario.sample.label, scenario.live.reason]) assert.deepEqual(staleIn(copy), [], copy);
    assert.ok(!/Azure AI Search/.test(JSON.stringify(scenario)));
  }
  assert.equal(calls.length, 0);
});

test('industry requests reject client filters, other languages, inapplicable scenarios and unknown boosts before Azure', async () => {
  const { app, calls } = industryHarness();
  for (const [patch, code] of [[{ filter: "scope eq 'private'" }, 'invalid_studio_request'], [{ options: { filter: 'x' } }, 'invalid_studio_request'],
    [{ language: 'fr' }, 'invalid_studio_request'], [{ scenarioId: 'S11' }, 'invalid_studio_request'],
    [{ scenarioId: 'S06', options: { boostSubtype: 'availability' } }, 'invalid_studio_request'], [{ industry: 'energy' }, 'invalid_industry'],
    [{ industry: 'zava ' }, 'invalid_industry'], [{ topK: 7 }, 'invalid_studio_request'], [{ mode: 'sample' }, 'invalid_studio_request']]) {
    const response = await app.handle('run', post('run', industryBody(patch.scenarioId || 'S03', patch)), env());
    assert.equal(response.status, 400, JSON.stringify(patch));
    assert.equal((await response.json()).errorCode, code, JSON.stringify(patch));
  }
  assert.equal(calls.length, 0);
});

test('industry arms send the evaluated request shapes as docs/search POSTs with the query key only', async () => {
  const { app, calls } = industryHarness();
  const item = industryById('healthcare');
  const bodies = async (scenarioId, query) => {
    calls.length = 0;
    const result = await (await app.handle('run', post('run', industryBody(scenarioId, query ? { query } : {})), env())).json();
    assert.ok(['success', 'partial_success'].includes(result.executionStatus), `${scenarioId}: ${JSON.stringify(result).slice(0, 400)}`);
    for (const call of calls) {
      assert.equal(call.init.method, 'POST');
      assert.match(new URL(call.url).pathname, /^\/indexes\/foundry-iq-healthcare\/docs\/search$/);
      assert.equal(call.init.headers['api-key'], KEY);
    }
    return { result, sent: calls.map(call => JSON.parse(call.init.body)) };
  };
  let { sent, result } = await bodies('S01');
  assert.deepEqual(sent.map(body => [body.searchFields, body.searchMode, body.filter]).sort(),
    [['title,content', 'any', BASE_FILTER], ['titlePlain,contentPlain', 'all', BASE_FILTER]]);
  assert.deepEqual(result.enhanced.hits.map(hit => hit.url), ['https://dailymed.nlm.nih.gov/dailymed/fda/label.pdf', undefined], 'off-allowlist links are dropped');
  assert.equal(result.enhanced.hits[0].document.agency, 'FDA');
  ({ sent } = await bodies('S02'));
  const vectorArm = sent.find(body => !body.search);
  assert.deepEqual(vectorArm.vectorQueries, [{ kind: 'text', text: 'kidney dosing for metformin', fields: 'contentVector', k: 50 }]);
  assert.equal(vectorArm.vectorFilterMode, 'preFilter');
  const filtered = item.presets.S03.find(preset => preset.filter);
  ({ sent, result } = await bodies('S03', filtered.query));
  assert.ok(sent.every(body => body.filter === `${BASE_FILTER} and (${filtered.filter})`));
  assert.ok(sent.some(body => body.vectorQueries) && sent.some(body => !body.vectorQueries));
  assert.deepEqual(result.enhanced.applied, [{ label: 'Filter (both arms)', value: filtered.filter }]);
  assert.equal(result.note, undefined, 'a known preset alone does not establish a reviewed result');
  ({ sent, result } = await bodies('S03', 'free text with no preset'));
  assert.ok(sent.every(body => body.filter === BASE_FILTER));
  assert.equal(result.note, undefined, 'free text gets no curated note');
  ({ sent, result } = await bodies('S04'));
  assert.equal(sent.length, 2, 'one shared candidate call plus one semantic L2 call');
  assert.ok(sent[0].vectorQueries && !sent[0].semanticQuery);
  assert.equal(sent[1].semanticQuery, 'kidney dosing for metformin');
  assert.equal(sent[1].semanticConfiguration, 'healthcare-semantic');
  assert.deepEqual(result.enhanced.hits.map(hit => hit.id), ['DOC-2', 'DOC-1']);
  const faceted = item.presets.S05[0];
  ({ sent, result } = await bodies('S05', faceted.query));
  const [plain, after] = [sent.find(body => !body.vectorQueries), sent.find(body => body.vectorQueries)];
  assert.equal(plain.filter, BASE_FILTER);
  assert.equal(plain.facets, undefined);
  assert.deepEqual(after.facets, faceted.facets);
  assert.equal(after.filter, faceted.filter ? `${BASE_FILTER} and (${faceted.filter})` : BASE_FILTER);
  assert.deepEqual(result.enhanced.facets, { agency: [{ value: 'FDA', count: 2 }] });
  const boosted = item.presets.S06[0];
  ({ sent } = await bodies('S06', boosted.query));
  assert.deepEqual(sent.map(body => body.scoringProfile).filter(Boolean), [`healthcare-${boosted.boostSubtype || item.boostSubtypes[0]}`]);
  ({ sent, result } = await bodies('S07'));
  const agenticCall = calls.find(call => JSON.parse(call.init.body).queryType === 'agentic');
  assert.equal(searchVersion(agenticCall.url), AGENTIC_SEARCH_API_VERSION);
  assert.equal(JSON.parse(agenticCall.init.body).agenticOptions.maxRuntimeInSeconds, 10);
  assert.equal(result.enhanced.trace.configuration.agenticSearch.subQueryCount, 1);
  const pdf = item.presets.S10[0];
  ({ sent, result } = await bodies('S10', pdf.query));
  assert.deepEqual(sent.map(body => body.filter).sort(), ['prebuilt-layout', 'prebuilt-read'].map(analyzer =>
    `scope eq 'public' and extractionAnalyzer eq '${analyzer}' and sourceHash eq '${pdf.sourceHash}'`));
  assert.equal(result.baseline.hits[0].page, 2);
  assert.match(result.enhanced.apiLog[0].url, /^https:\/\/<your-search-service>\.search\.windows\.net\/indexes\/foundry-iq-healthcare\//);
  assert.ok(!JSON.stringify(result).includes(KEY));
});

test('LIVE_DISABLED_INDUSTRIES pauses chosen industries (zava included) and invalid values pause them all', async () => {
  assert.deepEqual([...disabledIndustries(' Healthcare ', ['healthcare']).set], ['healthcare']);
  assert.equal(disabledIndustries('nope', ['healthcare']).ok, false);
  const { app, calls } = industryHarness();
  const paused = await (await catalogFor(app, '?industry=healthcare', { LIVE_DISABLED_INDUSTRIES: 'healthcare' })).json();
  const notGraph = scenario => !['S08', 'S09'].includes(scenario.id);
  assert.ok(paused.scenarios.filter(notGraph).every(scenario => !scenario.liveAvailable && /LIVE_DISABLED_INDUSTRIES/.test(scenario.live.reason)));
  const run = await app.handle('run', post('run', industryBody('S03')), env({ LIVE_DISABLED_INDUSTRIES: 'healthcare' }));
  assert.equal(run.status, 503);
  assert.equal((await run.json()).errorCode, 'studio_live_unavailable');
  assert.ok((await (await catalogFor(app, '?industry=retail', { LIVE_DISABLED_INDUSTRIES: 'healthcare' })).json()).scenarios.filter(notGraph).every(scenario => scenario.liveAvailable));
  assert.ok((await (await catalogFor(app, '', { LIVE_DISABLED_INDUSTRIES: 'zava' })).json()).scenarios.every(scenario => !scenario.liveAvailable));
  for (const query of ['', '?industry=retail']) {
    assert.ok((await (await catalogFor(app, query, { LIVE_DISABLED_INDUSTRIES: 'typo' })).json()).scenarios.every(scenario => !scenario.liveAvailable), query);
  }
  const s01 = await (await catalogFor(app, '?industry=healthcare', { LIVE_DISABLED_SCENARIOS: 'S01' })).json();
  assert.equal(s01.scenarios.find(scenario => scenario.id === 'S01').liveAvailable, false);
  assert.equal(calls.length, 0);
});

test('industry recorded Sample replays only its own curated keys, and an explicit zava industry is the unchanged default demo', async () => {
  const query = industryById('healthcare').presets.S03[0].query;
  const arm = kind => ({ status: 'success', kind, hits: [{ id: 'DOC-1', sourceId: 'DOC-1', rank: 1 }], citations: [{ id: 'DOC-1', sourceId: 'DOC-1' }], trace: { steps: [] } });
  const recorded = { recordedAt: '2026-11-25', entries: { [`healthcare|en|S03|${query}`]: { industry: 'healthcare', language: 'en', scenarioId: 'S03', query, topK: 10, recordedAt: '2026-11-26',
    result: { mode: 'live', industry: 'healthcare', scenarioId: 'S03', query, executionStatus: 'success', baseline: arm('lexical'), enhanced: arm('hybrid'), comparison: {} } } } };
  const { app, calls } = industryHarness({ recorded });
  const catalog = await (await catalogFor(app, '?industry=healthcare')).json();
  const sample = catalog.scenarios.find(scenario => scenario.id === 'S03').sample;
  assert.deepEqual(sample.curatedQueries, [query]);
  assert.deepEqual([sample.recorded.recordedAt, sample.label.includes('captured on 2026-11-26')], ['2026-11-26', true], 'an entry recorded later shows its own date');
  assert.equal((await (await catalogFor(app, '?industry=retail')).json()).scenarios.find(scenario => scenario.id === 'S03').sample.available, false);
  const replay = await (await app.handle('run', post('run', industryBody('S03', { mode: 'sample', query })), env())).json();
  assert.equal(replay.recorded.recordedAt, '2026-11-26');
  assert.match(replay.enhanced.trace.steps[0], /from 2026-11-26/);
  assert.equal(replay.runId, 'recorded-healthcare-en-S03');
  assert.equal(replay.note, undefined, 'historical preset commentary does not assess an unmatched response');
  const zavaKey = await app.handle('run', post('run', { scenarioId: 'S03', mode: 'sample', query, language: 'en', industry: 'zava' }), env());
  assert.notEqual((await zavaKey.json()).runId, 'recorded-healthcare-en-S03', 'industry recordings never answer the Zava demo');
  assert.equal(calls.length, 0);
  const zava = await (await app.handle('run', post('run', liveBody('S02', { industry: 'zava' })), env())).json();
  assert.equal(zava.executionStatus, 'success');
  assert.ok(calls.length && calls.every(call => new URL(call.url).pathname === '/indexes/zava-studio-products/docs/search'));
});

test('build pins industry bindings to attested ETags, checks the public catalog and renders data sources', () => {
  const ids = ['healthcare', 'retail'];
  const full = attestations(undefined, undefined, industryEntries(ids));
  const used = new Set();
  const bindings = industryBindingsFrom(privateIndustryBinding(ids), full, ids, used);
  assert.equal(bindings.industries.healthcare.indexETag, '"healthcare-1"');
  assert.equal(bindings.agentic.maxRuntimeInSeconds, 10);
  assert.deepEqual([...used], ['foundry-iq-healthcare', 'foundry-iq-retail']);
  assert.deepEqual(industryBindingsFrom({}, full, []).industries, {}, 'no industries unless the build enables them');
  assert.throws(() => industryBindingsFrom({ industries: {} }, full, ['healthcare']), /STUDIO_PRIVATE_INDUSTRIES/);
  assert.throws(() => industryBindingsFrom(privateIndustryBinding(['energy']), full, ['energy']), /No schema attestation/);
  assert.deepEqual(checkIndustryCatalog(industryCatalog, ids, full, bindings), []);
  const tampered = structuredClone(industryCatalog);
  const healthcare = tampered.industries.find(item => item.id === 'healthcare');
  healthcare.presets.S01[0].filter = "scope eq 'private'";
  healthcare.presets.S05[0].facets = ['titlePlain'];
  healthcare.presets.S10[0].sourceHash = 'nope';
  healthcare.presets.S03[0].filter = "secretField eq 'x' and search.ismatch('x')";
  healthcare.presets.S11 = [{ id: 'x', query: 'hat' }];
  const problems = checkIndustryCatalog(tampered, ids, full, bindings);
  assert.ok(['agency', 'docType,count:5', 'publishedDate,interval:year', 'agency,sort:-count,count:10'].every(isFacet));
  assert.ok(!['agency,interval:fortnight', 'agency,count:5;x', "agency,values:'a'", ''].some(isFacet));
  assert.deepEqual(filterFields("category eq 'A and b eq c' and retailers/any(r: r eq 'Temu') and search.in(genericName, 'x,y', ',') and hospitalized ge 1"),
    ['category', 'retailers', 'hospitalized', 'genericName']);
  for (const expected of [/S01.*filter/, /facet titlePlain/, /S10 source hash/, /inapplicable S11/, /S03-01: filter$/, /filter field secretField/]) assert.ok(problems.some(problem => expected.test(problem)), `${expected}: ${problems}`);
  const query = industryById('healthcare').presets.S07[0].query;
  const partial = { entries: { [`healthcare|en|S07|${query}`]: { result: { executionStatus: 'partial_success',
    baseline: { status: 'success' }, enhanced: { status: 'error' } } } } };
  assert.match(industryRecordingProblems(industryCatalog, ['healthcare'], partial)[0], /not a successful comparison/);
  // The default (first) example must show a different #1 whenever another example does.
  const ordered = structuredClone(industryCatalog);
  const s05 = ordered.industries.find(item => item.id === 'healthcare').presets.S05;
  const top1 = (before, after) => ({ executionStatus: 'success', baseline: { status: 'success', hits: [{ id: before }] }, enhanced: { status: 'success', hits: [{ id: after }] } });
  const s05Recordings = first => ({ entries: Object.fromEntries(s05.map((preset, i) => [`healthcare|en|S05|${preset.query}`, { result: i === 0 ? top1('A', first) : top1('A', 'B') }])) });
  assert.deepEqual(industryRecordingProblems(ordered, ['healthcare'], s05Recordings('B')), []);
  assert.match(industryRecordingProblems(ordered, ['healthcare'], s05Recordings('A'))[0], /healthcare S05: the first example has the same #1 in both arms/);
  const withPhoto = s05Recordings('B');
  Object.values(withPhoto.entries)[1].result.enhanced.hits[0].thumbnailUrl = '/datasets/healthcare/thumbs/x.webp';
  assert.match(industryRecordingProblems(ordered, ['healthcare'], withPhoto)[0], /recording references a product photo/);
  assert.deepEqual(industryRecordingProblems(industryCatalog, ['retail'], partial), [], 'only enabled industries are checked');
  const page = readFileSync(new URL('../page.html', import.meta.url), 'utf8');
  assert.match(pageWithIndustries(page, ids), /<meta name="studio-industries" content="healthcare,retail">/);
  assert.match(pageWithIndustries(page, []), /<meta name="studio-industries" content="">/);
  assert.throws(() => pageWithIndustries(page, ['"><script>']), /lowercase/);
  const about = readFileSync(new URL('../about.html', import.meta.url), 'utf8');
  const withSources = aboutWithDataSources(about, industryCatalog, ['healthcare']);
  assert.match(withSources, /Public and synthetic demo data/);
  assert.match(withSources, /href="https:\/\/api\.fda\.gov\/drug\/label\.json"/);
  assert.ok(!withSources.includes('source-note'), 'only Financial carries the CFPB note');
  assert.match(aboutWithDataSources(about, industryCatalog, ['financial']), /<p class="source-note">Consumer complaint narratives come from the CFPB FOIA narratives archive/);
  assert.match(withSources, /<span class="license">CC0 1\.0/);
  assert.match(withSources, /<footer><span>Public and synthetic demo data · <a href="#data-sources">Data sources<\/a>/);
  assert.ok(!withSources.includes('All content is synthetic (Zava Retail)'));
  const withFashion = aboutWithDataSources(about, industryCatalog, ['healthcare', 'fashion']);
  assert.match(withFashion, /Fashion Product Images \(Small\)<\/a><span class="license">MIT as labeled on Kaggle since Sep 2024 \(previously &quot;Unknown&quot;, then &quot;Data files © Original Authors&quot;; no new data version\); not independently verified; photos from myntra\.com, whose terms forbid republishing them/);
  assert.match(withFashion, /Fashion Product Images \(Small\) by Param Aggarwal on Kaggle \(doi:10\.34740\/KAGGLE\/DS\/175990\), collected from myntra\.com/);
  assert.match(withFashion, /Fashion product images searches a public dataset credited below/);
  assert.match(withFashion, /Fashion product images covers S05, S06, S11\./);
  assert.ok(!aboutWithDataSources(about, industryCatalog, ['fashion']).includes('U.S. government'), 'a dataset-only build makes no government claim');
  const zavaOnly = aboutWithDataSources(about, industryCatalog, []);
  assert.match(zavaOnly, /Synthetic demo data: the Zava store/);
  assert.ok(!zavaOnly.includes('open.fda.gov'));
  assert.throws(() => aboutWithDataSources('<main></main>', industryCatalog, []), /data-sources markers/);
  for (const item of industryCatalog.industries) {
    for (const source of item.sources) assert.match(source.url, /^https:\/\//, `${item.id} ${source.agency}`);
    assert.deepEqual(staleIn(item.blurb), [], item.id);
  }
});

test('industry graph search fails closed on its own without the optional graph service, and graph values are redacted', async () => {
  const GRAPH_KEY = 'GraphQueryKeyForTestsOnly0123456789abcdef';
  const GRAPH_ENDPOINT = 'https://fiq-industry-test-search.search.windows.net';
  const graphEnv = { AZURE_SEARCH_GRAPH_ENDPOINT: GRAPH_ENDPOINT, AZURE_SEARCH_GRAPH_QUERY_KEY: GRAPH_KEY };
  assert.equal(graphServiceStatus({}).ready, false);
  assert.equal(graphServiceStatus({ AZURE_SEARCH_GRAPH_ENDPOINT: GRAPH_ENDPOINT }).ready, false);
  assert.equal(graphServiceStatus({ ...graphEnv, AZURE_SEARCH_GRAPH_ENDPOINT: 'http://fiq-industry-test-search.search.windows.net' }).ready, false);
  assert.equal(graphServiceStatus({ ...graphEnv, AZURE_SEARCH_GRAPH_QUERY_KEY: 'bad key!' }).ready, false);
  assert.ok(!JSON.stringify(graphServiceStatus({ ...graphEnv, AZURE_SEARCH_GRAPH_QUERY_KEY: 'bad key!' })).includes('bad key!'));
  assert.equal(graphServiceStatus(graphEnv).ready, true);
  // A result that echoes the graph key or host must never reach the browser.
  const { app, calls } = industryHarness({ handler: async (url, init) => JSON.parse(init.body).queryType === 'agentic' ? industryHandler(url, init)
    : json({ value: [industryDoc('DOC-1', { title: `leak ${GRAPH_KEY} fiq-industry-test-search.search.windows.net` })] }) });
  for (const patch of [{}, graphEnv]) {
    const health = await (await app.handle('health', new Request(`${ORIGIN}/api/health`), env(patch))).json();
    assert.equal(health.industryGraph, 'not_configured', 'no build ships an industry graph binding yet');
    for (const scenarioId of ['S08', 'S09']) {
      for (const mode of ['live', 'sample']) {
        const response = await app.handle('run', post('run', industryBody(scenarioId, { mode })), env(patch));
        assert.equal(response.status, 503, `${scenarioId} ${mode}`);
        const body = await response.json();
        assert.equal(body.errorCode, 'studio_graph_not_configured');
        assert.match(body.error, /isn’t configured for this industry yet/);
      }
    }
    const zava = await (await catalogFor(app, '', patch)).json();
    assert.ok(['S08', 'S09'].every(id => zava.scenarios.find(scenario => scenario.id === id).live.status !== 'not_configured'), 'Zava graphs use the main service');
  }
  assert.equal(calls.length, 0, 'graph scenarios send nothing');
  const other = await (await app.handle('run', post('run', industryBody('S03')), env(graphEnv))).json();
  assert.equal(other.executionStatus, 'success', 'every other industry scenario keeps working');
  const text = JSON.stringify(other);
  assert.ok(!text.includes(GRAPH_KEY) && !text.includes('fiq-industry-test-search.search.windows.net'));
});

test('passages display as plain text (Markdown removed) while raw values stay unchanged', () => {
  assert.equal(displayText('## 5) The occurrence of drug toxicity ##### (a) Adverse Effect'), '5) The occurrence of drug toxicity (a) Adverse Effect');
  assert.equal(displayText('# Recall\n\n- **Recall number:** 19116\n- **Recall date:** 2019-05-09'), 'Recall\n\n• Recall number: 19116\n• Recall date: 2019-05-09');
  assert.equal(displayText('(d) *Application of control.* See [the label](https://dailymed.nlm.nih.gov/x).'), '(d) Application of control. See the label.');
  assert.equal(displayText('| Hired | Training |\n|---|---|\n| Before 1999 | Done |'), 'Hired · Training\n\nBefore 1999 · Done');
  assert.equal(displayText('BAYER\n![Code128](barcodes/25.1 "8910")\nKerendia®\n----\nNotes'), 'BAYER\n\nKerendia®\n\nNotes');
  for (const kept of ['C# and item #3', 'wire transfers? _____ _____ 2.', '2*3*4 = 24', 'snake_case_name', 'HC-ICD10CM-FY2027-I-C-19']) assert.equal(displayText(kept), kept);
  assert.equal(displayText(undefined), undefined);
  // English-only industry corpora: a kana-plus-Latin token is a PDF extraction artifact; Zava's Japanese text is untouched.
  assert.equal(displayText('UD N=3003 · N-ム99O Value: 1024 (19.1%)', { englishOnly: true }), 'UD N=3003 · [unreadable] Value: 1024 (19.1%)');
  assert.equal(displayText('ドリルパック 7週目 N-ム99O'), 'ドリルパック 7週目 N-ム99O');
  assert.equal(displayText('Brand 小米 power bank', { englishOnly: true }), 'Brand 小米 power bank', 'only kana mixed with Latin letters or digits');
  const client = readFileSync(new URL('../assets/client.mjs', import.meta.url), 'utf8');
  assert.match(client, /'hit-open'/);
  assert.match(client, /shownTitle\(hit\) \|\| hit\.id, 'hit-open'/);
  assert.match(client, /node\('p', shownPassage\(hit\) \|\| 'No passage returned\.'/);
  assert.match(client, /const viewOf = hit => passageView\(hit, \{ englishOnly: industry !== 'zava', siblings: \[\.\.\.\(lastResult\?\.baseline\?\.hits \|\| \[\]\), \.\.\.\(lastResult\?\.enhanced\?\.hits \|\| \[\]\)\] \}\)/);
  assert.match(client, /const allFields = \{ \.\.\.document_, content: hit\.snippet \}/, 'Raw hit JSON keeps the exact retrieved passage');
});

test('graph-service passages display without metadata headers or code-page mojibake; raw values are unchanged', () => {
  // UTF-8 decoded as TIS-620: "—" (E2 80 94) reads "โ\uFFFD\uFFFD", "§" (C2 A7) reads "ยง", "é" (C3 A9) reads "รฉ", "™" (E2 84 A2) reads "โ\uFFFDข".
  const dash = 'โ\uFFFD\uFFFD';
  assert.equal(repairMojibake(`and${dash}because their output is linked${dash}reduce`), 'and—because their output is linked—reduce');
  assert.equal(repairMojibake(`**Dehumidifiers** ${dash} Units: About 2 million`), '**Dehumidifiers** — Units: About 2 million');
  assert.equal(repairMojibake(`Reese${dash}s Law; the dressers${dash} drawers; pages 3${dash}5`), 'Reese’s Law; the dressers’ drawers; pages 3–5');
  assert.equal(repairMojibake(`SKU ${dash}LDQ-BR,${dash} or ${dash}LDQ-NA${dash} is printed`), 'SKU “LDQ-BR,” or “LDQ-NA” is printed');
  assert.equal(repairMojibake('17 U.S.C. ยง105 · Sautรฉ Pans · Snugakittyโ\uFFFDข Swing · \nโ\uFFFDข Deposit'), '17 U.S.C. §105 · Sauté Pans · Snugakitty™ Swing · \n• Deposit');
  assert.equal(repairMojibake('Clean text — “quoted” and 2019–2020'), 'Clean text — “quoted” and 2019–2020');
  // After a closing bracket, a word continues the sentence (em dash); a possessive "’s" after letters or a bracket stays.
  assert.equal(repairMojibake(`Electric Reliability Council of Texas (ERCOT)${dash}the grid operator; [1]${dash}see below`),
    'Electric Reliability Council of Texas (ERCOT)—the grid operator; [1]—see below');
  assert.equal(repairMojibake(`the Commission (FERC)${dash}s order; it isn${dash}t; Reese${dash}s Law`), 'the Commission (FERC)’s order; it isn’t; Reese’s Law');
  // Metadata headers: a leading block, a chunk that starts inside it, a truncated one, a JSON header; a Markdown rule is not one.
  const header = '---\ndocId: "NRG-1"\ntitle: "Winter storms disrupted gas"\nurl: "https://www.eia.gov/x"\nlicense: "Public domain (17 U.S.C. ยง105)"\nmetadata: {"states": ["Texas"]}\n---';
  assert.deepEqual(frontMatter(`${header}\n\nProduction fell 45%.`), { body: 'Production fell 45%.', metadataOnly: false,
    fields: { docId: 'NRG-1', title: 'Winter storms disrupted gas', url: 'https://www.eia.gov/x', license: 'Public domain (17 U.S.C. ยง105)', metadata: { states: ['Texas'] } } });
  assert.equal(frontMatter('Inc.)"\ndocType: "drug-label"\nretrievedAt: "2026-11-25"\nmetadata: {"brandName": "Cyltezo"}\n---\n\nIndications and usage.').body, 'Indications and usage.');
  assert.equal(frontMatter('---\ndocId: "HC-1"\npublisher: "FDA"\nretrievedAt: "2026-11-25"').metadataOnly, true);
  assert.equal(frontMatter('{"docId": "FIN-1", "title": "OCC handbook"}\nWire transfers must be screened.').body, 'Wire transfers must be screened.');
  for (const plain of ['---\n\n## Section 2\nText', 'Title: Recall notice\nProduct: Heater', '# DRILL-1001 — Compact drill\n\nSource ID: DRILL-1001']) assert.equal(frontMatter(plain), null, plain);
  const view = passageView({ title: 'Passage', snippet: header }, { englishOnly: true });
  assert.deepEqual([view.title, view.passage, view.header.license], ['Winter storms disrupted gas', METADATA_ONLY, 'Public domain (17 U.S.C. ยง105)']);
  assert.equal(passageView({ title: 'Zava', snippet: header }).passage, displayText(header), 'Zava text is shown as before');
  // A header-only chunk cut before its title borrows the document title from another chunk in the response; "Passage" is last.
  const untitledHeader = { id: 'HC-OXY#1', sourceId: 'HC-OXY', title: 'Passage', snippet: '"2016-01-25"\nlicense: "CC0"\nretrievedAt: "2026-11-25"\nmetadata: {"brandName": "OxyContin"}' };
  const headerSibling = { id: 'HC-OXY#2', sourceId: 'HC-OXY', title: 'Passage', snippet: '---\ndocId: "HC-OXY"\ntitle: "OxyContin prescribing information"\nlicense: "CC0"\n---' };
  const titledSibling = { id: 'HC-OXY#3', sourceId: 'HC-OXY', title: 'Purdue Pharma LP', snippet: 'Body text.' };
  const otherDocument = { id: 'HC-X#1', sourceId: 'HC-X', title: 'Another label', snippet: 'Body.' };
  assert.equal(passageView(untitledHeader, { englishOnly: true }).passage, METADATA_ONLY);
  assert.equal(passageView(untitledHeader, { englishOnly: true, siblings: [untitledHeader, otherDocument, titledSibling, headerSibling] }).title, 'OxyContin prescribing information');
  assert.equal(passageView(untitledHeader, { englishOnly: true, siblings: [untitledHeader, titledSibling] }).title, 'Purdue Pharma LP');
  assert.equal(passageView(untitledHeader, { englishOnly: true, siblings: [untitledHeader, otherDocument] }).title, 'Passage', 'only the same document lends a title');
  assert.equal(passageView({ ...titledSibling, title: 'Passage' }, { englishOnly: true, siblings: [headerSibling] }).title, 'Passage', 'body chunks keep their own title');
  // Regression over every recorded industry S08/S09 hit: no displayed title or passage starts with "---", shows header keys or mojibake.
  const recorded = JSON.parse(readFileSync(new URL('../config/studio-recorded.json', import.meta.url), 'utf8'));
  let checked = 0, headers = 0;
  for (const entry of Object.values(recorded.entries)) {
    if (!entry.industry || !['S08', 'S09'].includes(entry.scenarioId)) continue;
    const siblings = [...(entry.result.baseline?.hits || []), ...(entry.result.enhanced?.hits || [])];
    for (const side of ['baseline', 'enhanced']) for (const hit of entry.result[side]?.hits || []) {
      const shown = passageView(hit, { englishOnly: true, siblings });
      checked += 1;
      if (/^\s*---/.test(hit.snippet)) headers += 1;
      assert.ok(!(shown.passage === METADATA_ONLY && shown.title === 'Passage'), `${entry.industry} ${entry.scenarioId} ${hit.id}: header-only chunk without a title`);
      for (const text of [shown.title, shown.passage]) {
        assert.ok(!/^\s*---/.test(text) && !/[\u0E01-\u0E5B\uFFFD]/.test(text) && !/(^|\s)docId:\s*"|\bmetadata:\s*\{|\blicense:\s*"|\bretrievedAt:\s*"/.test(text),
          `${entry.industry} ${entry.scenarioId} ${hit.id}: ${text.slice(0, 120)}`);
      }
    }
  }
  assert.ok(checked >= 400 && headers >= 100, `${checked} hits, ${headers} with a leading header`);
  const client = readFileSync(new URL('../assets/client.mjs', import.meta.url), 'utf8');
  assert.match(client, /node\('span', shownValue\(String\(value \?\? '—'\)\), 'entity-name'\)/, 'graph entity names are repaired too');
  assert.match(client, /'Synthetic demo content \(MIT License, this repository\)'\s*: 'Not stated in this passage/, 'industry passages never claim the Zava license');
});

test('S10 labels read as Read and Layout, and industry facets use the contract labels', async () => {
  const { app } = industryHarness();
  const catalog = await (await catalogFor(app, '?industry=healthcare')).json();
  const s10 = catalog.scenarios.find(scenario => scenario.id === 'S10');
  assert.equal(s10.title, 'PDF layout extraction');
  assert.equal(s10.description.split('Content Understanding').length - 1, 1, 'named once in the description');
  assert.deepEqual(catalog.industry.facetLabels, industryById('healthcare').facetLabels);
  const pdf = industryById('healthcare').presets.S10[0];
  const result = await (await app.handle('run', post('run', industryBody('S10', { query: pdf.query })), env())).json();
  assert.deepEqual([result.baseline.label, result.enhanced.label], ['Read: page text', 'Layout: table rows']);
  assert.equal(result.enhanced.trace.configuration.extraction.provider, 'azureContentUnderstanding', 'Technical details keep the provider');
  const faceted = industryById('healthcare').presets.S05.find(preset => preset.facets?.length);
  const s05 = await (await app.handle('run', post('run', industryBody('S05', { query: faceted.query })), env())).json();
  const labels = industryById('healthcare').facetLabels;
  assert.equal(s05.enhanced.applied.find(item => item.label === 'Facets').value, faceted.facets.map(facet => labels[facet.split(',')[0]] || facet.split(',')[0]).join(', '));
  const zava = await (await app.handle('scenarios', new Request(`${ORIGIN}/api/scenarios`), env())).json();
  assert.ok(!JSON.stringify(zava).includes('Azure CU'));
});

test('a not-configured scenario keeps Search and the query box disabled, even after typing, and sends nothing', () => {
  assert.equal(notConfigured({ live: { status: 'not_configured' }, sample: { available: false } }), true);
  assert.equal(notConfigured({ live: { status: 'not_configured' }, sample: { available: true } }), false);
  assert.equal(notConfigured({ live: { status: 'actual_retrieval_verified' }, sample: { available: false } }), false);
  assert.equal(notConfigured(undefined), false);
  const client = readFileSync(new URL('../assets/client.mjs', import.meta.url), 'utf8');
  const body = name => client.slice(client.indexOf(`function ${name}(`), client.indexOf('\n}\n', client.indexOf(`function ${name}(`)));
  // Every keystroke calls invalidate(); it must not re-enable Search for a not-configured scenario or while a catalog loads.
  assert.match(body('invalidate'), /const blocked = notConfigured\(selectedScenario\(\)\);\s*element\('search'\)\.disabled = blocked \|\| !!catalogLoad;\s*element\('query'\)\.disabled = blocked;/);
  assert.doesNotMatch(body('invalidate'), /element\('search'\)\.disabled = false/);
  assert.match(body('run'), /if \(catalogLoad\) \{\s*setStatus\(catalogLoad\.message\);\s*return;\s*\}\s*if \(notConfigured\(scenario\)\) \{\s*setStatus\(scenario\.live\.reason\);\s*return;/);
  assert.doesNotMatch(body('run'), /element\('search'\)\.disabled = false/);
});

test('an industry switch is atomic: scenario or mode changes never cancel it, and requests use the rendered industry', () => {
  const client = readFileSync(new URL('../assets/client.mjs', import.meta.url), 'utf8');
  const body = name => client.slice(client.indexOf(`function ${name}(`), client.indexOf('\n}\n', client.indexOf(`function ${name}(`)));
  // invalidate() (called by scenario, mode and query changes) cancels comparisons only, never the catalog request.
  assert.doesNotMatch(body('invalidate'), /catalogLoad\??\.controller/);
  const load = body('loadScenarios');
  assert.match(load, /signal: load\.controller\.signal/);
  // The committed industry changes only together with the catalog it renders; a superseded load leaves the UI alone.
  assert.ok(load.indexOf('if (catalogLoad !== load) return;') < load.indexOf('industry = target;'));
  assert.match(load, /if \(!load\.modeTouched\) element\('mode'\)\.value/);
  assert.match(load, /element\('industry'\)\.value = industry;/, 'a failed switch returns the selector to the industry still shown');
  const listener = client.slice(client.indexOf("element('industry').addEventListener('change'"), client.indexOf("element('mode').addEventListener('change'"));
  assert.doesNotMatch(listener, /\bindustry = /);
  assert.match(client, /element\('mode'\)\.addEventListener\('change', \(\) => \{\s*\/\/[^\n]*\n\s*if \(catalogLoad\) catalogLoad\.modeTouched = true;/);
});

// Industry entity and topic graphs (S08/S09) on the dedicated graph service: curated questions only, Search reads only.
const { industryGraphConfig } = await import('../lib/industry-graph.mjs');
const { createHash: sha } = await import('node:crypto');
const gHash = value => sha('sha256').update(String(value)).digest('hex').slice(0, 16);
const G_ENDPOINT = 'https://fiq-industry-test.search.windows.net';
const G_KEY = 'GraphQueryKeyForTestsOnly0123456789abcdef';
const TEST_BLOB = 'https://teststorageacct.blob.core.windows.net/industry-documents/energy/source-item-test.md';
const gEnv = (patch = {}) => env({ AZURE_SEARCH_GRAPH_ENDPOINT: G_ENDPOINT, AZURE_SEARCH_GRAPH_QUERY_KEY: G_KEY, ...patch });
const gBinding = id => ({ dataset: `${id}-en`, content: `g-${id}-content`, contentETag: '"c1"', graph: `g-${id}-graph`, graphETag: '"g1"',
  topic: `g-${id}-topics`, topicETag: '"t1"', semanticConfiguration: `g-${id}-semantic`, vectorField: 'snippet_vector' });
const gSchemas = id => {
  const b = gBinding(id);
  const f = (name, extra = {}) => ({ name, type: 'Edm.String', retrievable: true, ...extra });
  return [
    { index: b.content, etag: b.contentETag, schema: { name: b.content, fields: [f('uid', { key: true, searchable: true }), f('snippet', { searchable: true }), f('blob_url', { filterable: true }),
      { name: 'snippet_vector', type: 'Collection(Edm.Single)', searchable: true, dimensions: 1536, vectorSearchProfile: 'p' }],
    semantic: { configurations: [{ name: b.semanticConfiguration }] }, vectorSearch: { profiles: [{ name: 'p', algorithm: 'a', vectorizer: 'v' }], vectorizers: [{ name: 'v', kind: 'azureOpenAI' }] } } },
    { index: b.graph, etag: b.graphETag, schema: { name: b.graph, fields: ['subject_id', 'predicate', 'object_id', 'chunk_id'].map(name => f(name)), graphProfile: { present: true } } },
    { index: b.topic, etag: b.topicETag, schema: { name: b.topic, fields: ['subject_id', 'predicate', 'object_id', 'object_string', 'object_double'].map(name => f(name, { filterable: name === 'predicate' })) } },
  ];
};
const gData = id => industryGraphConfig.industries[id];
// Topic rows that reproduce this generation's leaves under titled roots (the first root carries the focus theme's title).
const gTopicRows = id => {
  const data = gData(id);
  const focus = data.s09.find(preset => preset.focusTopic)?.focusTopic;
  const parents = [...new Set(data.topics.leaves.map(leaf => leaf.parent).filter(Boolean))];
  const extraRoots = Array.from({ length: 12 }, (_, i) => `topic:root-${i}`);
  const rows = [];
  [...parents, ...extraRoots].forEach((root, i) => {
    rows.push({ subject_id: 'topicgraph:topicgraph-topic', predicate: 'HasRootTopic', object_id: root, object_string: null, object_double: null });
    rows.push({ subject_id: root, predicate: 'prop:title', object_id: '', object_string: i === 0 ? focus : `Root theme ${i}`, object_double: null });
    rows.push({ subject_id: root, predicate: 'prop:proportion', object_id: '', object_string: null, object_double: 0.5 / (i + 1) });
  });
  for (const leaf of data.topics.leaves) {
    if (!leaf.parent) rows.push({ subject_id: 'topicgraph:topicgraph-topic', predicate: 'HasRootTopic', object_id: leaf.id, object_string: null, object_double: null });
    else rows.push({ subject_id: leaf.parent, predicate: 'HasSubTopic', object_id: leaf.id, object_string: null, object_double: null });
    if (leaf.title) rows.push({ subject_id: leaf.id, predicate: 'prop:title', object_id: '', object_string: leaf.title, object_double: null });
    rows.push({ subject_id: leaf.id, predicate: 'prop:proportion', object_id: '', object_string: null, object_double: leaf.proportion });
  }
  return rows;
};
function graphHarness(id = 'energy', { handler, recorded, fetchIdentity } = {}) {
  gData(id).sourceOfBlob[gHash(TEST_BLOB)] = 'NRG-TEST-1';
  gData(id).sourceUrls['NRG-TEST-1'] = 'https://www.eia.gov/todayinenergy/detail.php?id=1';
  const firstLeaf = gData(id).topics.leaves.find(leaf => leaf.title);
  gData(id).topics.leafOfPassage[gHash('uid-1')] = firstLeaf.id;
  const enabled = ['healthcare', id];
  const passage = (uid, extra = {}) => ({ uid, snippet: `# Test passage ${uid}\n\nEvidence text for ${uid}.`, blob_url: TEST_BLOB, ...extra });
  const graphHandler = async (url, init) => {
    const body = JSON.parse(init.body);
    if (url.includes('search.graph')) {
      const statement = gData(id).s08.flatMap(preset => preset.statements).find(item => item.gql === body.gql);
      if (statement?.expectRows === 0) return json({ value: [], '@search.graphDiagnostics': [] });
      return json({ value: [{ a: 'Entity A', b: 'Entity B', '@search.graphProvenance': { evidence: [{ chunkId: 'chunk-1' }] } }, { a: 'Entity C', b: 'Entity D' }],
        '@search.graphProvenanceDocuments': { 'chunk-1': passage('uid-1') },
        '@search.graphDiagnostics': [{ severity: 'warning', code: 'Graph.Provenance.CollectionLimit', message: 'Provenance collection limit reached.' }] });
    }
    if (url.includes(`/indexes/g-${id}-topics/`)) return json({ value: gTopicRows(id) });
    return json({ value: ['uid-1', 'uid-2', 'uid-3'].map((uid, i) => passage(uid, { '@search.score': 1 - i / 10, '@search.rerankerScore': 3 - i })) });
  };
  const bindings = industryBindingsFrom(privateIndustryBinding(enabled), attestations(undefined, undefined, industryEntries(enabled)), enabled);
  const graph = { service: 'fiq-industry-test', apiVersion: AGENTIC_SEARCH_API_VERSION, industries: { [id]: gBinding(id) },
    attestations: { service: 'fiq-industry-test', apiVersion: SEARCH_API_VERSION, entries: gSchemas(id) } };
  return harness({ extra: industryEntries(enabled), industries: { enabled, bindings, graph }, recorded, fetchIdentity,
    handler: async (url, init) => url.startsWith(G_ENDPOINT) ? (handler || graphHandler)(url, init) : industryHandler(url, init) });
}
const gBody = (id, scenarioId, query) => ({ industry: id, scenarioId, mode: 'live', query, topK: 10, language: 'en' });

test('industry S08 runs allowlisted graph statements on the graph service with cited paths, and never shows storage or keys', async () => {
  const { app, calls } = graphHarness('energy');
  const catalog = await (await catalogFor(app, '?industry=energy', { AZURE_SEARCH_GRAPH_ENDPOINT: G_ENDPOINT, AZURE_SEARCH_GRAPH_QUERY_KEY: G_KEY })).json();
  const s08 = catalog.scenarios.find(scenario => scenario.id === 'S08');
  assert.equal(s08.liveAvailable, true);
  assert.deepEqual(s08.demoPresets.map(preset => preset.query), gData('energy').s08.map(preset => preset.question));
  assert.equal((await (await app.handle('health', new Request(`${ORIGIN}/api/health`), gEnv())).json()).industryGraph, 'configured');
  const odessa = gData('energy').s08.find(preset => preset.statements.length === 4);
  const result = await (await app.handle('run', post('run', gBody('energy', 'S08', odessa.question)), gEnv())).json();
  assert.equal(result.executionStatus, 'success', JSON.stringify(result).slice(0, 400));
  assert.equal(calls.length, 5, 'one plain retrieval plus four graph statements fit the per-comparison budget');
  assert.ok(calls.every(call => call.url.startsWith(G_ENDPOINT) && call.init.headers['api-key'] === G_KEY && call.init.method === 'POST'));
  const before = JSON.parse(calls.find(call => !call.url.includes('search.graph')).init.body);
  assert.deepEqual(before, { search: odessa.question, top: 5, select: 'uid,snippet,blob_url', queryType: 'semantic', semanticConfiguration: 'g-energy-semantic',
    vectorQueries: [{ kind: 'text', text: odessa.question, fields: 'snippet_vector', k: 50 }] });
  const graphBodies = calls.filter(call => call.url.includes('search.graph')).map(call => JSON.parse(call.init.body));
  assert.deepEqual(graphBodies.map(body => body.gql), odessa.statements.map(statement => statement.gql));
  assert.ok(graphBodies.every(body => body.provenance.hydrateDocuments.select === 'uid,snippet,blob_url'));
  const statements = result.enhanced.graph.statements;
  assert.equal(statements.length, 4);
  assert.deepEqual(statements[0].rows[0].sources, ['NRG-TEST-1'], 'sources come from the hashed blob map');
  assert.equal(statements[0].rows[1].citationUnavailable, true, 'a row without evidence is never given a citation');
  assert.equal(result.enhanced.hits[0].sourceId, 'NRG-TEST-1');
  assert.match(result.enhanced.hits[0].id, /^NRG-TEST-1#[0-9a-f]{8}$/, 'each passage keeps its own ID');
  assert.equal(result.enhanced.hits[0].url, 'https://www.eia.gov/todayinenergy/detail.php?id=1');
  assert.deepEqual(result.enhanced.graph.sourceLinks, { 'NRG-TEST-1': 'https://www.eia.gov/todayinenergy/detail.php?id=1' },
    'every cited source links to its original public document, even when it is not among the returned passages');
  const text = JSON.stringify(result);
  for (const secret of [G_KEY, 'fiq-industry-test.search.windows.net', 'teststorageacct', TEST_BLOB]) assert.ok(!text.includes(secret), secret);
  assert.match(result.enhanced.apiLog[0].url, /^https:\/\/<your-search-service>\.search\.windows\.net\/indexes\('g-energy-graph'\)\/docs\/search\.graph/);
  assert.match(JSON.stringify(result.enhanced.apiLog), /\[document [0-9a-f]{10}\]/);
  assert.equal(result.note, undefined, 'a graph result without a matching review gets no preset claim');
  calls.length = 0;
  const free = await (await app.handle('run', post('run', gBody('energy', 'S08', 'Which grid events were caused by squirrels?')), gEnv())).json();
  assert.equal(free.enhanced.curatedOnly, true);
  assert.ok(calls.every(call => !call.url.includes('search.graph')), 'free text never sends GQL');
  const premise = gData('energy').s08.find(preset => preset.statements.some(statement => statement.expectRows === 0));
  const absence = await (await app.handle('run', post('run', gBody('energy', 'S08', premise.question)), gEnv())).json();
  assert.ok(absence.enhanced.graph.statements.some(statement => statement.outcome === 'absence'));
});

test('industry S09 reads top themes or the focus theme from the topic graph, and diversity questions compare coverage', async () => {
  const { app, calls } = graphHarness('energy');
  const [themes, focus, diversity] = ['hierarchy', 'focus', 'diversity'].map(kind => gData('energy').s09.find(preset =>
    kind === 'focus' ? preset.focusTopic : kind === 'hierarchy' ? preset.mode === 'hierarchy' && !preset.focusTopic : preset.mode === 'diversity'));
  const run = async preset => (await app.handle('run', post('run', gBody('energy', 'S09', preset.question)), gEnv())).json();
  let result = await run(themes);
  assert.equal(result.executionStatus, 'success', JSON.stringify(result).slice(0, 300));
  assert.equal(result.enhanced.themesOnly, true);
  assert.equal(result.enhanced.hits.length, 0);
  assert.equal(result.enhanced.topics.hierarchy.length, 8);
  assert.ok(result.enhanced.topics.moreRoots > 0);
  const allThemes = result.enhanced.topics.explorerHierarchy;
  assert.equal(allThemes.length, 8 + result.enhanced.topics.moreRoots);
  assert.ok(allThemes.some(root => root.children.length), 'compact roots omit children, but the explorer retains them');
  assert.equal(calls.filter(call => call.url.includes('/indexes/g-energy-topics/')).length, 1, 'no extra read for the explorer');
  const shares = result.enhanced.topics.hierarchy.map(root => root.proportion);
  assert.deepEqual(shares, [...shares].sort((a, b) => b - a), 'largest themes first');
  assert.equal(result.baseline.hits.length, 3);
  assert.equal(JSON.parse(calls.find(call => !call.url.includes('topics')).init.body).vectorQueries[0].topicGraph.kind, 'none');
  result = await run(focus);
  assert.deepEqual(result.enhanced.topics.hierarchy.map(root => root.title), [focus.focusTopic]);
  assert.ok(result.enhanced.topics.hierarchy[0].children.length > 0);
  assert.deepEqual(result.enhanced.topics.explorerHierarchy, allThemes, 'focused and overview queries read the same corpus');
  calls.length = 0;
  result = await run(diversity);
  assert.equal(result.enhanced.themesOnly, undefined);
  assert.equal(JSON.parse(calls.at(-1).init.body).vectorQueries[0].topicGraph.kind, calls.length === 2 ? JSON.parse(calls.at(-1).init.body).vectorQueries[0].topicGraph.kind : 'balanced');
  assert.ok(calls.some(call => JSON.parse(call.init.body).vectorQueries?.[0].topicGraph?.kind === 'balanced'));
  assert.ok(!calls.some(call => call.url.includes('topics')), 'diversity questions need no theme read');
  assert.equal(result.enhanced.topicCoverage.compact, true);
  assert.equal(result.enhanced.hits[0].topic.id, gData('energy').topics.leaves.find(leaf => leaf.title).id, 'per-passage topic from the hashed leaf map');
  assert.equal(result.enhanced.topicCoverage.covered.length, result.enhanced.topicCoverage.total);
});

test('the build pins industry graph bindings to attested ETags and requires catalog examples to match the graph contract', () => {
  const graph = { service: 'fiq-industry-test', apiVersion: '2026-11-01-preview', industries: { energy: gBinding('energy') } };
  const attested = { apiVersion: SEARCH_API_VERSION, entries: gSchemas('energy') };
  const built = industryGraphFrom(graph, attested, ['energy', 'retail'], industryGraphConfig);
  assert.deepEqual(Object.keys(built.industries), ['energy']);
  assert.equal(built.attestations.entries.length, 3);
  assert.equal(industryGraphFrom(undefined, attested, ['energy'], industryGraphConfig), undefined);
  assert.throws(() => industryGraphFrom(graph, { ...attested, entries: attested.entries.slice(1) }, ['energy'], industryGraphConfig), /graph schema attestation/);
  assert.deepEqual(industryGraphPresetProblems(industryCatalog, industryGraphConfig, ['energy']), []);
  const changed = structuredClone(industryCatalog);
  changed.industries.find(item => item.id === 'energy').presets.S08[0].query = 'A different question';
  assert.match(industryGraphPresetProblems(changed, industryGraphConfig, ['energy'])[0], /S08: catalog examples and graph-contract questions differ/);
  for (const data of Object.values(industryGraphConfig.industries)) {
    for (const preset of data.s08) for (const statement of preset.statements) assert.doesNotMatch(statement.gql, /NOT\s*\(|;/);
    assert.ok(!JSON.stringify(data).includes('blob.core.windows.net') && !JSON.stringify(data).includes('-index'), 'no storage or index names in public config');
  }
});

test('graph path rows give screen readers the path as text, not a prohibited aria-label on a plain div', () => {
  const client = readFileSync(new URL('../assets/client.mjs', import.meta.url), 'utf8');
  const start = client.indexOf('function renderPathRow(');
  const body = client.slice(start, client.indexOf('\nfunction ', start + 10));
  assert.doesNotMatch(body, /path\.setAttribute\('aria-label'/);
  assert.match(body, /path\.append\(node\('span', pathText\(statement, row\), 'sr-only'\)\)/);
  assert.match(body, /Citation unavailable/);
});

test('a curated example from another demo is rejected for the selected industry, before Azure and in both modes', async () => {
  const zavaQuery = 'cordless drill for brick walls';
  const recorded = { recordedAt: '2026-11-26', entries: { [`en|S03|${zavaQuery}`]: { language: 'en', scenarioId: 'S03', query: zavaQuery, topK: 10, result: {} } } };
  const { app, calls } = industryHarness({ recorded });
  const retail = industryById('retail').presets.S03[0].query;
  const healthcare = industryById('healthcare').presets.S03[0].query;
  for (const [body, owner] of [[industryBody('S03', { query: zavaQuery }), 'Retail · Zava demo store'], [industryBody('S03', { query: retail }), industryById('retail').label],
    [industryBody('S03', { query: retail, mode: 'sample' }), industryById('retail').label], [liveBody('S03', { query: healthcare }), industryById('healthcare').label]]) {
    for (const route of ['prepare', 'run']) {
      const response = await app.handle(route, post(route, body), env());
      const result = await response.json();
      assert.equal(response.status, 400, `${route} ${body.query}`);
      assert.equal(result.errorCode, 'studio_example_other_industry');
      assert.ok(result.error.includes(owner), result.error);
    }
  }
  assert.equal(calls.length, 0);
  const own = await app.handle('run', post('run', industryBody('S03', { query: healthcare })), env());
  assert.equal(own.status, 200, 'an industry’s own example still runs');
  const free = await app.handle('run', post('run', industryBody('S03', { query: 'cordless drill for brick walls and tiles' })), env());
  assert.equal(free.status, 200, 'free text that only resembles another demo’s example still runs');
});

test('recorded graph replays add path source links, and Cited by links open the original source when no passage is shown', async () => {
  const preset = gData('energy').s08[0];
  const statements = [{ label: 'Path', gql: preset.statements[0].gql, outcome: 'rows', columns: ['a'],
    rows: [{ values: { a: 'Entity A' }, sources: ['NRG-TEST-1', 'NRG-NO-URL'] }], diagnostics: [] }];
  const recorded = { recordedAt: '2026-11-26', entries: { [`energy|en|S08|${preset.question}`]: { industry: 'energy', language: 'en', scenarioId: 'S08', query: preset.question, topK: 10,
    result: { mode: 'live', industry: 'energy', scenarioId: 'S08', query: preset.question, executionStatus: 'success', comparison: {},
      baseline: { status: 'success', kind: 'rerank', hits: [], citations: [], trace: { steps: [] } },
      enhanced: { status: 'success', kind: 'graph', hits: [], citations: [], trace: { steps: [] }, graph: { kind: 'native', dataset: 'energy-en', statements } } } } } };
  const { app, calls } = graphHarness('energy', { recorded });
  const replay = await (await app.handle('run', post('run', { ...gBody('energy', 'S08', preset.question), mode: 'sample' }), gEnv())).json();
  assert.equal(replay.recorded.recordedAt, '2026-11-26');
  assert.deepEqual(replay.enhanced.graph.sourceLinks, { 'NRG-TEST-1': 'https://www.eia.gov/todayinenergy/detail.php?id=1' }, 'a source without a public URL stays unlinked');
  assert.equal(calls.length, 0);
  const client = readFileSync(new URL('../assets/client.mjs', import.meta.url), 'utf8');
  const section = name => { const start = client.indexOf(`function ${name}(`); return client.slice(start, client.indexOf('\nfunction ', start + 10)); };
  const body = section('citationLinks');
  assert.match(body, /safeUrl\(arm\.graph\?\.sourceLinks\?\.\[id\]\)/);
  assert.match(body, /link\.target = '_blank'/);
  assert.match(body, /citation unavailable/, 'only a source without any URL says citation unavailable');
  // Path rows and the entity graph inspector share the same citation links.
  assert.match(section('renderPathRow'), /citationLinks\(row\.sources\.slice\(0, 8\), side, arm\)/);
  assert.match(section('renderNativeGraph'), /citations: ids => citationLinks\(ids, side, arm\)/);
});

test('shared helpers: unsafe URLs and credentials never leave the server, and streamed bodies are bounded UTF-8', async () => {
  for (const unsafe of ['javascript:alert(1)', 'data:text/html,evil', '//evil.test', 'https://user:password@evil.test']) assert.equal(safeUrl(unsafe), null, unsafe);
  assert.equal(safeUrl('https://public.example.test/doc?sig=secret&se=expiry&topic=safe'), 'https://public.example.test/doc?topic=safe');
  assert.equal(safeUrl('/samples/zava-support.md'), '/samples/zava-support.md');
  const cleaned = sanitize({ apiKey: KEY, nested: [{ text: `see https://x.test/a?sig=abc and ${KEY}`, authorization: 'not-a-real-credential' }] }, [KEY]);
  assert.equal(cleaned.apiKey, '[redacted]');
  assert.equal(cleaned.nested[0].authorization, '[redacted]');
  assert.ok(!JSON.stringify(cleaned).includes(KEY) && !JSON.stringify(cleaned).includes('sig=abc'));
  const stream = text => new Response(text).body;
  assert.equal(await readBounded(stream('héllo'), 64), 'héllo');
  await assert.rejects(readBounded(stream('x'.repeat(65)), 64), { code: 'body_too_large' });
  await assert.rejects(readBounded(new Response(new Uint8Array([0xff, 0xfe])).body, 64), { code: 'invalid_encoding' });
});

test('the hero shows only the search type: no scenario description or industry blurb', () => {
  const page = readFileSync(new URL('../page.html', import.meta.url), 'utf8');
  const hero = page.slice(page.indexOf('<div class="heading">'), page.indexOf('<div class="selectors">'));
  assert.match(hero, /<h1 id="demo-title">/);
  assert.doesNotMatch(hero, /<p\b/, 'nothing but the search-type heading');
  assert.doesNotMatch(page, /demo-description|industry-blurb/);
  const client = readFileSync(new URL('../assets/client.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(client, /demo-description|industry-blurb/);
  assert.match(client, /element\('demo-title'\)\.textContent = scenario\.title;/);
});

// AFTER-arm graph visuals (assets/graph-viz.mjs): drawn only from returned rows and topics, deterministic, and non-overlapping.
const recordedArms = () => Object.values(JSON.parse(readFileSync(new URL('../config/studio-recorded.json', import.meta.url), 'utf8')).entries)
  .map(entry => entry.result?.enhanced).filter(Boolean);

test('the entity graph draws exactly the returned rows: no invented entities or relationships', () => {
  const statement = { hops: [{ from: 'p', relation: 'madeBy', to: 'b' }, { from: 'b', relation: 'basedIn', to: 'c' }], columns: ['p', 'b', 'c'],
    rows: [{ values: { p: 'Drill', b: 'Acme', c: 'Oslo' } }, { values: { p: 'Saw', b: 'Acme', c: 'Oslo' } }, { values: { p: 'Sander', b: 'Bolt', c: '' } }] };
  const model = entityGraphModel(statement);
  assert.deepEqual(model.nodes.map(node => `${node.role}:${node.value}`), ['p:Drill', 'b:Acme', 'c:Oslo', 'p:Saw', 'p:Sander', 'b:Bolt']);
  assert.deepEqual(model.edges.map(edge => `${edge.source.value} ${edge.relation} ${edge.target.value} [${edge.rows}]`),
    ['Drill madeBy Acme [0]', 'Acme basedIn Oslo [0,1]', 'Saw madeBy Acme [1]', 'Sander madeBy Bolt [2]'], 'an empty value draws no edge');
  assert.deepEqual(model.nodes.map(node => node.depth), [0, 1, 2, 0, 0, 1]);
  assert.equal(entityGraphModel({ ...statement, rows: [] }), null);
  assert.equal(entityGraphModel({ ...statement, hops: [] }), null);
  let checked = 0;
  for (const statement of recordedArms().flatMap(arm => arm.graph?.statements || [])) {
    const model = entityGraphModel(statement);
    if (!model) { assert.ok(!statement.rows?.length || !statement.hops?.length, statement.label); continue; }
    checked += 1;
    for (const node of model.nodes) assert.ok(node.rows.every(index => String(statement.rows[index].values[node.role]) === node.value), `${statement.label}: ${node.value}`);
    for (const edge of model.edges) {
      assert.ok(statement.hops.some(hop => hop.from === edge.source.role && hop.to === edge.target.role && String(hop.relation || 'related to') === edge.relation));
      assert.ok(edge.rows.every(index => String(statement.rows[index].values[edge.source.role]) === edge.source.value
        && String(statement.rows[index].values[edge.target.role]) === edge.target.value));
    }
    for (const width of [300, 640, 1200]) {
      const layout = layoutEntityGraph(model, width);
      assert.deepEqual(layoutEntityGraph(model, width), layout, 'deterministic');
      for (const node of model.nodes) assert.ok(node.x >= 0 && node.x <= layout.width && node.y > 0 && node.y < layout.height && node.r > 0, `${statement.label} @${width}`);
    }
  }
  assert.ok(checked >= 10, `checked ${checked} recorded statements`);
});

test('the topic map sizes bubbles by share, keeps sub-themes inside their theme and never overlaps', () => {
  const radii = [30, 22, 22, 15, 9, 9, 4];
  const circles = packCircles(radii, { gap: 2, squash: 0.6 });
  circles.forEach((a, i) => circles.slice(i + 1).forEach(b => assert.ok(Math.hypot(a.x - b.x, a.y - b.y) >= a.r + b.r + 2 - 1e-6)));
  let checked = 0;
  for (const arm of recordedArms().filter(arm => arm.topics)) {
    const model = topicMapModel(arm.topics, arm.topicCoverage);
    if (!model) continue;
    checked += 1;
    const covered = new Set(arm.topicCoverage?.covered || []);
    for (const item of model.roots.flatMap(root => [root, ...root.children])) assert.equal(item.covered, covered.has(item.id));
    for (const width of [320, 700]) {
      const { height } = layoutTopicMap(model, width);
      const roots = model.roots;
      roots.forEach((a, i) => {
        assert.ok(a.x - a.r >= 0 && a.x + a.r <= width && a.y - a.r >= 0 && a.y + a.r <= height, `${a.title} @${width}`);
        roots.slice(i + 1).forEach(b => assert.ok(Math.hypot(a.x - b.x, a.y - b.y) >= a.r + b.r - 0.5, `${a.title} / ${b.title}`));
        // Bubble area is proportional to share.
        assert.ok(Math.abs((a.r ** 2 / roots[0].r ** 2) - a.proportion / roots[0].proportion) < 0.05, a.title);
        a.children.forEach((child, j) => {
          assert.ok(Math.hypot(child.x - a.x, child.y - a.y) + child.r <= a.r + 0.5, `${child.title} inside ${a.title}`);
          a.children.slice(j + 1).forEach(other => assert.ok(Math.hypot(child.x - other.x, child.y - other.y) >= child.r + other.r - 0.5));
        });
      });
    }
  }
  assert.ok(checked >= 5, `checked ${checked} recorded topic hierarchies`);
  assert.equal(topicMapModel({ hierarchy: [{ id: 'x', title: 'No share' }] }), null, 'a theme without a share is not drawn');
});

test('expanded entity layout leaves room for dense columns and long labels, and keeps unmatched endpoints', () => {
  const label = 'A long Japanese entity label: '.repeat(5) + '保証契約文書';
  const statement = { hops: [{ from: 'a', to: 'b', relation: 'made by' }], columns: ['a', 'b'],
    rows: [...Array.from({ length: 14 }, (_, i) => ({ values: { a: `Source ${i}`, b: `${label} ${i}` } })),
      { values: { a: 'Unlinked endpoint', b: null } }] };
  const model = entityGraphModel(statement, { expanded: true });
  const layout = layoutEntityGraph(model, 900, { expanded: true });
  assert.equal(model.nodes.length, 29);
  assert.equal(layout.edges.length, 14);
  assert.equal(model.nodes.find(item => item.value === 'Unlinked endpoint').edges.length, 0);
  assert.ok(layout.width > 900);
  for (const column of layout.columns) {
    assert.ok(!column.compact);
    for (const node of column.nodes) assert.ok(node.r > 0 && node.y < layout.height && node.x + node.r + node.value.length * 6 < layout.width);
  }
});

test('expanded topic layout keeps every level and fits dense siblings without changing their relative area', () => {
  const grandchild = { id: 'deep', title: 'Nested theme', proportion: 0.02 };
  const first = { id: 'parent', title: 'Root', proportion: .35, children: [{ id: 'child', title: 'Child', proportion: .12, children: [grandchild] }] };
  const other = Array.from({ length: 53 }, (_, i) => ({ id: `t${i}`, title: `Theme ${i}`, proportion: .15 / (i + 1) }));
  const missing = { title: 'Share not returned', proportion: null };
  const model = topicMapModel({ hierarchy: [first], moreRoots: 54, explorerHierarchy: [first, ...other, missing] }, { covered: [grandchild.id] }, { expanded: true });
  const { items, height } = layoutTopicMap(model, 1040, { expanded: true });
  assert.equal(items.length, 56);
  assert.equal(model.moreRoots, 0);
  assert.deepEqual(model.undrawn, [missing]);
  assert.equal(items[2].depth, 2);
  assert.equal(items[2].covered, true);
  for (const item of items) {
    assert.ok(item.x - item.r >= 0 && item.x + item.r <= 1040 && item.y - item.r >= 0 && item.y + item.r < height);
    if (item.parent) assert.ok(Math.hypot(item.x - item.parent.x, item.y - item.parent.y) + item.r <= item.parent.r);
  }
  model.roots.forEach((root, i) => {
    assert.ok(Math.abs((root.r / items[0].r) ** 2 - root.proportion / first.proportion) < 1e-8);
    for (const otherRoot of model.roots.slice(i + 1)) assert.ok(Math.hypot(root.x - otherRoot.x, root.y - otherRoot.y) >= root.r + otherRoot.r);
  });
});

test('the explorer fits a portrait viewport and pans and zooms around the grabbed point within bounds', () => {
  const fit = fitGraphView({ x: 0, y: 0, width: 800, height: 600 }, { width: 400, height: 600 });
  assert.deepEqual(fit, { x: 0, y: -300, width: 800, height: 1200 });
  const from = { x: .25, y: .5 }, to = { x: .4, y: .6 };
  const zoom = moveGraphView(fit, fit, from, to, 2);
  assert.deepEqual(zoom, { x: 40, y: -60, width: 400, height: 600 });
  assert.deepEqual(moveGraphView(zoom, fit, from, { x: 2, y: -2 }), { x: 0, y: 300, width: 400, height: 600 });
  assert.deepEqual(moveGraphView(zoom, fit, from, from, .01), fit);
  assert.equal(moveGraphView(zoom, fit, from, from, 1000).width, fit.width / 48);
});

// Vercel Git deployments of main: committed root config and wrappers, and the private build bundle.
test('Git builds use the same headers, routes and Functions as manual deployments, from committed root files', () => {
  const read = file => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
  assert.deepEqual(JSON.parse(read('vercel.json')), rootVercelConfig(), 'regenerate vercel.json from scripts/build-vercel.mjs');
  const manual = vercelConfig({ outputDirectory: 'public', serverFiles: 'server/**' });
  const { installCommand, buildCommand, outputDirectory, functions, ...shared } = rootVercelConfig();
  const { outputDirectory: manualOutput, functions: manualFunctions, ...manualShared } = manual;
  assert.deepEqual(shared, manualShared, 'headers, rewrites and redirects are identical');
  assert.equal(manualOutput, 'public');
  assert.deepEqual(manualFunctions, { 'api/**/*.mjs': { maxDuration: 60, includeFiles: 'server/**' } });
  assert.equal(buildCommand, 'npm run build:vercel');
  assert.equal(installCommand, 'npm ci');
  assert.equal(outputDirectory, 'dist/vercel/public');
  assert.deepEqual(functions, { 'api/**/*.mjs': { maxDuration: 60, includeFiles: 'dist/vercel/server/**' } });
  assert.ok(manual.headers[0].headers.some(header => header.key === 'Content-Security-Policy' && header.value.includes("script-src 'self'")));
  for (const route of API_ROUTES) {
    assert.equal(read(route.file), rootApiEntry(route), route.file);
    assert.ok(rootApiEntry(route).endsWith(apiEntry(route.route, route.verb, `${'../'.repeat(route.file.split('/').length - 1)}dist/vercel/server/app.mjs`)));
  }
  const { scripts } = JSON.parse(read('package.json'));
  assert.equal(scripts['build:vercel'], 'node scripts/vercel-build.mjs');
  // @vercel/node reruns a script named vercel-build or now-build once per Function; the build command must not use those names.
  assert.equal(scripts['vercel-build'] ?? scripts['now-build'], undefined);
});

test('only the Vercel production domain redirects, permanently, to the same path on Azure App Service, root included', () => {
  const { redirects } = rootVercelConfig();
  // Vercel's compiled form of each source (@vercel/routing-utils sourceToRegex, the library Vercel's builder uses). A new
  // source needs its compiled pattern here. "/:path*" is kept to show why it was replaced: it never matches "/".
  const COMPILED = {
    '/agents': /^\/agents$/, '/knowledge': /^\/knowledge$/, '/playground': /^\/playground$/,
    '/:path(.*)': /^(?:\/(.*))$/, '/:path*': /^(?:\/((?:[^/]+?)(?:\/(?:[^/]+?))*))?$/,
  };
  assert.equal(COMPILED['/:path*'].test('/'), false, 'Vercel compiles /:path* without the root, which kept serving the Vercel app');
  // First match wins; a relative Location is followed on the same host. The query string passes through on each hop.
  const resolve = (host, path, hops = []) => {
    for (const rule of redirects) {
      if (rule.has && !rule.has.every(condition => condition.type === 'host' && condition.value === host)) continue;
      assert.ok(COMPILED[rule.source], `add Vercel's compiled pattern for ${rule.source}`);
      const match = COMPILED[rule.source].exec(path);
      if (!match) continue;
      const location = rule.destination.replace('/:path', `/${match[1] ?? ''}`);
      hops.push({ status: rule.permanent ? 308 : 307, location });
      return location.startsWith('/') && hops.length < 5 ? resolve(host, location, hops) : hops;
    }
    return hops;
  };
  assert.equal(AZURE_APP_ORIGIN, 'https://foundry-iq-demo-studio.azurewebsites.net');
  for (const [path, location] of [['/', `${AZURE_APP_ORIGIN}/`], ['/about', `${AZURE_APP_ORIGIN}/about`], ['/index.html', `${AZURE_APP_ORIGIN}/index.html`],
    ['/api/demo/run', `${AZURE_APP_ORIGIN}/api/demo/run`], ['/samples/zava-manual.pdf', `${AZURE_APP_ORIGIN}/samples/zava-manual.pdf`]]) {
    assert.deepEqual(resolve(VERCEL_PRODUCTION_HOST, path), [{ status: 308, location }], path);
  }
  assert.deepEqual(resolve(VERCEL_PRODUCTION_HOST, '/agents'), [{ status: 308, location: '/' }, { status: 308, location: `${AZURE_APP_ORIGIN}/` }],
    'retired paths land on the demo root, which then moves to Azure');
  for (const host of ['foundry-iq-demo-studio-git-branch-farzad528.vercel.app', 'foundry-iq-demo-studio-abc123.vercel.app', 'localhost:3000']) {
    assert.deepEqual(resolve(host, '/'), [], `${host} keeps serving the build`);
    assert.deepEqual(resolve(host, '/agents'), [{ status: 308, location: '/' }]);
  }
  assert.equal(redirects.at(-1).source, '/:path(.*)', 'the catch-all redirect comes last');
});

test('the private build bundle round-trips, stays under the Vercel limit and is validated before use', () => {
  const files = { bindings: '{ "a": 1 }', attestations: '{"entries":[]}', graph: '{"g":true}', industryBindings: '{"retail":{}}' };
  const value = packPrivateBundle(files, 'retail,energy');
  assert.ok(value.length < MAX_BUNDLE_CHARS);
  assert.deepEqual(unpackPrivateBundle(value), { industries: 'retail,energy', files: { ...files, bindings: '{"a":1}' } });
  const pack = (body, encode = text => text) => gzipSync(Buffer.from(encode(JSON.stringify(body)))).toString('base64');
  for (const [bad, message] of [
    ['not base64!', /base64/],
    ['A'.repeat(MAX_BUNDLE_CHARS + 4), /under/],
    [Buffer.from('plain text').toString('base64'), /valid packed bundle/],
    [pack({ version: 2, files }), /unsupported format/],
    [pack({ version: 1, files: { bindings: '{}', attestations: '{}' } }), /missing graph/],
    [pack({ version: 1, files: { ...files, extra: '{}' } }), /unexpected file/],
    [pack({ version: 1, industries: 'retail', files: { bindings: '{}', attestations: '{}', graph: '{}' } }), /without industryBindings/],
    [pack({ version: 1, files: { ...files, industryGraph: '{}' } }), /together/],
    [pack({ version: 1, industries: 'Retail;rm', files }), /invalid industry/],
    [pack({ version: 1, files: { ...files, graph: '{oops' } }), /graph is not valid JSON/],
  ]) assert.throws(() => unpackPrivateBundle(bad), message);
  assert.throws(() => packPrivateBundle({ ...files, attestations: JSON.stringify({ blob: randomBytes(60000).toString('base64') }) }), /under/);
});

test('a Vercel build unpacks the bundle into private file paths, and production never falls back to the Sample-only app', () => {
  const directory = mkdtempSync(join(tmpdir(), 'bundle-test-'));
  try {
    const inherited = { PATH: 'x', STUDIO_PRIVATE_GRAPH: '/stale/graph.json', STUDIO_NOTES_OPTIONAL: '1', STUDIO_INDUSTRIES: 'energy' };
    const preview = buildEnvironment({ ...inherited, VERCEL_ENV: 'preview' }, directory);
    assert.equal(preview.private, false);
    assert.deepEqual(preview.env, { PATH: 'x', VERCEL_ENV: 'preview' }, 'no bundle: public build, inherited build switches removed');
    assert.throws(() => buildEnvironment({ VERCEL_ENV: 'production' }, directory), /refusing to deploy the Sample-only app/);
    // A repeated build command within one deployment is recognised by a hash of its inputs (never the bundle itself).
    assert.equal(buildStamp({ VERCEL_ENV: 'production' }), null);
    const stamp = buildStamp({ VERCEL_DEPLOYMENT_ID: 'dpl_1', VERCEL_ENV: 'production', STUDIO_PRIVATE_BUNDLE: 'QUJD' });
    assert.match(stamp, /^[0-9a-f]{64}$/);
    for (const other of [{ VERCEL_DEPLOYMENT_ID: 'dpl_2', VERCEL_ENV: 'production', STUDIO_PRIVATE_BUNDLE: 'QUJD' },
      { VERCEL_DEPLOYMENT_ID: 'dpl_1', VERCEL_ENV: 'preview', STUDIO_PRIVATE_BUNDLE: 'QUJD' }, { VERCEL_DEPLOYMENT_ID: 'dpl_1', VERCEL_ENV: 'production' }]) {
      assert.notEqual(buildStamp(other), stamp);
    }
    const files = { bindings: '{"b":1}', attestations: '{"a":1}', graph: '{"g":1}', industryBindings: '{"i":1}', industryGraph: '{"x":1}', industryGraphAttestations: '{"y":1}' };
    const built = buildEnvironment({ ...inherited, VERCEL_ENV: 'production', STUDIO_PRIVATE_BUNDLE: packPrivateBundle(files, 'retail') }, directory);
    assert.equal(built.private, true);
    assert.equal(built.env.STUDIO_PRIVATE_BUNDLE, undefined, 'the packed value is not passed to the build');
    assert.equal(built.env.STUDIO_NOTES_OPTIONAL, undefined);
    assert.equal(built.env.STUDIO_INDUSTRIES, 'retail');
    for (const [name, variable] of [['bindings', 'STUDIO_PRIVATE_BINDINGS'], ['attestations', 'STUDIO_PRIVATE_ATTESTATIONS'], ['graph', 'STUDIO_PRIVATE_GRAPH'],
      ['industryBindings', 'STUDIO_PRIVATE_INDUSTRIES'], ['industryGraph', 'STUDIO_PRIVATE_INDUSTRY_GRAPH'], ['industryGraphAttestations', 'STUDIO_PRIVATE_INDUSTRY_GRAPH_ATTESTATIONS']]) {
      assert.equal(built.env[variable], join(directory, `${name}.json`));
      assert.equal(readFileSync(built.env[variable], 'utf8'), files[name]);
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
// Azure App Service: keyless Search through the platform's managed identity, and the optional per-client rate limit.
const IDENTITY_ENV = { IDENTITY_ENDPOINT: 'http://169.254.129.4:8081/msi/token', IDENTITY_HEADER: 'identity-header-for-tests-0001' };
const MI_TOKEN = 'eyJ0eXAiOiJKV1QifQ.test-only-managed-identity-token.c2lnbmF0dXJl';
const miEnv = (patch = {}) => env({ AZURE_SEARCH_QUERY_KEY: undefined, ...IDENTITY_ENV, ...patch });
function identityHarness(identity) {
  let now = 1_800_000_000_000;
  const calls = [], identityCalls = [], logs = [];
  const app = createVercelApp({ liveConfig, attestations: attestations(), log: event => logs.push(event), clock: () => now,
    fetchUpstream: async (url, init) => { calls.push({ url, init }); return searchResponse(); },
    fetchIdentity: async (url, init) => { identityCalls.push({ url, init }); return identity ? identity()
      : Response.json({ access_token: MI_TOKEN, expires_on: String(Math.floor(now / 1000) + 3600), token_type: 'Bearer' }); } });
  return { app, calls, identityCalls, logs, advance: ms => { now += ms; } };
}

test('without a query key, Live uses the App Service managed identity: Search-only bearer tokens, cached and never shown', async () => {
  const status = liveStatus(miEnv(), 'foundry-iq-demos');
  assert.equal(status.ready, true);
  assert.equal(status.key, undefined);
  assert.equal(liveStatus(env({ ...IDENTITY_ENV, AZURE_SEARCH_QUERY_KEY: 'bad key!' })).ready, false, 'an invalid key never falls back to the identity');
  assert.match(liveStatus(miEnv({ IDENTITY_HEADER: undefined })).reason, /missing AZURE_SEARCH_QUERY_KEY \(or a managed identity\)/);
  assert.equal(graphServiceStatus({ AZURE_SEARCH_GRAPH_ENDPOINT: 'https://fiq-industry-test.search.windows.net', ...IDENTITY_ENV }).ready, true);
  assert.equal(graphServiceStatus({ AZURE_SEARCH_GRAPH_ENDPOINT: 'https://fiq-industry-test.search.windows.net', ...IDENTITY_ENV, AZURE_SEARCH_GRAPH_QUERY_KEY: 'bad key!' }).ready, false);
  const { app, calls, identityCalls, logs, advance } = identityHarness();
  const health = await (await app.handle('health', new Request(`${ORIGIN}/api/health`), miEnv())).json();
  assert.equal(health.live, 'configured');
  assert.equal(health.searchAuth, 'managed_identity');
  assert.equal((await (await app.handle('health', new Request(`${ORIGIN}/api/health`), env())).json()).searchAuth, 'query_key');
  assert.equal(identityCalls.length, 0, 'health reports configuration without requesting a token');
  const texts = [];
  for (let i = 0; i < 2; i += 1) {
    const response = await app.handle('run', post('run', liveBody()), miEnv());
    const result = await response.json();
    assert.equal(result.executionStatus, 'success', JSON.stringify(result).slice(0, 300));
    texts.push(JSON.stringify(result));
  }
  assert.equal(calls.length, 4);
  for (const { url, init } of calls) {
    assert.ok(url.startsWith(`${ENDPOINT}/indexes/zava-studio-products/docs/search?`));
    assert.equal(init.headers.Authorization, `Bearer ${MI_TOKEN}`);
    assert.equal(init.headers['api-key'], undefined);
  }
  assert.equal(identityCalls.length, 1, 'one token serves both arms and later comparisons');
  const tokenUrl = new URL(identityCalls[0].url);
  assert.equal(tokenUrl.searchParams.get('resource'), 'https://search.azure.com');
  assert.equal(identityCalls[0].init.headers['X-IDENTITY-HEADER'], IDENTITY_ENV.IDENTITY_HEADER);
  advance(56 * 60 * 1000);
  await app.handle('run', post('run', liveBody()), miEnv());
  assert.equal(identityCalls.length, 2, 'refreshed shortly before expiry');
  for (const text of [...texts, JSON.stringify(logs)]) {
    for (const secret of [MI_TOKEN, IDENTITY_ENV.IDENTITY_HEADER, '169.254.129.4']) assert.ok(!text.includes(secret), secret);
  }
});

test('a managed identity failure fails the Live arms with a value-free error, without a Search call or a retry', async () => {
  const { app, calls, identityCalls } = identityHarness(() => new Response('{"error":"identity-header-for-tests-0001"}', { status: 500 }));
  const response = await app.handle('run', post('run', liveBody()), miEnv());
  const result = await response.json();
  assert.equal(result.executionStatus, 'error');
  assert.equal(result.baseline.error.code, 'studio_search_auth_unavailable');
  assert.equal(result.enhanced.error.code, 'studio_search_auth_unavailable');
  assert.equal(calls.length, 0);
  assert.ok(identityCalls.length >= 1 && identityCalls.length <= 2, 'at most one token request per arm');
  assert.ok(!JSON.stringify(result).includes(IDENTITY_ENV.IDENTITY_HEADER));
});

test('industry graph search also uses the managed identity when the graph service has no query key', async () => {
  const identityCalls = [];
  const { app, calls } = graphHarness('energy', { fetchIdentity: async url => { identityCalls.push(url);
    return Response.json({ access_token: MI_TOKEN, expires_on: String(Math.floor(Date.now() / 1000) + 3600) }); } });
  const variables = miEnv({ AZURE_SEARCH_GRAPH_ENDPOINT: G_ENDPOINT });
  const odessa = gData('energy').s08.find(preset => preset.statements.length === 4);
  const result = await (await app.handle('run', post('run', gBody('energy', 'S08', odessa.question)), variables)).json();
  assert.equal(result.executionStatus, 'success', JSON.stringify(result).slice(0, 400));
  assert.equal(calls.length, 5);
  assert.ok(calls.every(call => call.url.startsWith(G_ENDPOINT) && call.init.headers.Authorization === `Bearer ${MI_TOKEN}` && call.init.headers['api-key'] === undefined));
  assert.equal(identityCalls.length, 1);
  assert.ok(!JSON.stringify(result).includes(MI_TOKEN));
});

test('the optional rate limit counts every /api/demo/ request per client, and is off on Vercel unless enabled', async () => {
  const { app, logs } = harness();
  const limited = env({ RATE_LIMIT_PER_MINUTE: '3' });
  const send = (remoteAddress, headers = {}, trustForwarded = false, route = 'prepare') => app.handle(route, post(route, liveBody(), headers), limited, { remoteAddress, trustForwarded });
  for (let i = 0; i < 35; i += 1) assert.equal((await app.handle('prepare', post('prepare', liveBody()), env())).status, 200, 'Vercel: no app-level limit by default');
  assert.equal((await (await app.handle('health', new Request(`${ORIGIN}/api/health`), env())).json()).rateLimit, undefined);
  for (let i = 0; i < 3; i += 1) assert.equal((await send('203.0.113.7')).status, 200);
  const blocked = await send('203.0.113.7', { 'x-forwarded-for': '198.51.100.1' });
  assert.equal(blocked.status, 429, 'a client-supplied X-Forwarded-For does not change the bucket on a local server');
  const body = await blocked.json();
  assert.equal(body.errorCode, 'rate_limited');
  assert.ok(Number(blocked.headers.get('retry-after')) >= 1 && Number(blocked.headers.get('retry-after')) <= 60);
  assert.equal(body.retryAfter, Number(blocked.headers.get('retry-after')));
  assert.equal((await send('203.0.113.7', {}, false, 'run')).status, 429, 'run counts too');
  assert.equal((await send('203.0.113.8')).status, 200, 'other clients are unaffected');
  // Behind App Service the front end's X-Forwarded-For entry identifies the client.
  for (let i = 0; i < 3; i += 1) assert.equal((await send('10.0.0.4', { 'x-forwarded-for': `spoof-${i}, 192.0.2.44:5000${i}` }, true)).status, 200);
  assert.equal((await send('10.0.0.4', { 'x-forwarded-for': '192.0.2.44:6000' }, true)).status, 429);
  const health = await (await app.handle('health', new Request(`${ORIGIN}/api/health`), env({ WEBSITE_SITE_NAME: 'studio' }))).json();
  assert.deepEqual(health.rateLimit, { path: '/api/demo/', requestsPerMinute: 30, per: 'client IP' });
  const text = JSON.stringify(logs);
  for (const address of ['203.0.113.7', '192.0.2.44', '10.0.0.4']) assert.ok(!text.includes(address), 'client addresses are never logged');
});

// A product-image industry fixture, swapped in for the real catalog entry so these tests stay independent of its presets.
const fashionIndustry = () => ({ id: 'fashion', label: 'Fashion retail', short: 'Fashion', group: 'Retail', blurb: 'Fixture.', sources: [], languages: ['en'],
  status: 'ready', scenarios: ['S05', 'S06', 'S11'], boostSubtypes: ['newest', 'season'], facetLabels: { articleType: 'Article type' },
  sourceHosts: ['www.kaggle.com'], dataNote: 'Public product catalog (fixture)', scenarioDescriptions: { S11: 'Product photos searched by text or image.' },
  defaults: { S05: { facets: ['articleType,count:5'] }, S06: { scoringParameters: { season: ['seasonTags-Summer'] } } },
  presets: { S05: [{ id: 'FPI-S05-01', query: 'navy kurta', filter: "gender eq 'Women'", orderby: 'year desc' }],
    S06: [{ id: 'FPI-S06-01', query: 'light jacket', boostSubtype: 'season', scoringParameters: ['seasonTags-Fall,Winter'] }],
    S11: [{ id: 'FPI-S11-01', query: 'red running shoes' }] } });
const fashionImage = { field: 'imageVector', profile: 'fpi-image-profile', vectorizer: 'fpi-vision', model: 'azure-vision-multimodal',
  modelVersion: '2023-04-15', dimensions: 1024, manifestHash: 'b'.repeat(64) };
const fashionSchema = () => ({ name: 'foundry-iq-fashion', fields: [
  { name: 'id', type: 'Edm.String', key: true, searchable: true, filterable: true, analyzer: 'keyword' },
  ...['title', 'content'].map(name => ({ name, type: 'Edm.String', searchable: true, analyzer: 'en.lucene' })),
  ...['scope', 'variant'].map(name => stringField(name, { filterable: true })),
  ...['gender', 'articleType', 'season'].map(name => stringField(name, { filterable: true, facetable: true })),
  { name: 'year', type: 'Edm.Int32', retrievable: true, filterable: true, sortable: true, facetable: true }, stringField('thumbnailUrl'),
  ...['imageModel', 'imageModelVersion', 'imageManifestHash'].map(name => stringField(name, { filterable: true })),
  { name: 'imageDimensions', type: 'Edm.Int32', retrievable: true, filterable: true },
  { name: 'imageVector', type: 'Collection(Edm.Single)', searchable: true, retrievable: false, dimensions: 1024, vectorSearchProfile: 'fpi-image-profile' }],
  scoringProfiles: [{ name: 'fpi-newest', functions: [{ type: 'magnitude', fieldName: 'year' }] },
    { name: 'fpi-season', functions: [{ type: 'tag', fieldName: 'season', tag: { tagsParameter: 'seasonTags' } }] }],
  vectorSearch: { profiles: [{ name: 'fpi-image-profile', algorithm: 'hnsw', vectorizer: 'fpi-vision' }], algorithms: [{ name: 'hnsw', kind: 'hnsw' }],
    vectorizers: [{ name: 'fpi-vision', kind: 'aiServicesVision', aiServicesVisionParameters: {
      resourceUri: 'https://vision-test.cognitiveservices.azure.com', modelVersion: '2023-04-15', apiKey: null, authIdentity: null } }] } });
const fashionDoc = (id, extra = {}) => ({ id, title: `Shoe ${id}`, content: `Red running shoe ${id}`, scope: 'public', gender: 'Men',
  articleType: 'Sports Shoes', season: 'Summer', year: 2017, thumbnailUrl: `/datasets/fashion/thumbs/${id}.webp`, imageModel: 'azure-vision-multimodal',
  imageModelVersion: '2023-04-15', imageDimensions: 1024, imageManifestHash: 'b'.repeat(64), '@search.score': 0.8, ...extra });
async function withFashion(run) {
  const at = industryCatalog.industries.findIndex(item => item.id === 'fashion');
  const [real] = at >= 0 ? industryCatalog.industries.splice(at, 1) : [];
  industryCatalog.industries.push(fashionIndustry());
  try { return await run(); } finally {
    industryCatalog.industries.pop();
    if (real) industryCatalog.industries.splice(at, 0, real);
  }
}
function fashionHarness(handler, image = fashionImage) {
  const entries = [{ index: 'foundry-iq-fashion', etag: '"fashion-1"', schema: fashionSchema() }];
  const binding = { industries: { fashion: { index: 'foundry-iq-fashion', semanticConfiguration: 'fpi-semantic', vectorField: 'imageVector',
    scoringProfiles: { newest: 'fpi-newest', season: 'fpi-season' }, ...(image ? { image } : {}) } } };
  const bindings = industryBindingsFrom(binding, attestations(undefined, undefined, entries), ['fashion']);
  return { bindings, entries, ...harness({ extra: entries, industries: { enabled: ['fashion'], bindings }, handler }) };
}
const fashionBody = (scenarioId, patch = {}) => ({ industry: 'fashion', scenarioId, mode: 'live', query: 'red running shoes', ...patch });

test('a product-image industry runs S11 text-to-image and image queries on its own Vision vectors and checks the returned corpus', () => withFashion(async () => {
  const { app, calls } = fashionHarness(async () => json({ value: [fashionDoc('fpi-1'), fashionDoc('fpi-2', { thumbnailUrl: 'https://evil.example/x.webp' })] }));
  const fashionCatalog = await (await catalogFor(app, '?industry=fashion')).json();
  const s11 = fashionCatalog.scenarios.find(scenario => scenario.id === 'S11');
  assert.equal(fashionCatalog.industry.dataNote, 'Public product catalog (fixture)', 'each industry names its own data source');
  assert.deepEqual([s11.renderer, s11.input, s11.imageInput.maxBytes, s11.description], ['imageGallery', ['text', 'image-inline'], 40960, 'Product photos searched by text or image.']);
  const text = await (await app.handle('run', post('run', fashionBody('S11')), env())).json();
  assert.equal(text.executionStatus, 'success');
  const body = call => JSON.parse(call.init.body);
  const vectorCall = calls.find(call => body(call).vectorQueries);
  assert.equal(searchVersion(vectorCall.url), AGENTIC_SEARCH_API_VERSION);
  assert.deepEqual(body(vectorCall).vectorQueries, [{ kind: 'text', text: 'red running shoes', fields: 'imageVector', k: 10, exhaustive: true }]);
  assert.equal(body(vectorCall).search, undefined);
  assert.ok(calls.every(call => !body(call).select.split(',').some(field => ['url', 'sourceId', 'thumbnailUrl'].includes(field))), 'an index without url or sourceId never selects them, and photo paths are never selected');
  assert.equal(text.enhanced.hits[0].sourceId, 'fpi-1', 'hits fall back to the document id');
  assert.equal(text.enhanced.trace.configuration.imageEncoder.corpusManifestHash, 'b'.repeat(64));
  assert.ok(text.enhanced.hits.every(hit => !('thumbnailUrl' in hit)), 'industry product photos are dropped on the server');
  assert.equal(safeUrl('/datasets/fashion/thumbs/fpi-1.webp'), null, 'the client accepts no industry photo path');
  calls.length = 0;
  const png = illustrationPng(0).toString('base64');
  const image = await (await app.handle('run', post('run', fashionBody('S11', { query: 'Image-only reference search', imageInput: { mimeType: 'image/png', base64: png } })), env())).json();
  assert.equal(image.executionStatus, 'success');
  assert.deepEqual(Object.keys(body(calls.find(call => body(call).vectorQueries)).vectorQueries[0]).sort(), ['base64Image', 'exhaustive', 'fields', 'k', 'kind']);
  assert.ok(!JSON.stringify(image).includes(png), 'image bytes are not echoed');
  for (const [patch, pattern] of [[{ scenarioId: 'S05', imageInput: { mimeType: 'image/png', base64: png } }, /only for Live image search/],
    [{ mode: 'sample', imageInput: { mimeType: 'image/png', base64: png } }, /only for Live image search/],
    [{ query: Array(71).fill('red').join(' ') }, /up to 70 words/]]) {
    const response = await app.handle('run', post('run', fashionBody('S11', patch)), env());
    assert.equal(response.status, 400);
    assert.match((await response.json()).error, pattern);
  }
  const drift = fashionHarness(async () => json({ value: [fashionDoc('fpi-1', { imageManifestHash: 'c'.repeat(64) })] }));
  assert.equal((await (await drift.app.handle('run', post('run', fashionBody('S11')), env())).json()).enhanced.error.code, 'studio_image_corpus_mismatch');
  const unbound = fashionHarness(async () => json({ value: [] }), null);
  assert.equal((await (await unbound.app.handle('run', post('run', fashionBody('S11')), env())).json()).enhanced.error.code, 'studio_capability_unavailable');
}));

test('industry S05 sort and S06 tag-boost parameters come only from reviewed presets and defaults, checked against the attested schema', () => withFashion(async () => {
  const { app, calls, bindings, entries } = fashionHarness(async () => json({ value: [fashionDoc('fpi-1')] }));
  const body = call => JSON.parse(call.init.body);
  const s05 = await (await app.handle('run', post('run', fashionBody('S05', { query: 'navy kurta' })), env())).json();
  const sorted = calls.map(body).find(payload => payload.orderby);
  assert.equal(sorted.orderby, 'year desc');
  assert.equal(sorted.filter, `${BASE_FILTER} and (gender eq 'Women')`);
  assert.ok(s05.enhanced.applied.some(item => item.label === 'Sort' && item.value === 'year desc'));
  calls.length = 0;
  await app.handle('run', post('run', fashionBody('S06', { query: 'light jacket', options: { boostSubtype: 'season' } })), env());
  assert.deepEqual(calls.map(body).find(payload => payload.scoringProfile).scoringParameters, ['seasonTags-Fall,Winter']);
  calls.length = 0;
  await app.handle('run', post('run', fashionBody('S06', { query: 'a free-text question', options: { boostSubtype: 'season' } })), env());
  assert.deepEqual(calls.map(body).find(payload => payload.scoringProfile).scoringParameters, ['seasonTags-Summer'], 'catalog default for the subtype');
  calls.length = 0;
  await app.handle('run', post('run', fashionBody('S06', { query: 'light jacket', options: { boostSubtype: 'newest' } })), env());
  assert.equal(calls.map(body).find(payload => payload.scoringProfile).scoringParameters, undefined, 'a preset’s parameters apply only to its own subtype');
  for (const extra of [{ orderby: 'year desc' }, { scoringParameters: ['seasonTags-Summer'] }, { options: { orderby: 'year desc' } }]) {
    assert.equal((await app.handle('run', post('run', fashionBody('S06', extra)), env())).status, 400, JSON.stringify(extra));
  }
  const full = attestations(undefined, undefined, entries);
  assert.deepEqual(checkIndustryCatalog({ industries: [fashionIndustry()] }, ['fashion'], full, bindings), []);
  const tampered = fashionIndustry();
  tampered.presets.S05[0].orderby = 'gender desc';
  tampered.presets.S03 = [{ id: 'x', query: 'q', orderby: 'year desc' }];
  tampered.presets.S06[0].scoringParameters = ['colourTags-Red'];
  tampered.defaults.S06.scoringParameters.newest = ['seasonTags-Summer'];
  tampered.presets.S11[0].imageFile = 'shoe.png';
  const problems = checkIndustryCatalog({ industries: [tampered] }, ['fashion'], full, bindings);
  for (const expected of [/FPI-S05-01: orderby/, /x: orderby/, /FPI-S06-01: scoring parameters/, /default scoring parameters for newest/, /S11 presets are text-only/]) {
    assert.ok(problems.some(problem => expected.test(problem)), `${expected}: ${problems}`);
  }
  const noImage = structuredClone(bindings);
  delete noImage.industries.fashion.image;
  assert.ok(checkIndustryCatalog({ industries: [fashionIndustry()] }, ['fashion'], full, noImage).some(problem => /S11 needs a private image binding/.test(problem)));
}));

test('builds ship only Zava and enabled-industry recordings and evidence notes', () => {
  const catalog = { industries: [{ id: 'retail' }, { id: 'energy' }] };
  const data = { version: 1, recordedAt: '2026-01-01', entries: { 'en|S01|drill': 1, 'fr|S02|q': 2, 'retail|en|S01|q': 3, 'energy|en|S04|q': 4 },
    highlights: { 'en|S01|drill': 5, 'energy|en|S04|q': 6 } };
  assert.deepEqual(shippedRecordings(data, catalog, ['retail']), { version: 1, recordedAt: '2026-01-01',
    entries: { 'en|S01|drill': 1, 'fr|S02|q': 2, 'retail|en|S01|q': 3 }, highlights: { 'en|S01|drill': 5 } });
  assert.deepEqual(Object.keys(shippedRecordings({ entries: data.entries }, catalog, []).entries), ['en|S01|drill', 'fr|S02|q']);
  assert.equal('highlights' in shippedRecordings({ entries: {} }, catalog, []), false);
});

test('recording filters match the committed recording and evidence-note key format', () => {
  const ids = industryCatalog.industries.map(industry => industry.id);
  const industryOf = key => (ids.includes(key.split('|')[0]) ? key.split('|')[0] : 'zava');
  for (const file of ['studio-recorded.json', 'studio-notes.json']) {
    const data = JSON.parse(readFileSync(new URL(`../config/${file}`, import.meta.url), 'utf8'));
    for (const map of ['entries', 'highlights'].filter(name => data[name])) {
      const keys = Object.keys(data[map]);
      const zava = keys.filter(key => industryOf(key) === 'zava');
      assert.ok(zava.length > 0 && zava.length < keys.length, `${file} ${map} holds Zava and industry keys`);
      // Zava keys start with a language code; anything else would be an industry key the filter failed to recognize.
      assert.ok(zava.every(key => /^[a-z]{2}\|S\d{2}\|/.test(key)), `${file} ${map} has unrecognized keys`);
      assert.deepEqual(Object.keys(shippedRecordings(data, industryCatalog, [])[map]), zava);
      assert.deepEqual(Object.keys(shippedRecordings(data, industryCatalog, ids)[map]), keys);
      assert.deepEqual(Object.keys(shippedRecordings(data, industryCatalog, ['retail'])[map]),
        keys.filter(key => ['zava', 'retail'].includes(industryOf(key))));
    }
  }
});

test('each scenario leads with a curated example whose review shows a BEFORE gap, when one exists', async () => {
  const load = name => JSON.parse(readFileSync(new URL(`../config/studio-${name}.json`, import.meta.url), 'utf8'));
  const recorded = load('recorded'), notes = { ...load('notes'), answers: load('answers') };
  const enabled = industryCatalog.industries.map(item => item.id);
  const graphIndustries = enabled.filter(gData);
  const graph = { service: new URL(G_ENDPOINT).hostname.split('.')[0], apiVersion: AGENTIC_SEARCH_API_VERSION,
    industries: Object.fromEntries(graphIndustries.map(id => [id, gBinding(id)])),
    attestations: { apiVersion: SEARCH_API_VERSION, entries: graphIndustries.flatMap(gSchemas) } };
  const { app } = industryHarness({ enabled, recorded, notes, graph });
  const labelOf = (prefix, id, query) => notes.entries[`${prefix}${id}|${String(query ?? '').trim()}`]?.[10]?.label;
  const gapLabel = label => label !== undefined && label !== 'No material gap';
  const check = (prefix, scenarios, where) => {
    for (const scenario of scenarios) {
      const presets = scenario.demoPresets || [];
      if (!presets.length) continue;
      // An image-only example is reviewed under the scenario's image-only query.
      const presetLabel = preset => labelOf(prefix, scenario.id, preset.query || (preset.image ? scenario.imageOnlyQuery : ''));
      if (!presets.some(preset => gapLabel(presetLabel(preset)))) continue;
      assert.ok(gapLabel(presetLabel(presets[0])), `${where} ${scenario.id}: the first example is reviewed as a BEFORE gap`);
      assert.ok(gapLabel(labelOf(prefix, scenario.id, scenario.sampleQuery)), `${where} ${scenario.id}: the default query is reviewed as a BEFORE gap`);
      assert.ok(presets.some(preset => preset.query === scenario.sampleQuery), `${where} ${scenario.id}: the default is a curated example`);
      if (presets[0].query) assert.equal(scenario.sampleQuery, presets[0].query, `${where} ${scenario.id}: the default is the first example`);
    }
  };
  const zava = {};
  for (const language of ['en', 'fr', 'es', 'de', 'ja']) {
    const { scenarios } = await (await catalogFor(app, `?language=${language}`, gEnv())).json();
    check(`${language}|`, scenarios, language);
    zava[language] = scenarios;
  }
  for (const id of enabled) check(`${id}|en|`, (await (await catalogFor(app, `?industry=${id}`, gEnv())).json()).scenarios, id);
  // Zava S08 used to open on a reviewed "No material gap"; it now opens on the recall-isolation case, a missing connection.
  const s08 = zava.en.find(scenario => scenario.id === 'S08');
  assert.match(s08.sampleQuery, /^Which customer support case involves a production lot/);
  assert.equal(labelOf('en|', 'S08', s08.sampleQuery), 'Missing connection');
  // Only the order changes: the same examples are offered.
  const plain = studioScenarios({}, 'en').find(scenario => scenario.id === 'S08');
  assert.deepEqual(s08.demoPresets.map(preset => preset.query).sort(), plain.demoPresets.map(preset => preset.query).sort());
  // S11 opens on reviewed AFTER wins too: the image-only blue hat first and a text query BEFORE misses.
  for (const [language, scenarios] of Object.entries(zava)) {
    const s11 = scenarios.find(scenario => scenario.id === 'S11');
    assert.ok(s11.demoPresets[0].image && !s11.demoPresets[0].query, `${language} S11 leads with the image-only example`);
    assert.equal(labelOf(`${language}|`, 'S11', s11.imageOnlyQuery), 'Missing evidence');
    assert.equal(labelOf(`${language}|`, 'S11', s11.sampleQuery), 'Missing evidence');
  }
});

test('/api/health reports which build is serving: commit and build time only', async () => {
  const commit = 'c'.repeat(40), builtAt = '2026-09-25T20:58:13.700Z';
  const health = async build => (await (await createVercelApp({ liveConfig, attestations: attestations(), log: () => {}, build })
    .handle('health', new Request(`${ORIGIN}/api/health`), env())).json()).build;
  assert.deepEqual(await health({ commit, builtAt }), { commit, builtAt });
  assert.deepEqual(await health({ commit, builtAt, dirty: true }), { commit, dirty: true, builtAt });
  assert.equal(await health(undefined), undefined, 'tests and older builds report no build');
  // Anything else in the build data, or a malformed value, never reaches the response.
  assert.deepEqual(publicBuildIdentity({ commit: `${commit}; ${KEY}`, builtAt: 'yesterday', branch: 'secret', dirty: 'yes' }), { commit: 'unknown' });
});

test('the build records its commit from Vercel or the checkout, flagged when the working tree has changes', () => {
  const now = () => new Date('2026-09-25T20:58:13.700Z');
  const head = 'd'.repeat(40), vercelSha = 'e'.repeat(40);
  const git = (status = '') => args => args[0] === 'rev-parse' ? head : status;
  assert.deepEqual(buildIdentity({}, git(), now), { commit: head, builtAt: '2026-09-25T20:58:13.700Z' });
  assert.deepEqual(buildIdentity({}, git(' M lib/studio.mjs'), now), { commit: head, dirty: true, builtAt: '2026-09-25T20:58:13.700Z' });
  assert.deepEqual(buildIdentity({ VERCEL_GIT_COMMIT_SHA: vercelSha }, git(' M x'), now), { commit: vercelSha, builtAt: '2026-09-25T20:58:13.700Z' });
  assert.deepEqual(buildIdentity({}, () => null, now), { commit: 'unknown', builtAt: '2026-09-25T20:58:13.700Z' }, 'no git: unknown, never a failure');
});