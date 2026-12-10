// What OSP never copies out of a deck, and what it deletes before an install.

// Skipped at any depth: dependencies, VCS data and macOS/Windows litter.
const JUNK_DIRS_ANYWHERE = new Set(['node_modules', '__MACOSX', '.git', '.svn', '.hg']);
const JUNK_FILES = new Set(['.DS_Store', 'Thumbs.db', 'desktop.ini', '.localized']);

// Build and dev caches. Only removed at the workspace root, because a folder
// called `dist` or `build` deeper down (e.g. in slide assets) can be content.
export const ROOT_CACHE_DIRS = [
  '.next',
  '.nuxt',
  '.output',
  '.vite',
  '.turbo',
  '.cache',
  '.parcel-cache',
  '.vercel',
  '.netlify',
  '.open-slide',
  'dist',
];

export function isJunkName(name: string, isDir: boolean): boolean {
  if (isDir) return JUNK_DIRS_ANYWHERE.has(name);
  // AppleDouble resource forks: `._name` next to every file zipped on macOS.
  return JUNK_FILES.has(name) || name.startsWith('._');
}

// `rel` uses forward slashes and is relative to the extraction or copy root.
export function isJunkPath(rel: string): boolean {
  const parts = rel.split('/').filter(Boolean);
  for (let i = 0; i < parts.length; i++) {
    const last = i === parts.length - 1;
    // Every segment before the last one is a directory.
    if (isJunkName(parts[i] as string, !last)) return true;
  }
  return false;
}
