import { readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

// Every app launch gets a fresh user data folder with prepared decks (up to a
// few GB each), and setup.ts builds the test decks (about 220 MB). All of it
// lives in the temp folder under these names and is removed here.
// Test decks passed in with OSP_FIXTURES (not made by setup.ts) stay.
export default function teardown() {
  const keep = process.env.OSP_FIXTURES && !process.env.OSP_FIXTURES_MADE ? path.resolve(process.env.OSP_FIXTURES) : null;
  for (const name of readdirSync(tmpdir())) {
    const dir = path.join(tmpdir(), name);
    if (/^osp-(e2e|offline|quit|fixtures|test)-/.test(name) && dir !== keep) rmSync(dir, { recursive: true, force: true });
  }
}
