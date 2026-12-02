import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright';
import { createLocalServer } from './serve.mjs';
import { story } from '../assets/studio-guide.mjs';

// Runs against the built public app (npm run build without private bindings): recorded Zava Sample in five languages, Live off.
// Every example list shows the scenario's curated presets.
const shownPresets = scenario => scenario.demoPresets;
// Document language lives in the header settings panel.
async function chooseLanguage(page, language) {
  await page.locator('#profile-button').click();
  await page.locator('#menu-settings').click();
  await page.locator(`input[name="document-language"][value="${language}"]`).check();
  await page.keyboard.press('Escape');
}

test('studio desktop/mobile comparisons, keyboard, reset and late response isolation', { timeout: 180000 }, async () => {
  const server = await createLocalServer({ env: {} });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const serverEnv = { PUBLIC_ORIGIN: `http://127.0.0.1:${server.address().port}` };
  const browser = await chromium.launch(process.env.PLAYWRIGHT_CHANNEL ? { channel: process.env.PLAYWRIGHT_CHANNEL } : {});
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, hasTouch: true });
  page.setDefaultTimeout(15000);
  const errors = [];
  let runs = 0, prepares = 0;
  page.on('request', request => {
    const path = new URL(request.url()).pathname;
    if (path === '/api/demo/run') runs++;
    if (path === '/api/demo/prepare') prepares++;
  });
  page.on('pageerror', error => errors.push(error.message));
  try {
    const catalog = await (await page.request.get(serverEnv.PUBLIC_ORIGIN + '/api/scenarios')).json();
    const agentic = catalog.scenarios.find(item => item.id === 'S07');
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'canShare', { value: () => true });
      Object.defineProperty(navigator, 'share', { value: async data => { document.documentElement.dataset.shared = data.url; } });
    });
    await page.goto(serverEnv.PUBLIC_ORIGIN, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.querySelector('#scenario').options.length === 11);
    assert.equal(await page.locator('#scenario').inputValue(), 'S07');
    assert.equal(await page.locator('#scenario optgroup').first().getAttribute('label'), 'Answer a question with several parts');
    assert.deepEqual(await page.locator('#scenario optgroup').last().locator('option').evaluateAll(options => options.map(o => o.value)), ['S01', 'S02', 'S03']);
    assert.equal(await page.locator('#demo-title').textContent(), 'Agentic search');
    assert.equal(await page.locator('#query').inputValue(), agentic.sampleQuery);
    assert.equal(await page.locator('input[name="document-language"][value="en"]').isChecked(), true);
    assert.equal(await page.locator('#mode').inputValue(), 'sample');
    assert.match(await page.locator('#mode-help').textContent(), /Recorded Live responses captured/);
    assert.equal(await page.locator('#results').isVisible(), false);
    await page.locator('#query').click();
    assert.deepEqual(await page.locator('#query-suggestions [role=option]').allTextContents(), agentic.demoPresets.map(preset => preset.label));
    await page.locator('#query').press('Escape');
    await page.locator('#share').click();
    assert.equal(await page.locator('html').getAttribute('data-shared'), 'https://aka.ms/foundryiq-demo');
    assert.equal(await page.locator('#feature-lines dt').count(), 4);
    await page.locator('#feature-guide summary').click();
    assert.equal(await page.locator('#feature-lines').isVisible(), false);
    await page.locator('#feature-guide summary').click();
    await page.locator('#story-toggle').click();
    for (const [index, step] of story.entries()) {
      await page.locator('#story-steps button').nth(index).click();
      assert.equal(await page.locator('#scenario').inputValue(), step.id);
      assert.equal(await page.locator('#query').inputValue(), step.query);
      assert.equal(await page.locator('#mode').inputValue(), 'sample');
      assert.equal(await page.locator('#story-steps [aria-current=step]').textContent(), step.label);
      assert.match(await page.locator('#status').textContent(), /Select Search to compare/);
    }
    await page.locator('#story-toggle').click();
    assert.equal(await page.locator('#story-body').isVisible(), false);
    assert.equal(runs, 0, 'the full story remains click-to-search');

    for (const id of ['S01', 'S08']) {
      const link = `${serverEnv.PUBLIC_ORIGIN}/?scenario=${id}`;
      await page.goto(link, { waitUntil: 'domcontentloaded' });
      await page.waitForFunction(expected => document.querySelector('#scenario').value === expected, id);
      assert.equal(await page.locator('#demo-title').textContent(), catalog.scenarios.find(item => item.id === id).title);
      await page.locator('#share').click();
      assert.equal(await page.locator('html').getAttribute('data-shared'), link);
    }

    // The public build omits industries; supply catalogs to exercise the actual switch and missing-S07 fallback.
    const industries = [{ id: 'zava', label: 'Zava' }, { id: 'healthcare', label: 'Healthcare' }, { id: 'retail', label: 'Retail' }];
    const healthcareQuery = 'Which sources discuss kidney dosing?';
    await page.route('**/api/scenarios*', route => {
      const id = new URL(route.request().url()).searchParams.get('industry') || 'zava';
      const scenarios = catalog.scenarios.flatMap(scenario => {
        if (scenario.id !== 'S07') return [scenario];
        if (id === 'retail') return [];
        return [id === 'healthcare' ? { ...scenario, sampleQuery: healthcareQuery,
          liveAvailable: true, live: { available: true, status: 'actual_retrieval_verified' },
          demoPresets: [{ query: healthcareQuery, label: healthcareQuery }] } : scenario];
      });
      return route.fulfill({ json: { ...catalog, defaultMode: id === 'healthcare' ? 'live' : 'sample',
        industry: industries.find(item => item.id === id), industries, scenarios } });
    });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.selectOption('#industry', 'healthcare');
    await page.waitForFunction(query => document.querySelector('#query').value === query, healthcareQuery);
    assert.equal(await page.locator('#scenario').inputValue(), 'S07');
    assert.equal(await page.locator('#mode').inputValue(), 'live');
    assert.equal(await page.locator('#story').isVisible(), false);
    await page.locator('#share').click();
    assert.equal(await page.locator('html').getAttribute('data-shared'), `${serverEnv.PUBLIC_ORIGIN}/?industry=healthcare`);
    await page.selectOption('#scenario', 'S03');
    await page.locator('#reset').click();
    assert.equal(await page.locator('#scenario').inputValue(), 'S07');
    assert.equal(await page.locator('#query').inputValue(), '');
    await page.selectOption('#industry', 'retail');
    await page.waitForFunction(() => document.querySelector('#status').textContent.startsWith('Industry changed to Retail'));
    assert.equal(await page.locator('#scenario').inputValue(), 'S01', 'fall back to the catalog’s first scenario when S07 is absent');
    assert.equal(runs, 0, 'landing, deep links, switching and reset do not run a query');
    assert.equal(prepares, 0, 'no search preparation runs automatically');
    await page.unroute('**/api/scenarios*');
    await page.goto(serverEnv.PUBLIC_ORIGIN, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.querySelector('#scenario').value === 'S07');

    assert.equal(await page.locator('#count').inputValue(), '10');
    assert.equal(await page.locator('header.topbar').count(), 1);
    assert.equal(await page.locator('aside').count(), 0);
    assert.equal(await page.locator('#mode option[value=live]').textContent(), 'Live data');
    const selector = page.locator('#scenario-selector');
    await page.locator('#scenario').click();
    assert.equal(await selector.evaluate(el => getComputedStyle(el).outlineStyle), 'none');
    await page.waitForFunction(() => document.querySelector('#scenario').matches(':open'));
    await page.waitForTimeout(180);
    const expandedArrow = await selector.evaluate(el => getComputedStyle(el, '::after').transform);
    await page.mouse.click(30, 30);
    await page.waitForFunction(() => !document.querySelector('#scenario').matches(':open'));
    await page.waitForTimeout(180);
    assert.notEqual(await selector.evaluate(el => getComputedStyle(el, '::after').transform), expandedArrow);
    await page.locator('#scenario').evaluate(el => { el.blur(); el.focus(); });
    assert.equal(await selector.evaluate(el => getComputedStyle(el).outlineStyle), 'none');
    await page.keyboard.press('Tab');
    await page.keyboard.press('Shift+Tab');
    assert.equal(await selector.evaluate(el => getComputedStyle(el).outlineStyle), 'solid');
    await page.locator('#scenario').evaluate(el => { el.blur(); el.focus(); });
    assert.equal(await selector.evaluate(el => getComputedStyle(el).outlineStyle), 'solid');
    await page.keyboard.press('Alt+ArrowDown');
    await page.waitForFunction(() => document.querySelector('#scenario').matches(':open'));
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('#scenario').matches(':open'));
    await page.emulateMedia({ reducedMotion: 'reduce' });
    assert.equal(await selector.evaluate(el => getComputedStyle(el, '::after').transitionDuration), '0s');
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    for (let i = 1; i <= 11; i++) {
      const id = `S${String(i).padStart(2, '0')}`;
      await page.selectOption('#scenario', id);
      // The hero shows only the search type, and it follows the selected scenario.
      assert.equal(await page.locator('#demo-title').textContent(), catalog.scenarios.find(item => item.id === id).title);
      assert.equal(await page.locator('.intro .heading p').count(), 0);
      const before = runs;
      await page.locator('#query').click();
      assert.equal(await page.locator('#query').getAttribute('aria-expanded'), 'true');
      assert.equal(await page.locator('#query-suggestions [role=option]').count(), 4);
      const scenario = catalog.scenarios.find(item => item.id === id);
      const labels = await page.locator('#query-suggestions [role=option]').allTextContents();
      const shown = shownPresets(scenario);
      assert.deepEqual(labels.map(label => label.trim()), shown.map(preset => preset.label));
      const anchor = await page.locator('.query').evaluate(el => {
        // The list is anchored to the whole search box (leading icon included).
        const input = el.querySelector('.search-box').getBoundingClientRect();
        const list = el.querySelector('[role=listbox]').getBoundingClientRect();
        return { input, list };
      });
      assert.equal(anchor.input.x, anchor.list.x);
      assert.equal(anchor.input.width, anchor.list.width);
      assert.ok(anchor.list.y >= anchor.input.bottom);
      await page.locator('#query').press('ArrowDown');
      assert.ok(await page.locator('#query').getAttribute('aria-activedescendant'));
      await page.locator('#query').press('Enter');
      assert.equal(await page.locator('#query-suggestions').isVisible(), false);
      assert.equal(await page.locator('#query').inputValue(), shown[0].query);
      assert.equal(runs, before, `${id} selection must not run a query`);
      await page.locator('#query').click();
      await page.locator('#query').press('ArrowUp');
      await page.locator('#query').press('Enter');
      assert.equal(await page.locator('#query').inputValue(), shown[3].query);
      await page.locator('#query').click();
      await page.locator('#query-suggestions [role=option]').first().click();
      assert.equal(await page.locator('#query-suggestions').isVisible(), false);
      // Bundled example images load locally before Search; the recorded Sample replays that image's Live result.
      if (shown[0].image) await page.waitForFunction(() => document.querySelector('#status').textContent.includes('Bundled example image'));
      assert.equal(runs, before);
      const graphResponse = id === 'S08' ? page.waitForResponse('**/api/demo/run') : null;
      await page.locator('#query').press('Enter');
      await page.waitForFunction(() => document.querySelector('#status').textContent === 'Comparison complete.');
      assert.equal(await page.locator('#results').isVisible(), true, `S${i} results`);
      assert.equal(await page.locator('#status').getAttribute('class'), 'sr-only');
      assert.equal(await page.locator('#status').getAttribute('aria-live'), 'polite');
      assert.match(await page.locator('#results-title').textContent(), /Recorded Sample \(captured /);
      assert.equal(await page.locator('.result-guidance strong').textContent(), 'What to look for');
      assert.match(await page.locator('#evidence-note .note-label').textContent(), /^BEFORE: /);
      assert.equal(await page.locator('#expected-answer-title').textContent(), 'Expected answer');
      assert.equal(await page.locator('.highlight-legend').count(), 2);
      if (id === 'S07') {
        assert.match(await page.locator('.expected-summary').textContent(), /No automatic refund/);
        assert.match(await page.locator('.rank-strip').textContent(), /BEFORE #2, #7.*AFTER #1, #2/);
        assert.match(await page.locator('.evidence-verdict').textContent(), /#7 → #1/);
        await page.locator('.expected-answer .citations a').first().click();
        assert.ok(await page.locator('#enhanced-evidence-0').evaluate(el => el === document.activeElement));
      }
      if (graphResponse) {
        const result = await (await graphResponse).json();
        const graph = page.locator('#enhanced .graph-statement');
        assert.match(await page.locator('.expected-summary').textContent(), /CELL-B17.*LOT-2407-A and LOT-2407-B/);
        await page.locator('.answer-path summary').click();
        assert.equal(await page.locator('.answer-path li').count(), 12, 'both rows have a source for each of the six hops');
        assert.equal(await page.locator('.answer-path li a').count(), 12);
        assert.ok(await page.locator('.expected-answer').evaluate((el, selector) =>
          Boolean(el.compareDocumentPosition(document.querySelector(selector)) & Node.DOCUMENT_POSITION_FOLLOWING), '#enhanced .graph-statement'));
        assert.equal(await graph.locator('.graph-rows, .graph-cited').count(), 0);
        assert.match(await graph.locator('.kg-caption').textContent(), /Drawn from the 2 rows Foundry IQ returned/);
        assert.match(await graph.locator('.kg > :last-child .kg-hint').textContent(), /^Hover to focus/);
        assert.ok(await page.locator('#enhanced [id^=enhanced-evidence-]').count(), 'cited passages remain');
        await graph.locator('.kg [data-node]').first().focus();
        await page.keyboard.press('Enter');
        assert.ok(await graph.locator('.kg-inspector a').count(), 'pinning an entity still shows citations');
        await page.locator('#enhanced .apilog-btn').click();
        const displayedRaw = await page.locator('#apilog pre[aria-label="Response 1 body"]').textContent();
        assert.deepEqual(JSON.parse(displayedRaw), result.enhanced.apiLog[0].response.body);
        assert.equal(JSON.parse(displayedRaw).value.length, 2, 'both original graph rows are available');
        await page.keyboard.press('Escape');
      }
      if (id === 'S09') {
        assert.equal(await page.locator('#enhanced .theme-list').count(), 1, 'S09 still offers a text list');
        assert.match(await page.locator('.expected-summary').textContent(), /% of indexed passages/);
        await page.getByRole('button', { name: 'View topic response in API log' }).click();
        assert.equal(await page.locator('#apilog-tab-1').getAttribute('aria-selected'), 'true');
        assert.ok(JSON.parse(await page.locator('#apilog pre[aria-label="Response 2 body"]').textContent()).value
          .some(row => row.predicate === 'HasRootTopic'));
        await page.keyboard.press('Escape');
      }
      assert.ok(await page.locator('#baseline .card').count() || await page.locator('#baseline .empty').count(), `S${i} baseline`);
      assert.ok(await page.locator('#enhanced .card').count() || await page.locator('#enhanced .empty').count(), `S${i} enhanced`);
      assert.equal(await page.locator('#baseline details.trace').getAttribute('open'), null);
      assert.equal(await page.locator('#enhanced details.trace').getAttribute('open'), null);
      const screenshot = await page.locator('.comparison').evaluate(el => {
        const [before, after] = [...el.children].map(item => item.getBoundingClientRect());
        return { beforeX: before.x, afterX: after.x, beforeY: before.y, afterY: after.y };
      });
      assert.ok(screenshot.afterX > screenshot.beforeX && screenshot.beforeY === screenshot.afterY);
    }
    await page.selectOption('#scenario', 'S07');
    await page.locator('#query').fill('The battery brick on my Zava drill gave up in week six. Store credit or a repair?');
    const policyResponse = page.waitForResponse('**/api/demo/run');
    await page.locator('#query').press('Enter');
    const policy = await (await policyResponse).json();
    await page.waitForFunction(() => document.querySelector('#status').textContent === 'Comparison complete.');
    assert.match(await page.locator('.grounding-summary').textContent(), /AFTER retrieves all 3 parts; BEFORE retrieves 2 of 3/);
    for (const side of ['baseline', 'enhanced']) {
      for (const { id, rank, spans, part } of policy.note.highlights[side]) {
        const card = page.locator(`#${side}-evidence-${rank - 1}`);
        assert.equal(await card.locator('.grounding-part').textContent(), `Part ${part} of 3`);
        assert.equal(policy[side].hits[rank - 1].id, id);
        assert.deepEqual((await card.locator('.snippet mark').allTextContents()).sort(), [...spans].sort());
      }
    }
    const mark = page.locator('#enhanced mark').first();
    const markStyle = () => mark.evaluate(el => {
      const { animationName, animationIterationCount, backgroundColor } = getComputedStyle(el);
      return { animationName, animationIterationCount, backgroundColor };
    });
    const animated = await markStyle();
    assert.equal(animated.animationName, 'grounding-pulse');
    assert.equal(animated.animationIterationCount, '1');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    assert.equal((await markStyle()).animationName, 'none');
    assert.notEqual((await markStyle()).backgroundColor, 'rgba(0, 0, 0, 0)');
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.locator('#settings-toggle').click();
    await page.selectOption('#count', '5');
    await page.locator('#query').press('Enter');
    await page.waitForFunction(() => document.querySelector('.grounding-summary')?.textContent.includes('AFTER retrieves 2 of 3; BEFORE retrieves 1 of 3'));
    assert.equal(await page.locator('#enhanced .grounding-part').count(), 2);
    await page.selectOption('#count', '10');
    await page.locator('#settings-toggle').click();

    // Exercise a recorded single-column industry statement through the same renderer.
    const { entries } = JSON.parse(readFileSync(new URL('../config/studio-recorded.json', import.meta.url), 'utf8'));
    const fallback = Object.values(entries).find(entry => entry.industry === 'energy' && entry.scenarioId === 'S08'
      && entry.result.enhanced.graph.statements.some(statement => statement.rows.length && !statement.hops?.length));
    await page.route('**/api/demo/run', route => route.fulfill({ json: { ...fallback.result, mode: 'sample' } }));
    await page.selectOption('#scenario', 'S08');
    await page.locator('#query').press('Enter');
    await page.waitForFunction(() => document.querySelector('#status').textContent === 'Comparison complete.');
    assert.ok(await page.locator('#enhanced .graph-rows .graph-cited').count(), 'non-visual statements keep their cited text rows');
    assert.equal(await page.locator('#evidence-note .note-label').textContent(), 'Unassessed');
    assert.equal(await page.locator('#evidence-note .note-source').count(), 0);
    assert.equal(await page.locator('.snippet mark, .grounding-summary').count(), 0);
    await page.unroute('**/api/demo/run');
    await page.selectOption('#scenario', 'S11');
    // Evidence count lives in Advanced options.
    await page.locator('#settings-toggle').click();
    // Recorded Sample was captured with 10 results per arm and replays 5 or 10.
    await page.selectOption('#count', '5');
    await page.locator('#reset').click();
    assert.equal(await page.locator('#scenario').inputValue(), 'S07');
    assert.equal(await page.locator('#count').inputValue(), '5');
    assert.equal(await page.locator('#query').inputValue(), '');
    assert.equal(await page.locator('#results').isVisible(), false);
    assert.equal(await page.locator('#metrics').textContent(), '');
    await page.selectOption('#scenario', 'S01');
    assert.notEqual(await page.locator('#query').inputValue(), '');
    await page.locator('#settings-toggle').click();
    assert.equal(await page.locator('#settings').isVisible(), true);
    await page.locator('#query').click();
    await page.locator('#query-suggestions [role=option]').nth(1).click();
    await page.locator('#query').press('Enter');
    await page.waitForFunction(() => document.querySelector('#status').textContent === 'Comparison complete.');
    await page.setViewportSize({ width: 390, height: 844 });
    const mobile = await page.locator('.comparison').evaluate(el => {
      const [before, after] = [...el.children].map(item => item.getBoundingClientRect());
      return { beforeX: before.x, afterX: after.x, beforeY: before.y, afterY: after.y, overflow: document.documentElement.scrollWidth > innerWidth };
    });
    assert.equal(mobile.beforeX, mobile.afterX);
    assert.ok(mobile.afterY > mobile.beforeY);
    assert.equal(mobile.overflow, false);
    await page.locator('#query').tap();
    await page.locator('#query-suggestions [role=option]').nth(2).tap();
    assert.equal(await page.locator('#query-suggestions').isVisible(), false);
    assert.equal(await page.locator('#query').inputValue(), catalog.scenarios[0].demoPresets[2].query);
    await page.locator('#query').fill('My own custom query');
    await page.locator('#query').press('Escape');
    assert.equal(await page.locator('#query').getAttribute('aria-expanded'), 'false');
    assert.equal(await page.locator('#query').inputValue(), 'My own custom query');
    await page.locator('#reset').click();
    assert.equal(await page.locator('#query-suggestions').isVisible(), false);
    await page.selectOption('#scenario', 'S01');
    await page.route('**/api/demo/run', async route => {
      await new Promise(resolve => setTimeout(resolve, 300));
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({
        mode: 'sample', query: 'STALE RESPONSE', executionStatus: 'success', baseline: { status: 'success', hits: [] }, enhanced: { status: 'success', hits: [] }, comparison: {},
      }) });
    });
    await page.locator('#query').press('Enter');
    await page.locator('#reset').click();
    await page.waitForTimeout(450);
    assert.equal(await page.locator('#results').isVisible(), false);
    assert.equal(await page.locator('#query').inputValue(), '');
    await page.selectOption('#scenario', 'S02');
    await page.locator('#query').press('Enter');
    await page.selectOption('#scenario', 'S03');
    await page.waitForTimeout(450);
    assert.equal(await page.locator('#results').isVisible(), false);
    assert.ok(!(await page.locator('body').textContent()).includes('STALE RESPONSE'));
    await page.selectOption('#scenario', 'S02');
    await page.locator('#query').press('Enter');
    await chooseLanguage(page, 'fr');
    await page.waitForFunction(() => document.querySelector('#status').textContent.startsWith('Document language changed to Français'));
    await page.waitForTimeout(450);
    assert.equal(await page.locator('#results').isVisible(), false);
    assert.ok(!(await page.locator('body').textContent()).includes('STALE RESPONSE'));
    await page.unroute('**/api/demo/run');
    for (const language of ['fr', 'es', 'ja', 'de', 'en']) {
      const before = runs;
      await chooseLanguage(page, language);
      await page.waitForFunction(label => document.querySelector('#status').textContent.startsWith(`Document language changed to ${label}`),
        { fr: 'Français', es: 'Español', ja: '日本語', de: 'Deutsch', en: 'English' }[language]);
      if (language === 'en') {
        await page.locator('#settings-toggle').click();
        await page.selectOption('#mode', 'sample');
        await page.locator('#settings-toggle').click();
      }
      const localized = await (await page.request.get(serverEnv.PUBLIC_ORIGIN + `/api/scenarios?language=${language}`)).json();
      for (const scenario of localized.scenarios) {
        await page.selectOption('#scenario', scenario.id);
        await page.locator('#query').click();
        const presets = await page.locator('#query-suggestions [role=option]').allTextContents();
        const shown = shownPresets(scenario);
        assert.deepEqual(presets.map(label => label.trim()), shown.map(preset => preset.label));
        await page.locator('#query-suggestions [role=option]').first().click();
        assert.equal(await page.locator('#query').inputValue(), shown[0].query);
      }
      await page.locator('#query').fill('Editable custom query');
      await page.locator('#query').press('Escape');
      await page.locator('#reset').click();
      assert.equal(await page.locator(`input[name="document-language"][value="${language}"]`).isChecked(), true);
      assert.equal(await page.locator('#scenario').inputValue(), 'S07');
      assert.equal(await page.locator('#demo-title').textContent(), localized.scenarios.find(item => item.id === 'S07').title);
      assert.equal(await page.locator('#count').inputValue(), '5');
      assert.equal(await page.locator('#query').inputValue(), '');
      assert.equal(await page.locator('#results').isVisible(), false);
      assert.equal(runs, before, 'Language/preset changes must not run a query');
    }
    await page.selectOption('#scenario', 'S03');
    await page.locator('#settings-toggle').click();
    await page.selectOption('#mode', 'live');
    await page.locator('#search').click();
    await page.waitForFunction(() => !document.querySelector('#error').hidden);
    assert.equal(await page.locator('#results').isVisible(), false);
    assert.equal(await page.locator('#mode-badge').isVisible(), false);
    assert.equal(await page.locator('#status').getAttribute('class'), '');
    await page.route('**/api/scenarios*', async route => {
      const response = await route.fetch();
      const catalog = await response.json();
      catalog.scenarios.find(item => item.id === 'S11').liveAvailable = true;
      await route.fulfill({ response, json: catalog });
    });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.querySelector('#scenario').options.length === 11);
    await page.selectOption('#scenario', 'S11');
    await page.locator('#settings-toggle').click();
    await page.selectOption('#mode', 'live');
    let preparations = 0;
    await page.route('**/api/demo/prepare', route => route.fulfill({ json: ++preparations === 1
      ? { ready: false, retryAfter: 1, phase: 'comparison' } : { ready: true } }));
    let submitted, completeLive = false, rejectLive = false;
    await page.route('**/api/demo/run', async route => {
      submitted = route.request().postDataJSON();
      if (rejectLive) return route.fulfill({ status: 503, json: { error: 'Search is temporarily unavailable. Try again shortly.' } });
      if (completeLive) {
        await new Promise(resolve => setTimeout(resolve, 200));
        return route.fulfill({ json: {
          mode: 'live', query: submitted.query, executionStatus: 'success',
          baseline: { status: 'success', kind: 'metadata', hits: [] },
          enhanced: { status: 'success', kind: 'image', hits: [] }, comparison: {},
        } });
      }
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({
        mode: 'live', query: submitted.query, executionStatus: 'partial_success',
        baseline: { status: 'success', kind: 'metadata', hits: [] },
        enhanced: { status: 'error', error: { message: 'Simulated encoder failure; no fallback.' }, hits: [] }, comparison: {},
      }) });
    });
    const beforePreset = runs;
    await page.locator('#query').click();
    assert.ok((await page.locator('#query-suggestions').textContent()).includes('Bundled blue hat - image only'));
    await page.locator('#query-suggestions [role=option]').first().click();
    await page.waitForFunction(() => document.querySelector('#status').textContent.includes('Bundled synthetic image'));
    assert.equal(runs, beforePreset);
    assert.equal(await page.locator('#query').inputValue(), '');
    assert.equal(await page.locator('#query-suggestions').isVisible(), false);
    const bundled = await (await page.request.get(serverEnv.PUBLIC_ORIGIN + '/samples/zava-hat-blue.png')).body();
    await page.locator('#search').click();
    await page.waitForFunction(() => document.querySelector('#status').textContent.includes('allowance resets'));
    assert.equal(runs, beforePreset);
    await page.locator('#cancel').click();
    await page.waitForTimeout(2100);
    assert.equal(runs, beforePreset);
    await page.locator('#search').click();
    await page.waitForFunction(() => document.querySelector('#status').textContent.includes('Partial success'));
    assert.equal(submitted.imageInput.base64, bundled.toString('base64'));
    assert.equal(submitted.query, 'Image-only reference search');
    await page.locator('#reset').click();
    await page.selectOption('#scenario', 'S11');
    await page.locator('#query').fill('');
    const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jB1sAAAAASUVORK5CYII=', 'base64');
    await page.locator('#file').setInputFiles({ name: 'reference.png', mimeType: 'image/png', buffer: image });
    await page.waitForFunction(() => document.querySelector('#status').textContent.includes('ephemeral'));
    await page.locator('#search').click();
    await page.waitForFunction(() => document.querySelector('#status').textContent.includes('Partial success'));
    assert.equal(submitted.imageInput.mimeType, 'image/png');
    assert.equal(submitted.imageInput.base64, image.toString('base64'));
    assert.equal(submitted.query, 'Image-only reference search');
    assert.equal(submitted.uploadId, undefined);
    assert.ok((await page.locator('#enhanced').textContent()).includes('Simulated encoder failure'));
    assert.equal(await page.locator('#status').getAttribute('class'), '');
    for (const language of ['fr', 'es', 'ja', 'de']) {
      await chooseLanguage(page, language);
      await page.waitForFunction(() => document.querySelector('#status').textContent.startsWith('Document language changed'));
      const localized = await (await page.request.get(serverEnv.PUBLIC_ORIGIN + `/api/scenarios?language=${language}`)).json();
      await page.locator('#query').click();
      await page.locator('#query-suggestions [role=option]').first().click();
      await page.waitForFunction(() => document.querySelector('#status').textContent.includes('Bundled synthetic image'));
      assert.equal(await page.locator('#query').inputValue(), '');
      await page.locator('#search').click();
      await page.waitForFunction(() => document.querySelector('#status').textContent.includes('Partial success'));
      assert.equal(submitted.language, language);
      assert.equal(submitted.query, localized.scenarios.find(item => item.id === 'S11').imageOnlyQuery);
      assert.equal(submitted.imageInput.base64, bundled.toString('base64'));
    }
    await chooseLanguage(page, 'en');
    await page.waitForFunction(() => document.querySelector('#status').textContent.startsWith('Document language changed'));
    await page.locator('#query').click();
    await page.locator('#query-suggestions [role=option]').first().click();
    await page.waitForFunction(() => document.querySelector('#status').textContent.includes('Bundled synthetic image'));
    completeLive = true;
    await page.locator('#search').click();
    assert.equal(await page.locator('#status').getAttribute('class'), '');
    await page.waitForFunction(() => document.querySelector('#status').textContent === 'Comparison complete.');
    assert.equal(await page.locator('#status').getAttribute('class'), 'sr-only');
    assert.equal(await page.locator('.status-row').evaluate(el => el.getBoundingClientRect().height), 0);
    assert.equal(await page.locator('#mode-badge').isVisible(), false);
    assert.doesNotMatch(await page.locator('#results-title').textContent(), /Live|complete/i);
    assert.equal(await page.locator('#settings').isVisible(), false);
    const provenance = await page.locator('#enhanced > details pre').textContent();
    assert.equal(JSON.parse(provenance).executionMode, 'live');
    assert.equal(await page.locator('#enhanced > details').getAttribute('open'), null);
    rejectLive = true;
    await page.locator('#search').click();
    await page.waitForFunction(() => !document.querySelector('#error').hidden);
    assert.match(await page.locator('#error').textContent(), /temporarily unavailable.*Try again/);
    assert.equal(await page.locator('#status').getAttribute('class'), '');
    assert.equal(await page.locator('#results').isVisible(), false);
    await page.locator('#reset').click();
    assert.equal(await page.locator('#file-preview').isVisible(), false);
    await page.selectOption('#scenario', 'S11');
    await page.route('**/samples/zava-hat-red.png', async route => {
      const response = await route.fetch();
      await new Promise(resolve => setTimeout(resolve, 300));
      await route.fulfill({ response });
    });
    await page.locator('#query').click();
    await page.locator('#query-suggestions [role=option]').nth(2).click();
    await page.selectOption('#scenario', 'S10');
    await page.waitForTimeout(400);
    assert.equal(await page.locator('#file-preview').isVisible(), false);
    assert.equal(await page.locator('#query').inputValue(), catalog.scenarios[9].sampleQuery);
    await page.locator('#query').click();
    assert.deepEqual(await page.locator('#query-suggestions [role=option]').allTextContents(), catalog.scenarios[9].demoPresets.map(preset => preset.label));
    await page.locator('#query').press('Escape');
    await page.selectOption('#scenario', 'S10');
    await page.locator('#file').setInputFiles({ name: 'fake.pdf', mimeType: 'application/pdf', buffer: Buffer.from('invalid-pdf') });
    await page.waitForFunction(() => !document.querySelector('#error').hidden);
    assert.ok((await page.locator('#error').textContent()).includes('Invalid file signature'));
    assert.deepEqual(errors, []);
  } finally {
    server.closeAllConnections();
    server.close();
    await page.context().close();
    await browser.close();
  }
});

