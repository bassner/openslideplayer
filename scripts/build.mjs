import { cpSync, mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(root, 'dist');
rmSync(out, { recursive: true, force: true });

const common = { bundle: true, sourcemap: 'linked', logLevel: 'warning', target: 'chrome140' };

await Promise.all([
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
console.log('built dist/');
