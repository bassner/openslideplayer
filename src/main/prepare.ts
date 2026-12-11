import { existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs';
import fs from 'node:fs/promises';
import { builtinModules } from 'node:module';
import path from 'node:path';
import semver from 'semver';
import type { PreparedInfo } from './cache';
import { declaredDeps, readPackageJson } from './detect';
import { isJunkName, ROOT_CACHE_DIRS } from './junk';
import { run } from './run';
import { madeForV1Message, rangeCanBeSupported, runsOnBundled, unsupportedMessage } from './support';

export type Runtime = {
  nodeBin: string;
  shimsDir: string;
  coreBin: string;
  coreVersion: string;
  dataDir: string;
};

export type PackageManager = 'npm' | 'pnpm' | 'yarn' | 'bun';

export class PrepareError extends Error {
  constructor(
    message: string,
    readonly detail?: string,
  ) {
    super(message);
  }
}

// Imports a slide may use without an install: OSP's core serves them.
const PROVIDED = new Set(['@open-slide/core', 'react', 'react-dom']);
const BUILTINS = new Set(builtinModules.flatMap((m) => [m, `node:${m}`]));

const LOCKFILES: [string, PackageManager][] = [
  ['pnpm-lock.yaml', 'pnpm'],
  ['yarn.lock', 'yarn'],
  ['package-lock.json', 'npm'],
  ['npm-shrinkwrap.json', 'npm'],
  ['bun.lock', 'bun'],
  ['bun.lockb', 'bun'],
];

// The lockfile decides the manager. `packageManager` only pins the version
// (corepack reads it) and only picks the manager when there is no lockfile.
export function detectPackageManager(root: string): { pm: PackageManager; lockfile: string | null } {
  const lock = LOCKFILES.find(([file]) => existsSync(path.join(root, file)));
  if (lock) return { pm: lock[1], lockfile: lock[0] };
  const declared = readPackageJson(root)?.packageManager;
  if (typeof declared === 'string') {
    const name = declared.split('@')[0];
    if (name === 'pnpm' || name === 'yarn' || name === 'bun') return { pm: name, lockfile: null };
  }
  return { pm: 'npm', lockfile: null };
}

export function packageName(specifier: string): string | null {
  if (specifier.startsWith('.') || specifier.startsWith('/') || specifier.includes(':')) {
    return specifier.startsWith('node:') ? specifier : null;
  }
  if (specifier.startsWith('@assets') || specifier.startsWith('@/')) return null;
  const parts = specifier.split('/');
  if (specifier.startsWith('@')) return parts.length >= 2 ? `${parts[0]}/${parts[1]}` : null;
  return parts[0] ?? null;
}

const IMPORT_RE =
  /(?:import|export)\s+(?:[^'"`;]*?\s+from\s+)?['"]([^'"\n]+)['"]|import\(\s*['"]([^'"\n]+)['"]\s*\)|require\(\s*['"]([^'"\n]+)['"]\s*\)/g;

export function importedPackages(source: string): string[] {
  const out = new Set<string>();
  for (const m of source.matchAll(IMPORT_RE)) {
    // Type-only imports vanish at build time and need no package.
    if (/^(?:import|export)\s+type\s/.test(m[0])) continue;
    const spec = m[1] ?? m[2] ?? m[3];
    const name = spec ? packageName(spec) : null;
    if (name) out.add(name);
  }
  return [...out];
}

const SOURCE_EXT = /\.(tsx?|jsx?|mjs|cjs|mts|cts)$/;

// Calls `fn` with the text of every source file the deck itself has: slides,
// themes, config and shared component folders (no node_modules, caches or
// dot folders).
export function forEachSource(root: string, fn: (text: string, file: string) => void): void {
  const rootCaches = new Set(ROOT_CACHE_DIRS);
  const visit = (dir: string, depth: number) => {
    if (depth > 12) return;
    let names: string[] = [];
    try {
      names = readdirSync(dir);
    } catch {
      return;
    }
    for (const name of names) {
      const full = path.join(dir, name);
      let stat: ReturnType<typeof lstatSync>;
      try {
        stat = lstatSync(full);
      } catch {
        continue;
      }
      if (stat.isDirectory()) {
        if (depth === 0 && rootCaches.has(name)) continue;
        if (!isJunkName(name, true) && !name.startsWith('.') && name !== 'node_modules') visit(full, depth + 1);
      } else if (SOURCE_EXT.test(name) && stat.size < 4 * 1024 * 1024) {
        fn(readFileSync(full, 'utf8'), full);
      }
    }
  };
  visit(root, 0);
}

// Packages the deck's own source imports. Only those need an install; tooling
// in devDependencies does not.
export function scanImports(root: string): string[] {
  const out = new Set<string>();
  forEachSource(root, (text) => {
    for (const p of importedPackages(text)) out.add(p);
  });
  return [...out].sort();
}

// Packages the deck's source imports that OSP does not provide: they need an install.
export function extraPackages(root: string): string[] {
  return scanImports(root).filter((name) => !PROVIDED.has(name) && !BUILTINS.has(name) && !name.startsWith('@types/'));
}

export type InstallPlan = {
  needed: boolean;
  // Packages the deck imports that OSP does not provide.
  missing: string[];
  // True when the deck's @open-slide/core range excludes the version OSP ships.
  needsOwnCore: boolean;
  wantedCore: string | null;
  // The deck asks only for open-slide 1: it runs with the core OSP ships.
  madeForV1: boolean;
};

export function planInstall(root: string, bundledCore: string): InstallPlan {
  const deps = declaredDeps(readPackageJson(root));
  const wantedCore = deps['@open-slide/core'] ?? null;
  const madeForV1 = wantedCore !== null && runsOnBundled(wantedCore, bundledCore);
  // `workspace:*`, git URLs and tags are not semver ranges: serve those with the bundled core.
  const needsOwnCore =
    wantedCore !== null &&
    !madeForV1 &&
    semver.validRange(wantedCore) !== null &&
    !semver.satisfies(bundledCore, wantedCore, { includePrerelease: true });
  const missing = extraPackages(root);
  return { needed: needsOwnCore || missing.length > 0, missing, needsOwnCore, wantedCore, madeForV1 };
}

// Fixes deck files that would stop open-slide or the install for reasons the
// user cannot act on. Returns notes for the log.
export async function sanitizeWorkspace(root: string): Promise<string[]> {
  const notes: string[] = [];
  const file = path.join(root, 'package.json');
  const pkg = readPackageJson(root);
  if (pkg) {
    let changed = false;
    for (const field of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']) {
      const deps = pkg[field] as Record<string, string> | undefined;
      // A v1 leftover: core refuses to start while the workspace lists vite.
      if (deps && 'vite' in deps) {
        delete deps.vite;
        changed = true;
        notes.push(`Removed "vite" from ${field} (open-slide 2 ships its own).`);
      }
    }
    if (changed) await fs.writeFile(file, `${JSON.stringify(pkg, null, 2)}\n`);
  }
  // Yarn Plug'n'Play leaves no node_modules for Vite to resolve from.
  const yarnrc = path.join(root, '.yarnrc.yml');
  if (existsSync(yarnrc)) {
    const text = readFileSync(yarnrc, 'utf8');
    if (!/^nodeLinker:\s*node-modules/m.test(text)) {
      const next = text.replace(/^nodeLinker:.*$/m, '').trimEnd();
      await fs.writeFile(yarnrc, `${next}\nnodeLinker: node-modules\n`);
      notes.push('Switched Yarn to node_modules mode.');
    }
  }
  for (const pnp of ['.pnp.cjs', '.pnp.loader.mjs', '.pnp.js']) {
    await fs.rm(path.join(root, pnp), { force: true });
  }
  return notes;
}

function installArgs(pm: PackageManager, withLock: boolean, root: string): [string, string[]] {
  if (pm === 'pnpm') return ['pnpm', withLock ? ['install', '--frozen-lockfile'] : ['install', '--no-frozen-lockfile']];
  if (pm === 'yarn') {
    const berry = existsSync(path.join(root, '.yarnrc.yml'));
    if (berry) return ['yarn', withLock ? ['install', '--immutable'] : ['install', '--no-immutable']];
    return ['yarn', withLock ? ['install', '--frozen-lockfile', '--non-interactive'] : ['install', '--non-interactive']];
  }
  return ['npm', withLock ? ['ci', '--no-audit', '--no-fund'] : ['install', '--no-audit', '--no-fund']];
}

export function installEnv(rt: Runtime): NodeJS.ProcessEnv {
  return {
    PATH: `${rt.shimsDir}:/usr/bin:/bin:/usr/sbin:/sbin`,
    HOME: process.env.HOME,
    TMPDIR: process.env.TMPDIR,
    LANG: 'en_US.UTF-8',
    CI: 'true',
    FORCE_COLOR: '0',
    NO_COLOR: '1',
    COREPACK_HOME: path.join(rt.dataDir, 'corepack'),
    COREPACK_ENABLE_DOWNLOAD_PROMPT: '0',
    COREPACK_ENABLE_AUTO_PIN: '0',
    COREPACK_ENABLE_STRICT: '0',
    npm_config_cache: path.join(rt.dataDir, 'npm-cache'),
    npm_config_update_notifier: 'false',
    npm_config_fund: 'false',
    npm_config_audit: 'false',
    // npm's defaults retry for minutes when the network is gone.
    npm_config_fetch_retries: '2',
    npm_config_fetch_retry_mintimeout: '2000',
    npm_config_fetch_retry_maxtimeout: '10000',
    // Test hook: point installs at a dead registry to simulate no internet.
    ...(process.env.OSP_TEST === '1' && process.env.OSP_TEST_REGISTRY
      ? { npm_config_registry: process.env.OSP_TEST_REGISTRY, COREPACK_NPM_REGISTRY: process.env.OSP_TEST_REGISTRY }
      : {}),
  };
}

const OFFLINE_MESSAGE =
  'This deck needs extra packages, and they could not be downloaded. Connect to the internet once; after that it opens offline.';

function registryUrl(): string {
  if (process.env.OSP_TEST === '1' && process.env.OSP_TEST_REGISTRY) return process.env.OSP_TEST_REGISTRY;
  return 'https://registry.npmjs.org/';
}

// A quick check before an install, so "no internet" is reported in seconds
// instead of after npm's retries. Only network failures count; any HTTP
// answer means the registry is reachable.
export async function registryReachable(url = registryUrl(), timeoutMs = 6000): Promise<boolean> {
  try {
    await fetch(new URL('-/ping', url), { signal: AbortSignal.timeout(timeoutMs) });
    return true;
  } catch {
    return false;
  }
}

const OFFLINE_RE = /ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENETUNREACH|getaddrinfo|network/i;

async function runInstall(
  rt: Runtime,
  root: string,
  pm: PackageManager,
  withLock: boolean,
  log: (text: string) => void,
  signal?: AbortSignal,
): Promise<{ ok: boolean; offline: boolean }> {
  const [cmd, args] = installArgs(pm, withLock, root);
  log(`$ ${cmd} ${args.join(' ')}\n`);
  const { done } = run(path.join(rt.shimsDir, cmd), args, {
    cwd: root,
    env: installEnv(rt),
    timeoutMs: 10 * 60 * 1000,
    onOutput: log,
    signal,
  });
  const res = await done;
  if (res.timedOut) log('\nThe install took longer than 10 minutes and was stopped.\n');
  return { ok: res.code === 0, offline: res.code !== 0 && OFFLINE_RE.test(res.output) };
}

// True when every package is in the deck copy's node_modules. Intake never
// copies node_modules, so these are packages OSP installed itself.
export function packagesInstalled(root: string, names: string[]): boolean {
  return names.every((name) => existsSync(path.join(root, 'node_modules', name, 'package.json')));
}

export async function prepareWorkspace(
  rt: Runtime,
  root: string,
  log: (text: string) => void,
  signal?: AbortSignal,
  previous?: PreparedInfo,
): Promise<{ prepared: PreparedInfo; notices: string[] }> {
  const notices: string[] = [];
  for (const note of await sanitizeWorkspace(root)) log(`${note}\n`);

  const plan = planInstall(root, rt.coreVersion);
  if (plan.madeForV1 && plan.wantedCore) {
    notices.push(madeForV1Message(plan.wantedCore, rt.coreVersion));
    log(`${madeForV1Message(plan.wantedCore, rt.coreVersion)}\n`);
  }
  if (!plan.needed) {
    // Left from an earlier install, for example of the deck's own open-slide.
    await fs.rm(path.join(root, 'node_modules'), { recursive: true, force: true });
    log(`No install needed: the deck only uses what OpenSlidePlayer ships (open-slide ${rt.coreVersion}).\n`);
    return {
      prepared: { core: 'bundled', coreVersion: rt.coreVersion, installedWith: null, at: Date.now() },
      notices,
    };
  }
  if (plan.needsOwnCore && plan.wantedCore && !rangeCanBeSupported(plan.wantedCore, rt.coreVersion)) {
    throw new PrepareError(unsupportedMessage(plan.wantedCore, rt.coreVersion));
  }
  if (plan.missing.length) log(`The deck imports: ${plan.missing.join(', ')}\n`);
  // After an OSP update with a new open-slide, a deck is prepared again. The
  // packages installed before still serve it, also when an earlier OSP ran the
  // deck's own open-slide 1: the running core maps @open-slide/core to itself
  // and dedupes React. So a deck that opened without internet keeps doing so.
  if (!plan.needsOwnCore && previous?.installedWith && packagesInstalled(root, plan.missing)) {
    log(`Already installed (${previous.installedWith}); nothing to download.\n`);
    return {
      prepared: { core: 'bundled', coreVersion: rt.coreVersion, installedWith: previous.installedWith, at: Date.now() },
      notices,
    };
  }
  if (plan.needsOwnCore) log(`The deck asks for @open-slide/core ${plan.wantedCore}; OpenSlidePlayer ships ${rt.coreVersion}, so the deck's own version is installed.\n`);

  if (!(await registryReachable())) {
    log('\nThe package registry cannot be reached.\n');
    throw new PrepareError(OFFLINE_MESSAGE);
  }

  let { pm, lockfile } = detectPackageManager(root);
  if (pm === 'bun') {
    notices.push('This deck uses bun. OpenSlidePlayer installed it with npm instead.');
    pm = 'npm';
    lockfile = null;
  }
  await fs.rm(path.join(root, 'node_modules'), { recursive: true, force: true });

  let result = await runInstall(rt, root, pm, lockfile !== null, log, signal);
  if (signal?.aborted) throw new PrepareError('Cancelled.');
  if (!result.ok && result.offline) {
    throw new PrepareError(OFFLINE_MESSAGE);
  }
  if (!result.ok && lockfile) {
    log(`\nInstall with ${lockfile} failed. Trying once more without it.\n`);
    await fs.rm(path.join(root, lockfile), { force: true });
    await fs.rm(path.join(root, 'node_modules'), { recursive: true, force: true });
    if (signal?.aborted) throw new PrepareError('Cancelled.');
    result = await runInstall(rt, root, pm, false, log, signal);
    if (result.ok) notices.push(`The deck's ${lockfile} did not work, so its packages were installed without it.`);
  }
  if (!result.ok) {
    throw new PrepareError(
      result.offline ? OFFLINE_MESSAGE : `Installing the deck's packages with ${pm} failed.`,
    );
  }

  const ownBin = path.join(root, 'node_modules', '@open-slide', 'core', 'bin.js');
  if (plan.needsOwnCore) {
    if (!existsSync(ownBin)) {
      throw new PrepareError(`The deck needs @open-slide/core ${plan.wantedCore}, but the install did not provide it.`);
    }
    const version = readPackageJson(path.dirname(ownBin))?.version;
    return {
      prepared: {
        core: 'own',
        coreVersion: typeof version === 'string' ? version : 'unknown',
        installedWith: pm,
        at: Date.now(),
      },
      notices,
    };
  }
  return {
    prepared: { core: 'bundled', coreVersion: rt.coreVersion, installedWith: pm, at: Date.now() },
    notices,
  };
}
