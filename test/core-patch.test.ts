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
    expect(patchCore(core)).toEqual({ switches: 3, changed: 2, left: [], tweaks: 0 });
    expect(patchCore(core)).toEqual({ switches: 3, changed: 0, left: [], tweaks: 0 });
    expect(readFileSync(path.join(core, 'dist/index.js'), 'utf8')).toContain('false/*osp:no-editor*/ ? on');
    const slide = readFileSync(path.join(core, 'src/app/routes/slide.tsx'), 'utf8');
    expect(slide).toContain('if (false/*osp:no-editor*/) edit();');
    expect(slide).toContain('if (true/*osp:no-editor*/) return null;');
    expect(slide).toContain('import.meta.env.DEVTOOLS');
    expect(readFileSync(path.join(core, 'src/app/lib/slide-errors.ts'), 'utf8')).toContain('import.meta.env.DEV');
    expect(readFileSync(path.join(core, 'src/app/lib/x.test.ts'), 'utf8')).toContain('import.meta.env.DEV');
    expect(readFileSync(path.join(core, 'src/vite/server.ts'), 'utf8')).toContain('import.meta.env.DEV');
  });

  it('player tweaks: read-only notes drawer, no title or version, Themes and Folders only when there are some', () => {
    const drawer = '<textarea\n  value={value}\n  onChange={(e) => setValue(e.target.value)}\n  placeholder={t.notesDrawer.placeholder}\n/>\n';
    const files = {
      'app/routes/slide.tsx': '{import.meta.env.DEV && (\n  <NotesDrawer slideId={slideId} />\n)}\n{import.meta.env.DEV && <Agent />}\n',
      'app/components/notes-drawer.tsx': drawer,
      'app/components/sidebar/sidebar.tsx': [
        'const shown = folders.length;',
        '<aside>',
        '<div className="flex items-center gap-2.5 px-4">',
        '  <img\n    src={logo}\n    alt=""\n  />',
        '  <h1>{t.home.appTitle}</h1>',
        '</div>',
        '<div className="px-2 pb-3">',
        '  <button type="button" onClick={onOpenCommandMenu} aria-haspopup="dialog">',
        '    <Search className="size-3.5" />',
        '    <kbd>{COMMAND_MENU_SHORTCUT}</kbd>',
        '  </button>',
        '</div>',
        "<FolderItem row={{ kind: 'all' }} />",
        "<FolderItem\n  row={{ kind: 'themes' }}\n  count={themesCount}\n  onDropSlide={() => {}}\n/>",
        '<div className="mt-5 flex h-6">',
        '  <span className="eyebrow">{t.home.folders}</span>',
        '</div>',
        "<FolderItem\n  row={{ kind: 'draft' }}\n  onDropSlide={onDropToDraft}\n/>",
        '</aside>',
      ].join('\n'),
      'app/components/sidebar/sidebar-footer.tsx': 'const label = `v${config.version}`;\n',
      'app/components/command/home-command-menu.tsx': [
        "import { DRAFT_ID, THEMES_ID } from '../sidebar/sidebar';",
        "import { slideIds } from '../../lib/slides';",
        'const folderItems = [{ id: DRAFT_ID }, ...folders.map((f) => f)];',
        "return [{ id: 'folders', items: folderItems }, { id: 'navigation', items: navigation }];",
      ].join('\n'),
      'app/lib/themes.ts': 'export const themes: Theme[] = raw;\n',
      'app/routes/home-shell.tsx': [
        "import { themes as themeRegistry } from '../lib/themes';",
        '<div className="flex">',
        '  <div className="hidden md:block">',
        '    <Sidebar folders={manifest.folders} />',
        '  </div>',
        '  <div className="relative flex min-w-0 flex-1 flex-col md:py-2 md:pr-2">x</div>',
        '</div>',
      ].join('\n'),
    };
    const core = fakeCore(files);
    mkdirSync(path.join(core, 'dist'));
    writeFileSync(path.join(core, 'dist/index.js'), 'x;\n');
    expect(patchCore(core)).toMatchObject({ switches: 1, left: [], tweaks: 14 });
    expect(patchCore(core)).toMatchObject({ switches: 1, changed: 0, tweaks: 14 });
    const read = (rel: string) => readFileSync(path.join(core, 'src', rel), 'utf8');
    expect(read('app/routes/slide.tsx')).toContain('{true/*osp:player:notes*/ && (\n  <NotesDrawer');
    expect(read('app/routes/slide.tsx')).toContain('{false/*osp:no-editor*/ && <Agent />}');
    expect(read('app/components/notes-drawer.tsx')).toContain('readOnly');
    expect(read('app/components/notes-drawer.tsx')).not.toMatch(/onChange|placeholder=/);
    const sidebar = read('app/components/sidebar/sidebar.tsx');
    expect(sidebar).not.toContain('appTitle');
    expect(sidebar).not.toContain('onOpenCommandMenu');
    expect(sidebar).toContain('/*osp:player:title-gap*/ />\n{null/*osp:player:search*/}\n<FolderItem row');
    expect(sidebar).toContain('<aside>\n<div aria-hidden style={{ height: 8 }} /*osp:player:title-gap*/ />');
    const shell = read('app/routes/home-shell.tsx');
    expect(shell).toContain('<div className="hidden md:block" hidden={manifest.folders.length === 0 && themeRegistry.length === 0');
    expect(shell).toContain("style={manifest.folders.length === 0 && themeRegistry.length === 0 ? { paddingLeft: '0.5rem' } : undefined");
    const menu = read('app/components/command/home-command-menu.tsx');
    expect(menu).toContain("import { slideIds } from '../../lib/slides';\nimport { themes as ospThemes } from '../../lib/themes';");
    expect(menu).toContain('items: folderItems.filter((c) => c.id !== `view-${DRAFT_ID}` || folders.length > 0');
    expect(menu).toContain('items: navigation.filter((c) => c.id !== `view-${THEMES_ID}` || ospThemes.length > 0');
    expect(sidebar).toContain("{themesCount > 0 /*osp:player:themes*/ && (<FolderItem\n  row={{ kind: 'themes' }}");
    expect(sidebar).toContain('<div hidden={folders.length === 0 /*osp:player:folders*/} className="mt-5');
    expect(sidebar).toContain("{folders.length > 0 /*osp:player:draft*/ && (<FolderItem\n  row={{ kind: 'draft' }}");
    expect(read('app/components/sidebar/sidebar-footer.tsx')).toContain("const label = ''");

    // A notes drawer that cannot be made read-only stays off.
    const other = fakeCore({ ...files, 'app/components/notes-drawer.tsx': '<textarea onInput={edit} />\n' });
    mkdirSync(path.join(other, 'dist'));
    writeFileSync(path.join(other, 'dist/index.js'), 'x;\n');
    expect(patchCore(other)).toMatchObject({ switches: 2, tweaks: 11 });
    expect(readFileSync(path.join(other, 'src/app/routes/slide.tsx'), 'utf8')).toContain('{false/*osp:no-editor*/ && (\n  <NotesDrawer');

    // Also when only one of two text fields would become read-only.
    const two = fakeCore({ ...files, 'app/components/notes-drawer.tsx': drawer + drawer });
    mkdirSync(path.join(two, 'dist'));
    writeFileSync(path.join(two, 'dist/index.js'), 'x;\n');
    patchCore(two);
    expect(readFileSync(path.join(two, 'src/app/routes/slide.tsx'), 'utf8')).toContain('{false/*osp:no-editor*/ && (\n  <NotesDrawer');

    // Also when a key handler still sets the text (Tab to indent).
    const tab = fakeCore({ ...files, 'app/components/notes-drawer.tsx': drawer.replace('/>', "onKeyDown={() => setValue(value + '  ')}\n/>") });
    mkdirSync(path.join(tab, 'dist'));
    writeFileSync(path.join(tab, 'dist/index.js'), 'x;\n');
    patchCore(tab);
    expect(readFileSync(path.join(tab, 'src/app/routes/slide.tsx'), 'utf8')).toContain('{false/*osp:no-editor*/ && (\n  <NotesDrawer');
  });

  it('player tweaks skip sidebar code they cannot change safely', () => {
    const sidebar = (body: string) => {
      const core = fakeCore({ 'app/components/sidebar/sidebar.tsx': body });
      mkdirSync(path.join(core, 'dist'));
      writeFileSync(path.join(core, 'dist/index.js'), 'x;\n');
      patchCore(core);
      return readFileSync(path.join(core, 'src/app/components/sidebar/sidebar.tsx'), 'utf8');
    };
    const themes = "<FolderItem\n  row={{ kind: 'themes' }}\n  count={themesCount}\n/>";
    // Inside a condition, not directly after a tag: wrapping it would not parse.
    const inCondition = `<div>\n{ready && (\n  ${themes}\n)}\n</div>`;
    expect(sidebar(inCondition)).toBe(inCondition);
    // The count has another name now: the check would throw a ReferenceError.
    const renamed = `<div>\n${themes.replace('themesCount', 'themeCount')}\n</div>`;
    expect(sidebar(renamed)).toBe(renamed);
    // An arrow function body: wrapping would turn it into a block without return.
    const arrow = `<div>\n{() =>\n  ${themes}}\n</div>`;
    expect(sidebar(arrow)).toBe(arrow);
    // The folders list has another local name: the checks would throw a ReferenceError.
    const draft = "<div>\n<FolderItem\n  row={{ kind: 'draft' }}\n/>\n</div>";
    expect(sidebar(`const { folders: list } = props;\n${draft}\n{list.map((f) => f.id)}`)).not.toContain('osp:player');
    expect(sidebar(`const n = folders.length;\n${draft}`)).toContain('{folders.length > 0 /*osp:player:draft*/');
    // A prop that holds an element: the match would end inside it.
    const nested = `<div>\n<FolderItem\n  row={{ kind: 'themes' }}\n  count={themesCount}\n  icon={<Palette />}\n/>\n</div>`;
    expect(sidebar(nested)).toBe(nested);
    // What OSP 0.3.1 left of the title becomes the gap.
    expect(sidebar('<aside>\n{null/*osp:player:title*/}\n<div>x</div>\n</aside>')).toBe(
      '<aside>\n<div aria-hidden style={{ height: 8 }} /*osp:player:title-gap*/ />\n<div>x</div>\n</aside>',
    );
    // The title block with a nested <div>: the match would end at the inner </div>.
    const title = '<aside>\n<div className="a">\n  <img src={logo} />\n  <div>{t.home.appTitle}</div>\n</div>\n</aside>';
    expect(sidebar(title)).toBe(title);
  });

  it('the command menu filters Themes only where it can import the theme list', () => {
    const menu = [
      "import { DRAFT_ID, THEMES_ID } from '../sidebar/sidebar';",
      "import { slideIds } from '../../lib/slides';",
      'const folderItems = [{ id: DRAFT_ID }, ...folders.map((f) => f)];',
      "return [{ id: 'folders', items: folderItems }, { id: 'navigation', items: navigation }];",
    ].join('\n');
    const core = fakeCore({ 'app/components/command/home-command-menu.tsx': menu });
    mkdirSync(path.join(core, 'dist'));
    writeFileSync(path.join(core, 'dist/index.js'), 'x;\n');
    expect(patchCore(core).tweaks).toBe(1);
    const out = readFileSync(path.join(core, 'src/app/components/command/home-command-menu.tsx'), 'utf8');
    expect(out).toContain('osp:player:menu-draft');
    expect(out).not.toContain('ospThemes');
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
