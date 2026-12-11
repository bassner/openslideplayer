import { readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';

// open-slide shows its editor, comments, design panel, page and folder
// actions, update prompt and agent panel only when its app code sees dev mode
// (import.meta.env.DEV true, PROD false). OSP runs open-slide's dev server
// but only presents, so it sets those checks to the values of
// a static build: the app then looks and acts like an exported deck.
// Patched: the app source (src/app) and the prebuilt package entry the slides
// import (dist/index.js, for example image upload by drag and drop).
//
// Kept: slide-errors.ts, which only reads the dev server's error details for a
// broken slide.
const KEEP = new Set(['src/app/lib/slide-errors.ts']);
const DEV = /import\.meta\.env\.DEV\b/g;
const PROD = /import\.meta\.env\.PROD\b/g;
// Left in the code so a second run finds nothing to change and the result can be counted.
const MARK = '/*osp:no-editor*/';

// `changed`: files written by this run.
export type PatchResult = { switches: number; changed: number; left: string[] };

function sourceFiles(dir: string, rel = ''): string[] {
  const out: string[] = [];
  for (const e of readdirSync(path.join(dir, rel), { withFileTypes: true })) {
    const relPath = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...sourceFiles(dir, relPath));
    else if (/\.(ts|tsx)$/.test(e.name) && !/\.test\.tsx?$/.test(e.name)) out.push(relPath);
  }
  return out;
}

// Patches the app code of an installed @open-slide/core in place. Safe to run
// again. `switches` counts all patched checks, also from earlier runs; `left`
// names files that still read dev mode outside KEEP.
export function patchCore(coreDir: string): PatchResult {
  let switches = 0;
  let changed = 0;
  const left: string[] = [];
  for (const rel of [...sourceFiles(coreDir, 'src/app'), 'dist/index.js']) {
    if (KEEP.has(rel)) continue;
    const file = path.join(coreDir, rel);
    const before = readFileSync(file, 'utf8');
    const after = before.replace(DEV, `false${MARK}`).replace(PROD, `true${MARK}`);
    if (after !== before) {
      writeNew(file, after);
      changed++;
    }
    switches += after.split(MARK).length - 1;
    if (/import\.meta\.env\.(DEV|PROD)\b/.test(after)) left.push(rel);
  }
  changed += rootBase(coreDir);
  return { switches, changed, left };
}

// open-slide before 2.4.0 serves the deck under the config's deploy path
// (`base: '/talks/'`), but OSP loads it from the root; from 2.4.0 on
// open-slide does this itself when an app runs it. Set in its Vite config.
const BASE = 'base: config.base ?? "/"';
function rootBase(coreDir: string): number {
  let changed = 0;
  const dist = path.join(coreDir, 'dist');
  for (const name of readdirSync(dist)) {
    if (!name.endsWith('.js')) continue;
    const file = path.join(dist, name);
    const before = readFileSync(file, 'utf8');
    if (!before.includes(BASE)) continue;
    writeNew(file, before.replaceAll(BASE, 'base: "/"/*osp:root-base*/'));
    changed++;
  }
  return changed;
}

// A new file, not a write into the old one: pnpm hard-links package files to
// its shared store, so writing in place would also change open-slide in every
// other project on this Mac.
function writeNew(file: string, text: string) {
  const tmp = `${file}.osp-tmp`;
  writeFileSync(tmp, text);
  renameSync(tmp, file);
}
