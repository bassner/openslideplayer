import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { codeFingerprint, trustDetail } from '../src/main/trust';

const made: string[] = [];
function deck(pkg: object, slides: Record<string, string>): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'osp-test-'));
  made.push(dir);
  writeFileSync(path.join(dir, 'package.json'), JSON.stringify(pkg));
  for (const [id, src] of Object.entries(slides)) {
    mkdirSync(path.join(dir, 'slides', id), { recursive: true });
    writeFileSync(path.join(dir, 'slides', id, 'index.tsx'), src);
  }
  return dir;
}
afterAll(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

describe('trust question', () => {
  it('shows title, file, author, date, packages and network devices', () => {
    const dir = deck(
      { name: 'slides', author: { name: 'Example Team' }, dependencies: { '@open-slide/core': '^2.0.0' } },
      {
        review: `import confetti from 'canvas-confetti';\nconst HOST = '10.20.0.5';\nexport const meta = { title: 'Sample Talk', createdAt: '2026-01-15T10:00:00Z' };\nexport default [];`,
      },
    );
    const text = trustDetail(dir, '/Users/x/Downloads/Talk 2.zip', '2.6.0');
    expect(text).toContain('slides written as code');
    expect(text).toContain('Title: Sample Talk');
    expect(text).toContain('File: Talk 2.zip');
    expect(text).toContain('Author (as the deck says): Example Team');
    expect(text).toContain('Created: 15 January 2026');
    expect(text).toContain("Extra packages the slides import: canvas-confetti (installed from npm with everything the deck's package.json lists)");
    expect(text).toContain('Your network: connects to 10.20.0.5');
  });
  it('says what is missing instead of leaving it out', () => {
    const dir = deck({ name: 'slides' }, { a: 'export default [];', b: "export const meta = { title: 'Beta' };\nexport default [];" });
    const text = trustDetail(dir, '/tmp/talk', '2.6.0');
    expect(text).toContain('Titles: A, Beta');
    expect(text).toContain('Author (as the deck says): not stated');
    expect(text).toContain('Created: not stated');
    expect(text).toContain('Extra packages the slides import: none');
    expect(text).not.toContain('Your network');
  });
});

describe('codeFingerprint', () => {
  const deck = (files: Record<string, string>) => {
    const dir = mkdtempSync(path.join(tmpdir(), 'osp-fp-'));
    made.push(dir);
    for (const [rel, text] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
      writeFileSync(path.join(dir, rel), text);
    }
    return dir;
  };
  const base = { 'package.json': '{"name":"d"}', 'open-slide.config.ts': 'export default {};', 'slides/a/index.tsx': 'A' };
  it('stays the same when only slides, assets or themes change', () => {
    const a = codeFingerprint(deck(base));
    expect(a).not.toBeNull();
    expect(codeFingerprint(deck({ ...base, 'slides/a/index.tsx': 'B', 'assets/x.png': 'x', 'themes/t.md': 't' }))).toBe(a);
  });
  it('changes with package.json, lockfiles, the config or other files', () => {
    const a = codeFingerprint(deck(base));
    expect(codeFingerprint(deck({ ...base, 'package.json': '{"name":"d","scripts":{"postinstall":"x"}}' }))).not.toBe(a);
    expect(codeFingerprint(deck({ ...base, 'package-lock.json': '{}' }))).not.toBe(a);
    expect(codeFingerprint(deck({ ...base, 'open-slide.config.ts': 'export default { port: 1 };' }))).not.toBe(a);
    expect(codeFingerprint(deck({ ...base, 'components/x.ts': 'x' }))).not.toBe(a);
  });
  it('has none when the config imports any local file', () => {
    expect(codeFingerprint(deck({ ...base, 'open-slide.config.ts': "import x from './slides/a/data';\nexport default {};" }))).toBeNull();
    expect(codeFingerprint(deck({ ...base, 'open-slide.config.ts': "import { h } from './lib/helper';\nexport default {};" }))).toBeNull();
    expect(codeFingerprint(deck({ ...base, 'open-slide.config.ts': "export default { x: require('../up') };" }))).toBeNull();
    expect(codeFingerprint(deck({ ...base, 'open-slide.config.ts': "import { defineConfig } from '@open-slide/core';\nexport default {};" }))).not.toBeNull();
  });
  it('changes when a slide imports a package that needs an install', () => {
    const a = codeFingerprint(deck(base));
    expect(codeFingerprint(deck({ ...base, 'slides/a/index.tsx': "import c from 'canvas-confetti';\nA" }))).not.toBe(a);
    expect(codeFingerprint(deck({ ...base, 'slides/a/index.tsx': "import { useState } from 'react';\nA" }))).toBe(a);
  });
});
