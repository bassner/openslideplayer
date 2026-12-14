import { createHash, randomBytes } from 'node:crypto';
import { createReadStream, existsSync, readFileSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { isJunkName, ROOT_CACHE_DIRS } from './junk';

export type PreparedInfo = {
  // Which @open-slide/core serves the deck: the one inside OSP, or the deck's own install.
  core: 'bundled' | 'own';
  coreVersion: string;
  installedWith: string | null;
  at: number;
};

export type DeckMeta = {
  id: string;
  // A workspace runs on open-slide's dev server; a build or an HTML export is
  // served as files (static.ts). Missing means workspace.
  kind?: 'workspace' | 'build' | 'export';
  // The page of an export.
  entry?: string;
  name: string;
  source: string;
  createdAt: number;
  lastOpened: number;
  trusted: boolean;
  port?: number;
  // Route of the deck window when it was last used, e.g. /s/intro?p=4.
  lastPath?: string;
  prepared?: PreparedInfo;
  notices: string[];
};

export function isStatic(meta: DeckMeta | null | undefined): boolean {
  return meta?.kind === 'build' || meta?.kind === 'export';
}

export class DeckCache {
  constructor(readonly root: string) {}

  // Meta files are read-modify-written from several places (prepare, route
  // saves, port). One queue per deck, and one for the alias file, so no
  // update is lost.
  private queues = new Map<string, Promise<unknown>>();

  private serial<T>(key: string, task: () => Promise<T>): Promise<T> {
    const prev = this.queues.get(key) ?? Promise.resolve();
    const next = prev.then(task, task);
    this.queues.set(
      key,
      next.catch(() => {}),
    );
    return next;
  }

  get decksDir() {
    return path.join(this.root, 'decks');
  }
  deckDir(id: string) {
    return path.join(this.decksDir, id);
  }
  workspaceDir(id: string) {
    return path.join(this.deckDir(id), 'workspace');
  }
  viteCacheDir(id: string) {
    return path.join(this.root, 'vite', id);
  }
  // Electron's folder for the persist:osp-<id> partition (see security.ts).
  partitionDir(id: string) {
    return path.join(this.root, 'Partitions', `osp-${id}`);
  }
  private get aliasFile() {
    return path.join(this.root, 'aliases.json');
  }
  private get trustFile() {
    return path.join(this.root, 'trusted-sources.json');
  }

  // Trust belongs to the zip file or folder the person approved, by its path,
  // apart from the cached copies (two paths with the same content share one).
  // Approving a build or export (`static`: it only runs as a web page) never
  // counts for a deck at that path, whose code runs on the Mac; the other way
  // round it does.
  isTrustedSource(source: string, scope: 'deck' | 'static' = 'deck'): boolean {
    const list = this.readTrusted() ?? [];
    const p = path.resolve(source);
    return list.includes(p) || (scope === 'static' && list.includes(`static:${p}`));
  }

  private readTrusted(): string[] | null {
    try {
      const list = JSON.parse(readFileSync(this.trustFile, 'utf8'));
      return Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string') : [];
    } catch {
      return null;
    }
  }

  trustSource(source: string, scope: 'deck' | 'static' = 'deck'): Promise<void> {
    return this.serial('trust', async () => {
      const list = new Set(this.readTrusted() ?? []);
      list.add(`${scope === 'static' ? 'static:' : ''}${path.resolve(source)}`);
      await this.writeJson(this.trustFile, [...list].sort());
    });
  }

  // Once, for decks trusted before trust was kept by path (OSP 0.1.0): the
  // path each trusted copy came from counts as approved.
  async migrateTrust(): Promise<void> {
    if (this.readTrusted() !== null) return;
    // A trusted build or export stays a static approval (see isTrustedSource).
    const sources = (await this.list())
      .filter((m) => m.trusted && m.source)
      .map((m) => `${isStatic(m) ? 'static:' : ''}${path.resolve(m.source)}`);
    await this.serial('trust', () => this.writeJson(this.trustFile, [...new Set(sources)].sort()));
  }

  private async writeJson(file: string, value: unknown) {
    await fs.mkdir(this.root, { recursive: true });
    const tmp = `${file}.${randomBytes(4).toString('hex')}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(value));
    await fs.rename(tmp, file);
  }

  async newStagingDir(): Promise<string> {
    const dir = path.join(this.root, 'staging', randomBytes(6).toString('hex'));
    await fs.mkdir(dir, { recursive: true });
    return dir;
  }

  // Vite keeps a prebuilt copy of @open-slide/core per deck and does not notice
  // when the installed one changes (an OSP update, or the editor patch). A new
  // stamp drops all of them; they are rebuilt on the next open.
  async resetViteCaches(stamp: string): Promise<void> {
    const dir = path.join(this.root, 'vite');
    const file = path.join(dir, '.osp-stamp');
    const old = await fs.readFile(file, 'utf8').catch(() => null);
    if (old === stamp) return;
    await fs.rm(dir, { recursive: true, force: true });
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(file, stamp);
  }

  async clearStaging(): Promise<void> {
    await fs.rm(path.join(this.root, 'staging'), { recursive: true, force: true });
  }

  readMeta(id: string): DeckMeta | null {
    try {
      return JSON.parse(readFileSync(path.join(this.deckDir(id), 'meta.json'), 'utf8')) as DeckMeta;
    } catch {
      return null;
    }
  }

  private async writeMetaNow(meta: DeckMeta): Promise<void> {
    const file = path.join(this.deckDir(meta.id), 'meta.json');
    await fs.mkdir(path.dirname(file), { recursive: true });
    const tmp = `${file}.${randomBytes(4).toString('hex')}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(meta, null, 2));
    await fs.rename(tmp, file);
  }

  writeMeta(meta: DeckMeta): Promise<void> {
    return this.serial(`meta:${meta.id}`, () => this.writeMetaNow(meta));
  }

  updateMeta(id: string, patch: Partial<DeckMeta>): Promise<DeckMeta | null> {
    return this.serial(`meta:${id}`, async () => {
      const meta = this.readMeta(id);
      if (!meta) return null;
      const next = { ...meta, ...patch };
      await this.writeMetaNow(next);
      return next;
    });
  }

  isReady(id: string): boolean {
    const meta = this.readMeta(id);
    return Boolean(meta?.prepared || isStatic(meta)) && existsSync(this.workspaceDir(id));
  }

  // Zips map to a deck id by the zip's own hash, so reopening one skips unpacking.
  aliasFor(key: string): string | null {
    try {
      const all = JSON.parse(readFileSync(this.aliasFile, 'utf8')) as Record<string, string>;
      return all[key] ?? null;
    } catch {
      return null;
    }
  }

  setAlias(key: string, id: string): Promise<void> {
    return this.serial('aliases', async () => {
      let all: Record<string, string> = {};
      try {
        all = JSON.parse(await fs.readFile(this.aliasFile, 'utf8'));
      } catch {}
      all[key] = id;
      await fs.mkdir(this.root, { recursive: true });
      const tmp = `${this.aliasFile}.${randomBytes(4).toString('hex')}.tmp`;
      await fs.writeFile(tmp, JSON.stringify(all));
      await fs.rename(tmp, this.aliasFile);
    });
  }

  // Moves a cleaned workspace from staging into the cache. An earlier copy of
  // the same deck that never finished preparing is replaced.
  async adopt(stagedRoot: string, id: string): Promise<void> {
    const target = this.workspaceDir(id);
    await fs.rm(target, { recursive: true, force: true });
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.rename(stagedRoot, target);
  }

  async list(): Promise<DeckMeta[]> {
    const ids = await fs.readdir(this.decksDir).catch(() => [] as string[]);
    return ids
      .map((id) => this.readMeta(id))
      .filter((m): m is DeckMeta => m !== null)
      .sort((a, b) => b.lastOpened - a.lastOpened);
  }

  async remove(id: string): Promise<void> {
    await fs.rm(this.deckDir(id), { recursive: true, force: true });
    await fs.rm(this.viteCacheDir(id), { recursive: true, force: true });
    await fs.rm(this.partitionDir(id), { recursive: true, force: true });
  }

  // Partitions of decks that are no longer in the cache. Run before any deck
  // session exists, so no partition is in use.
  async removeOrphanPartitions(): Promise<void> {
    const names = await fs.readdir(path.join(this.root, 'Partitions')).catch(() => [] as string[]);
    for (const name of names) {
      const id = /^osp-([0-9a-f]+)$/.exec(name)?.[1];
      if (id && !this.readMeta(id)) await fs.rm(this.partitionDir(id), { recursive: true, force: true });
    }
  }
}

