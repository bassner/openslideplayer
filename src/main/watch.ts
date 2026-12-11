import { type Dirent, type FSWatcher, readdirSync, statSync, watch } from 'node:fs';
import path from 'node:path';
import { isJunkName, isJunkPath, ROOT_CACHE_DIRS } from './junk';

// Watches the folder or zip a deck was opened from and calls `changed` once
// after a burst of changes (an editor saving, a zip being rewritten). Changes
// OSP would not copy (node_modules, .git, .DS_Store, build caches at the
// root) do not count. Returns a function that stops watching.
export function watchSource(source: string, kind: 'zip' | 'folder', changed: () => void, quietMs = 800): () => void {
  let timer: NodeJS.Timeout | null = null;
  const bump = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(changed, quietMs);
  };
  let watcher: FSWatcher | null = null;
  try {
    if (kind === 'folder') {
      // macOS also delivers events from just before the watch started: only a
      // real difference to the files seen at the start counts.
      let seen = folderSignature(source);
      const check = () => {
        const now = folderSignature(source);
        if (now === seen) return;
        seen = now;
        changed();
      };
      watcher = watch(source, { recursive: true }, (_event, file) => {
        if (file && !countsForFolder(String(file))) return;
        if (timer) clearTimeout(timer);
        timer = setTimeout(check, quietMs);
      });
    } else {
      // Zip tools often replace the file, so watch its folder. macOS does not
      // always name the file in the event: compare the zip's own stat instead.
      let seen = signature(source);
      watcher = watch(path.dirname(source), () => {
        const now = signature(source);
        if (now === seen) return;
        seen = now;
        // Moved away or deleted: nothing to update from.
        if (now !== 'gone') bump();
      });
    }
    watcher.on('error', () => stop());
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
