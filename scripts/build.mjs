import { cpSync, mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { writeNotices } from './notices.mjs';
import { patchBundledCore } from './patch-open-slide.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(root, 'dist');
rmSync(out, { recursive: true, force: true });
// Never build with open-slide's editor on, also after `npm ci --ignore-scripts`.
patchBundledCore(root);

const common = { bundle: true, metafile: true, sourcemap: 'linked', logLevel: 'warning', target: 'chrome140' };

const results = await Promise.all([
  build({
    ...common,
    entryPoints: [path.join(root, 'src/main/main.ts')],
    outfile: path.join(out, 'main/main.js'),
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    external: ['electron'],
  }),
  ...['bridge', 'shell'].map((name) =>
    build({
      ...common,
      entryPoints: [path.join(root, `src/preload/${name}.ts`)],
      outfile: path.join(out, `preload/${name}.js`),
      platform: 'node',
      format: 'cjs',
      external: ['electron'],
    }),
  ),
  build({
    ...common,
    entryPoints: [path.join(root, 'src/shell/shell.ts')],
    outfile: path.join(out, 'shell/shell.js'),
    platform: 'browser',
    format: 'iife',
  }),
]);

mkdirSync(path.join(out, 'shell'), { recursive: true });
for (const f of ['index.html', 'shell.css']) cpSync(path.join(root, 'src/shell', f), path.join(out, 'shell', f));
const bundled = results.flatMap((r) => Object.keys(r.metafile.inputs));
const count = writeNotices(root, bundled, path.join(out, 'THIRD-PARTY-NOTICES.txt'));
console.log(`built dist/ (${count} third-party packages in THIRD-PARTY-NOTICES.txt)`);
