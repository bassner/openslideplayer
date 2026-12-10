import { readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

// Every app launch gets a fresh user data folder with prepared decks (up to a
// few GB each), and setup.ts builds the test decks (about 220 MB). All of it
// lives in the temp folder under these names and is removed here.
export default function teardown() {
  for (const name of readdirSync(tmpdir())) {
    if (/^osp-(e2e|offline|quit|fixtures|test)-/.test(name)) rmSync(path.join(tmpdir(), name), { recursive: true, force: true });
  }
}
