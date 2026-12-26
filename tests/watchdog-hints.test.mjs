import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { it } from 'node:test';
import { windowsWatchdogNote } from '../src/mcp-stdio.mjs';
import { tempDir } from './lib/sandbox.mjs';

const shortcut = 'specialist-subagents-watchdog.lnk';
const legacy = 'specialist-subagents-watchdog.vbs';

for (const [scenario, files, expected] of [
  ['shortcut only', [shortcut], shortcut],
  ['legacy script only', [legacy], legacy],
  ['both entries prefer the shortcut', [legacy, shortcut], shortcut],
  ['disabled shortcut and active script', [`${shortcut}.disabled`, legacy], legacy],
  ['disabled entries only', [`${shortcut}.disabled`, `${legacy}.disabled`, `${shortcut}.1234.disabled`], null],
  ['no entries', [], null],
]) {
  it(`[X-3] Windows watchdog hints in English and Chinese with ${scenario}`, (t) => {
    const dir = tempDir('ssa-watchdog-hints-');
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const startup = path.join(dir, 'Startup');
    const root = path.join(dir, 'repo with spaces');
    fs.mkdirSync(startup);
    for (const file of files) fs.writeFileSync(path.join(startup, file), '');

    for (const lang of ['en', 'zh']) {
      const note = windowsWatchdogNote({ startup, root, lang, exists: fs.existsSync });
      if (expected) {
        assert.match(note, lang === 'zh' ? /装了看门狗.*登录时启动/ : /watchdog is installed.*starts at login/);
        assert.ok(note.includes(expected), note);
        assert.ok(!note.includes(expected === shortcut ? legacy : shortcut), note);
        assert.ok(note.includes(path.join(root, '.data', 'watchdog.log')), note);
        assert.doesNotMatch(note, /-Install|\.disabled/);
      } else {
        assert.match(note, lang === 'zh' ? /没有启用的看门狗入口.*安装/ : /No active watchdog entry.*install/);
        assert.ok(note.split('\n').includes(`pwsh -File "${path.join(root, 'tools', 'install-watchdog.ps1')}" -Install`), note);
        assert.doesNotMatch(note, /watchdog\.log|\.disabled/);
      }
    }
  });
}
