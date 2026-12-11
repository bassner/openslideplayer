import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { DeckCache } from '../src/main/cache';

const made: string[] = [];
afterAll(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

async function cacheWith(ids: string[]) {
  const root = mkdtempSync(path.join(tmpdir(), 'osp-test-'));
  made.push(root);
  const cache = new DeckCache(root);
  for (const id of ids) {
    await cache.writeMeta({ id, name: id, source: '/x', createdAt: 0, lastOpened: 0, trusted: false, notices: [] });
    mkdirSync(cache.viteCacheDir(id), { recursive: true });
    mkdirSync(path.join(cache.partitionDir(id), 'Cache'), { recursive: true });
  }
  return cache;
}

describe('deck cache cleanup', () => {
  it('removing a deck also removes its vite cache and storage partition', async () => {
    const cache = await cacheWith(['aaaa', 'bbbb']);
    await cache.remove('aaaa');
    expect(existsSync(cache.deckDir('aaaa'))).toBe(false);
    expect(existsSync(cache.viteCacheDir('aaaa'))).toBe(false);
    expect(existsSync(cache.partitionDir('aaaa'))).toBe(false);
    expect(existsSync(cache.partitionDir('bbbb'))).toBe(true);
  });

  it('removes partitions of decks that are gone and keeps everything else', async () => {
    const cache = await cacheWith(['aaaa']);
    mkdirSync(cache.partitionDir('cccc'), { recursive: true });
    const other = path.join(cache.root, 'Partitions', 'something-else');
    mkdirSync(other, { recursive: true });
    await cache.removeOrphanPartitions();
    expect(existsSync(cache.partitionDir('cccc'))).toBe(false);
    expect(existsSync(cache.partitionDir('aaaa'))).toBe(true);
    expect(existsSync(other)).toBe(true);
  });

  it('drops the vite caches once per new stamp', async () => {
    const cache = await cacheWith(['aaaa']);
    await cache.resetViteCaches('0.1.1');
    expect(existsSync(cache.viteCacheDir('aaaa'))).toBe(false);
    mkdirSync(cache.viteCacheDir('aaaa'), { recursive: true });
    await cache.resetViteCaches('0.1.1');
    expect(existsSync(cache.viteCacheDir('aaaa'))).toBe(true);
    await cache.resetViteCaches('0.1.2');
    expect(existsSync(cache.viteCacheDir('aaaa'))).toBe(false);
  });

  it('works without a partitions folder', async () => {
    const cache = await cacheWith([]);
    await expect(cache.removeOrphanPartitions()).resolves.toBeUndefined();
  });
});

describe('trusted zip files and folders', () => {
  it('keeps approvals by path, apart from the cached copies', async () => {
    const cache = await cacheWith([]);
    expect(cache.isTrustedSource('/talks/a.zip')).toBe(false);
    await cache.trustSource('/talks/a.zip');
    await cache.trustSource('/talks/deck');
    expect(cache.isTrustedSource('/talks/a.zip')).toBe(true);
    expect(cache.isTrustedSource('/talks/../talks/deck')).toBe(true);
    expect(cache.isTrustedSource('/talks/b.zip')).toBe(false);
  });

  it('takes over the paths of decks trusted before (0.1.0) once', async () => {
    const cache = await cacheWith([]);
    await cache.writeMeta({ id: 'aaaa', name: 'a', source: '/talks/old', createdAt: 0, lastOpened: 0, trusted: true, notices: [] });
    await cache.writeMeta({ id: 'bbbb', name: 'b', source: '/talks/no', createdAt: 0, lastOpened: 0, trusted: false, notices: [] });
    await cache.migrateTrust();
    expect(cache.isTrustedSource('/talks/old')).toBe(true);
    expect(cache.isTrustedSource('/talks/no')).toBe(false);
    // Only once: later trusted copies are not added without an approval.
    await cache.writeMeta({ id: 'cccc', name: 'c', source: '/talks/copy', createdAt: 0, lastOpened: 0, trusted: true, notices: [] });
    await cache.migrateTrust();
    expect(cache.isTrustedSource('/talks/copy')).toBe(false);
  });
});
