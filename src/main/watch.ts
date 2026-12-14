import { type Dirent, type FSWatcher, readdirSync, statSync, watch } from 'node:fs';
import path from 'node:path';
import { isJunkName, isJunkPath, ROOT_CACHE_DIRS } from './junk';

// Watches the folder or zip a deck was opened from and calls `changed` once
// after a burst of changes (an editor saving, a zip being rewritten). Only a
// real difference counts: macOS also delivers events from just before a watch
// starts. Files OSP would not copy (node_modules, .git, .DS_Store, build
// caches at the root) do not count. `baseline` is sourceSignature() from when
// OSP read the original; a change made while the deck was being prepared is
// then reported at once. Returns a function that stops watching.
export function watchSource(
  source: string,
  kind: 'zip' | 'folder' | 'html',
  changed: () => void,
  { baseline, quietMs = 800 }: { baseline?: string; quietMs?: number } = {},
): () => void {
  let timer: NodeJS.Timeout | null = null;
  let seen = baseline ?? sourceSignature(source, kind);
  // The zip as last seen in an event, apart from `seen` (as last reported).
  let observed = sourceSignature(source, kind);
  const check = () => {
    const now = sourceSignature(source, kind);
    if (now === seen) return;
    seen = now;
    // Moved away or deleted: nothing to update from.
    if (now !== 'gone') changed();
  };
  const later = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(check, quietMs);
  };
  let watcher: FSWatcher | null = null;
  try {
    watcher =
      kind === 'folder'
        ? watch(source, { recursive: true }, (_event, file) => {
            if (file && !countsForFolder(String(file))) return;
            later();
          })
        : // Zip tools (and editors saving an .html) often replace the file, so watch its folder. macOS does
          // not always name the file in the event: only events after which the
          // zip itself differs restart the wait (a busy Downloads folder would
          // otherwise keep postponing it).
          watch(path.dirname(source), () => {
            const now = sourceSignature(source, kind);
            if (now === observed) return;
            observed = now;
            later();
          });
    watcher.on('error', () => stop());
    if (baseline !== undefined) later();
  } catch {
    // The source is gone or cannot be watched: nothing to offer then.
  }
  function stop() {
    if (timer) clearTimeout(timer);
    timer = null;
    watcher?.close();
    watcher = null;
  }
  return stop;
}

// What the original looks like now: every counted file of a folder, or the
// zip itself, with size and modification time. 'gone' when it is not there.
export function sourceSignature(source: string, kind: 'zip' | 'folder' | 'html'): string {
  if (kind !== 'folder') return signature(source);
  try {
    statSync(source);
  } catch {
    return 'gone';
  }
  return folderSignature(source);
}

export function countsForFolder(rel: string): boolean {
  const parts = rel.split(path.sep).filter(Boolean);
  // The event may name a junk folder itself (its last part), not only files in it.
  if (isJunkPath(parts.join('/')) || parts.some((p) => isJunkName(p, true))) return false;
  return !ROOT_CACHE_DIRS.includes(parts[0] ?? '');
}

function signature(file: string): string {
  try {
    const st = statSync(file);
    return `${st.ino}:${st.size}:${st.mtimeMs}`;
  } catch {
    return 'gone';
  }
}

// Every file OSP would copy, with its size and modification time.
function folderSignature(root: string): string {
  const parts: string[] = [];
  const walk = (rel: string) => {
    let entries: Dirent[];
    try {
      entries = readdirSync(path.join(root, rel), { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const relPath = rel ? `${rel}/${e.name}` : e.name;
      if (!countsForFolder(relPath.split('/').join(path.sep))) continue;
      if (e.isDirectory()) walk(relPath);
      else parts.push(`${relPath}:${signature(path.join(root, relPath))}`);
    }
  };
  walk('');
  return parts.sort().join('\n');
}