test('every public preset shows the reviewed answer, verdict and legends', { timeout: 180000 }, async () => {
  const server = await createLocalServer({ env: {} });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch(process.env.PLAYWRIGHT_CHANNEL ? { channel: process.env.PLAYWRIGHT_CHANNEL } : {});
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, reducedMotion: 'reduce' });
  page.setDefaultTimeout(15000);
  try {
    await page.goto(origin, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.querySelector('#scenario').options.length === 11);
    let checked = 0;
    for (const language of ['en', 'fr', 'es', 'de', 'ja']) {
      if (language !== 'en') {
        await chooseLanguage(page, language);
        await page.waitForFunction(() => document.querySelector('#status').textContent.startsWith('Document language changed to '));
        assert.equal(await page.locator('#story').isVisible(), false);
        await page.locator('#settings-toggle').click();
        await page.selectOption('#mode', 'sample');
        await page.locator('#settings-toggle').click();
      }
      const { scenarios } = await (await page.request.get(`${origin}/api/scenarios?language=${language}`)).json();
      for (const { id, demoPresets } of scenarios) {
        await page.selectOption('#scenario', id);
        for (const [index, preset] of demoPresets.entries()) {
          await page.locator('#query').click();
          await page.locator('#query-suggestions [role=option]').nth(index).click();
          const response = page.waitForResponse('**/api/demo/run');
          await page.locator('#search').click();
          const payload = await (await response).json();
          await page.waitForFunction(() => document.querySelector('#status').textContent === 'Comparison complete.');
          const label = `${language} ${id} ${preset.label}`;
          assert.ok(payload.note?.expected, label);
          assert.equal(await page.locator('.expected-answer').isVisible(), true, label);
          assert.ok((await page.locator('.expected-summary').textContent()).trim(), label);
          assert.match(await page.locator('.rank-strip').textContent(), /BEFORE .*AFTER /, label);
          assert.equal(await page.locator('.highlight-legend:visible').count(), 2, label);
          checked++;
        }
      }
    }
    assert.equal(checked, 220);
  } finally {
    server.closeAllConnections();
    server.close();
    await page.context().close();
    await browser.close();
  }
});

