import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { countsForFolder, sourceSignature, watchSource } from '../src/main/watch';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const dirs: string[] = [];
const tmp = () => {
  const d = mkdtempSync(path.join(os.tmpdir(), 'osp-watch-'));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('what counts as a change of the original', () => {
  it('counts deck files, not what OSP does not copy', () => {
    expect(countsForFolder('slides/a/index.tsx')).toBe(true);
    expect(countsForFolder('package.json')).toBe(true);
    expect(countsForFolder('slides/a/assets/dist/logo.svg')).toBe(true);
    expect(countsForFolder('node_modules/react/index.js')).toBe(false);
    expect(countsForFolder('node_modules')).toBe(false);
    expect(countsForFolder('.git/index')).toBe(false);
    expect(countsForFolder('slides/.DS_Store')).toBe(false);
    expect(countsForFolder('dist/index.html')).toBe(false);
    expect(countsForFolder('.open-slide/current.json')).toBe(false);
  });
});

describe('watchSource', () => {
  it('reports one change after a burst of saves in a folder, none for junk', async () => {
    const dir = tmp();
    mkdirSync(path.join(dir, 'slides'));
    mkdirSync(path.join(dir, 'node_modules'));
    let calls = 0;
    const stop = watchSource(dir, 'folder', () => calls++, { quietMs: 200 });
    await sleep(300);
    writeFileSync(path.join(dir, 'node_modules', 'x.js'), '1');
    writeFileSync(path.join(dir, '.DS_Store'), '1');
    await sleep(600);
    expect(calls).toBe(0);
    for (let i = 0; i < 5; i++) writeFileSync(path.join(dir, 'slides', 'a.tsx'), String(i));
    await sleep(600);
    expect(calls).toBe(1);
    stop();
    writeFileSync(path.join(dir, 'slides', 'a.tsx'), 'after stop');
    await sleep(600);
    expect(calls).toBe(1);
  });

  it('sees a zip replaced by a new file, not its neighbours', async () => {
    const dir = tmp();
    const zip = path.join(dir, 'deck.zip');
    writeFileSync(zip, 'old');
    let calls = 0;
    const stop = watchSource(zip, 'zip', () => calls++, { quietMs: 200 });
    await sleep(300);
    writeFileSync(path.join(dir, 'other.txt'), 'x');
    await sleep(600);
    expect(calls).toBe(0);
    writeFileSync(path.join(dir, 'deck.zip.tmp'), 'new');
    renameSync(path.join(dir, 'deck.zip.tmp'), zip);
    // Busy neighbours right after the change do not postpone the report.
    for (let i = 0; i < 4; i++) {
      await sleep(100);
      writeFileSync(path.join(dir, 'other.txt'), String(i));
    }
    // Reported 200 ms after the zip changed, not 200 ms after the last neighbour.
    await sleep(120);
    expect(calls).toBe(1);
    stop();
  });

  it('reports a change made after the original was read but before watching started', async () => {
    const dir = tmp();
    mkdirSync(path.join(dir, 'slides'));
    writeFileSync(path.join(dir, 'slides', 'a.tsx'), 'old');
    const baseline = sourceSignature(dir, 'folder');
    await sleep(20);
    writeFileSync(path.join(dir, 'slides', 'a.tsx'), 'saved while preparing');
    let calls = 0;
    const stop = watchSource(dir, 'folder', () => calls++, { baseline, quietMs: 200 });
    await sleep(600);
    expect(calls).toBe(1);
    stop();
    const unchanged = tmp();
    writeFileSync(path.join(unchanged, 'a.txt'), 'x');
    let none = 0;
    const stop2 = watchSource(unchanged, 'folder', () => none++, { baseline: sourceSignature(unchanged, 'folder'), quietMs: 200 });
    await sleep(600);
    expect(none).toBe(0);
    stop2();
  });

  it('does not throw for a source that is gone', () => {
    const stop = watchSource(path.join(tmp(), 'missing'), 'folder', () => {});
    expect(() => stop()).not.toThrow();
  });
});
