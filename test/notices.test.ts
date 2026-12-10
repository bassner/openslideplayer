import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
// @ts-expect-error plain JS build script without types
import { noticeFor, packageRoot } from '../scripts/notices.mjs';

const tmp = mkdtempSync(path.join(os.tmpdir(), 'osp-test-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

function pkg(name: string, json: object, files: Record<string, string> = {}) {
  const dir = path.join(tmp, 'node_modules', name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name, version: '1.2.3', ...json }));
  for (const [f, text] of Object.entries(files)) writeFileSync(path.join(dir, f), text);
  return dir;
}

describe('third-party notices', () => {
  it('finds the package folder of a bundled file', () => {
    expect(packageRoot('/a/node_modules/yauzl/index.js')).toBe('/a/node_modules/yauzl');
    expect(packageRoot('/a/node_modules/@scope/x/lib/y.js')).toBe('/a/node_modules/@scope/x');
    expect(packageRoot('/a/node_modules/b/node_modules/c/d.js')).toBe('/a/node_modules/b/node_modules/c');
    expect(packageRoot('/a/src/main.ts')).toBeNull();
  });

  it('copies the license text and the source address', () => {
    const dir = pkg('with-file', { license: 'MPL-2.0', repository: { url: 'git+https://github.com/o/r.git' } }, { LICENSE: 'Full text' });
    const n = noticeFor(dir);
    expect(n.text).toContain('with-file 1.2.3\nLicense: MPL-2.0\nSource: https://github.com/o/r');
    expect(n.text).toContain('Full text');
  });

  it('takes the upstream text for a package without a license file, and fails without one', () => {
    const dir = pkg('@s/no-file', { license: 'MIT', repository: 'o/r' });
    const fallback = path.join(tmp, 'licenses');
    expect(() => noticeFor(dir, fallback)).toThrow('ships no license file');
    mkdirSync(fallback, { recursive: true });
    writeFileSync(path.join(fallback, '@s+no-file.txt'), 'Upstream MIT text');
    const n = noticeFor(dir, fallback);
    expect(n.text).toContain('Source: https://github.com/o/r');
    expect(n.text).toContain('The package ships no license file. Upstream MIT text');
  });

  it('links the exact source of an MPL package', () => {
    const dir = pkg('mpl-pkg', { license: 'MPL-2.0', repository: 'o/r' }, { LICENSE: 'MPL text' });
    expect(noticeFor(dir).text).toContain('Source of this version: https://github.com/o/r/tree/v1.2.3');
  });
});
