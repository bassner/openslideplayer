import { existsSync, mkdirSync, mkdtempSync, rmSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { hashWorkspace } from '../src/main/cache';
import { findWorkspaces, listPresentations, workspaceName } from '../src/main/detect';
import { copyFolder, extractZip, IntakeError, safeEntryPath } from '../src/main/intake';
import { isJunkPath } from '../src/main/junk';
import { makeZip } from './zip-writer';

const made: string[] = [];
const tmp = () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'osp-test-'));
  made.push(dir);
  return dir;
};
afterAll(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});
const PKG = JSON.stringify({ name: 'demo', dependencies: { '@open-slide/core': '^2.6.0' } });
const SLIDE = 'export default [() => null];\n';

function writeZip(entries: Parameters<typeof makeZip>[0]): string {
  const file = path.join(tmp(), 'deck.zip');
  writeFileSync(file, makeZip(entries));
  return file;
}

describe('safeEntryPath', () => {
  it('normalizes plain paths', () => {
    expect(safeEntryPath('deck/./slides/a/index.tsx')).toBe('deck/slides/a/index.tsx');
    expect(safeEntryPath('deck\\slides\\x.tsx')).toBe('deck/slides/x.tsx');
  });
  it.each(['../evil', 'a/../../evil', '/etc/passwd', 'C:/evil', 'a/..'])('rejects %s', (name) => {
    expect(() => safeEntryPath(name)).toThrow(IntakeError);
  });
});

describe('junk', () => {
  it.each([
    ['node_modules/x/index.js', true],
    ['deck/node_modules/.bin/vite', true],
    ['__MACOSX/deck/._index.tsx', true],
    ['deck/.DS_Store', true],
    ['deck/slides/a/._index.tsx', true],
    ['deck/.git/config', true],
    ['deck/slides/a/index.tsx', false],
    ['deck/slides/a/assets/dist/logo.png', false],
  ])('%s → %s', (p, junk) => expect(isJunkPath(p)).toBe(junk));
});

describe('extractZip', () => {
  it('extracts a deck in a wrapper folder and skips __MACOSX, node_modules and .DS_Store', async () => {
    const zip = writeZip([
      { name: 'wrapper/', dir: true },
      { name: 'wrapper/my-talk/package.json', data: PKG },
      { name: 'wrapper/my-talk/slides/intro/index.tsx', data: SLIDE },
      { name: 'wrapper/my-talk/node_modules/@rolldown/binding-linux-x64-gnu/rolldown.node', data: 'ELF' },
      { name: 'wrapper/my-talk/.DS_Store', data: 'x' },
      { name: '__MACOSX/wrapper/my-talk/._package.json', data: 'x' },
    ]);
    const out = tmp();
    await extractZip(zip, out);
    expect(existsSync(path.join(out, 'wrapper/my-talk/package.json'))).toBe(true);
    expect(existsSync(path.join(out, 'wrapper/my-talk/node_modules'))).toBe(false);
    expect(existsSync(path.join(out, '__MACOSX'))).toBe(false);
    expect(existsSync(path.join(out, 'wrapper/my-talk/.DS_Store'))).toBe(false);
    expect(findWorkspaces(out)).toEqual([path.join(out, 'wrapper/my-talk')]);
  });

  it('rejects path traversal', async () => {
    const zip = writeZip([
      { name: 'deck/package.json', data: PKG },
      { name: '../../escape.txt', data: 'pwned' },
    ]);
    const out = path.join(tmp(), 'out');
    mkdirSync(out);
    await expect(extractZip(zip, out)).rejects.toThrow(/unsafe path|cannot be read|damaged/);
    expect(existsSync(path.join(out, '..', '..', 'escape.txt'))).toBe(false);
  });

  it('rejects absolute paths', async () => {
    const zip = writeZip([{ name: '/tmp/osp-absolute-escape.txt', data: 'pwned' }]);
    await expect(extractZip(zip, tmp())).rejects.toThrow();
    expect(existsSync('/tmp/osp-absolute-escape.txt')).toBe(false);
  });

  it('skips symlink entries', async () => {
    const zip = writeZip([
      { name: 'deck/package.json', data: PKG },
      { name: 'deck/secret', data: '/etc/passwd', symlink: true },
    ]);
    const out = tmp();
    await extractZip(zip, out);
    expect(existsSync(path.join(out, 'deck/secret'))).toBe(false);
    expect(existsSync(path.join(out, 'deck/package.json'))).toBe(true);
  });

  it('reports a damaged zip as such', async () => {
    const file = path.join(tmp(), 'bad.zip');
    writeFileSync(file, Buffer.from('PK\u0003\u0004 definitely not a zip'));
    await expect(extractZip(file, tmp())).rejects.toBeInstanceOf(IntakeError);
  });
});

