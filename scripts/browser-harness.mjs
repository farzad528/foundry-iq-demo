import { afterEach, beforeEach } from 'node:test';
import { mkdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';

// Launches headless Chromium for the browser suites. PLAYWRIGHT_CHANNEL selects an installed channel such as msedge.
// With BROWSER_ARTIFACTS_DIR set (as in CI), each page records a Playwright trace and, when its context closes, saves
// trace.zip and a full-page final.png under <dir>/<test name>. Artifacts of passing tests are removed afterwards.
const artifactsRoot = process.env.BROWSER_ARTIFACTS_DIR ? resolve(process.env.BROWSER_ARTIFACTS_DIR) : '';
let testDir = '';
const written = new Set();

if (artifactsRoot) {
  beforeEach(t => { testDir = join(artifactsRoot, t.name.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').slice(0, 80)); });
  afterEach(t => {
    if (t.passed) for (const dir of written) rmSync(dir, { recursive: true, force: true });
    written.clear();
  });
}

export async function launchBrowser() {
  const browser = await chromium.launch(process.env.PLAYWRIGHT_CHANNEL ? { channel: process.env.PLAYWRIGHT_CHANNEL } : {});
  if (!artifactsRoot) return browser;
  const newPage = browser.newPage.bind(browser);
  browser.newPage = async options => {
    const page = await newPage(options);
    const context = page.context();
    const dir = testDir || join(artifactsRoot, 'browser');
    await context.tracing.start({ screenshots: true, snapshots: true, title: dir });
    const close = context.close.bind(context);
    context.close = async closeOptions => {
      mkdirSync(dir, { recursive: true });
      written.add(dir);
      await page.screenshot({ path: join(dir, 'final.png'), fullPage: true, timeout: 5000 }).catch(() => {});
      await context.tracing.stop({ path: join(dir, 'trace.zip') }).catch(() => {});
      return close(closeOptions);
    };
    return page;
  };
  return browser;
}
