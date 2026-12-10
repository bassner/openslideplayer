import { existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { isJunkName } from './junk';

const CONFIG_FILES = ['open-slide.config.ts', 'open-slide.config.js', 'open-slide.config.mjs'];

export type PackageJson = Record<string, unknown> & {
  name?: unknown;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
};

export function readPackageJson(dir: string): PackageJson | null {
  try {
    const pkg = JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8'));
    return pkg && typeof pkg === 'object' ? (pkg as PackageJson) : null;
  } catch {
    return null;
  }
}

export function declaredDeps(pkg: PackageJson | null): Record<string, string> {
  const out: Record<string, string> = {};
  for (const field of ['dependencies', 'devDependencies'] as const) {
    const deps = pkg?.[field];
    if (deps && typeof deps === 'object') {
      for (const [k, v] of Object.entries(deps)) if (typeof v === 'string') out[k] = v;
    }
  }
  return out;
}

function hasSlides(dir: string): boolean {
  const slides = path.join(dir, 'slides');
  if (!existsSync(slides)) return false;
  try {
    return readdirSync(slides, { withFileTypes: true }).some(
      (e) =>
        e.isDirectory() &&
        ['index.tsx', 'index.jsx'].some((f) => existsSync(path.join(slides, e.name, f))),
    );
  } catch {
    return false;
  }
}

// 3 = package.json depends on @open-slide/core, 2 = config file, 1 = slides/<id>/index.tsx.
function tier(dir: string): number {
  if ('@open-slide/core' in declaredDeps(readPackageJson(dir))) return 3;
  if (CONFIG_FILES.some((f) => existsSync(path.join(dir, f)))) return 2;
  if (hasSlides(dir)) return 1;
  return 0;
}

// Finds open-slide workspaces below `root`. Returns the outermost matches of
// the strongest kind, so a deck inside a wrapper folder is found and a
// workspace is never split into its own nested parts.
export function findWorkspaces(root: string): string[] {
  const found: { dir: string; tier: number }[] = [];
  // No depth limit: a deck can be nested anywhere. Directory symlinks are not
  // followed (lstat), so the walk cannot loop.
  const walk = (dir: string) => {
    const t = tier(dir);
    if (t > 0) found.push({ dir, tier: t });
    let entries: string[] = [];
    try {
      entries = readdirSync(dir).filter((name) => {
        if (isJunkName(name, true) || name.startsWith('.')) return false;
        try {
          return lstatSync(path.join(dir, name)).isDirectory();
        } catch {
          return false;
        }
      });
    } catch {
      return;
    }
    for (const name of entries.sort()) {
      // Inside a workspace only `slides` can hold more workspaces by mistake;
      // do not descend into a workspace's own folders.
      if (t > 0) continue;
      walk(path.join(dir, name));
    }
  };
  walk(root);
  if (found.length === 0) return [];
  const best = Math.max(...found.map((f) => f.tier));
  return found.filter((f) => f.tier === best).map((f) => f.dir);
}

export function workspaceName(dir: string, fallback: string): string {
  const pkg = readPackageJson(dir);
  const name = typeof pkg?.name === 'string' ? pkg.name.trim() : '';
  // The CLI's template default says nothing about the deck.
  if (name && name !== 'playground') return name;
  return fallback;
}

export function listPresentations(dir: string): string[] {
  const slides = path.join(dir, 'slides');
  try {
    return readdirSync(slides, { withFileTypes: true })
      .filter(
        (e) =>
          e.isDirectory() &&
          /^[A-Za-z0-9_-]+$/.test(e.name) &&
          ['index.tsx', 'index.jsx'].some((f) => existsSync(path.join(slides, e.name, f))),
      )
      .map((e) => e.name)
      .sort();
  } catch {
    return [];
  }
}
