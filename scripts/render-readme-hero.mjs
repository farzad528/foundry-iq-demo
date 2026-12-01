// Renders the README hero images from recorded Live runs on the Zava demo store: docs/images/readme-hero-agentic.png
// (S07 agentic search) and docs/images/readme-hero-graph.png (S08 entity graph search).
// Every title, snippet, rank, highlight, sub-query and graph entity comes from config/studio-recorded.json and
// config/studio-notes.json. Snippets are only shortened with an ellipsis (whitespace collapses as on the page), the graph
// uses the Studio's own model and layout from assets/graph-viz.mjs, and the render fails if text would be reworded or clipped.
// Usage: node scripts/render-readme-hero.mjs [--variant cards|ladder|graph] [--out file.png]
// Without --variant it renders both README images; ladder is the alternate layout of the agentic hero.
// Needs the development Playwright Chromium (npx playwright install chromium); layout targets the Segoe UI system font.
import { readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { chromium } from 'playwright';
import { entityGraphModel, fitText, humanizeRole, layoutEntityGraph } from '../assets/graph-viz.mjs';

const root = new URL('../', import.meta.url);
const read = path => readFileSync(new URL(path, root), 'utf8');
const OUTPUTS = { cards: 'docs/images/readme-hero-agentic.png', ladder: 'docs/images/readme-hero-agentic.png', graph: 'docs/images/readme-hero-graph.png' };
const { values: args } = parseArgs({ options: { variant: { type: 'string' }, out: { type: 'string' } } });
if (args.variant && !OUTPUTS[args.variant]) throw new Error('--variant must be cards, ladder or graph');
if (args.out && !args.variant) throw new Error('--out needs --variant');

const WIDTH = 1600;
const HEIGHT = 900;
const MAX_BYTES = 400 * 1024;
const CTA = 'aka.ms/foundryiq-demo';

const fail = message => { throw new Error(`render-readme-hero: ${message}`); };
const escape = text => String(text).replace(/[&<>"]/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[char]);
const plural = (count, word, many = `${word}s`) => `${count} ${count === 1 ? word : many}`;
const clean = text => String(text).replace(/\s+/g, ' ').trim();

// Verbatim pieces of a recorded snippet, joined with an ellipsis; no pieces shows the whole snippet.
const excerpt = (snippet, parts) => {
  const source = clean(snippet);
  if (!parts) return source;
  let text = '';
  let at = 0;
  for (const part of parts) {
    const found = source.indexOf(part, at);
    if (found < 0) fail(`excerpt is not verbatim from the recorded snippet: ${part}`);
    if (found > at) text += text ? ' … ' : '…';
    else if (text) text += ' ';
    text += part;
    at = found + part.length;
  }
  return at < source.length ? `${text}${/[.;:!?]$/.test(text) ? '\u00a0…' : '…'}` : text;
};

const highlight = (text, spans) => {
  const ranges = spans.map(span => {
    const start = text.indexOf(span);
    if (start < 0) fail(`reviewed highlight is missing from the shown excerpt: ${span}`);
    return [start, start + span.length];
  }).sort((a, b) => a[0] - b[0]);
  let html = '';
  let at = 0;
  for (const [start, end] of ranges) {
    if (start < at) fail('reviewed highlights overlap');
    html += `${escape(text.slice(at, start))}<mark>${escape(text.slice(start, end))}</mark>`;
    at = end;
  }
  return html + escape(text.slice(at));
};

const recorded = JSON.parse(read('config/studio-recorded.json'));
const notes = JSON.parse(read('config/studio-notes.json'));
// A recorded example with its reviewed takeaway at the recorded result count; fails if the review no longer says `label`.
const example = (key, label) => {
  const entry = recorded.entries[key] ?? fail(`the recorded example is missing: ${key}`);
  const { result } = entry;
  if (result.executionStatus !== 'success') fail(`the recorded run did not succeed: ${key}`);
  const takeaway = notes.entries[key]?.[String(entry.topK)];
  if (takeaway?.label !== label) fail(`the reviewed takeaway for "${entry.query}" is no longer "${label}"`);
  for (const arm of ['baseline', 'enhanced']) if (result[arm].hits.some((hit, index) => hit.rank !== index + 1)) fail(`${arm} ranks are not sequential`);
  const reviewed = (arm, hit) => notes.highlights[key]?.[arm]?.find(item => item.id === hit.id && item.rank === hit.rank)?.spans ?? [];
  const rankOf = (arm, id) => result[arm].hits.find(hit => hit.id === id)?.rank;
  return { entry, result, takeaway, reviewed, rankOf };
};

const icon = `data:image/svg+xml;base64,${Buffer.from(read('assets/foundry.svg')).toString('base64')}`;
const searchIcon = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5" fill="none" stroke="currentColor" stroke-width="2.2"/><path d="m15.5 15.5 5 5" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/></svg>';
const verdict = (good, text) => `<div class="verdict ${good ? 'good' : 'bad'}"><span class="mark-icon">${good ? '✓' : '✗'}</span>${escape(text)}</div>`;
const head = (arm, title, pill) => `<div class="head ${arm}"><div><small>${arm === 'baseline' ? 'BEFORE' : 'AFTER'}</small><h2>${escape(title)}</h2></div>${pill}</div>`;
const band = ({ scenario, query, same, wrap = false }) => `<header class="band${wrap ? ' wrap' : ''}">
  <div class="eyebrow"><img src="${icon}" alt=""><b>Foundry IQ</b><i>·</i>${escape(scenario)}<i>·</i>Zava demo store</div>
  <div class="same">${same.map(escape).join('<i>·</i>')}</div>
  <div class="ask" data-fit="question">${searchIcon}<span>${escape(query)}</span></div>
</header>`;
const footer = `<footer><span>Recorded Live run<i>·</i>Zava synthetic demo store<i>·</i>${escape(recorded.recordedAt)}<i>·</i><mark>Green</mark> = reviewed evidence</span>
  <span class="cta">Try it → <b>${CTA}</b></span></footer>`;
const card = (arm, hit, html, { answer = false, chip = '' } = {}) => `<article class="card${answer ? ' answer' : ''}" data-fit="${escape(hit.id)}">
  <div class="card-top"><span class="rank ${arm}">#${hit.rank}</span><h3>${escape(hit.title)}</h3>${chip}</div>${html === null ? '' : `<p>${html}</p>`}</article>`;

// ---------------------------------------------------------------------------------------------------------------------
// S07 agentic search: the top 3 per side (cards) or every rank with its movement (ladder).

function agenticHero(layout) {
  const { entry, result, reviewed, rankOf } = example(
    "en|S07|My drill's power brick croaked seven weeks in. Do I get my money back?", 'Buried evidence');
  const ANSWER = 'POL-DEF-2026-02'; // The defective-goods process named by the reviewed "Buried evidence" takeaway.
  const SHOWN = 3;
  const EXCERPTS = {
    'POL-RECALL-v2': ['Current battery failures recall policy: isolate only LOT-2407-A and LOT-2407-B, stop use, contact support for assessment'],
    'POL-DEF-2026-02': ['Defective battery goods after 45 days are not automatically refused: contact support for assessment with receipt, serial number and battery lot.', 'not an automatic refund.'],
    'WAR-BAT-2026-01': ['Coverage is 12 months for manufacturing defects; excludes water damage, misuse and normal wear.'],
  };
  const agentic = result.enhanced.trace.configuration.agenticSearch;
  if (agentic?.model !== 'microsoft-retriever-1' || !agentic.subQueries?.length) fail('the AFTER arm is not a Microsoft Retriever 1 run with sub-queries');
  const arms = Object.fromEntries(['baseline', 'enhanced'].map(arm => [arm, {
    total: result[arm].hits.length,
    answerRank: rankOf(arm, ANSWER) ?? fail(`${arm} did not return the answer document`),
    hits: result[arm].hits,
    top: result[arm].hits.slice(0, SHOWN).map(hit => ({ ...hit, html: highlight(excerpt(hit.snippet, EXCERPTS[hit.id]), reviewed(arm, hit)), from: rankOf('baseline', hit.id) })),
  }]));
  const before = arms.baseline;
  const after = arms.enhanced;
  if (!(after.answerRank < before.answerRank)) fail('AFTER no longer ranks the answer above BEFORE');
  const subQueries = agentic.subQueries.map(item => item.search);
  const plan = (extra = '') => `<div class="plan enhanced${extra}"><b>Microsoft Retriever 1</b> issued ${plural(subQueries.length, 'follow-up sub-query', 'follow-up sub-queries')}:${subQueries.map(query => `<code>${escape(query)}</code>`).join('')}</div>`;
  const heads = {
    baseline: head('baseline', 'Single-pass retrieval', verdict(false, `Answer buried at #${before.answerRank}`)),
    enhanced: head('enhanced', 'Single-index agentic retrieval', verdict(true, `Answer at #${after.answerRank}`)),
  };
  const movement = hit => {
    if (hit.from === hit.rank) return `<span class="move same">= #${hit.rank}</span>`;
    if (!hit.from) return '<span class="move new">new</span>';
    return `<span class="move ${hit.from > hit.rank ? 'up' : 'down'}">${hit.from > hit.rank ? '▲' : '▼'} #${hit.from} → #${hit.rank}</span>`;
  };
  const top = band({ scenario: 'Agentic search', query: entry.query,
    same: ['Same question', 'same index', layout === 'cards' ? `top ${SHOWN} of ${entry.topK} per side` : 'every result returned'] });
  if (layout === 'cards') {
    return `${top}<section class="compare">
      <div class="arm baseline">${heads.baseline}<div class="plan baseline"><b>Single pass</b> One hybrid search, keyword and vector, on the question exactly as typed. No follow-up searches.</div>${before.top.map(hit => card('baseline', hit, hit.html, { answer: hit.id === ANSWER })).join('')}</div>
      <div class="arm enhanced">${heads.enhanced}${plan()}${after.top.map(hit => card('enhanced', hit, hit.html, { answer: hit.id === ANSWER, chip: movement(hit) })).join('')}</div>
    </section>`;
  }
  const ROW = 47;
  const LINK_W = 260;
  const rows = arm => arms[arm].hits.map(hit => `<li class="${hit.id === ANSWER ? 'answer' : ''}${reviewed(arm, hit).length ? ' reviewed' : ''}">
    <span class="rank ${arm}">#${hit.rank}</span><span class="title">${escape(hit.title)}</span></li>`).join('');
  const height = Math.max(before.total, after.total) * ROW;
  const lines = after.hits.map(hit => {
    const from = rankOf('baseline', hit.id);
    if (!from) return '';
    const [y1, y2] = [(from - 0.5) * ROW, (hit.rank - 0.5) * ROW];
    const kind = hit.id === ANSWER ? 'answer' : from > hit.rank ? 'up' : from < hit.rank ? 'down' : 'same';
    return `<path class="${kind}" d="M0 ${y1} C ${LINK_W / 2} ${y1}, ${LINK_W / 2} ${y2}, ${LINK_W} ${y2}"/>`;
  }).sort((a, b) => a.includes('answer') - b.includes('answer')).join('');
  return `${top}<section class="ladder" style="grid-template-columns:1fr ${LINK_W}px 1fr">
    ${heads.baseline}<div class="legend"><span style="--c:#0e7a0d;--w:6px">The answer</span><span style="--c:#8a579d;--w:3px">Moved up</span><span style="--c:#aab3bd;--w:2px">Moved down or same</span></div>${heads.enhanced}
    <ol class="list baseline">${rows('baseline')}</ol>
    <svg class="links" viewBox="0 0 ${LINK_W} ${height}" width="${LINK_W}" height="${height}" aria-hidden="true">${lines}</svg>
    <ol class="list enhanced">${rows('enhanced')}</ol>
    ${plan(' wide')}
  </section>`;
}

// ---------------------------------------------------------------------------------------------------------------------
// S08 entity graph search: separate passages beside the entity graph drawn from the returned rows.

const PALETTE = ['#0b8fb0', '#c27610', '#7c4dcc', '#13866a', '#c23d72', '#2f6dd0']; // --kg-c0..c5, light theme
const GRAPH_LAYOUT_WIDTH = 450; // The Studio labels every relationship at this width (column step of at least 150).
const READOUT = 34; // The Studio's hover readout strip under the graph; the image has no hover, so it is cropped.
// A point on a layout edge (the Studio's cubic path "M x0 y0 C c1 y0 c2 y3 x3 y3") at parameter t.
const along = (d, t) => {
  const [x0, y0, c1x, c1y, c2x, c2y, x3, y3] = d.match(/-?\d+(?:\.\d+)?/g).map(Number);
  const u = 1 - t;
  const at = (a, b, c, e) => Math.round((u * u * u * a + 3 * u * u * t * b + 3 * u * t * t * c + t * t * t * e) * 10) / 10;
  return [at(x0, c1x, c2x, x3), at(y0, c1y, c2y, y3)];
};

function graphSvg(model, layout, path, width) {
  const scale = width / layout.width;
  const height = layout.height - READOUT + 2;
  const colors = [...new Set(model.nodes.map(node => node.color))];
  const defs = colors.map(color => `<radialGradient id="glow-${color}"><stop offset="0" stop-color="${PALETTE[color]}" stop-opacity=".6"/><stop offset=".35" stop-color="${PALETTE[color]}" stop-opacity=".2"/><stop offset="1" stop-color="${PALETTE[color]}" stop-opacity="0"/></radialGradient>
    <radialGradient id="core-${color}" cx=".36" cy=".34" r=".72"><stop offset="0" stop-color="#fff"/><stop offset=".5" stop-color="${PALETTE[color]}"/><stop offset="1" stop-color="${PALETTE[color]}"/></radialGradient>
    <marker id="arrow-${color}" viewBox="0 0 8 8" refX="7.2" refY="4" markerWidth="7" markerHeight="7" markerUnits="userSpaceOnUse" orient="auto"><path d="M0 0.6 L8 4 L0 7.4 Z" fill="${PALETTE[color]}"/></marker>`).join('');
  const onPath = edge => path.has(edge.source) && path.has(edge.target);
  const room = layout.columns.length > 1 ? layout.columns[1].x - layout.columns[0].x - 12 : layout.width - 24;
  const guides = layout.columns.map((column, i) => {
    const roles = column.roles.map(humanizeRole);
    const full = roles.join(' · ');
    const fit = Math.max(40, i ? room : room + 4);
    const text = roles.length > 1 && fitText(full, fit, 11) !== full ? fitText(`${roles[0]} +${roles.length - 1}`, fit, 11) : fitText(full, fit, 11);
    return `<line class="kg-guide" x1="${column.x}" x2="${column.x}" y1="28" y2="${height - 4}"/><text class="kg-col" x="${column.x - (i ? 0 : 8)}" y="16" text-anchor="${i ? 'middle' : 'start'}">${escape(text)}</text>`;
  }).join('');
  const gradients = layout.edges.map(({ edge }) => `<linearGradient id="edge-${edge.id}" gradientUnits="userSpaceOnUse" x1="${edge.source.x}" y1="${edge.source.y}" x2="${edge.target.x === edge.source.x ? edge.source.x + 1 : edge.target.x}" y2="${edge.target.y}"><stop offset="0" stop-color="${PALETTE[edge.source.color]}"/><stop offset="1" stop-color="${PALETTE[edge.target.color]}"/></linearGradient>`).join('');
  const highlightPath = layout.edges.filter(({ edge }) => onPath(edge)).map(({ d }) => `<path class="kg-path" d="${d}"/>`).join('');
  const edges = layout.edges.map(({ edge, d }) => `<path class="kg-edge${onPath(edge) ? ' on-path' : ''}" d="${d}" stroke="url(#edge-${edge.id})" stroke-width="${Math.round((1.1 + Math.min(1.8, 0.45 * (edge.rows.length - 1))) * 10) / 10}" marker-end="url(#arrow-${edge.target.color})"/>`).join('');
  // Relationship labels start where the Studio puts them (below the edge midpoint); the render moves one along its edge
  // only if it would overlap an entity name or another label.
  const rels = layout.labelled ? layout.edges.map(({ edge, d, mid }) => {
    const text = fitText(edge.relation, layout.relWidth, 10.5);
    const spots = [[mid[0], mid[1] + 13], ...[0.5, 0.4, 0.6, 0.3, 0.7].flatMap(t => { const [x, y] = along(d, t); return [[x, y + 13], [x, y - 5]]; })];
    return text.length >= Math.min(6, edge.relation.length)
      ? `<text class="kg-rel" x="${spots[0][0]}" y="${spots[0][1]}" text-anchor="middle" data-spots="${spots.map(spot => spot.join(',')).join(';')}">${escape(text)}</text>` : '';
  }).join('') : '';
  const last = layout.columns.length - 1;
  const nodes = layout.columns.flatMap((column, c) => column.nodes.map(node => {
    const above = c < last && !node.compact;
    const label = fitText(node.value, column.labelWidth, 11.5);
    if (label !== node.value) fail(`entity name would be truncated: ${node.value}`);
    return `<g transform="translate(${node.x} ${node.y})"><circle class="kg-halo" r="${Math.round(node.r * 36) / 10}" fill="url(#glow-${node.color})"/>
      <circle class="kg-core" r="${node.r}" fill="url(#core-${node.color})" stroke="${PALETTE[node.color]}"/>${path.has(node) ? `<circle class="kg-ring" r="${Math.round((node.r + 4.5) * 10) / 10}"/>` : ''}</g>
      <text class="kg-label${path.has(node) ? ' on-path' : ''}" x="${Math.round((node.x + node.r + (above ? 4 : 7)) * 10) / 10}" y="${Math.round((node.y + (above ? -6 : 4)) * 10) / 10}">${escape(label)}</text>`;
  })).join('');
  return `<svg class="kg-svg" width="${Math.round(width)}" height="${Math.round(height * scale)}" viewBox="0 0 ${layout.width} ${height}" aria-hidden="true">
    <defs>${defs}${gradients}</defs>${guides}${highlightPath}${edges}${rels}${nodes}</svg>`;
}

function graphHero() {
  const { entry, result, takeaway, reviewed, rankOf } = example(
    'en|S08|Which customer support case involves a production lot that current recall guidance says to isolate, and which incident affects that lot?',
    'Missing connection');
  // The support case, lot, isolation guidance and incident that the reviewed takeaway says AFTER joins in a cited row.
  const PATH_ROLES = ['supportCase', 'lot', 'policy', 'incident'];
  const EXCERPTS = {
    'POL-RECALL-v2': ['Isolate only LOT-2407-A and LOT-2407-B, stop use and contact support for assessment.'],
    'INC-2026-017': ['Affected product lineage is DRILL-1001 → BAT-18V-A → CELL-B17.'],
    'CASE-001': ['DRILL-1001 with BAT-18V-A, LOT-2407-A, stopped charging after 45 days.'],
  };
  const [request, ...more] = result.baseline.apiLog.map(call => call.request.body);
  if (more.length || request?.queryType !== 'semantic' || !request.vectorQueries?.length) fail('BEFORE is no longer one semantic hybrid search');
  if (result.enhanced.kind !== 'graph') fail('AFTER is not an entity graph result');
  const statements = result.enhanced.graph.statements.filter(statement => statement.outcome === 'rows');
  if (statements.length !== 1) fail('expected one graph statement with rows');
  const [statement] = statements;
  if (!statement.rows.every(row => row.sources?.length)) fail('a returned graph row has no citations');
  const model = entityGraphModel(statement) ?? fail('the graph statement has no drawable rows');
  const layout = layoutEntityGraph(model, GRAPH_LAYOUT_WIDTH);
  if (!layout.labelled) fail('the graph layout no longer labels every relationship');
  const path = new Set(model.nodes.filter(node => PATH_ROLES.includes(node.role)));
  if (path.size !== PATH_ROLES.length) fail('the reviewed connection is not one entity per role');
  for (const node of path) if (node.role !== 'policy' && !takeaway.text.includes(node.value)) fail(`the reviewed takeaway does not name ${node.value}`);
  const passages = arm => result[arm].hits.map(hit => {
    const spans = reviewed(arm, hit);
    return card(arm, hit, spans.length ? highlight(excerpt(hit.snippet, EXCERPTS[hit.id]), spans) : null);
  }).join('');
  const caption = `Drawn from the ${plural(model.rowCount, 'row')} Foundry IQ returned: ${plural(model.nodes.length, 'entity', 'entities')} and ${plural(model.edges.length, 'relationship')}.`;
  return `${band({ scenario: 'Entity graph search', query: entry.query, same: ['Same question', 'same Zava data'], wrap: true })}
  <section class="duo">
    <div class="arm baseline">${head('baseline', 'Source-document retrieval', verdict(false, takeaway.label))}
      <div class="plan baseline"><b>One search</b> Semantic hybrid search returns ${plural(result.baseline.hits.length, 'separate passage')}.</div>
      ${passages('baseline')}</div>
    <div class="arm enhanced">${head('enhanced', 'Foundry IQ entity graph', verdict(true, `Joined in ${plural(model.rowCount, 'cited row')}`))}
      <div class="kg-stage" data-graph>${graphSvg(model, layout, path, 760)}<p class="kg-cap"><span>${escape(caption)}</span><span class="kg-key"><i class="swatch"></i>Reviewed connection</span></p></div>
      ${passages('enhanced')}</div>
  </section>`;
}

const css = `
*{box-sizing:border-box;margin:0}
html,body{width:${WIDTH}px;height:${HEIGHT}px;overflow:hidden}
body{background:#f5f6f8;color:#1f2328;font:20px/1.4 "Segoe UI",system-ui,-apple-system,sans-serif}
i{font-style:normal;color:#8c959f;margin:0 10px}
mark{background:#cdeed8;color:#133f24;border-radius:4px;padding:0 3px;box-decoration-break:clone;-webkit-box-decoration-break:clone}
.frame{width:${WIDTH}px;height:${HEIGHT}px;padding:26px 30px 20px;border:1px solid #d0d7de;display:flex;flex-direction:column;gap:16px}
.frame>*{flex:none}
.band{position:relative;overflow:hidden;border-radius:20px;padding:18px 26px 20px;background:linear-gradient(110deg,#d9bce2,#fffaff 78%);border:1px solid #e0cce8;display:grid;grid-template-columns:1fr auto;grid-template-rows:auto auto;column-gap:22px;row-gap:12px;align-items:center}
.band:after{content:"";position:absolute;z-index:0;width:360px;height:360px;right:-90px;top:-210px;border-radius:50%;background:#dfc4e9aa}
.band>*{position:relative;z-index:1}
.eyebrow{display:flex;align-items:center;font-size:19px;color:#4a2f57;letter-spacing:.2px}
.eyebrow img{width:30px;height:30px;margin-right:12px}
.eyebrow b{font-weight:700;color:#1f2328}
.same{grid-row:1;grid-column:2;justify-self:end;font-size:18px;color:#4a2f57;background:#ffffffc0;border:1px solid #e0cce8;border-radius:999px;padding:5px 16px}
.ask{grid-column:1/-1;display:flex;align-items:center;gap:16px;background:#fff;border:1px solid #d0d7de;border-radius:14px;padding:12px 22px;font-size:34px;line-height:1.25;font-weight:600;white-space:nowrap;overflow:hidden;box-shadow:0 4px 14px #4a2f5714}
.ask svg{width:32px;height:32px;flex:none;color:#545e69}
.ask span{overflow:hidden}
.band.wrap{padding:14px 26px 16px;row-gap:10px}
.band.wrap .ask{white-space:normal;font-size:28px;padding:10px 22px}
.head{display:flex;align-items:center;justify-content:space-between;gap:16px;border-radius:14px;padding:9px 14px 9px 22px;color:#fff;background:linear-gradient(110deg,#2145b4,#172e85);box-shadow:0 9px 18px #172e8517}
.head.enhanced{background:linear-gradient(110deg,#8e4fa3,#6c3d79);box-shadow:0 9px 18px #6c3d7917}
.head small{display:block;font-size:14px;font-weight:700;letter-spacing:2.4px;opacity:.85}
.head h2{font-size:29px;font-weight:400;line-height:1.2;white-space:nowrap}
.verdict{display:flex;align-items:center;gap:10px;background:#fff;border-radius:999px;padding:7px 18px 7px 8px;font-size:23px;font-weight:700;white-space:nowrap}
.verdict .mark-icon{display:grid;place-items:center;width:32px;height:32px;border-radius:50%;color:#fff;font-size:19px}
.verdict.bad{color:#a4262c}.verdict.bad .mark-icon{background:#a4262c}
.verdict.good{color:#0e7a0d}.verdict.good .mark-icon{background:#0e7a0d}
.plan{background:#fff;border:1px solid #e4e7eb;border-left:5px solid #2145b4;border-radius:12px;padding:10px 16px;font-size:19px;line-height:1.4;color:#334155}
.plan.enhanced{border-left-color:#8a579d}
.plan b{color:#172e85;margin-right:6px}
.plan.enhanced b{color:#6c3d79}
.plan code{display:block;margin-top:5px;font:16.5px/1.4 "Cascadia Mono",Consolas,ui-monospace,monospace;color:#1f2328;background:#f6f0f8;border:1px solid #e0cce8;border-radius:8px;padding:5px 10px}
.compare{flex:1 0 auto;display:grid;grid-template-columns:1fr 1fr;grid-template-rows:auto auto auto auto auto;column-gap:24px}
.arm{grid-row:1/-1;display:grid;grid-template-rows:subgrid;row-gap:10px;padding:10px;border-radius:18px;border:1px solid #d0d7de;background:#fbfcfd}
.arm.enhanced{border:2px solid #8a579d;background:#fffaff}
.card{background:#fff;border:1px solid #e4e7eb;border-radius:14px;padding:10px 18px 11px;box-shadow:0 2px 6px #1f23280d;overflow:hidden}
.card.answer{border:2px solid #0e7a0d;box-shadow:0 0 0 4px #0e7a0d1f}
.card-top{display:flex;align-items:center;gap:12px;margin-bottom:5px}
.card-top:last-child{margin-bottom:0}
.card h3{font-size:25px;font-weight:700;line-height:1.3;flex:1;min-width:0}
.card p{font-size:21px;line-height:1.38;color:#334155}
.rank{flex:none;font-size:19px;font-weight:700;border-radius:8px;padding:1px 9px;background:#e8eefc;color:#172e85}
.rank.enhanced{background:#f3e8f7;color:#6c3d79}
.move{flex:none;font-size:19px;font-weight:700;border-radius:999px;padding:2px 12px;white-space:nowrap}
.move.up{background:#dff3e4;color:#0b5a0a}
.move.same{background:#eceef1;color:#545e69}
.move.down{background:#fdf3f4;color:#a4262c}
footer{display:flex;justify-content:space-between;align-items:center;font-size:18px;color:#545e69;padding:0 6px}
footer .cta b{color:#0f5fa8}
.ladder{flex:1 0 auto;display:grid;grid-template-rows:auto auto auto;row-gap:14px;align-content:start}
.ladder .head h2{font-size:26px}
.legend{align-self:center;justify-self:center;display:grid;gap:4px;font-size:16px;color:#545e69}
.legend span{display:flex;align-items:center;gap:8px}
.legend span:before{content:"";width:34px;height:0;border-top:var(--w) solid var(--c);border-radius:3px}
.list{list-style:none;padding:0}
.list li{height:47px;display:flex;align-items:center;gap:12px;padding:0 12px;border-radius:10px;font-size:21px}
.list li .title{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.list li.reviewed .title{background:#cdeed8;color:#133f24;border-radius:4px;padding:0 4px}
.list li.answer{font-weight:700;box-shadow:inset 0 0 0 2px #0e7a0d;background:#fff}
.list.baseline li{flex-direction:row-reverse}
.links path{fill:none;stroke-linecap:round}
.links .answer{stroke:#0e7a0d;stroke-width:6}
.links .up{stroke:#8a579d;stroke-width:3}
.links .down,.links .same{stroke:#aab3bd;stroke-width:2}
.plan.wide{grid-column:1/-1;display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.plan.wide code{display:inline-block;margin-top:0}
.duo{flex:1 0 auto;display:grid;grid-template-columns:680px 1fr;column-gap:24px}
.duo .arm{grid-row:auto;display:flex;flex-direction:column;gap:9px}
.duo .head h2{font-size:27px}
.duo .plan{padding:8px 16px}
.duo .card{padding:8px 16px 9px}
.duo .card h3{font-size:22px}
.duo .card p{font-size:19.5px;line-height:1.36}
.duo .rank{font-size:17px}
.kg-stage{border:1px solid #e4e7eb;border-radius:12px;padding:6px 10px 8px;background:radial-gradient(70% 90% at 12% 0%,#efe6f8,transparent 70%),radial-gradient(60% 80% at 100% 100%,#e3f2f8,transparent 70%),radial-gradient(circle,#8a579d1f 1px,transparent 1.4px) 0 0/18px 18px,#fcfbfe}
.kg-svg{display:block;margin:0 auto;font-family:"Segoe UI",system-ui,-apple-system,sans-serif}
.kg-guide{stroke:#8a579d33;stroke-width:1;stroke-dasharray:2 5}
.kg-col{font-size:11px;font-weight:600;fill:#5d6670}
.kg-edge{fill:none;stroke-linecap:round;opacity:.6}
.kg-edge.on-path{opacity:1}
.kg-path{fill:none;stroke:#a8e7b6;stroke-width:8;stroke-linecap:round}
.kg-label,.kg-rel{paint-order:stroke;stroke:#fcfbfe;stroke-width:3px;stroke-linejoin:round}
.kg-label{font-size:11.5px;font-weight:500;fill:#1f2328}
.kg-label.on-path{font-weight:700}
.kg-rel{font-size:10.5px;font-style:italic;fill:#5d6670}
.kg-halo{opacity:.5}
.kg-core{stroke-width:1;stroke-opacity:.9}
.kg-ring{fill:none;stroke:#0e7a0d;stroke-width:1.5}
.kg-cap{display:flex;justify-content:space-between;align-items:center;gap:12px;font-size:16px;color:#545e69;padding:2px 4px 0}
.kg-key{display:flex;align-items:center;gap:8px;white-space:nowrap}
.kg-key .swatch{display:inline-block;width:34px;height:10px;margin:0;border-radius:6px;background:#a8e7b6}
`;

async function render(browser, variant, out) {
  const body = variant === 'graph' ? graphHero() : agenticHero(variant);
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><style>${css}</style></head><body><div class="frame">${body}${footer}</div></body></html>`;
  const page = await browser.newPage({ viewport: { width: WIDTH, height: HEIGHT }, deviceScaleFactor: 1 });
  try {
    await page.setContent(html, { waitUntil: 'load' });
    await page.evaluate(() => document.fonts.ready);
    const problems = await page.evaluate(() => {
      const found = [];
      const box = el => el.getBoundingClientRect();
      const hit = (a, b, pad = 2) => a.left < b.right + pad && b.left < a.right + pad && a.top < b.bottom + pad && b.top < a.bottom + pad;
      for (const svg of document.querySelectorAll('.kg-svg')) {
        const fixed = [...svg.querySelectorAll('.kg-label, .kg-core, .kg-col')].map(box);
        const names = [...svg.querySelectorAll('.kg-label')].map(box);
        if (names.some((a, i) => names.slice(i + 1).some(b => hit(a, b, 0)))) found.push('entity names overlap');
        const placed = [];
        for (const rel of svg.querySelectorAll('.kg-rel')) {
          const spot = rel.dataset.spots.split(';').find(value => {
            const [x, y] = value.split(',');
            rel.setAttribute('x', x);
            rel.setAttribute('y', y);
            return ![...fixed, ...placed].some(other => hit(box(rel), other));
          });
          if (spot) placed.push(box(rel)); else found.push(`relationship label overlaps: ${rel.textContent}`);
        }
      }
      const frame = document.querySelector('.frame');
      if ([...frame.children].at(-1).getBoundingClientRect().bottom > innerHeight - 8) found.push('the layout is taller than the image');
      const inside = (el, box) => { const r = el.getBoundingClientRect(); return r.left >= box.left - 1 && r.right <= box.right + 1 && r.top >= box.top - 1 && r.bottom <= box.bottom + 1; };
      for (const el of document.querySelectorAll('.band > *, .head > *, .card > *, .plan > *, .duo .arm > *, .kg-stage > *'))
        if (!inside(el, el.parentElement.getBoundingClientRect())) found.push(`text overflows its box: ${el.textContent.trim().slice(0, 40)}`);
      for (const el of document.querySelectorAll('.head h2, .card h3, .kg-cap'))
        if (el.getBoundingClientRect().height > parseFloat(getComputedStyle(el).lineHeight || 0) * 1.5 + 8) found.push(`title wraps: ${el.textContent.trim().slice(0, 40)}`);
      const question = document.querySelector('.ask span');
      if (question.getBoundingClientRect().height > parseFloat(getComputedStyle(question).lineHeight) * 2.2) found.push('the question needs more than two lines');
      for (const el of document.querySelectorAll('[data-fit], .list .title, .plan code'))
        if (el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1) found.push(`text is clipped: ${el.dataset.fit ?? el.textContent}`);
      return found;
    });
    if (problems.length) fail(`${variant}: ${problems.join('; ')}`);
    const path = resolve(fileURLToPath(root), out);
    await page.screenshot({ path, type: 'png' });
    const bytes = statSync(path).size;
    if (bytes > MAX_BYTES) fail(`${out} is ${bytes} bytes, over ${MAX_BYTES}`);
    console.log(`Wrote ${out} (${variant}, ${WIDTH}x${HEIGHT}, ${Math.round(bytes / 1024)} KiB)`);
  } finally {
    await page.close();
  }
}

const jobs = args.variant ? [[args.variant, args.out ?? OUTPUTS[args.variant]]] : [['cards', OUTPUTS.cards], ['graph', OUTPUTS.graph]];
const browser = await chromium.launch();
try {
  for (const [variant, out] of jobs) await render(browser, variant, out);
} finally {
  await browser.close();
}
