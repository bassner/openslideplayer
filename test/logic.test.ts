import { mkdirSync, mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { type KeyInput, showAction, startAction } from '../src/main/keys';
import { isLanIPv4, lanHosts } from '../src/main/lan';
import { parseState } from '../src/main/bridge-hub';
import { centeredWindow, choiceFor, computeLayout, type DisplayInfo, displayMenuLabel, displayRef, findDisplay } from '../src/main/layout';
import { resumeRoute } from '../src/main/route';
import {
  detectPackageManager,
  importedPackages,
  packagesInstalled,
  planInstall,
  prepareWorkspace,
  sanitizeWorkspace,
} from '../src/main/prepare';

const made: string[] = [];
const tmp = () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'osp-test-'));
  made.push(dir);
  return dir;
};
afterAll(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

function workspace(pkg: object, files: Record<string, string> = {}): string {
  const dir = tmp();
  writeFileSync(path.join(dir, 'package.json'), JSON.stringify(pkg));
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    writeFileSync(path.join(dir, rel), text);
  }
  return dir;
}

describe('importedPackages', () => {
  it('finds runtime imports and ignores relative, alias and type-only imports', () => {
    const src = `
      import React from 'react';
      import { Step } from '@open-slide/core';
      import confetti from 'canvas-confetti';
      import type { Foo } from 'csstype';
      import logo from '@assets/logo.svg';
      import { x } from './local';
      import '@fontsource/inter/400.css';
      const lazy = () => import('three/addons/x.js');
    `;
    expect(importedPackages(src).sort()).toEqual(
      ['@fontsource/inter', '@open-slide/core', 'canvas-confetti', 'react', 'three'].sort(),
    );
  });
});

describe('prepareWorkspace after an OSP update', () => {
  const rt = { nodeBin: '', shimsDir: '', coreBin: '', coreVersion: '2.7.0', dataDir: '' };
  const before = { core: 'bundled' as const, coreVersion: '2.6.0', installedWith: 'npm', at: 1 };
  const deck = (withPackage: boolean) => {
    const files: Record<string, string> = { 'slides/a/index.tsx': "import c from 'canvas-confetti';\nexport default [];" };
    if (withPackage) files['node_modules/canvas-confetti/package.json'] = '{"name":"canvas-confetti","version":"1.9.3"}';
    return workspace({ dependencies: { '@open-slide/core': '^2.6.0', 'canvas-confetti': '^1' } }, files);
  };

  it('keeps the packages installed before, so the deck still opens without internet', async () => {
    const dir = deck(true);
    const { prepared } = await prepareWorkspace(rt, dir, () => {}, undefined, before);
    expect(prepared).toMatchObject({ core: 'bundled', coreVersion: '2.7.0', installedWith: 'npm' });
    expect(packagesInstalled(dir, ['canvas-confetti'])).toBe(true);
  });
  it('also keeps them for a v1 deck an earlier OSP ran with its own open-slide 1', async () => {
    const dir = deck(true);
    writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ dependencies: { '@open-slide/core': '1.19.1', 'canvas-confetti': '^1' } }));
    const own = { core: 'own' as const, coreVersion: '1.19.1', installedWith: 'npm', at: 1 };
    const { prepared } = await prepareWorkspace(rt, dir, () => {}, undefined, own);
    expect(prepared).toMatchObject({ core: 'bundled', coreVersion: '2.7.0', installedWith: 'npm' });
  });
  it('installs again when a package is missing', () => {
    expect(packagesInstalled(deck(false), ['canvas-confetti'])).toBe(false);
    expect(packagesInstalled(deck(true), ['canvas-confetti', 'three'])).toBe(false);
  });
});

