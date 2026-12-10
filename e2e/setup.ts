import { execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import teardown from './teardown';

// Clears what an interrupted earlier run left behind, then builds the test
// decks in a temp folder unless OSP_FIXTURES points at existing ones.
// teardown.ts deletes everything again after the run. One run at a time: the
// runs share the two test displays.
export default function setup() {
  teardown();
  if (process.env.OSP_FIXTURES) return;
  const out = mkdtempSync(path.join(tmpdir(), 'osp-fixtures-'));
  execFileSync('node', [path.join(__dirname, 'make-fixtures.mjs'), out], { stdio: 'inherit' });
  process.env.OSP_FIXTURES = out;
  process.env.OSP_FIXTURES_MADE = '1';
}
