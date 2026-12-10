import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { trustDetail } from '../src/main/trust';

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
    expect(text).toContain('Author: Example Team');
    expect(text).toContain('Created: 15 January 2026');
    expect(text).toContain('Extra packages: canvas-confetti (downloaded from npm)');
    expect(text).toContain('Your network: connects to 10.20.0.5');
  });
  it('says what is missing instead of leaving it out', () => {
    const dir = deck({ name: 'slides' }, { a: 'export default [];', b: "export const meta = { title: 'Beta' };\nexport default [];" });
    const text = trustDetail(dir, '/tmp/talk', '2.6.0');
    expect(text).toContain('Titles: A, Beta');
    expect(text).toContain('Author: not stated');
    expect(text).toContain('Created: not stated');
    expect(text).toContain('Extra packages: none');
    expect(text).not.toContain('Your network');
  });
});
