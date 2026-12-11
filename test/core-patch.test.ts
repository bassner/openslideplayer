import { linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { patchCore } from '../src/main/core-patch';
import { changesDeck } from '../src/main/security';

const made: string[] = [];
afterAll(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

function fakeCore(files: Record<string, string>): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'osp-test-'));
  made.push(dir);
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, 'src', rel)), { recursive: true });
    writeFileSync(path.join(dir, 'src', rel), text);
  }
  return dir;
}

describe('open-slide editor patch', () => {
  it('sets dev checks to build values, keeps error details, and is safe to run again', () => {
    const core = fakeCore({
      'app/routes/slide.tsx': 'if (import.meta.env.DEV) edit();\nif (import.meta.env.PROD) return null;\nimport.meta.env.DEVTOOLS;\n',
      'app/lib/slide-errors.ts': 'if (import.meta.env.DEV) details();\n',
      'app/lib/x.test.ts': 'import.meta.env.DEV;\n',
      'vite/server.ts': 'import.meta.env.DEV;\n',
    });
    mkdirSync(path.join(core, 'dist'));
    writeFileSync(path.join(core, 'dist/index.js'), 'const drop = import.meta.env.DEV ? on : {};\n');
    expect(patchCore(core)).toEqual({ switches: 3, changed: 2, left: [] });
    expect(patchCore(core)).toEqual({ switches: 3, changed: 0, left: [] });
    expect(readFileSync(path.join(core, 'dist/index.js'), 'utf8')).toContain('false/*osp:no-editor*/ ? on');
    const slide = readFileSync(path.join(core, 'src/app/routes/slide.tsx'), 'utf8');
    expect(slide).toContain('if (false/*osp:no-editor*/) edit();');
    expect(slide).toContain('if (true/*osp:no-editor*/) return null;');
    expect(slide).toContain('import.meta.env.DEVTOOLS');
    expect(readFileSync(path.join(core, 'src/app/lib/slide-errors.ts'), 'utf8')).toContain('import.meta.env.DEV');
    expect(readFileSync(path.join(core, 'src/app/lib/x.test.ts'), 'utf8')).toContain('import.meta.env.DEV');
    expect(readFileSync(path.join(core, 'src/vite/server.ts'), 'utf8')).toContain('import.meta.env.DEV');
  });

  it('leaves hard-linked copies alone (pnpm store)', () => {
    const core = fakeCore({ 'app/a.tsx': 'if (import.meta.env.DEV) edit();\n' });
    mkdirSync(path.join(core, 'dist'));
    writeFileSync(path.join(core, 'dist/index.js'), 'x;\n');
    const store = path.join(core, 'store-copy.tsx');
    linkSync(path.join(core, 'src/app/a.tsx'), store);
    patchCore(core);
    expect(readFileSync(path.join(core, 'src/app/a.tsx'), 'utf8')).toContain('false/*osp:no-editor*/');
    expect(readFileSync(store, 'utf8')).toBe('if (import.meta.env.DEV) edit();\n');
  });

  it('serves an older core at the root, whatever base its config sets', () => {
    const core = fakeCore({ 'app/a.tsx': 'x;\n' });
    mkdirSync(path.join(core, 'dist'));
    writeFileSync(path.join(core, 'dist/index.js'), 'x;\n');
    writeFileSync(path.join(core, 'dist/config-ABC.js'), '\t\tbase: config.base ?? "/",\n');
    writeFileSync(path.join(core, 'dist/config-NEW.js'), '\t\tbase: isManagedCore() ? "/" : config.base ?? "/",\n');
    expect(patchCore(core).changed).toBe(1);
    expect(readFileSync(path.join(core, 'dist/config-ABC.js'), 'utf8')).toBe('\t\tbase: "/"/*osp:root-base*/,\n');
    expect(readFileSync(path.join(core, 'dist/config-NEW.js'), 'utf8')).toContain('isManagedCore() ? "/" : config.base');
    expect(patchCore(core).changed).toBe(0);
  });

  it('throws for a core without app source', () => {
    expect(() => patchCore(fakeCore({ 'other/a.ts': '' }))).toThrow();
  });
});

describe('dev server write guard', () => {
  it('blocks changes to the deck and lets reading and slide traffic through', () => {
    expect(changesDeck('POST', 'http://127.0.0.1:5173/__edit')).toBe(true);
    expect(changesDeck('PUT', 'http://127.0.0.1:5173/__notes')).toBe(true);
    expect(changesDeck('DELETE', 'http://localhost:5173/__slides/a')).toBe(true);
    expect(changesDeck('POST', 'http://127.0.0.1:5173/__agent/sessions')).toBe(true);
    expect(changesDeck('GET', 'http://127.0.0.1:5173/__notes?slideId=a')).toBe(false);
    expect(changesDeck('POST', 'http://127.0.0.1:5173/api/vote')).toBe(false);
    expect(changesDeck('POST', 'http://10.20.0.5/__edit')).toBe(false);
    expect(changesDeck('POST', 'not a url')).toBe(false);
  });
});
