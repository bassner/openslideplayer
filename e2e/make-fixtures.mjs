// Builds the deck fixtures for the end-to-end tests: node e2e/make-fixtures.mjs <out dir>
// Needs the internet once (npx @open-slide/cli init, npm install for Linux).
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const out = path.resolve(process.argv[2] ?? 'e2e-fixtures');
const decks = path.join(out, 'decks');
const zips = path.join(out, 'zips');
mkdirSync(decks, { recursive: true });
mkdirSync(zips, { recursive: true });
const sh = (cmd, args, cwd) => execFileSync(cmd, args, { cwd, stdio: ['ignore', 'pipe', 'inherit'], encoding: 'utf8' });

// 1. Fresh deck exactly as the CLI makes it (with node_modules installed).
const fresh = path.join(decks, 'fresh');
if (!existsSync(path.join(fresh, 'package.json'))) {
  sh('npx', ['-y', '@open-slide/cli@2.0.1', 'init', 'fresh', '--use-npm', '--no-git'], decks);
}
const freshPkg = JSON.parse(readFileSync(path.join(fresh, 'package.json'), 'utf8'));

function workspace(name, { pkg = {}, slides = {}, files = {} } = {}) {
  const dir = path.join(decks, name);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const base = { name, private: true, type: 'module', dependencies: { ...freshPkg.dependencies }, devDependencies: { ...freshPkg.devDependencies } };
  writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ ...base, ...pkg, dependencies: { ...base.dependencies, ...(pkg.dependencies ?? {}) } }, null, 2));
  cpSync(path.join(fresh, 'open-slide.config.ts'), path.join(dir, 'open-slide.config.ts'));
  cpSync(path.join(fresh, 'tsconfig.json'), path.join(dir, 'tsconfig.json'));
  for (const [id, src] of Object.entries(slides)) {
    mkdirSync(path.join(dir, 'slides', id), { recursive: true });
    writeFileSync(path.join(dir, 'slides', id, 'index.tsx'), src);
  }
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    writeFileSync(path.join(dir, rel), text);
  }
  return dir;
}

const notesAnim = readFileSync(path.join(here, 'fixtures', 'notes-anim.tsx'), 'utf8');
const simple = (title) =>
  `import type { Page, SlideMeta } from '@open-slide/core';\nconst A: Page = () => <div style={{ fontSize: 120, padding: 160 }}>${title} one</div>;\nconst B: Page = () => <div style={{ fontSize: 120, padding: 160 }}>${title} two</div>;\nexport const meta: SlideMeta = { title: '${title}' };\nexport const notes = ['${title} note one', '${title} note two'];\nexport default [A, B] satisfies Page[];\n`;
const confettiSlide = `import confetti from 'canvas-confetti';\nimport type { Page } from '@open-slide/core';\nconst A: Page = () => <div style={{ fontSize: 120, padding: 160 }} onClick={() => confetti()}>Confetti {typeof confetti}</div>;\nexport default [A] satisfies Page[];\n`;

// 2. Notes + animated + interactive + steps.
workspace('notes-anim', { slides: { 'notes-and-motion': notesAnim } });
// 3. Two presentations in one workspace.
workspace('multi', { slides: { alpha: simple('Alpha'), beta: simple('Beta') } });
// 4. A slide imports an extra package (install path, npm without lockfile).
workspace('extra-dep', { pkg: { dependencies: { 'canvas-confetti': '1.9.4' } }, slides: { party: confettiSlide } });
// 5. bun lockfile → installed with npm instead.
workspace('bun-deck', { pkg: { dependencies: { 'canvas-confetti': '1.9.4' } }, slides: { party: confettiSlide }, files: { 'bun.lock': '{ "lockfileVersion": 1 }\n' } });
// 6. Broken lockfile → retried without it.
workspace('bad-lock', { pkg: { dependencies: { 'canvas-confetti': '1.9.4' } }, slides: { party: confettiSlide }, files: { 'package-lock.json': '{ this is not json' } });
// 7. Pins an older core → installs and runs the deck's own core (native binding from the cache).
workspace('own-core', { pkg: { dependencies: { '@open-slide/core': '2.5.0' } }, slides: { legacy: simple('Legacy') } });

// 12. Many popular npm packages plus resources from the internet at run time.
const zooDeps = {
  recharts: '3.11.3', d3: '7.9.2', 'chart.js': '4.6.3', 'react-chartjs-2': '6.0.0', three: '0.187.0', motion: '15.0.2',
  katex: '0.19.1', mermaid: '12.4.1', shiki: '4.6.1', '@iconify/react': '6.0.5', 'date-fns': '4.4.0',
  'lucide-react': '1.89.0', 'canvas-confetti': '1.9.4',
};
workspace('deps-zoo', { pkg: { dependencies: zooDeps }, slides: { zoo: readFileSync(path.join(here, 'fixtures', 'zoo.tsx'), 'utf8') } });

// 13. A live demo from another server, a V key for the backup video, and a trailer with sound.
const liveDemo = workspace('live-demo', { slides: { live: readFileSync(path.join(here, 'fixtures', 'live-demo.tsx'), 'utf8') } });
mkdirSync(path.join(liveDemo, 'slides', 'live', 'assets'), { recursive: true });
cpSync(path.join(here, 'fixtures', 'clip.mp4'), path.join(liveDemo, 'slides', 'live', 'assets', 'clip.mp4'));

