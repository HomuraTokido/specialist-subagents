import assert from 'node:assert/strict';
import { it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { inspectSharedFiles } from './lib/shared-upstream.mjs';

it('[P-4] all upstream files are preserved and downstream changes are additions only', (t) => {
  const { base, issues } = inspectSharedFiles(fileURLToPath(new URL('../', import.meta.url)));
  t.diagnostic(base === null ? 'Standalone checkout: no PUBLIC_BASE configured' : 'Comparing all tracked paths from PUBLIC_BASE');
  assert.equal(issues.length, 0, issues.join('\n'));
});
