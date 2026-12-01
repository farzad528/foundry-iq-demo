// Screenshots the deployed Studio for the README. It drives the real page like a visitor (choose the scenario, set the
// execution mode, type an example question, select Search) and saves a cropped PNG of what the app rendered. It never
// edits the DOM or injects CSS or text: the only adjustments are viewport size, device pixel ratio and the crop.
// Live mode sends the question to Foundry IQ through the deployed app, exactly as a visitor's search does.
// Usage: node scripts/capture-readme-screenshots.mjs --scenario S07|S08 [--mode live|sample] [--out file.png]
//   [--base https://foundry-iq-demo-studio.azurewebsites.net] [--width 1120] [--scale 2] [--cards 3] [--full]
// --cards sets how many results per arm the crop must include; --full saves the whole page instead of the crop.
// Prints what was captured (URL, mode, status, top results) as JSON so the README alt text can describe it.
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { chromium } from 'playwright';

const EXAMPLES = {
  S07: "My drill's power brick croaked seven weeks in. Do I get my money back?",
  S08: 'Which customer support case involves a production lot that current recall guidance says to isolate, and which incident affects that lot?',
};
const { values: args } = parseArgs({ options: {
  scenario: { type: 'string' }, mode: { type: 'string', default: 'live' }, out: { type: 'string' },
  base: { type: 'string', default: 'https://foundry-iq-demo-studio.azurewebsites.net' },
  width: { type: 'string', default: '1120' }, height: { type: 'string', default: '2400' },
  scale: { type: 'string', default: '2' }, cards: { type: 'string', default: '3' }, full: { type: 'boolean', default: false },
} });
const query = EXAMPLES[args.scenario];
if (!query) throw new Error('--scenario must be S07 or S08');
if (!['live', 'sample'].includes(args.mode)) throw new Error('--mode must be live or sample');
const out = resolve(args.out ?? `readme-${args.scenario.toLowerCase()}-${args.mode}.png`);
const url = `${args.base}/?scenario=${args.scenario}`;
const viewport = { width: Number(args.width), height: Number(args.height) };
const deviceScaleFactor = Number(args.scale);
const cards = Number(args.cards);

const browser = await chromium.launch();
try {
  const context = await browser.newContext({ viewport, deviceScaleFactor, colorScheme: 'light', locale: 'en-US' });
  const page = await context.newPage();
  await page.goto(url, { waitUntil: 'networkidle' });
  await page.locator('#scenario').waitFor();
  await page.waitForFunction(id => document.querySelector('#scenario')?.value === id && !document.querySelector('#search')?.disabled, args.scenario);
  await page.click('#settings-toggle');
  await page.selectOption('#mode', args.mode);
  await page.click('#settings-toggle');
  await page.fill('#query', query);
  await page.keyboard.press('Escape');
  const started = new Date();
  const response = page.waitForResponse(item => item.url().includes('/api/demo/run'), { timeout: 70_000 });
  await page.click('#search');
  const run = await response;
  await page.locator('#results').waitFor({ state: 'visible', timeout: 70_000 });
  await page.waitForFunction(() => document.querySelector('#cancel')?.hidden !== false);
  // Park the pointer in the empty margin, then let the one-time highlight pulse and graph reveal finish.
  await page.mouse.move(viewport.width - 4, 4);
  await page.waitForTimeout(3500);

  const report = await page.evaluate(({ cards }) => {
    const text = el => el?.textContent.replace(/\s+/g, ' ').trim() ?? null;
    const arm = id => {
      const section = document.getElementById(id);
      return {
        heading: text(section.querySelector('.arm-heading')),
        plan: text(section.querySelector('.agentic-plan')),
        graph: !!section.querySelector('.kg-svg'),
        graphCaption: text(section.querySelector('.kg-caption')),
        hits: [...section.querySelectorAll('.card')].slice(0, cards).map(card => ({ title: text(card.querySelector('h3')), text: text(card).slice(0, 220),
          marks: [...card.querySelectorAll('.grounding-mark')].map(text) })),
      };
    };
    return { mode: document.querySelector('#mode').value, status: text(document.querySelector('#status')),
      title: text(document.querySelector('#results-title')), note: text(document.querySelector('#evidence-note')),
      error: document.querySelector('#error').hidden ? null : text(document.querySelector('#error')),
      baseline: arm('baseline'), enhanced: arm('enhanced') };
  }, { cards });

  // Crop: the page from the top (brand, scenario and industry, search) to just below the first `cards` results in each
  // arm (and the AFTER graph), at full viewport width. Within the next 220 px, the bottom edge goes where it cuts least
  // into a result card in the other arm (ideally through a card's top or bottom padding only).
  const columns = await page.evaluate(() => ['baseline', 'enhanced'].map(id => ({
    cards: [...document.querySelectorAll(`#${id} .card`)].map(card => { const r = card.getBoundingClientRect(); return [r.top + scrollY, r.bottom + scrollY]; }),
    graph: (box => box && box.bottom + scrollY)(document.querySelector(`#${id} .kg`)?.getBoundingClientRect()),
  })));
  const needed = Math.max(...columns.flatMap(column => [column.cards[Math.min(cards, column.cards.length) - 1]?.[1] ?? 0, column.graph ?? 0])) + 14;
  const depth = y => Math.max(0, ...columns.flatMap(column => column.cards.filter(([top, bottom]) => top < y && bottom > y)
    .map(([top, bottom]) => Math.min(y - top, bottom - y))));
  let edge = needed;
  for (let y = needed; y <= needed + 220; y++) if (depth(y) < depth(edge)) edge = y;
  const clip = args.full ? undefined : { x: 0, y: 0, width: viewport.width, height: Math.ceil(edge) };
  if (clip && clip.height > viewport.height) throw new Error('the crop is taller than the viewport; pass a larger --height');
  await page.screenshot({ path: out, clip, fullPage: args.full, animations: 'allow', caret: 'initial', type: 'png' });
  console.log(JSON.stringify({ out, url, finalUrl: page.url(), scenario: args.scenario, requestedMode: args.mode, query, capturedAt: started.toISOString(),
    viewport, deviceScaleFactor, clip, runStatus: run.status(), ...report }, null, 2));
  await context.close();
} finally {
  await browser.close();
}
