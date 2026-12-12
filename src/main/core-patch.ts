import { readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';

// open-slide shows its editor, comments, design panel, page and folder
// actions, update prompt and agent panel only when its app code sees dev mode
// (import.meta.env.DEV true, PROD false). OSP runs open-slide's dev server
// but only presents, so it sets those checks to the values of
// a static build: the app then looks and acts like an exported deck.
// Patched: the app source (src/app) and the prebuilt package entry the slides
// import (dist/index.js, for example image upload by drag and drop).
//
// Kept: slide-errors.ts, which only reads the dev server's error details for a
// broken slide.
const KEEP = new Set(['src/app/lib/slide-errors.ts']);
const DEV = /import\.meta\.env\.DEV\b/g;
const PROD = /import\.meta\.env\.PROD\b/g;
// Left in the code so a second run finds nothing to change and the result can be counted.
const MARK = '/*osp:no-editor*/';

// Player tweaks, plain text replacements in open-slide's app code:
// - the notes drawer under the slide comes back, read-only: without typing
//   nothing is ever saved (use-notes.ts only writes changed text);
// - the sidebar drops open-slide's title, search field (⌘K opens the menu) and
//   version, and shows Themes and Folders only when the deck has some
//   (nothing can be added in OSP); the
//   ⌘K menu lists Draft and Themes only then too, and without either the
//   overview has no sidebar at all (⌘K still opens the menu).
// One that does not match a newer open-slide is skipped: that version shows
// that part as it is. To keep the code valid, a sidebar tweak matches only an
// element that directly follows a tag (a JSX child), and uses a name only where
// open-slide's own code uses it too (`count={themesCount}`, `needs`). Each
// leaves its marker, so a second run changes nothing.
// A local `folders` (also spread: `...folders`), not a member like `manifest.folders`.
const NAME_FOLDERS = /(?<![\w$]|[\w$)\]?]\.)folders\.(?:map|length)\b/;
const TWEAKS: { name: string; file: string; find: RegExp; put: string; needs?: RegExp }[] = [
  {
    name: 'notes',
    file: 'src/app/routes/slide.tsx',
    find: /(?:import\.meta\.env\.DEV|false\/\*osp:no-editor\*\/)(\s*&&\s*\(\s*<NotesDrawer\b)/,
    put: 'true/*osp:player:notes*/$1',
  },
  {
    name: 'notes-read-only',
    file: 'src/app/components/notes-drawer.tsx',
    find: /onChange=\{\(e\) => setValue\(e\.target\.value\)\}/,
    put: 'readOnly /*osp:player:notes-read-only*/',
  },
  {
    name: 'notes-placeholder',
    file: 'src/app/components/notes-drawer.tsx',
    find: /placeholder=\{t\.notesDrawer\.placeholder\}/,
    put: '/*osp:player:notes-placeholder*/',
  },
  {
    // The title block, or what OSP 0.3.1 left of it, becomes a gap at the top of the sidebar.
    name: 'title-gap',
    file: 'src/app/components/sidebar/sidebar.tsx',
    find: /(?<=[^=]>\s*)(?:<div className="[^"]*">\s*<img\s+src=\{logo\}(?:(?!<div\b)[\s\S])*?<\/div>|\{null\/\*osp:player:title\*\/\})/,
    put: '<div aria-hidden style={{ height: 8 }} /*osp:player:title-gap*/ />',
  },
  {
    // The search field only opens the ⌘K menu, which ⌘K opens anyway.
    name: 'search',
    file: 'src/app/components/sidebar/sidebar.tsx',
    find: /(?<=[^=]>\s*)<div className="[^"]*">\s*<button\s+type="button"\s+onClick=\{onOpenCommandMenu\}(?:(?!<div\b)[\s\S])*?<\/button>\s*<\/div>/,
    put: '{null/*osp:player:search*/}',
  },
  {
    name: 'themes',
    file: 'src/app/components/sidebar/sidebar.tsx',
    find: /(?<=[^=]>\s*)<FolderItem\s+row=\{\{ kind: 'themes' \}\}[^<]*?\bcount=\{themesCount\}[^<]*?\/>/,
    put: '{themesCount > 0 /*osp:player:themes*/ && ($&)}',
  },
  {
    name: 'folders',
    file: 'src/app/components/sidebar/sidebar.tsx',
    find: /<div(?=\s+className="[^"]*">\s*<span className="eyebrow">\{t\.home\.folders\})/,
    put: '<div hidden={folders.length === 0 /*osp:player:folders*/}',
    needs: NAME_FOLDERS,
  },
  {
    name: 'draft',
    file: 'src/app/components/sidebar/sidebar.tsx',
    find: /(?<=[^=]>\s*)<FolderItem\s+row=\{\{ kind: 'draft' \}\}[^<]*?\/>/,
    put: '{folders.length > 0 /*osp:player:draft*/ && ($&)}',
    needs: NAME_FOLDERS,
  },
  {
    // The overview without folders and themes: no sidebar, and the same gap left as right
    // (inline, as the deck window is always wider than open-slide's md breakpoint).
    name: 'sidebar-hide',
    file: 'src/app/routes/home-shell.tsx',
    find: /<div className="hidden md:block">(?=\s*<Sidebar\b)/,
    put: '<div className="hidden md:block" hidden={manifest.folders.length === 0 && themeRegistry.length === 0 /*osp:player:sidebar-hide*/}>',
    needs: /^(?=[\s\S]*(?<![\w$.])manifest\.folders\b)(?=[\s\S]*import \{ themes as themeRegistry \})/,
  },
  {
    name: 'sidebar-hide-gap',
    file: 'src/app/routes/home-shell.tsx',
    find: /<div className="relative flex min-w-0 flex-1 flex-col md:py-2 md:pr-2">/,
    put: '<div className="relative flex min-w-0 flex-1 flex-col md:py-2 md:pr-2" style={manifest.folders.length === 0 && themeRegistry.length === 0 ? { paddingLeft: \'0.5rem\' } : undefined /*osp:player:sidebar-hide-gap*/}>',
    needs: /osp:player:sidebar-hide\*/,
  },
  {
    name: 'menu-draft',
    file: 'src/app/components/command/home-command-menu.tsx',
    find: /items: folderItems \}/,
    put: 'items: folderItems.filter((c) => c.id !== `view-${DRAFT_ID}` || folders.length > 0 /*osp:player:menu-draft*/) }',
    needs: new RegExp(`^(?=[\\s\\S]*import \\{[^}]*\\bDRAFT_ID\\b)(?=[\\s\\S]*${NAME_FOLDERS.source})`),
  },
  {
    name: 'menu-themes-import',
    file: 'src/app/components/command/home-command-menu.tsx',
    find: /^import [^\n]*from '\.\.\/\.\.\/lib\/slides';$/m,
    put: "$&\nimport { themes as ospThemes } from '../../lib/themes'; /*osp:player:menu-themes-import*/",
  },
  {
    name: 'menu-themes',
    file: 'src/app/components/command/home-command-menu.tsx',
    find: /items: navigation \}/,
    put: 'items: navigation.filter((c) => c.id !== `view-${THEMES_ID}` || ospThemes.length > 0 /*osp:player:menu-themes*/) }',
    needs: /^(?=[\s\S]*osp:player:menu-themes-import)(?=[\s\S]*import \{[^}]*\bTHEMES_ID\b)/,
  },
  {
    name: 'version',
    file: 'src/app/components/sidebar/sidebar-footer.tsx',
    find: /const label = `v\$\{config\.version\}`;/,
    put: "const label = '' /*osp:player:version*/;",
  },
];