describe('planInstall', () => {
  const core = '2.6.0';
  it('needs no install for a plain deck, even with tooling in devDependencies', () => {
    const dir = workspace(
      { dependencies: { '@open-slide/core': '^2.6.0', react: '^19' }, devDependencies: { typescript: '^5', '@types/react': '^19' } },
      { 'slides/a/index.tsx': "import { Step } from '@open-slide/core';\nexport default [];" },
    );
    expect(planInstall(dir, core)).toMatchObject({ needed: false, needsOwnCore: false });
  });
  it('installs when slides import an extra package', () => {
    const dir = workspace(
      { dependencies: { '@open-slide/core': '^2.6.0', 'canvas-confetti': '^1' } },
      { 'slides/a/index.tsx': "import c from 'canvas-confetti';\nexport default [];" },
    );
    expect(planInstall(dir, core)).toMatchObject({ needed: true, missing: ['canvas-confetti'] });
  });
  it('finds imports in shared component folders, not only in slides', () => {
    const dir = workspace(
      { dependencies: { '@open-slide/core': '^2.6.0', 'canvas-confetti': '^1' } },
      {
        'slides/a/index.tsx': "import { Fire } from '../../components/fire';\nexport default [];",
        'components/fire.ts': "import confetti from 'canvas-confetti';\nexport const Fire = confetti;",
        'node_modules/x/index.js': "import 'should-not-count';",
      },
    );
    expect(planInstall(dir, core)).toMatchObject({ needed: true, missing: ['canvas-confetti'] });
  });
  it('uses the deck’s own core when its range excludes the bundled one', () => {
    expect(planInstall(workspace({ dependencies: { '@open-slide/core': '2.5.0' } }), core).needsOwnCore).toBe(true);
    expect(planInstall(workspace({ dependencies: { '@open-slide/core': '^2.1.0' } }), core).needsOwnCore).toBe(false);
    expect(planInstall(workspace({ dependencies: { '@open-slide/core': 'workspace:*' } }), core).needsOwnCore).toBe(false);
  });
  it('runs a deck made for open-slide 1 with the bundled core, without an install', () => {
    const dir = workspace(
      { dependencies: { '@open-slide/core': '^1.17.1', react: '^18.3.1' }, devDependencies: { vite: '^5.4.10' } },
      { 'slides/a/index.tsx': "import type { Page } from '@open-slide/core';\nexport default [];" },
    );
    expect(planInstall(dir, core)).toMatchObject({ needed: false, needsOwnCore: false, madeForV1: true });
    expect(planInstall(workspace({ dependencies: { '@open-slide/core': '^2.5.0' } }), core).madeForV1).toBe(false);
  });
});

describe('detectPackageManager', () => {
  it('follows the lockfile, then packageManager, then npm', () => {
    expect(detectPackageManager(workspace({ packageManager: 'yarn@4.1.0' }, { 'pnpm-lock.yaml': '' }))).toEqual({
      pm: 'pnpm',
      lockfile: 'pnpm-lock.yaml',
    });
    expect(detectPackageManager(workspace({ packageManager: 'pnpm@10.0.0' }))).toEqual({ pm: 'pnpm', lockfile: null });
    expect(detectPackageManager(workspace({}, { 'bun.lock': '' }))).toEqual({ pm: 'bun', lockfile: 'bun.lock' });
    expect(detectPackageManager(workspace({}))).toEqual({ pm: 'npm', lockfile: null });
  });
});