// 14. A deck built with `open-slide build` (decks/static-build), and the deck it
//     came from, which keeps its dist/ folder (it must still open as a deck).
//     The HTML export is made by the e2e test itself with open-slide's own button.
const staticSrc = workspace('static-src', { slides: { talk: readFileSync(path.join(here, 'fixtures', 'static-talk.tsx'), 'utf8') } });
mkdirSync(path.join(staticSrc, 'slides', 'talk', 'assets'), { recursive: true });
// Larger than Vite's 4 KB inline limit, so it stays a file in the build and the export.
const dots = Array.from({ length: 160 }, (_, i) => `<circle cx="${(i * 37) % 640}" cy="${(i * 53) % 360}" r="${6 + (i % 9)}" fill="hsl(${(i * 23) % 360} 80% 60%)"/>`).join('');
writeFileSync(path.join(staticSrc, 'slides', 'talk', 'assets', 'photo.svg'), `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360" viewBox="0 0 640 360"><rect width="640" height="360" fill="#1e293b"/>${dots}</svg>`);
symlinkSync(path.join(fresh, 'node_modules'), path.join(staticSrc, 'node_modules'));
sh('node', [path.join(fresh, 'node_modules', '@open-slide', 'core', 'bin.js'), 'build'], staticSrc);
rmSync(path.join(staticSrc, 'node_modules'));
const staticBuild = path.join(decks, 'static-build');
rmSync(staticBuild, { recursive: true, force: true });
cpSync(path.join(staticSrc, 'dist'), staticBuild, { recursive: true });

// Zips -----------------------------------------------------------------
const zipDir = (src, zip, { keepParent = true } = {}) => {
  rmSync(zip, { force: true });
  // ditto is what Finder's "Compress" uses: it writes __MACOSX/._ files.
  sh('ditto', ['-c', '-k', '--sequesterRsrc', ...(keepParent ? ['--keepParent'] : []), src, zip]);
};

// 8. Fresh deck zipped WITH node_modules from another machine (real linux-x64 install),
//    plus build caches and a lockfile from another package manager.
const foreign = path.join(out, 'stage-foreign', 'their-talk');
rmSync(path.dirname(foreign), { recursive: true, force: true });
mkdirSync(foreign, { recursive: true });
for (const f of ['package.json', 'package-lock.json', 'open-slide.config.ts', 'tsconfig.json', 'slides', 'themes', 'assets']) {
  if (existsSync(path.join(fresh, f))) cpSync(path.join(fresh, f), path.join(foreign, f), { recursive: true });
}
sh('npm', ['install', '--os=linux', '--cpu=x64', '--no-audit', '--no-fund', '--ignore-scripts'], foreign);
// A Linux x64 native binding like the one a Linux machine would have installed.
const linuxBinding = path.join(foreign, 'node_modules', '@rolldown', 'binding-linux-x64-gnu');
mkdirSync(linuxBinding, { recursive: true });
writeFileSync(path.join(linuxBinding, 'package.json'), JSON.stringify({ name: '@rolldown/binding-linux-x64-gnu', version: '1.0.0', os: ['linux'], cpu: ['x64'], main: 'rolldown-binding.linux-x64-gnu.node' }));
writeFileSync(path.join(linuxBinding, 'rolldown-binding.linux-x64-gnu.node'), Buffer.concat([Buffer.from([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1]), Buffer.alloc(4096)]));
mkdirSync(path.join(foreign, '.vite', 'deps'), { recursive: true });
writeFileSync(path.join(foreign, '.vite', 'deps', 'stale.js'), 'stale');
mkdirSync(path.join(foreign, 'dist'), { recursive: true });
writeFileSync(path.join(foreign, 'dist', 'index.html'), '<!-- old build -->');
writeFileSync(path.join(foreign, 'yarn.lock'), '# yarn lockfile v1\n');
writeFileSync(path.join(foreign, '.DS_Store'), 'junk');
zipDir(foreign, path.join(zips, 'foreign-node-modules.zip'));

// 9. Wrapper folder + __MACOSX (ditto) around the notes deck.
const wrap = path.join(out, 'stage-wrapper', 'Conference talk');
rmSync(path.dirname(wrap), { recursive: true, force: true });
mkdirSync(wrap, { recursive: true });
cpSync(path.join(decks, 'notes-anim'), path.join(wrap, 'slides-final'), { recursive: true });
writeFileSync(path.join(wrap, 'README.txt'), 'Here is my deck!');
zipDir(wrap, path.join(zips, 'wrapper-macosx.zip'));

// 10. Two separate decks in one zip.
const two = path.join(out, 'stage-two', 'two-decks');
rmSync(path.dirname(two), { recursive: true, force: true });
mkdirSync(two, { recursive: true });
cpSync(path.join(decks, 'multi'), path.join(two, 'first'), { recursive: true });
cpSync(path.join(decks, 'notes-anim'), path.join(two, 'second'), { recursive: true });
zipDir(two, path.join(zips, 'two-decks.zip'));

// 11. A zip with path traversal.
const evil = path.join(zips, 'evil.zip');
writeFileSync(evil, Buffer.from(sh('node', [path.join(here, 'make-evil-zip.mjs')]), 'base64'));

for (const name of ['stage-foreign', 'stage-wrapper', 'stage-two']) rmSync(path.join(out, name), { recursive: true, force: true });
console.log(`fixtures ready in ${out}`);
