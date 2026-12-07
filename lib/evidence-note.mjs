import { createHash } from 'node:crypto';

const counts = [5, 10];
const arms = ['baseline', 'enhanced'];
const labels = new Set(['Missing evidence', 'Partial evidence', 'Missing connection', 'Wrong context',
  'Buried evidence', 'Weak sourcing', 'No material gap']);
const hash = value => createHash('sha256').update(value).digest('hex');
const digestPattern = /^[a-f0-9]{64}$/;
const successful = result => result?.executionStatus === 'success'
  && result.baseline?.status === 'success' && result.enhanced?.status === 'success';
const canonical = value => Array.isArray(value) ? value.map(canonical) : value && typeof value === 'object'
  ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])])) : value;

export function comparisonEvidenceDigest(result, replayCount) {
  const arm = ({ hits, citations, answer, answerKind, graph, topics, topicCoverage, facets, apiLog }) => {
    const shown = items => replayCount === undefined ? items || [] : (items || []).slice(0, replayCount);
    return {
      hits: shown(hits).map(({ score, scoreType, search, ...hit }) => ({ ...hit, captions: search?.captions })),
      // Graph rows, hops and sources are evidence; per-run stats (timings, fetch counts) and latency are not.
      citations: shown(citations), answer, answerKind, statements: graph?.statements?.map(({ stats, latencyMs, ...statement }) => statement),
      topicCoverage, facets,
      topics: topics && { hierarchy: topics.hierarchy, focus: topics.focus, moreRoots: topics.moreRoots },
      // Match evidence and the constraints that produced it, not timings, scores, count limits or service names.
      constraints: apiLog?.map(({ request: { body = {} } = {} }) => {
        const { filter, facets, scoringProfile, scoringParameters, queryType } = body;
        return { filter, facets, scoringProfile, scoringParameters, queryType };
      }),
    };
  };
  return hash(JSON.stringify(canonical([arm(result.baseline), arm(result.enhanced)])));
}

function literalSnippet(hit, { id, spans }) {
  return hit?.id === id && typeof hit.snippet === 'string' && Array.isArray(spans) && spans.length
    && spans.every(span => typeof span === 'string' && span.trim() && hit.snippet.includes(span));
}

function matchedHighlights(result, review) {
  if (!review) return undefined;
  const found = Object.fromEntries(arms.map(side => [side, (review[side] || [])
    .filter(item => literalSnippet(result[side].hits?.[item.rank - 1], item))]));
  if (!arms.some(side => found[side].length)) return undefined;
  return { ...found, ...(review.parts ? { parts: review.parts } : {}) };
}

const topicList = (items = []) => items.flatMap(item => [item, ...topicList(item.children)]);

export function answerReviewFor(answers, key) {
  // The graph uses the English Zava corpus regardless of the document language setting.
  return answers?.[key] ?? (/^(fr|es|de|ja)\|S0[89]\|/.test(key) ? answers?.[key.replace(/^[^|]+/, 'en')] : undefined);
}

const same = (a, b) => a !== undefined && b !== undefined && JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));

/**
 * Whether the evidence a reviewed answer relies on is unchanged from the reviewed recording: the cited passages (by
 * source), the graph rows and hops of each reviewed statement, and the referenced topics' shares. Anything else in the
 * result (other hits, ranks, BEFORE, timings) may differ.
 */
function answerSupportUnchanged(enhanced, reviewed, answerReview) {
  const passage = (arm, id) => {
    const hit = arm?.hits?.find(item => item.sourceId === id);
    return hit && { id: hit.id, title: hit.title, sourceId: hit.sourceId, url: hit.url, snippet: hit.snippet };
  };
  const statement = (arm, i) => {
    const item = arm?.graph?.statements?.[i];
    return item && { hops: item.hops, rows: item.rows?.map(({ values, sources }) => ({ values, sources })) };
  };
  const topic = (arm, title) => {
    const item = topicList(arm?.topics?.hierarchy).find(node => node.title === title);
    return item && { title: item.title, level: item.level, proportion: item.proportion };
  };
  return (answerReview.sources || []).every(id => same(passage(enhanced, id), passage(reviewed, id)))
    && (answerReview.hops || []).every((_, i) => same(statement(enhanced, i), statement(reviewed, i)))
    && (answerReview.topics || []).every(title => same(topic(enhanced, title), topic(reviewed, title)));
}

