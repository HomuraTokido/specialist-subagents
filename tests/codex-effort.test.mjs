import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { it } from 'node:test';
import { runInNewContext } from 'node:vm';
import { checkSettings, loadSettings, settingsFile } from '../src/presets.mjs';
import { renderSettingsHtml } from '../src/settings-page.mjs';
import { REPO, startService, tempDir } from './lib/sandbox.mjs';

const defaults = JSON.parse(fs.readFileSync(path.join(REPO, 'presets.json'), 'utf8'));
const roles = Object.keys(defaults.best);

it('[R-1] accepts custom Codex models, legal efforts and ultra on other backends', () => {
  const settings = structuredClone(defaults);
  settings.levels.codex.standard.model = 'vendor/ultra';
  settings.levels.codex.standard.effort = null;
  settings.levels.codex.max.effort = 'high';
  for (const [kind, levels] of Object.entries(settings.levels)) {
    if (kind !== 'codex') levels.max.effort = 'ultra';
  }
  const checked = checkSettings(settings, roles);
  assert.equal(checked.error, undefined);
  assert.deepEqual(checked.value.levels, settings.levels);
});

for (const level of ['standard', 'max']) {
  it('[R-1] rejects Codex ultra in ' + level + ' with a localized field error', () => {
    const settings = structuredClone(defaults);
    const slot = settings.levels.codex[level];
    slot.model = 'vendor/custom';
    slot.effort = 'ultra';
    for (const lang of ['en', 'zh']) {
      const { error } = checkSettings(settings, roles, lang);
      assert.ok(error.startsWith('levels.codex.' + level + '.effort'));
      assert.match(error, lang === 'zh' ? /不能使用 ultra/ : /cannot be ultra/);
    }
    slot.effort = 'unknown';
    assert.doesNotMatch(checkSettings(settings, roles, 'en').error, /ultra/);
  });
}

it('[R-1] loading legacy Codex ultra restores only the affected tier efforts without rewriting the file', (t) => {
  const root = tempDir('ssa-codex-effort-');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, 'presets.json'), JSON.stringify(defaults));
  const file = settingsFile(root);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  for (const affected of [['standard'], ['max'], ['standard', 'max']]) {
    const saved = structuredClone(defaults);
    saved.levels.codex.standard = { model: 'custom-small', effort: 'low', context_tokens: 90000 };
    saved.levels.codex.max = { model: 'custom-large', effort: 'high', context_tokens: 190000 };
    saved.levels.claude.max.effort = 'ultra';
    saved.best.coder = { kind: 'grok', level: 'max' };
    saved.compact.codex = 80000;
    const expected = structuredClone(saved);
    for (const level of affected) {
      saved.levels.codex[level].effort = 'ultra';
      expected.levels.codex[level].effort = defaults.levels.codex[level].effort;
    }
    const original = JSON.stringify(saved);
    fs.writeFileSync(file, original);
    assert.deepEqual(loadSettings(root, roles), expected);
    assert.equal(fs.readFileSync(file, 'utf8'), original);
  }
});

it('[R-1] the settings page excludes ultra from both Codex effort menus even with stale data', async () => {
  const settings = structuredClone(defaults);
  settings.levels.codex.standard.effort = 'ultra';
  settings.levels.codex.standard.model = 'vendor/ultra';
  settings.levels.claude.max.effort = 'ultra';
  const elements = Object.fromEntries(['status', 'saved', 'save', 'reload', 'levels', 'best', 'order']
    .map((id) => [id, { querySelectorAll: () => [] }]));
  const document = { getElementById: (id) => elements[id], querySelectorAll: () => [] };
  const fetch = async (url) => ({
    ok: true,
    json: async () => url.startsWith('/models')
      ? { codex: { models: [{ id: 'known', efforts: ['low', 'ultra'] }] } }
      : { settings, roles: [] },
  });
  const script = renderSettingsHtml('en').match(/<script>([\s\S]*?)<\/script>/)[1];
  await runInNewContext(script, { document, fetch });
  await new Promise((resolve) => setImmediate(resolve));
  const menus = Object.fromEntries([...elements.levels.innerHTML.matchAll(
    /<select data-kind="([^"]+)" data-level="([^"]+)" data-field="effort"[^>]*>([\s\S]*?)<\/select>/g,
  )].map(([, kind, level, html]) => [kind + '.' + level, html]));
  for (const level of ['standard', 'max']) {
    assert.match(menus['codex.' + level], /value="low"/);
    assert.doesNotMatch(menus['codex.' + level], /value="ultra"/);
  }
  assert.match(menus['claude.max'], /value="ultra" selected/);
  assert.match(elements.levels.innerHTML, /value="vendor\/ultra" selected/);
});

it('[R-1] POST /presets rejects Codex ultra before changing saved settings', async () => {
  const service = await startService();
  try {
    const settings = (await service.call('GET', '/presets')).json.settings;
    settings.levels.codex.standard.model = 'custom-codex';
    const saved = await service.call('POST', '/presets', settings);
    assert.equal(saved.status, 200, saved.text);
    const file = settingsFile(service.root);
    const original = fs.readFileSync(file, 'utf8');
    for (const [level, lang] of [['standard', 'en'], ['max', 'zh']]) {
      const invalid = structuredClone(settings);
      invalid.levels.codex[level].effort = 'ultra';
      const reply = await service.call('POST', '/presets?lang=' + lang, invalid);
      assert.equal(reply.status, 400, reply.text);
      assert.ok(reply.json.error.includes('levels.codex.' + level + '.effort'));
      assert.match(reply.json.error, lang === 'zh' ? /不能使用 ultra/ : /cannot be ultra/);
      assert.equal(fs.readFileSync(file, 'utf8'), original);
    }
  } finally { await service.stop(); }
});