describe('copyFolder', () => {
  it('copies without junk and only follows symlinks to files inside the deck', async () => {
    const src = tmp();
    mkdirSync(path.join(src, 'slides/a'), { recursive: true });
    mkdirSync(path.join(src, 'node_modules/react'), { recursive: true });
    writeFileSync(path.join(src, 'package.json'), PKG);
    writeFileSync(path.join(src, 'AGENTS.md'), 'agents');
    writeFileSync(path.join(src, 'slides/a/index.tsx'), SLIDE);
    writeFileSync(path.join(src, 'node_modules/react/index.js'), '');
    writeFileSync(path.join(src, '.DS_Store'), '');
    symlinkSync('AGENTS.md', path.join(src, 'CLAUDE.md'));
    symlinkSync('/etc/hosts', path.join(src, 'outside'));
    const out = tmp();
    await copyFolder(src, out);
    expect(readFileSync(path.join(out, 'CLAUDE.md'), 'utf8')).toBe('agents');
    expect(existsSync(path.join(out, 'outside'))).toBe(false);
    expect(existsSync(path.join(out, 'node_modules'))).toBe(false);
    expect(existsSync(path.join(out, '.DS_Store'))).toBe(false);
    expect(readFileSync(path.join(src, 'package.json'), 'utf8')).toBe(PKG); // original untouched
  });
});

describe('findWorkspaces', () => {
  it('prefers a package.json with @open-slide/core and returns the outermost match', () => {
    const root = tmp();
    mkdirSync(path.join(root, 'a/b/c/d/e/f/g/deck/slides/x'), { recursive: true });
    writeFileSync(path.join(root, 'a/b/c/d/e/f/g/deck/package.json'), PKG);
    writeFileSync(path.join(root, 'a/b/c/d/e/f/g/deck/slides/x/index.tsx'), SLIDE);
    expect(findWorkspaces(root)).toEqual([path.join(root, 'a/b/c/d/e/f/g/deck')]);
  });
  it('finds a deck without package.json by its slides folder', () => {
    const root = tmp();
    mkdirSync(path.join(root, 'talk/slides/x'), { recursive: true });
    writeFileSync(path.join(root, 'talk/slides/x/index.tsx'), SLIDE);
    expect(findWorkspaces(root)).toEqual([path.join(root, 'talk')]);
  });
  it('returns every deck when there are several', () => {
    const root = tmp();
    for (const d of ['one', 'two']) {
      mkdirSync(path.join(root, d), { recursive: true });
      writeFileSync(path.join(root, d, 'package.json'), PKG);
    }
    expect(findWorkspaces(root).sort()).toEqual([path.join(root, 'one'), path.join(root, 'two')]);
  });
  it('returns nothing for a folder without a deck', () => {
    const root = tmp();
    writeFileSync(path.join(root, 'readme.txt'), 'hi');
    expect(findWorkspaces(root)).toEqual([]);
  });
  it('lists presentations and names the workspace', () => {
    const root = tmp();
    for (const id of ['intro', 'deep-dive']) {
      mkdirSync(path.join(root, 'slides', id), { recursive: true });
      writeFileSync(path.join(root, 'slides', id, 'index.tsx'), SLIDE);
    }
    mkdirSync(path.join(root, 'slides', 'empty'));
    writeFileSync(path.join(root, 'package.json'), PKG);
    expect(listPresentations(root)).toEqual(['deep-dive', 'intro']);
    expect(workspaceName(root, 'fallback')).toBe('demo');
  });
});

describe('hashWorkspace', () => {
  it('cannot be fooled by moving bytes between a file name and its content', async () => {
    const a = tmp();
    const b = tmp();
    writeFileSync(path.join(a, 'x'), 'y\0z');
    writeFileSync(path.join(b, 'x'), 'y');
    writeFileSync(path.join(b, 'z'), '');
    expect(await hashWorkspace(a)).not.toBe(await hashWorkspace(b));
  });
  it('ignores junk and root caches but sees source changes', async () => {
    const a = tmp();
    mkdirSync(path.join(a, 'slides/x'), { recursive: true });
    writeFileSync(path.join(a, 'package.json'), PKG);
    writeFileSync(path.join(a, 'slides/x/index.tsx'), SLIDE);
    const before = await hashWorkspace(a);
    mkdirSync(path.join(a, 'node_modules/x'), { recursive: true });
    writeFileSync(path.join(a, 'node_modules/x/i.js'), '1');
    mkdirSync(path.join(a, 'dist'));
    writeFileSync(path.join(a, 'dist/index.html'), '1');
    writeFileSync(path.join(a, '.DS_Store'), '1');
    expect(await hashWorkspace(a)).toBe(before);
    writeFileSync(path.join(a, 'slides/x/index.tsx'), `${SLIDE}// changed\n`);
    expect(await hashWorkspace(a)).not.toBe(before);
  });
});
