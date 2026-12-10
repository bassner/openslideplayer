import { readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

// Every app launch gets a fresh user data folder with prepared decks (up to a
// few GB each). Remove them after the run.
export default function teardown() {
  for (const name of readdirSync(tmpdir())) {
    if (/^osp-(e2e|offline|quit)-/.test(name)) rmSync(path.join(tmpdir(), name), { recursive: true, force: true });
  }
}