function tweak(rel: string, text: string, skip: Set<string>): string {
  let out = text;
  for (const t of TWEAKS) {
    if (t.file !== rel || skip.has(t.name) || out.includes(`/*osp:player:${t.name}*/`)) continue;
    if (t.needs && !t.needs.test(out)) continue;
    out = out.replace(t.find, t.put);
  }
  return out;
}

// `changed`: files written by this run. `tweaks`: player tweaks in place.
export type PatchResult = { switches: number; changed: number; left: string[]; tweaks: number };

function sourceFiles(dir: string, rel = ''): string[] {
  const out: string[] = [];
  for (const e of readdirSync(path.join(dir, rel), { withFileTypes: true })) {
    const relPath = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...sourceFiles(dir, relPath));
    else if (/\.(ts|tsx)$/.test(e.name) && !/\.test\.tsx?$/.test(e.name)) out.push(relPath);
  }
  return out;
}

// Patches the app code of an installed @open-slide/core in place. Safe to run
// again. `switches` counts all patched checks, also from earlier runs; `left`
// names files that still read dev mode outside KEEP.
export function patchCore(coreDir: string): PatchResult {
  let switches = 0;
  let changed = 0;
  let tweaks = 0;
  const left: string[] = [];
  // The drawer comes back only where it ends up read-only: one text field,
  // marked read-only, and nothing left that takes typing or sets the text.
  const drawerFile = 'src/app/components/notes-drawer.tsx';
  const drawer = (() => {
    try {
      return tweak(drawerFile, readFileSync(path.join(coreDir, drawerFile), 'utf8'), new Set());
    } catch {
      return '';
    }
  })();
  const readOnly =
    drawer.includes('/*osp:player:notes-read-only*/') &&
    (drawer.match(/<(textarea|input)\b/g) ?? []).length === 1 &&
    !/\b(onChange|onInput|contentEditable)\b|\bsetValue\s*\(/.test(drawer);
  const skip = new Set(readOnly ? [] : ['notes']);
  // The command menu imports the theme list only where lib/themes.ts exports it.
  const themesLib = (() => {
    try {
      return readFileSync(path.join(coreDir, 'src/app/lib/themes.ts'), 'utf8');
    } catch {
      return '';
    }
  })();
  if (!/export const themes\b/.test(themesLib)) skip.add('menu-themes-import');
  for (const rel of [...sourceFiles(coreDir, 'src/app'), 'dist/index.js']) {
    if (KEEP.has(rel)) continue;
    const file = path.join(coreDir, rel);
    const before = readFileSync(file, 'utf8');
    const after = tweak(rel, before, skip).replace(DEV, `false${MARK}`).replace(PROD, `true${MARK}`);
    if (after !== before) {
      writeNew(file, after);
      changed++;
    }
    switches += after.split(MARK).length - 1;
    tweaks += after.split('/*osp:player:').length - 1;
    if (/import\.meta\.env\.(DEV|PROD)\b/.test(after)) left.push(rel);
  }
  changed += rootBase(coreDir);
  return { switches, changed, left, tweaks };
}

// open-slide before 2.4.0 serves the deck under the config's deploy path
// (`base: '/talks/'`), but OSP loads it from the root; from 2.4.0 on
// open-slide does this itself when an app runs it. Set in its Vite config.
const BASE = 'base: config.base ?? "/"';
function rootBase(coreDir: string): number {
  let changed = 0;
  const dist = path.join(coreDir, 'dist');
  for (const name of readdirSync(dist)) {
    if (!name.endsWith('.js')) continue;
    const file = path.join(dist, name);
    const before = readFileSync(file, 'utf8');
    if (!before.includes(BASE)) continue;
    writeNew(file, before.replaceAll(BASE, 'base: "/"/*osp:root-base*/'));
    changed++;
  }
  return changed;
}

// A new file, not a write into the old one: pnpm hard-links package files to
// its shared store, so writing in place would also change open-slide in every
// other project on this Mac.
function writeNew(file: string, text: string) {
  const tmp = `${file}.osp-tmp`;
  writeFileSync(tmp, text);
  renameSync(tmp, file);
}