function expectedAnswer(entry, highlightReview, answerReview, reviewedResult) {
  const { enhanced } = entry.result;
  const reference = hit => ({ id: hit.id, title: hit.title, sourceId: hit.sourceId, ...(hit.url ? { url: hit.url } : {}) });
  if (answerReview) {
    const sources = (answerReview.sources || []).map(id => enhanced.hits.find(hit => hit.sourceId === id));
    const topics = topicList(enhanced.topics?.hierarchy);
    const statements = enhanced.graph?.statements;
    const hopsValid = !answerReview.hops || Array.isArray(answerReview.hops) && statements?.length === answerReview.hops.length
      && answerReview.hops.every((ids, i) => ids === null ? !statements[i].rows.length
        : Array.isArray(ids) && ids.length === statements[i].hops.length
          && ids.every(id => statements[i].rows.length && statements[i].rows.every(row => row.sources.includes(id))));
    if (sources.every(Boolean) && hopsValid && (answerReview.topics || []).every(title => topics.some(topic => topic.title === title))
      && (!reviewedResult || answerSupportUnchanged(enhanced, reviewedResult.enhanced, answerReview))) {
      return { kind: 'answer', text: answerReview.text, sources: sources.map(reference),
        ...(answerReview.topics ? { topicIndex: true } : {}), ...(answerReview.hops ? { hops: answerReview.hops } : {}) };
    }
  }
  if (enhanced.graph?.statements?.some(statement => statement.rows.some(row => row.sources?.length))) return { kind: 'paths' };
  if (enhanced.themesOnly && enhanced.topics?.hierarchy?.length) return { kind: 'themes' };
  const reviewed = (highlightReview?.enhanced || []).filter(item => literalSnippet(enhanced.hits[item.rank - 1], item));
  const excerpts = (reviewed.some(item => item.part) ? reviewed.filter(item => item.part).sort((a, b) => a.part - b.part) : reviewed).slice(0, 3);
  if (excerpts.length) return { kind: 'excerpts', sources: excerpts.map(item => ({ ...reference(enhanced.hits[item.rank - 1]), spans: item.spans })) };
  return undefined;
}

export function reviewedEvidenceNote(result, body, entry, assessments, imageDigests, recordedAt, highlightReview, answerReview) {
  const count = body.topK ?? 10;
  const note = assessments?.[count];
  if (!note || !entry || !successful(result)) return undefined;
  if (result.mode === 'live') {
    if (body.imageInput || entry.image) {
      if (body.imageInput?.mimeType !== 'image/png'
        || hash(Buffer.from(body.imageInput.base64, 'base64')) !== imageDigests?.[entry.image]) return undefined;
    }
  }
  const highlights = matchedHighlights(result, highlightReview);
  if (comparisonEvidenceDigest(result) !== note.evidence) {
    // The verdict stays tied to the exact reviewed evidence. The expected answer and green marks carry their own checks
    // (literal spans at the same rank; for the answer, its cited passages, graph rows and topic shares unchanged from the
    // reviewed recording), so Live still shows them when those pass on this result.
    if (result.mode !== 'live') return undefined;
    const expected = expectedAnswer({ result }, highlightReview, answerReview, entry.result);
    const shown = expected?.kind === 'answer' || expected?.kind === 'excerpts' ? expected : undefined;
    if (!highlights && !shown) return undefined;
    return { source: `Expected answer and evidence marks reviewed against the ${recordedAt} Live recording`,
      ...(highlights ? { highlights } : {}), ...(shown ? { expected: shown } : {}) };
  }
  const expected = expectedAnswer(entry, highlightReview, answerReview);
  return { label: note.label, text: note.text, source: `Evidence reviewed against the ${recordedAt} Live recording`,
    ...(highlights ? { highlights } : {}), ...(expected ? { expected } : {}) };
}