test('graph explorers keep the full returned data, trap focus and support mouse and touch', { timeout: 60000 }, async () => {
  const server = await createLocalServer({ env: {} });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch(process.env.PLAYWRIGHT_CHANNEL ? { channel: process.env.PLAYWRIGHT_CHANNEL } : {});
  const page = await browser.newPage({ viewport: { width: 1360, height: 900 }, hasTouch: true });
  page.setDefaultTimeout(15000);
  const errors = [];
  let runs = 0;
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => { if (new URL(request.url()).pathname === '/api/demo/run') runs++; });
  const open = async (id, type) => {
    await page.goto(`${origin}/?scenario=${id}`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(expected => document.querySelector('#scenario').value === expected, id);
    const response = page.waitForResponse('**/api/demo/run');
    await page.locator('#search').click();
    const result = await (await response).json();
    const opener = page.getByRole('button', { name: `Enlarge ${type.toLowerCase()}` }).first();
    await opener.click();
    const dialog = page.getByRole('dialog', { name: type });
    await dialog.waitFor();
    return { result, opener, dialog };
  };
  const focused = locator => locator.evaluate(el => el === document.activeElement);
  try {
    const { result, opener, dialog } = await open('S08', 'Entity graph');
    const close = dialog.getByRole('button', { name: 'Close' });
    const svg = dialog.locator('svg');
    assert.ok(await focused(close));
    assert.match(await dialog.locator('.eyebrow').textContent(), /AFTER.*Recorded Sample/);
    assert.match(await dialog.locator('.kg-caption').textContent(), /Drawn from the 2 rows Foundry IQ returned/);
    const statement = result.enhanced.graph.statements[0];
    const returnedEdges = new Set(statement.rows.flatMap(row => statement.hops.map(hop =>
      JSON.stringify([hop.from, row.values[hop.from], hop.relation, hop.to, row.values[hop.to]]))));
    assert.equal(await dialog.locator('.kg-edges [data-edge]').count(), returnedEdges.size);
    const returnedNames = new Set(statement.rows.flatMap(row => Object.values(row.values)));
    assert.deepEqual(new Set(await dialog.locator('.kg-names [data-label-for]').allTextContents()), returnedNames);
    assert.equal(await page.locator('.kg-svg [id]').evaluateAll(items => new Set(items.map(item => item.id)).size === items.length), true);

    await page.keyboard.press('Shift+Tab');
    assert.ok(await focused(dialog.locator('[data-node][tabindex="0"]')));
    await page.keyboard.press('Tab');
    assert.ok(await focused(close), 'focus wraps in both directions');
    const fit = await svg.getAttribute('viewBox');
    await dialog.getByRole('button', { name: 'Zoom in' }).click();
    const zoom = await svg.getAttribute('viewBox');
    assert.ok(Number(zoom.split(' ')[2]) < Number(fit.split(' ')[2]));
    const stage = await dialog.locator('.kg-stage').boundingBox();
    await page.mouse.move(stage.x + stage.width * .55, stage.y + stage.height * .45);
    await page.mouse.down();
    await page.mouse.move(stage.x + stage.width * .62, stage.y + stage.height * .52, { steps: 4 });
    await page.mouse.up();
    assert.notEqual(await svg.getAttribute('viewBox'), zoom, 'dragging pans');
    const panned = await svg.getAttribute('viewBox');
    await page.mouse.wheel(0, -180);
    await page.waitForFunction(previous => document.querySelector('.graph-explorer svg').getAttribute('viewBox') !== previous, panned);
    assert.ok(Number((await svg.getAttribute('viewBox')).split(' ')[2]) < Number(panned.split(' ')[2]));
    await dialog.getByRole('button', { name: 'Fit to screen' }).click();
    assert.equal(await svg.getAttribute('viewBox'), fit);

    const current = dialog.locator('[data-node][tabindex="0"]');
    await current.focus();
    const first = await current.getAttribute('data-node');
    await page.keyboard.press('ArrowRight');
    assert.notEqual(await current.getAttribute('data-node'), first);
    await page.keyboard.press('Enter');
    assert.equal(await current.getAttribute('aria-pressed'), 'true');
    assert.ok(await dialog.locator('.kg-inspector a').count());
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'detached' });
    assert.ok(await focused(opener), 'Escape closes even when a node is pinned');

    await opener.click();
    await close.click();
    await dialog.waitFor({ state: 'detached' });
    assert.ok(await focused(opener));
    await opener.click();
    await page.mouse.click(3, 3);
    await dialog.waitFor({ state: 'detached' });
    assert.ok(await focused(opener));

    await opener.click();
    await current.focus();
    await page.keyboard.press('Enter');
    const citation = dialog.locator('.kg-inspector a[href^="#enhanced-evidence-"]').first();
    const href = await citation.getAttribute('href');
    await citation.click();
    await dialog.waitFor({ state: 'detached' });
    assert.ok(await focused(page.locator(href)), 'in-page citations close the explorer and focus the real passage');
    assert.equal(runs, 1, 'exploring does not run a query');

    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
    const topic = await open('S09', 'Topic graph');
    const map = topic.dialog;
    assert.equal(await page.locator('html').getAttribute('data-theme'), 'dark');
    assert.match(await map.locator('.kg-caption').textContent(), /Bubble area is each theme’s share of passages/);
    assert.equal(await map.locator('.kg-svg').evaluate(el => getComputedStyle(el).animationName), 'none');
    const themes = topic.result.enhanced.topics.hierarchy.flatMap(function titles(item) {
      return [item.title, ...item.children.flatMap(titles)];
    });
    const labels = await map.locator('.tm-names [data-label-for]').evaluateAll(items => items.map(item =>
      [...item.querySelectorAll('textPath, tspan:not(.tm-pct)')].map(part => part.textContent).join(' ')));
    assert.deepEqual(labels, themes, 'every bubble shows the full returned title');
    assert.equal(await map.locator('[data-node]').count(), themes.length);
    const mobileStage = await map.locator('.kg-stage').boundingBox();
    assert.ok(mobileStage.width < 390 && mobileStage.height > 300);
    const topicSvg = map.locator('svg');
    const mobileFit = await topicSvg.getAttribute('viewBox');
    const cdp = await page.context().newCDPSession(page);
    const x = mobileStage.x + mobileStage.width / 2, y = mobileStage.y + mobileStage.height / 2;
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: x - 25, y, id: 1 }, { x: x + 25, y, id: 2 }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x - 70, y, id: 1 }, { x: x + 70, y, id: 2 }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    assert.ok(Number((await topicSvg.getAttribute('viewBox')).split(' ')[2]) < Number(mobileFit.split(' ')[2]), 'pinching zooms');
    await map.getByRole('button', { name: 'Fit to screen' }).tap();
    assert.equal(await topicSvg.getAttribute('viewBox'), mobileFit);
    await map.locator('[data-node][tabindex="0"]').focus();
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
    assert.match(await map.locator('.kg-inspector').textContent(), /% of passages/);
    await map.getByRole('button', { name: 'Close' }).tap();
    await map.waitFor({ state: 'detached' });
    assert.ok(await focused(topic.opener));

    // Industry captures can lack the full hierarchy; the same UI accepts a full response without changing the inline map.
    const { entries } = JSON.parse(readFileSync(new URL('../config/studio-recorded.json', import.meta.url), 'utf8'));
    const capture = Object.values(entries).find(entry => entry.industry === 'manufacturing' && entry.result.enhanced.topics?.moreRoots && !entry.result.enhanced.topics.focus);
    const sample = { ...capture.result, mode: 'sample', recorded: topic.result.recorded };
    const compact = sample.enhanced.topics.hierarchy;
    let full = false;
    const extra = { id: 'extra', title: 'Additional manufacturing topic with a deliberately long title', proportion: .04, children: [] };
    await page.route('**/api/demo/run', route => route.fulfill({ json: full ? { ...sample, enhanced: { ...sample.enhanced,
      topics: { ...sample.enhanced.topics, explorerHierarchy: [...compact, extra] } } } : sample }));
    const older = await open('S09', 'Topic graph');
    assert.match(await older.dialog.locator('.kg-caption').last().textContent(), /did not retain 8 additional root themes/);
    await page.keyboard.press('Escape');
    full = true;
    const complete = await open('S09', 'Topic graph');
    assert.equal(await complete.dialog.locator('[data-node]').count(), compact.length + 1);
    assert.ok(await complete.dialog.locator('[data-node]').last().getAttribute('aria-label').then(label => label.includes(extra.title)));
    assert.doesNotMatch(await complete.dialog.locator('.tm-names').textContent(), /…/);
    assert.deepEqual(errors, []);
  } finally {
    server.closeAllConnections();
    server.close();
    await page.context().close();
    await browser.close();
  }
});
