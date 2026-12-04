// README accuracy: the capabilities named are the shipped scenarios (S01–S11, in order), the datasets and languages match
// the app's catalog, and every link, anchor and image resolves.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { studioScenarios } from '../lib/studio.mjs';
import { industryCatalog } from '../lib/industry.mjs';
import { documentLanguages } from '../config/studio-languages.mjs';

const root = new URL('../', import.meta.url);
const readme = readFileSync(new URL('README.md', root), 'utf8');
const APP = 'https://foundry-iq-demo-studio.azurewebsites.net';
const industries = JSON.parse(readFileSync(new URL('config/studio-industries.json', root), 'utf8')).industries;
const section = heading => {
  const start = readme.indexOf(`\n## ${heading}\n`);
  assert.ok(start >= 0, `missing section ${heading}`);
  const end = readme.indexOf('\n## ', start + 4);
  return readme.slice(start, end < 0 ? undefined : end);
};
const slug = heading => heading.toLowerCase().replace(/[^\p{L}\p{N} -]/gu, '').replace(/ /g, '-');
// How the README names each app scenario (in-app titles differ for some, e.g. S06 "Document boosting").
const MODES = { S01: 'Keyword', S02: 'vector', S03: 'hybrid', S04: 'semantic ranking', S05: 'filters', S06: 'scoring profiles',
  S07: 'Agentic search', S08: 'entity graphs', S09: 'topic-based discovery', S10: 'Document layout extraction', S11: 'multimodal retrieval' };
// How the README names each dataset in the catalog.
const DATASETS = { zava: 'the synthetic Zava demo store', retail: 'U.S. Consumer Product Safety Commission recall notices',
  financial: '**Financial services:**', healthcare: '**Healthcare & life sciences:**', manufacturing: '**Manufacturing:**',
  energy: '**Energy & utilities:**', fashion: '### Retail · Fashion product images' };
const LANGUAGE_NAMES = { en: 'English', fr: 'French', es: 'Spanish', ja: 'Japanese', de: 'German' };

test('README names every shipped scenario once, in scenario order', () => {
  const ids = studioScenarios({}, 'en').map(item => item.id);
  assert.deepEqual(Object.keys(MODES), ids, 'every app scenario has a README name');
  const text = section('What You Can Explore');
  let at = 0;
  for (const id of ids) {
    const found = text.indexOf(MODES[id], at);
    assert.ok(found >= 0, `${id} (${MODES[id]}) is named in scenario order`);
    at = found + MODES[id].length;
  }
});

test('README datasets and languages match the app catalog', () => {
  const text = section('Industry Scenarios');
  assert.deepEqual(Object.keys(DATASETS), ['zava', ...industries.map(item => item.id)], 'every catalog dataset has a README name');
  for (const [id, name] of Object.entries(DATASETS)) assert.ok(text.includes(name), `${industryCatalog[id]?.label ?? id} is named`);
  const names = documentLanguages.map(language => LANGUAGE_NAMES[language.code ?? language]);
  assert.ok(text.includes(`The Zava demo store supports ${names.slice(0, -1).join(', ')}, and ${names.at(-1)}`));
  assert.ok(industries.every(item => item.languages.length === 1 && item.languages[0] === 'en'), 'the other datasets are English-only, as the README says');
  assert.ok(text.includes('the other datasets are in English'));
  const multimodal = industries.filter(item => item.scenarios.includes('S11')).map(item => item.id);
  assert.deepEqual(multimodal, ['fashion'], 'multimodal retrieval is Zava and fashion only, as the README says');
  assert.ok(text.includes('fashion product images demo (filtered search, scoring profiles, and multimodal retrieval)'));
});

test('README links, anchors and images resolve, and the playground link is the deployed app', () => {
  assert.ok(readme.includes(`**[Launch the Playground →](${APP})**`));
  const anchors = new Set([...readme.matchAll(/^#{2,3} (.+)$/gm)].map(([, heading]) => slug(heading)));
  for (const [, target] of readme.matchAll(/\]\(([^)\s]+)\)/g)) {
    if (target.startsWith('#')) assert.ok(anchors.has(target.slice(1)), `anchor ${target}`);
    else if (!/^https:\/\//.test(target)) assert.ok(existsSync(new URL(target, root)), `missing ${target}`);
  }
  const images = [...readme.matchAll(/!\[([^\]]*)\]\(([^)\s]+)\)/g)];
  assert.ok(images.length && images.every(([, alt, path]) => alt.length > 20 && existsSync(new URL(path, root))), 'images exist and have alt text');
});