export function expectedAnswerProblems(notes, recorded, { optional = false } = {}) {
  const problems = [];
  for (const [key, review] of Object.entries(notes.answers || {})) {
    if (optional && (!recorded.entries[key] || !notes.entries[key])) continue;
    if (typeof review?.text !== 'string' || !review.text.trim() || /[\r\n]/.test(review.text)
      || (review.sources !== undefined && (!Array.isArray(review.sources) || !review.sources.every(id => typeof id === 'string' && id)))
      || (review.topics !== undefined && (!Array.isArray(review.topics) || !review.topics.every(title => typeof title === 'string' && title)))
      || !(review.sources?.length || review.topics?.length) || !recorded.entries[key] || !notes.entries[key]?.[10]
      || expectedAnswer(recorded.entries[key], notes.highlights?.[key], review)?.kind !== 'answer') problems.push(`${key}: answer is missing a reviewed source`);
  }
  for (const [key, entry] of Object.entries(recorded.entries)) {
    const notesForEntry = notes.entries[key];
    if (!notesForEntry && optional) continue;
    const answerReview = answerReviewFor(notes.answers, key);
    if (counts.some(count => notesForEntry?.[count])) {
      const expected = expectedAnswer(entry, notes.highlights?.[key], answerReview);
      if (!expected || (answerReview && expected.kind !== 'answer')) problems.push(`${key}: reviewed comparison is missing expected-answer evidence`);
    }
  }
  return problems;
}

export function evidenceHighlightProblems(notes, recorded, snippetRanges) {
  const problems = [];
  for (const [key, review] of Object.entries(notes.highlights || {})) {
    const entry = recorded.entries[key];
    if (!entry || !notes.entries[key]?.[10] || !review || typeof review !== 'object'
      || arms.some(side => review[side] !== undefined && !Array.isArray(review[side]))
      || !arms.some(side => review[side]?.length)) {
      problems.push(`${key}: highlights require reviewed evidence`);
      continue;
    }
    if (review.parts !== undefined && (!Number.isInteger(review.parts) || review.parts < 2)) problems.push(`${key}: invalid highlight part count`);
    for (const side of arms) {
      const seen = new Set();
      const parts = new Set();
      for (const item of review[side] || []) {
        const rank = item?.rank;
        const hit = entry.result[side].hits[rank - 1];
        if (!Number.isInteger(rank) || rank < 1 || seen.has(rank) || !literalSnippet(hit, item)
          || snippetRanges(hit, item.spans, { englishOnly: !!entry.industry }).ranges.length !== item.spans.length) {
          problems.push(`${key} ${side} #${rank}: each span must match literal text in this snippet and be visible`);
          continue;
        }
        seen.add(rank);
        if (item.part !== undefined) {
          if (!Number.isInteger(item.part) || item.part < 1 || !(item.part <= review.parts) || parts.has(item.part)) {
            problems.push(`${key} ${side} #${item.rank}: invalid or duplicate highlight part`);
          }
          parts.add(item.part);
        }
      }
      if (side === 'enhanced' && review.parts && parts.size !== review.parts) problems.push(`${key}: AFTER does not contain every reviewed part`);
    }
  }
  return problems;
}

export function evidenceNoteProblems(notes, recorded, { optional = false } = {}) {
  const problems = [];
  for (const [key, entry] of Object.entries(recorded.entries)) {
    const assessments = notes.entries[key];
    if (!assessments && optional) continue;
    for (const count of counts) {
      const note = assessments?.[count];
      if (note === null) continue; // Deliberately unassessed.
      if (!note || !labels.has(note.label) || typeof note.text !== 'string' || !note.text.trim()
        || /[\r\n]/.test(note.text) || !digestPattern.test(note.evidence)) {
        problems.push(`${key} (${count}): missing or invalid evidence note`);
      } else if (!successful(entry.result) || note.evidence !== comparisonEvidenceDigest(entry.result, count)) {
        problems.push(`${key} (${count}): evidence changed since review`);
      }
    }
    if (entry.image && assessments && counts.some(count => assessments[count])
      && !digestPattern.test(notes.imageDigests?.[entry.image])) problems.push(`${key}: missing reviewed image digest`);
  }
  return problems;
}