export async function removeRootCaches(root: string): Promise<void> {
  for (const name of ROOT_CACHE_DIRS) {
    await fs.rm(path.join(root, name), { recursive: true, force: true });
  }
}

export async function hashFile(file: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
  return hash.digest('hex');
}

// Content hash of a cleaned workspace: file paths and bytes, in a fixed
// order, without junk or root build caches. Equal decks get equal ids no
// matter how they were zipped.
export async function hashWorkspace(root: string): Promise<string> {
  const hash = createHash('sha256');
  const rootCaches = new Set(ROOT_CACHE_DIRS);
  async function walk(dir: string, rel: string) {
    const entries = (await fs.readdir(dir, { withFileTypes: true })).sort((a, b) =>
      a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
    );
    for (const e of entries) {
      const relPath = rel ? `${rel}/${e.name}` : e.name;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (isJunkName(e.name, true) || (rel === '' && rootCaches.has(e.name))) continue;
        await walk(full, relPath);
      } else if (e.isFile()) {
        if (isJunkName(e.name, false)) continue;
        // Length-prefixed path plus the file's own digest: unambiguous
        // boundaries, so two different trees cannot share an id.
        const name = Buffer.from(relPath, 'utf8');
        const len = Buffer.alloc(4);
        len.writeUInt32BE(name.length);
        const fileHash = createHash('sha256');
        for await (const chunk of createReadStream(full)) fileHash.update(chunk as Buffer);
        hash.update(len);
        hash.update(name);
        hash.update(fileHash.digest());
      }
    }
  }
  await walk(root, '');
  return hash.digest('hex').slice(0, 16);
}
