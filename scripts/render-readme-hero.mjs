// Renders the README hero image from the recorded Live S07 agentic-search run on the Zava demo store.
// Every title, snippet, rank, highlight and sub-query comes from config/studio-recorded.json and config/studio-notes.json;
// long snippets are only shortened with an ellipsis, and the render fails if any text would be reworded or clipped.
// Usage: node scripts/render-readme-hero.mjs [--variant cards|ladder] [--out docs/images/readme-hero-agentic.png]
// Needs the development Playwright Chromium (npx playwright install chromium); layout targets the Segoe UI system font.
import { readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { chromium } from 'playwright';

const root = new URL('../', import.meta.url);
const read = path => readFileSync(new URL(path, root), 'utf8');
const { values: args } = parseArgs({ options: {
  variant: { type: 'string', default: 'cards' },
  out: { type: 'string', default: 'docs/images/readme-hero-agentic.png' },
} });
if (!['cards', 'ladder'].includes(args.variant)) throw new Error('--variant must be cards or ladder');

const KEY = "en|S07|My drill's power brick croaked seven weeks in. Do I get my money back?";
const ANSWER = 'POL-DEF-2026-02'; // The defective-goods process named by the reviewed "Buried evidence" takeaway.
const SHOWN = 3;
const WIDTH = 1600;
const HEIGHT = 900;
const MAX_BYTES = 400 * 1024;
const APP_HOST = 'foundry-iq-demo-studio.vercel.app';
// Verbatim pieces of recorded snippets too long for a card, joined with an ellipsis; other snippets are shown whole.
const EXCERPTS = {
  'POL-RECALL-v2': ['Current battery failures recall policy: isolate only LOT-2407-A and LOT-2407-B, stop use, contact support for assessment'],
  'POL-DEF-2026-02': ['Defective battery goods after 45 days are not automatically refused: contact support for assessment with receipt, serial number and battery lot.', 'not an automatic refund.'],
  'WAR-BAT-2026-01': ['Coverage is 12 months for manufacturing defects; excludes water damage, misuse and normal wear.'],
};

const fail = message => { throw new Error(`render-readme-hero: ${message}`); };
const escape = text => String(text).replace(/[&<>"]/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[char]);

const excerpt = (snippet, parts = [snippet]) => {
  let text = '';
  let at = 0;
  for (const part of parts) {
    const found = snippet.indexOf(part, at);
    if (found < 0) fail(`excerpt is not verbatim from the recorded snippet: ${part}`);
    if (found > at) text += text ? ' … ' : '…';
    else if (text) text += ' ';
    text += part;
    at = found + part.length;
  }
  return at < snippet.length ? `${text}…` : text;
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
const entry = recorded.entries[KEY] ?? fail('the recorded S07 example is missing');
const { result } = entry;
if (result.executionStatus !== 'success') fail('the recorded run did not succeed');
const takeaway = notes.entries[KEY]?.[String(entry.topK)];
if (takeaway?.label !== 'Buried evidence') fail('the reviewed takeaway no longer says the answer was buried');
const agentic = result.enhanced.trace.configuration.agenticSearch;
if (agentic?.model !== 'microsoft-retriever-1' || !agentic.subQueries?.length) fail('the AFTER arm is not a Microsoft Retriever 1 run with sub-queries');
for (const arm of ['baseline', 'enhanced']) {
  if (result[arm].hits.some((hit, index) => hit.rank !== index + 1)) fail(`${arm} ranks are not sequential`);
}
const rankOf = (arm, id) => result[arm].hits.find(hit => hit.id === id)?.rank;
const reviewed = (arm, hit) => notes.highlights[KEY]?.[arm]?.find(item => item.id === hit.id && item.rank === hit.rank)?.spans ?? [];
const arms = Object.fromEntries(['baseline', 'enhanced'].map(arm => [arm, {
  total: result[arm].hits.length,
  answerRank: rankOf(arm, ANSWER) ?? fail(`${arm} did not return the answer document`),
  hits: result[arm].hits,
  top: result[arm].hits.slice(0, SHOWN).map(hit => ({
    ...hit,
    html: highlight(excerpt(hit.snippet, EXCERPTS[hit.id]), reviewed(arm, hit)),
    from: rankOf('baseline', hit.id),
  })),
}]));
const before = arms.baseline;
const after = arms.enhanced;
if (!(after.answerRank < before.answerRank)) fail('AFTER no longer ranks the answer above BEFORE');
const subQueries = agentic.subQueries.map(item => item.search);
const subQueryLabel = `${subQueries.length} follow-up sub-quer${subQueries.length === 1 ? 'y' : 'ies'}`;

const icon = `data:image/svg+xml;base64,${Buffer.from(read('assets/foundry.svg')).toString('base64')}`;
const search = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5" fill="none" stroke="currentColor" stroke-width="2.2"/><path d="m15.5 15.5 5 5" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/></svg>';
const verdict = (good, text) => `<div class="verdict ${good ? 'good' : 'bad'}"><span class="mark-icon">${good ? '✓' : '✗'}</span>${escape(text)}</div>`;
const verdicts = {
  baseline: verdict(false, `Answer buried at #${before.answerRank}`),
  enhanced: verdict(true, `Answer at #${after.answerRank}`),
};
const heads = {
  baseline: ['BEFORE', 'Single-pass retrieval'],
  enhanced: ['AFTER', 'Single-index agentic retrieval'],
};
const head = arm => `<div class="head ${arm}"><div><small>${heads[arm][0]}</small><h2>${heads[arm][1]}</h2></div>${verdicts[arm]}</div>`;
const plans = {
  baseline: `<div class="plan baseline"><b>Single pass</b> One hybrid search, keyword and vector, on the question exactly as typed. No follow-up searches.</div>`,
  enhanced: `<div class="plan enhanced"><b>Microsoft Retriever 1</b> issued ${subQueryLabel}:${subQueries.map(query => `<code>${escape(query)}</code>`).join('')}</div>`,
};
const movement = hit => {
  if (hit.from === hit.rank) return `<span class="move same">= #${hit.rank}</span>`;
  if (!hit.from) return '<span class="move new">new</span>';
  return `<span class="move ${hit.from > hit.rank ? 'up' : 'down'}">${hit.from > hit.rank ? '▲' : '▼'} #${hit.from} → #${hit.rank}</span>`;
};
const card = (arm, hit) => `<article class="card${hit.id === ANSWER ? ' answer' : ''}" data-fit="${escape(hit.id)}">
  <div class="card-top"><span class="rank ${arm}">#${hit.rank}</span><h3>${escape(hit.title)}</h3>${arm === 'enhanced' ? movement(hit) : ''}</div>
  <p>${hit.html}</p></article>`;

const band = `<header class="band">
  <div class="eyebrow"><img src="${icon}" alt=""><b>Foundry IQ</b><i>·</i>Agentic search<i>·</i>Zava demo store</div>
  <div class="ask" data-fit="question">${search}<span>${escape(entry.query)}</span></div>
  <div class="same">Same question<i>·</i>same index<i>·</i>${args.variant === 'cards' ? `top ${SHOWN} of ${entry.topK} per side` : 'every result returned'}</div>
</header>`;
const footer = `<footer><span>Recorded Live run<i>·</i>Zava synthetic demo store<i>·</i>${escape(recorded.recordedAt)}<i>·</i><mark>Green</mark> = reviewed evidence</span>
  <span class="cta">Try it → <b>${APP_HOST}</b></span></footer>`;

const cardsBody = () => `<section class="compare">
  <div class="arm baseline">${head('baseline')}${plans.baseline}${before.top.map(hit => card('baseline', hit)).join('')}</div>
  <div class="arm enhanced">${head('enhanced')}${plans.enhanced}${after.top.map(hit => card('enhanced', hit)).join('')}</div>
</section>`;

const ROW = 47;
const LINK_W = 260;
const ladderBody = () => {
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
  return `<section class="ladder">
    ${head('baseline')}<div class="legend"><span style="--c:#0e7a0d;--w:6px">The answer</span><span style="--c:#8a579d;--w:3px">Moved up</span><span style="--c:#aab3bd;--w:2px">Moved down or same</span></div>${head('enhanced')}
    <ol class="list baseline">${rows('baseline')}</ol>
    <svg class="links" viewBox="0 0 ${LINK_W} ${height}" width="${LINK_W}" height="${height}" aria-hidden="true">${lines}</svg>
    <ol class="list enhanced">${rows('enhanced')}</ol>
    <div class="plan enhanced wide"><b>Microsoft Retriever 1</b> issued ${subQueryLabel}:${subQueries.map(query => `<code>${escape(query)}</code>`).join('')}</div>
  </section>`;
};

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
.head{display:flex;align-items:center;justify-content:space-between;gap:16px;border-radius:14px;padding:9px 14px 9px 22px;color:#fff;background:linear-gradient(110deg,#2145b4,#172e85);box-shadow:0 9px 18px #172e8517}
.head.enhanced{background:linear-gradient(110deg,#8e4fa3,#6c3d79);box-shadow:0 9px 18px #6c3d7917}
.head small{display:block;font-size:14px;font-weight:700;letter-spacing:2.4px;opacity:.85}
.head h2{font-size:29px;font-weight:400;line-height:1.2}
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
.ladder{flex:1 0 auto;display:grid;grid-template-columns:1fr ${LINK_W}px 1fr;grid-template-rows:auto auto auto;row-gap:14px;align-content:start}
.ladder .head h2{font-size:26px}
.legend{align-self:center;justify-self:center;display:grid;gap:4px;font-size:16px;color:#545e69}
.legend span{display:flex;align-items:center;gap:8px}
.legend span:before{content:"";width:34px;height:0;border-top:var(--w) solid var(--c);border-radius:3px}
.list{list-style:none;padding:0}
.list li{height:${ROW}px;display:flex;align-items:center;gap:12px;padding:0 12px;border-radius:10px;font-size:21px}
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
`;

const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><style>${css}</style></head>
<body><div class="frame">${band}${args.variant === 'cards' ? cardsBody() : ladderBody()}${footer}</div></body></html>`;

const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: WIDTH, height: HEIGHT }, deviceScaleFactor: 1 });
  await page.setContent(html, { waitUntil: 'load' });
  await page.evaluate(() => document.fonts.ready);
  const problems = await page.evaluate(() => {
    const out = [];
    const frame = document.querySelector('.frame');
    const last = [...frame.children].at(-1).getBoundingClientRect();
    if (last.bottom > innerHeight - 8) out.push('the layout is taller than the image');
    const inside = (el, box) => { const r = el.getBoundingClientRect(); return r.left >= box.left - 1 && r.right <= box.right + 1 && r.top >= box.top - 1 && r.bottom <= box.bottom + 1; };
    for (const el of document.querySelectorAll('.band > *, .head > *, .card > *, .plan > *'))
      if (!inside(el, el.parentElement.getBoundingClientRect())) out.push(`text overflows its box: ${el.textContent.trim().slice(0, 40)}`);
    for (const el of document.querySelectorAll('.head h2, .card h3'))
      if (el.getBoundingClientRect().height > parseFloat(getComputedStyle(el).lineHeight) * 1.5) out.push(`title wraps: ${el.textContent.trim()}`);
    for (const el of document.querySelectorAll('[data-fit], .list .title, .plan code'))
      if (el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1) out.push(`text is clipped: ${el.dataset.fit ?? el.textContent}`);
    return out;
  });
  if (problems.length) fail(problems.join('; '));
  const out = resolve(fileURLToPath(root), args.out);
  await page.screenshot({ path: out, type: 'png' });
  const bytes = statSync(out).size;
  if (bytes > MAX_BYTES) fail(`${args.out} is ${bytes} bytes, over ${MAX_BYTES}`);
  console.log(`Wrote ${args.out} (${args.variant}, ${WIDTH}x${HEIGHT}, ${Math.round(bytes / 1024)} KiB)`);
} finally {
  await browser.close();
}
