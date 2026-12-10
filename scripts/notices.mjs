// Writes THIRD-PARTY-NOTICES.txt: the license texts of every package that
// ships inside the app, either bundled into dist/ by esbuild or copied into
// node_modules by electron-builder (production dependencies).
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const LICENSE_FILE = /^(licen[cs]e|copying|notice)(\.|-|$)/i;

// "…/node_modules/@scope/name/lib/x.js" → "…/node_modules/@scope/name"
export function packageRoot(file) {
  const parts = file.split(/[\\/]/);
  const i = parts.lastIndexOf('node_modules');
  if (i < 0) return null;
  const len = parts[i + 1]?.startsWith('@') ? 3 : 2;
  return parts.length > i + len ? parts.slice(0, i + len).join(path.sep) : null;
}

function repoUrl(pkg) {
  const r = typeof pkg.repository === 'string' ? pkg.repository : pkg.repository?.url;
  if (!r) return pkg.homepage ?? null;
  if (/^[\w-]+\/[\w.-]+$/.test(r)) return `https://github.com/${r}`;
  return r.replace(/^git\+/, '').replace(/^git:\/\//, 'https://').replace(/\.git$/, '');
}

// Upstream license texts for packages that ship without a license file,
// named like "@scope+name.txt".
const FALLBACK_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'packaging', 'licenses');

export function noticeFor(dir, fallbackDir = FALLBACK_DIR) {
  const pkg = JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8'));
  const license = typeof pkg.license === 'string' ? pkg.license : (pkg.license?.type ?? 'not stated');
  const repo = repoUrl(pkg);
  const lines = [`${pkg.name} ${pkg.version}`, `License: ${license}`];
  if (repo) lines.push(`Source: ${repo}`);
  lines.push(`This version as published: https://www.npmjs.com/package/${pkg.name}/v/${pkg.version}`);
  const files = readdirSync(dir).filter((f) => LICENSE_FILE.test(f)).sort();
  // MPL-2.0 §3.2: say where the source of this exact version is.
  if (/MPL/.test(license) && repo) lines.push(`Source of this version: ${repo}/tree/v${pkg.version}`);
  if (pkg.name === '@open-slide/core') {
    lines.push('Changed by OpenSlidePlayer: editor and agent panel switched off (scripts/patch-open-slide.mjs in the OpenSlidePlayer source).');
  }
  if (files.length === 0) {
    const fallback = path.join(fallbackDir, `${pkg.name.replace('/', '+')}.txt`);
    if (!existsSync(fallback)) throw new Error(`${pkg.name} ships no license file: add its upstream license text as ${fallback}`);
    lines.push('', `The package ships no license file. ${readFileSync(fallback, 'utf8').trimEnd()}`);
  }
  for (const f of files) lines.push('', readFileSync(path.join(dir, f), 'utf8').trimEnd());
  return { name: pkg.name, version: pkg.version, text: lines.join('\n') };
}

function productionPackages(root) {
  const out = execFileSync('npm', ['ls', '--omit=dev', '--all', '--parseable'], { cwd: root, encoding: 'utf8' });
  return out.split('\n').filter((p) => p && p !== root && existsSync(path.join(p, 'package.json')));
}

function header(root) {
  const electron = JSON.parse(readFileSync(path.join(root, 'node_modules/electron/package.json'), 'utf8')).version;
  const chrome = execFileSync(createRequire(path.join(root, 'package.json'))('electron'), ['-p', 'process.versions.chrome'], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    encoding: 'utf8',
  }).trim();
  return `OpenSlidePlayer is free software under the GNU Affero General Public License 3.0
(LICENSE.txt next to this file). Source code: https://github.com/bassner/openslideplayer

OpenSlidePlayer includes the software below. Each part keeps its own license.

Also inside the app, with their license files:
- Electron ${electron}: LICENSE.electron.txt; Chromium ${chrome}: LICENSES.chromium.html (Contents/Resources)
- FFmpeg, as Contents/Frameworks/Electron Framework.framework/Libraries/libffmpeg.dylib, under the
  GNU Lesser General Public License 2.1 (text in LICENSES.chromium.html, section "ffmpeg"). It is
  Electron's unchanged build of Chromium's FFmpeg. Source: the third_party/ffmpeg revision named in
  https://chromium.googlesource.com/chromium/src/+/refs/tags/${chrome}/DEPS
  (https://chromium.googlesource.com/chromium/third_party/ffmpeg), built with Electron's
  configuration and patches: https://github.com/electron/electron/tree/v${electron}
- Node.js: node/LICENSE (Contents/Resources); npm and corepack keep their license files in node/lib/node_modules
`;
}

// Also writes bundled-packages.txt (name@version of each package compiled into
// dist/), for the release's source download.
export function writeNotices(root, bundledFiles, outFile) {
  const dirs = new Set(productionPackages(root));
  const bundled = new Set();
  for (const f of bundledFiles) {
    const dir = packageRoot(path.resolve(root, f));
    if (!dir || !existsSync(path.join(dir, 'package.json'))) continue;
    dirs.add(dir);
    const pkg = JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8'));
    bundled.add(`${pkg.name}@${pkg.version}`);
  }
  writeFileSync(path.join(path.dirname(outFile), 'bundled-packages.txt'), [...bundled].sort().join('\n') + '\n');
  const notices = [...dirs].map((d) => noticeFor(d));
  const seen = new Set();
  const unique = notices
    .filter((n) => !seen.has(`${n.name}@${n.version}`) && seen.add(`${n.name}@${n.version}`))
    .sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version));
  const sep = `\n\n${'='.repeat(78)}\n\n`;
  writeFileSync(outFile, header(root) + sep + unique.map((n) => n.text).join(sep) + '\n');
  return unique.length;
}