describe('sanitizeWorkspace', () => {
  it('removes a leftover vite dependency and switches Yarn PnP to node_modules', async () => {
    const dir = workspace({ devDependencies: { vite: '^5' } }, { '.yarnrc.yml': 'nodeLinker: pnp\n', '.pnp.cjs': '' });
    const notes = await sanitizeWorkspace(dir);
    expect(notes.length).toBe(2);
    expect(JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8')).devDependencies).toEqual({});
    expect(readFileSync(path.join(dir, '.yarnrc.yml'), 'utf8')).toMatch(/^nodeLinker: node-modules$/m);
  });
});

const d = (id: number, internal: boolean, x: number, w = 1920, h = 1080): DisplayInfo => ({
  id,
  internal,
  bounds: { x, y: 0, width: w, height: h },
  workArea: { x, y: 25, width: w, height: h - 25 },
});

describe('computeLayout', () => {
  const laptop = d(1, true, 0, 1512, 982);
  const projector = d(2, false, 1512);
  it('puts slides on the external display and the presenter on the laptop', () => {
    expect(computeLayout([laptop, projector], { deckDisplayId: 1, primaryId: 1, swapped: false })).toMatchObject({
      kind: 'dual',
      audience: { id: 2 },
      presenter: { id: 1 },
    });
  });
  it('swaps', () => {
    expect(computeLayout([laptop, projector], { deckDisplayId: 1, primaryId: 1, swapped: true })).toMatchObject({
      audience: { id: 1 },
      presenter: { id: 2 },
    });
  });
  it('uses the deck window’s display as presenter when the laptop is closed', () => {
    const a = d(3, false, 0);
    const b = d(4, false, 1920, 3840, 2160);
    expect(computeLayout([a, b], { deckDisplayId: 3, primaryId: 4, swapped: false })).toMatchObject({
      audience: { id: 4 },
      presenter: { id: 3 },
    });
  });
  it('falls back to one display', () => {
    expect(computeLayout([laptop], { deckDisplayId: 1, primaryId: 1, swapped: false })).toMatchObject({ kind: 'single' });
    expect(computeLayout([], { deckDisplayId: null, primaryId: null, swapped: false })).toBeNull();
  });
});

describe('computeLayout with picked displays', () => {
  const named = (id: number, label: string, internal: boolean, x: number, w = 1920, h = 1080): DisplayInfo => ({
    ...d(id, internal, x, w, h),
    label,
  });
  const laptop = named(1, 'Built-in Retina Display', true, 0, 1512, 982);
  const monitor = named(2, 'LG HDR 4K', false, 1512, 3840, 2160);
  const projector = named(3, 'EPSON PJ', false, 5352, 1920, 1080);
  const all = [laptop, monitor, projector];
  const base = { deckDisplayId: 1, primaryId: 1, swapped: false };
  const ref = (x: DisplayInfo) => ({ id: x.id, label: x.label ?? '' });

  it('without a pick, slides go to the largest external display', () => {
    expect(computeLayout(all, base)).toMatchObject({ audience: { id: 2 }, presenter: { id: 1 } });
  });
  it('puts slides and presenter view on the picked displays', () => {
    const choice = { slides: ref(projector), presenter: ref(laptop) };
    expect(computeLayout(all, { ...base, choice })).toMatchObject({ audience: { id: 3 }, presenter: { id: 1 } });
    const other = { slides: ref(projector), presenter: ref(monitor) };
    expect(computeLayout(all, { ...base, choice: other })).toMatchObject({ audience: { id: 3 }, presenter: { id: 2 } });
    expect(computeLayout(all, { ...base, choice: other, swapped: true })).toMatchObject({ audience: { id: 2 }, presenter: { id: 3 } });
  });
  it('falls back to the rule for a picked display that is not connected', () => {
    const gone = named(9, 'Hall B projector', false, 0);
    expect(computeLayout(all, { ...base, choice: { slides: ref(gone), presenter: ref(laptop) } })).toMatchObject({
      audience: { id: 2 },
      presenter: { id: 1 },
    });
    // The picked slides display is there, the picked presenter display is not.
    expect(computeLayout(all, { ...base, choice: { slides: ref(laptop), presenter: ref(gone) } })).toMatchObject({
      audience: { id: 1 },
      presenter: { id: 2 },
    });
  });
  it('finds a display again by name when macOS gave it a new id, but not when two share the name', () => {
    expect(findDisplay({ id: 77, label: 'EPSON PJ' }, all)?.id).toBe(3);
    const twin = named(4, 'EPSON PJ', false, 7272);
    expect(findDisplay({ id: 77, label: 'EPSON PJ' }, [...all, twin])).toBeUndefined();
  });
  it('does not trust an old id that macOS gave to another display', () => {
    // The projector came back as id 8; id 3 now belongs to another monitor.
    const projectorBack = named(8, 'EPSON PJ', false, 9000);
    const other = named(3, 'Dell U2720Q', false, 5352);
    expect(findDisplay({ id: 3, label: 'EPSON PJ' }, [laptop, other, projectorBack])?.id).toBe(8);
    expect(findDisplay({ id: 3, label: 'EPSON PJ' }, [laptop, other])).toBeUndefined();
  });
  it('tells two monitors of the same model apart in the menu by their place', () => {
    const left = named(5, 'DELL P2422H', false, 2000);
    const right = named(6, 'DELL P2422H', false, 4000);
    const list = [laptop, right, left];
    expect(displayMenuLabel(left, list)).toBe('DELL P2422H · 1920×1080 · 1st from left');
    expect(displayMenuLabel(right, list)).toBe('DELL P2422H · 1920×1080 · 2nd from left');
    expect(displayMenuLabel(laptop, list)).toBe('Built-in Retina Display · 1512×982');
  });
  it('counts stacked monitors of the same model from the top', () => {
    const upper = { ...named(5, 'DELL P2422H', false, 2000), bounds: { x: 2000, y: -1080, width: 1920, height: 1080 } };
    const lower = named(6, 'DELL P2422H', false, 2000);
    expect(displayMenuLabel(upper, [laptop, lower, upper])).toBe('DELL P2422H · 1920×1080 · 1st from top');
  });
  it('does not find a display by a name that two displays shared when it was picked', () => {
    const left = named(5, 'DELL P2422H', false, 2000);
    const right = named(6, 'DELL P2422H', false, 4000);
    const picked = displayRef(left, [laptop, left, right]);
    expect(picked.unique).toBe(false);
    // The left one is unplugged: the right one must not inherit its role.
    expect(findDisplay(picked, [laptop, right])).toBeUndefined();
    expect(findDisplay({ ...displayRef(projector, all), id: 99 }, all)?.id).toBe(3);
  });
  it('keeps the saved reference of the role the user did not change', () => {
    const left = named(5, 'DELL P2422H', false, 2000);
    const right = named(6, 'DELL P2422H', false, 4000);
    const saved = { slides: displayRef(left, [laptop, left, right]), presenter: displayRef(laptop, [laptop, left, right]) };
    // The twin is unplugged; only the presenter view moves.
    const choice = choiceFor(left, monitor, 'presenter', saved, [laptop, left, monitor], base);
    expect(choice.slides).toEqual(saved.slides);
    expect(choice.slides.unique).toBe(false);
  });
  it('keeps an unplugged projector saved when the rule still gives the picked layout', () => {
    // Projector away; slides fell back to the monitor. The user moves the
    // presenter view onto the monitor: the slides go to the laptop.
    const saved = { slides: displayRef(projector, all), presenter: displayRef(laptop, all) };
    const left = [laptop, monitor];
    const kept = choiceFor(laptop, monitor, 'presenter', saved, left, base);
    expect(kept.slides.label).toBe('EPSON PJ');
    expect(computeLayout(left, { ...base, choice: kept })).toMatchObject({ audience: { id: 1 }, presenter: { id: 2 } });
  });
  it('saves the current pair when keeping the unplugged projector would put slides elsewhere', () => {
    const spare = named(4, 'Samsung 5K', false, 9000, 5120, 2880);
    const saved = { slides: displayRef(projector, all), presenter: displayRef(laptop, all) };
    const left = [laptop, monitor, spare];
    const choice = choiceFor(laptop, monitor, 'presenter', saved, left, base);
    expect(choice.slides.id).toBe(1);
    expect(computeLayout(left, { ...base, choice })).toMatchObject({ audience: { id: 1 }, presenter: { id: 2 } });
  });
});

const k = (key: string, extra: Partial<KeyInput> = {}): KeyInput => ({
  type: 'keyDown',
  key,
  alt: false,
  control: false,
  meta: false,
  shift: false,
  isAutoRepeat: false,
  ...extra,
});

describe('centeredWindow', () => {
  it('fits a 16:9 window into a wide work area by height', () => {
    expect(centeredWindow({ x: 0, y: 25, width: 3000, height: 1000 }, 16 / 9, 0.7)).toEqual({ x: 878, y: 175, width: 1244, height: 700 });
  });
  it('fits by width on a laptop panel and stays inside a display on the left', () => {
    const r = centeredWindow({ x: -1512, y: 38, width: 1512, height: 944 }, 16 / 9, 0.7);
    expect(r).toEqual({ x: -1285, y: 213, width: 1058, height: 595 });
  });
});

describe('keys', () => {
  it('lets the Player handle its own keys in the audience window', () => {
    for (const key of ['ArrowRight', 'ArrowLeft', ' ', 'PageDown', 'PageUp', 'Home', 'End', 'b', 'w', 'Escape', '3'])
      expect(showAction('audience', k(key))).toBe('pass');
  });
  it('maps clicker keys the Player does not know', () => {
    expect(showAction('audience', k('Enter'))).toBe('next');
    expect(showAction('audience', k('Backspace'))).toBe('prev');
    expect(showAction('audience', k('.'))).toBe('black');
    expect(showAction('audience', k(','))).toBe('white');
    expect(showAction('audience', k('F5'))).toBe('swallow');
  });
  it('keeps Return and Backspace for a typed page number', () => {
    expect(showAction('audience', k('Enter'), true)).toBe('pass');
    expect(showAction('audience', k('Backspace'), true)).toBe('pass');
  });
  it('handles swap, presenter and escape from every window', () => {
    for (const role of ['audience', 'presenter', 'deck'] as const) {
      expect(showAction(role, k('x'))).toBe('swap');
      expect(showAction(role, k('X'))).toBe('swap');
      expect(showAction(role, k('p'))).toBe('toggle-presenter');
    }
    expect(showAction('presenter', k('Escape'))).toBe('escape');
    expect(showAction('deck', k('Escape'))).toBe('escape');
    expect(showAction('presenter', k('Home'))).toBe('first');
    expect(showAction('presenter', k('End'))).toBe('last');
  });
  it('drives the show from the deck window; letters go to the audience instead of the editor', () => {
    expect(showAction('deck', k('PageDown'))).toBe('next');
    expect(showAction('deck', k('Backspace'))).toBe('prev');
    expect(showAction('deck', k('b'))).toBe('black');
    for (const key of ['a', 'd', 'v', 'V', 'o', 'f']) expect(showAction('deck', k(key))).toBe('forward');
    for (const key of ['3', '/', 'Tab', 'F1']) expect(showAction('deck', k(key))).toBe('swallow');
  });
  it('blocks the open-slide editor keys in every window during a show', () => {
    for (const role of ['audience', 'presenter', 'deck'] as const)
      for (const key of ['c', 'C', 'e', 'E', 'i', 'I']) expect(showAction(role, k(key))).toBe('swallow');
  });
  it('sends deck keys like V from the presenter window to the audience', () => {
    expect(showAction('presenter', k('v'))).toBe('forward');
    expect(showAction('presenter', k('v', { isAutoRepeat: true }))).toBe('swallow');
    // Holding the key in the deck window is one press too.
    expect(showAction('deck', k('v'))).toBe('forward');
    expect(showAction('deck', k('v', { isAutoRepeat: true }))).toBe('swallow');
    // The presenter page handles these itself.
    for (const key of ['b', 'w', 'ArrowRight', ' ', '3']) expect(showAction('presenter', k(key))).toBe('pass');
    // In the audience window the deck gets the key directly.
    expect(showAction('audience', k('v'))).toBe('pass');
  });
  it('leaves modifier shortcuts to the menu and ignores repeated toggles', () => {
    expect(showAction('deck', k('p', { meta: true, alt: true }))).toBe('pass');
    expect(showAction('audience', k('x', { isAutoRepeat: true }))).toBe('swallow');
  });
  it('starts a show with F5 like PowerPoint', () => {
    expect(startAction(k('F5'))).toBe('from-first');
    expect(startAction(k('F5', { shift: true }))).toBe('from-current');
    expect(startAction(k('F5', { isAutoRepeat: true }))).toBeNull();
    expect(startAction(k('p'))).toBeNull();
  });
});

describe('local network hosts in deck source', () => {
  it('finds private and link-local addresses and .local names', () => {
    const src = `const HOST = '10.20.0.5';\nconst a = 'http://192.168.1.20:8080/x';\nfetch("http://demo.local:8091/reset");\nconst b = '172.20.3.4'; // ok`;
    expect(lanHosts(src).sort()).toEqual(['10.20.0.5', '172.20.3.4', '192.168.1.20', 'demo.local']);
  });
  it('finds .local names with a query, a hash or a trailing dot', () => {
    const src = `a = "http://demo.local?view=live"; b = 'http://cam.local.:8080/'; c = "//stage.local#x"`;
    expect(lanHosts(src).sort()).toEqual(['cam.local', 'demo.local', 'stage.local']);
  });
  it('ignores loopback, public addresses, versions and other .local words', () => {
    const src = `'127.0.0.1' 'http://localhost:5173' '8.8.8.8' '172.32.0.1' 'v1.10.0.2.3' '999.10.0.1' process.env.local '.env.local'`;
    expect(lanHosts(src)).toEqual([]);
  });
  it('checks every IPv4 range', () => {
    expect(isLanIPv4(10, 0, 0, 1)).toBe(true);
    expect(isLanIPv4(172, 16, 0, 1)).toBe(true);
    expect(isLanIPv4(172, 31, 255, 1)).toBe(true);
    expect(isLanIPv4(172, 15, 0, 1)).toBe(false);
    expect(isLanIPv4(169, 254, 1, 1)).toBe(true);
    expect(isLanIPv4(127, 0, 0, 1)).toBe(false);
  });
});

describe('bridge messages from deck code', () => {
  it('accepts a normal presenter state', () => {
    expect(parseState({ index: 2, pageCount: 5, blackout: 'black', startedAt: 12, stepIndex: 1, stepCount: 2, pageTimes: [] })).toEqual({
      index: 2,
      pageCount: 5,
      blackout: 'black',
      startedAt: 12,
      stepIndex: 1,
      stepCount: 2,
    });
    expect(parseState({ index: 0, pageCount: 1, blackout: null, startedAt: null })?.startedAt).toBe(0);
  });
  it('rejects broken states', () => {
    for (const bad of [null, 'x', {}, { index: -1, pageCount: 3 }, { index: 3, pageCount: 3 }, { index: 0, pageCount: 0 }, { index: 1.5, pageCount: 3 }, { index: 0, pageCount: 1e9 }])
      expect(parseState(bad)).toBeNull();
  });
});

describe('resumeRoute', () => {
  it('keeps the presentation and page, drops editor views', () => {
    expect(resumeRoute('/s/main?p=3')).toBe('/s/main?p=3');
    expect(resumeRoute('/s/main?view=assets&p=2')).toBe('/s/main?p=2');
    expect(resumeRoute('/s/main?view=assets')).toBe('/s/main');
    expect(resumeRoute('/s/main/presenter?p=1')).toBeNull();
    expect(resumeRoute('/')).toBeNull();
    expect(resumeRoute(undefined)).toBeNull();
    expect(resumeRoute('/s/main?p=0')).toBe('/s/main');
  });
});
