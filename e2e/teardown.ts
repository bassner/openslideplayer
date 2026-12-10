import { existsSync, lstatSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

// Every app launch gets a fresh user data folder with prepared decks (up to a
// few GB each), and setup.ts builds the test decks (about 220 MB). All of it
// lives in the temp folder under these names and is removed here.
// Test decks passed in with OSP_FIXTURES (not made by setup.ts) stay.
export default function teardown() {
  const given = process.env.OSP_FIXTURES && !process.env.OSP_FIXTURES_MADE ? process.env.OSP_FIXTURES : null;
  const keep = given && existsSync(given) ? realpathSync(given) : null;
  for (const name of readdirSync(tmpdir())) {
    // Unit tests (osp-test-) clean up after themselves and may run at the same time.
    if (!/^osp-(e2e|offline|quit|fixtures)-/.test(name)) continue;
    const entry = path.join(tmpdir(), name);
    if (!lstatSync(entry).isDirectory()) continue; // never follow a link out of the temp folder
    const dir = realpathSync(entry);
    if (keep && (keep === dir || keep.startsWith(dir + path.sep))) continue;
    rmSync(entry, { recursive: true, force: true });
  }
}
