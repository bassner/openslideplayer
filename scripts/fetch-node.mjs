// Downloads the Node.js runtime OSP ships (darwin-arm64), checks its SHA-256 against
// nodejs.org's SHASUMS256.txt, and adds corepack (Node >= 25 no longer bundles it).
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync, chmodSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const NODE_VERSION = '26.15.0';
const COREPACK_VERSION = '0.37.0';
const ARCH = process.env.OSP_NODE_ARCH ?? 'arm64';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const vendor = path.join(root, 'vendor');
const target = path.join(vendor, 'node');
const stamp = path.join(target, '.osp-version');
const wanted = `${NODE_VERSION}-${ARCH}+corepack-${COREPACK_VERSION}`;

if (existsSync(stamp) && readFileSync(stamp, 'utf8') === wanted) {
  console.log(`vendor/node is up to date (${wanted})`);
  process.exit(0);
}

const name = `node-v${NODE_VERSION}-darwin-${ARCH}`;
const base = `https://nodejs.org/dist/v${NODE_VERSION}`;

async function download(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

const sums = (await download(`${base}/SHASUMS256.txt`)).toString('utf8');
const line = sums.split('\n').find((l) => l.endsWith(`  ${name}.tar.xz`));
if (!line) throw new Error(`${name}.tar.xz missing from SHASUMS256.txt`);
const expected = line.split(/\s+/)[0];

console.log(`downloading ${name}.tar.xz`);
const tarball = await download(`${base}/${name}.tar.xz`);
const actual = createHash('sha256').update(tarball).digest('hex');
if (actual !== expected) throw new Error(`checksum mismatch: ${actual} != ${expected}`);

rmSync(target, { recursive: true, force: true });
mkdirSync(vendor, { recursive: true });
const tmp = path.join(vendor, `${name}.tar.xz`);
writeFileSync(tmp, tarball);
execFileSync('tar', ['-xJf', tmp, '-C', vendor]);
rmSync(tmp);
execFileSync('mv', [path.join(vendor, name), target]);

// Only the runtime and npm are needed: drop headers, docs and man pages.
for (const p of ['include', 'share', 'CHANGELOG.md', 'README.md']) {
  rmSync(path.join(target, p), { recursive: true, force: true });
}

console.log(`adding corepack@${COREPACK_VERSION}`);
const corepackDir = path.join(target, 'lib', 'node_modules', 'corepack');
mkdirSync(corepackDir, { recursive: true });
const packed = execFileSync('npm', ['pack', `corepack@${COREPACK_VERSION}`, '--silent', '--pack-destination', vendor], {
  encoding: 'utf8',
}).trim();
execFileSync('tar', ['-xzf', path.join(vendor, packed), '-C', corepackDir, '--strip-components=1']);
rmSync(path.join(vendor, packed));

// Shims put first on PATH for installs and for scripts that call `node` by name.
const shims = path.join(target, 'shims');
mkdirSync(shims, { recursive: true });
const shim = (file, script) => {
  const p = path.join(shims, file);
  writeFileSync(p, `#!/bin/sh\nhere="$(cd "$(dirname "$0")" && pwd)"\n${script}\n`);
  chmodSync(p, 0o755);
};
const node = '"$here/../bin/node"';
const lib = '"$here/../lib/node_modules';
shim('node', `exec ${node} "$@"`);
shim('npm', `exec ${node} ${lib}/npm/bin/npm-cli.js" "$@"`);
shim('npx', `exec ${node} ${lib}/npm/bin/npx-cli.js" "$@"`);
shim('corepack', `exec ${node} ${lib}/corepack/dist/corepack.js" "$@"`);
for (const pm of ['pnpm', 'pnpx', 'yarn', 'yarnpkg']) {
  shim(pm, `exec ${node} ${lib}/corepack/dist/${pm}.js" "$@"`);
}

writeFileSync(stamp, wanted);
console.log(`vendor/node ready (${wanted})`);
