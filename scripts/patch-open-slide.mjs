// Turns off open-slide's editor and agent panel in the @open-slide/core that
// OSP ships (see src/main/core-patch.ts). Runs after every npm install and
// again in the build, which stops if the patch is missing.
//
// When @open-slide/core changes version, this stops on purpose. Then check the
// new version: every way to edit the deck or start an agent must sit behind
// import.meta.env.DEV or PROD in src/app or dist/index.js (search for fetch calls
// to /__ endpoints and keyboard shortcuts). Fix the patch if not, then update
// EXPECTED below.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { transformSync } from 'esbuild';

// The app uses the same code for decks with their own open-slide (deck.ts).
// This package is CommonJS, so Node cannot load the .ts file directly.
const source = readFileSync(new URL('../src/main/core-patch.ts', import.meta.url), 'utf8');
const { patchCore } = await import(
  `data:text/javascript,${encodeURIComponent(transformSync(source, { loader: 'ts', format: 'esm' }).code)}`
);

// switches: editor checks set to build values; tweaks: player tweaks (core-patch.ts TWEAKS).
const EXPECTED = { version: '2.6.0', switches: 49, tweaks: 11 };

export function patchBundledCore(root) {
  const coreDir = path.join(root, 'node_modules', '@open-slide', 'core');
  const { version } = JSON.parse(readFileSync(path.join(coreDir, 'package.json'), 'utf8'));
  if (version !== EXPECTED.version) {
    throw new Error(
      `@open-slide/core is ${version}, the editor patch was checked for ${EXPECTED.version}. Check the new version as described in scripts/patch-open-slide.mjs, then update EXPECTED.`,
    );
  }
  const result = patchCore(coreDir);
  if (result.switches !== EXPECTED.switches || result.tweaks !== EXPECTED.tweaks || result.left.length > 0) {
    throw new Error(
      `Editor patch for @open-slide/core ${version}: ${result.switches} checks patched (expected ${EXPECTED.switches}), ${result.tweaks} player tweaks (expected ${EXPECTED.tweaks}), still reading dev mode: ${result.left.join(', ') || 'none'}.`,
    );
  }
  return result;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const { switches } = patchBundledCore(root);
  console.log(`open-slide editor and agent panel off (${switches} checks)`);
}
