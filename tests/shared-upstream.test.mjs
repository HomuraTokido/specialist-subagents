import assert from 'node:assert/strict';
import { it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { inspectSharedFiles } from './lib/shared-upstream.mjs';

it('all upstream files are preserved and downstream changes are additions only', (t) => {
  const { base, issues } = inspectSharedFiles(fileURLToPath(new URL('../', import.meta.url)));
  if (!base) return t.skip('Standalone checkout: no PUBLIC_BASE configured');
  t.diagnostic('Comparing all tracked paths from ' + base);
  assert.equal(issues.length, 0, issues.join('\n'));
});
