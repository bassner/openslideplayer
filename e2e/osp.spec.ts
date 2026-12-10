import { cpSync, existsSync, mkdtempSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import {
  AUD,
  AUDIENCE_DISPLAY,
  alive,
  betterDisplay,
  CAN_UNPLUG,
  CONTENT,
  descendants,
  evalIn,
  FIXTURES,
  key,
  launch,
  newUserData,
  type Osp,
  openDeck,
  PRES,
  PRESENTER_DISPLAY,
  pageText,
  play,
  SHELL,
  sessionLog,
  shot,
  showInfo,
  sleep,
  waitFor,
} from './harness';

const deck = (name: string) => path.join(FIXTURES, 'decks', name);
const zip = (name: string) => path.join(FIXTURES, 'zips', name);

function listing(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string, rel: string) => {
    for (const name of readdirSync(d)) {
      if (name === 'node_modules') continue;
      const full = path.join(d, name);
      const st = statSync(full);
      out.push(`${rel}${name}:${st.size}:${st.mtimeMs}`);
      if (st.isDirectory()) walk(full, `${rel}${name}/`);
    }
  };
  walk(dir, '');
  return out.sort();
}

async function expectText(osp: Osp, target: string, text: string) {
  const got = await waitFor(() => pageText(osp, target).catch(() => ''), (t) => t.includes(text), 20_000, 300);
  expect(got).toContain(text);
}

const presenterCounter = async (osp: Osp) => {
  const text = await pageText(osp, PRES);
  return /(\d{2})\s*\/\s*(\d{2})/.exec(text)?.[1] ?? null;
};

// Drives one show the way the spec's "Done when" asks: Play → audience on
// the external display, presenter on the laptop, keys from every window, X.
async function exerciseShow(osp: Osp, label: string) {
  expect(await play(osp)).toBe(true);
  let info = await showInfo(osp);
  expect(info.audience?.display).toBe(AUDIENCE_DISPLAY);
  expect(info.presenter?.display).toBe(PRESENTER_DISPLAY);
  expect(info.audience?.visible).toBe(true);
  expect(info.presenter?.visible).toBe(true);
  await sleep(800);
  await shot(osp, AUD, `${label}-audience`);
  await shot(osp, PRES, `${label}-presenter`);
  const start = info.index ?? 0;

  await key(osp, 'audience', 'Right');
  info = await waitFor(() => showInfo(osp), (i) => i.index !== start || (i.stepIndex ?? 0) > 0);
  const afterAudience = info.index;
  await sleep(500);
  expect(await presenterCounter(osp)).toBe(String((afterAudience ?? 0) + 1).padStart(2, '0'));

  await key(osp, 'presenter', 'End');
  info = await waitFor(() => showInfo(osp), (i) => i.index === (i.pageCount ?? 0) - 1);
  expect(info.index).toBe((info.pageCount ?? 0) - 1);
  await key(osp, 'deck', 'Home');
  info = await waitFor(() => showInfo(osp), (i) => i.index === 0);
  expect(info.index).toBe(0);

  await key(osp, 'presenter', 'X');
  info = await waitFor(() => showInfo(osp), (i) => i.audience?.display === PRESENTER_DISPLAY);
  expect(info.audience?.display).toBe(PRESENTER_DISPLAY);
  expect(info.presenter?.display).toBe(AUDIENCE_DISPLAY);
  await key(osp, 'audience', 'X');
  info = await waitFor(() => showInfo(osp), (i) => i.audience?.display === AUDIENCE_DISPLAY);
  expect(info.audience?.display).toBe(AUDIENCE_DISPLAY);
  return info;
}

async function endShow(osp: Osp) {
  await key(osp, 'presenter', 'Escape');
  await waitFor(() => osp.ev(() => !!(globalThis as any).__osp.activeShow()), (v) => !v);
  expect(await osp.ev(() => !!(globalThis as any).__osp.activeShow())).toBe(false);
}

test.describe.serial('decks', () => {
  let osp: Osp;
  const userData = newUserData();

  test.beforeAll(async () => {
    osp = await launch(userData);
  });
  test.afterAll(async () => {
    await osp?.close();
  });

  test('welcome window', async () => {
    await sleep(1000);
    await shot(osp, 'globalThis.__osp.welcome().webContents', 'welcome-empty');
  });

  test('fresh deck folder: view, play, sync, swap, clicker keys, end; original untouched', async () => {
    const before = listing(deck('fresh'));
    const { state, ms } = await openDeck(osp, deck('fresh'));
    test.info().annotations.push({ type: 'open-ms', description: String(ms) });
    expect(state.mode).toBe('ready');
    expect(state.notices).toEqual([]);
    const dialogs = await osp.ev(() => (globalThis as any).__dialogs as string[]);
    expect(dialogs.some((d) => d.includes('This deck runs code from'))).toBe(true);
    expect(await sessionLog(osp)).toContain('No install needed');
    await sleep(1500);
    await shot(osp, SHELL, 'fresh-toolbar');
    await shot(osp, CONTENT, 'fresh-deck-view');
    await expectText(osp, CONTENT, 'The slide framework');

    await exerciseShow(osp, 'fresh');

    // Clicker keys the Player does not know: Return/Backspace, "." black, "," white.
    let info = await showInfo(osp);
    await key(osp, 'audience', 'Return');
    info = await waitFor(() => showInfo(osp), (i) => (i.index ?? 0) === 1);
    expect(info.index).toBe(1);
    await key(osp, 'audience', 'Backspace');
    info = await waitFor(() => showInfo(osp), (i) => i.index === 0);
    expect(info.index).toBe(0);
    await key(osp, 'audience', '.');
    info = await waitFor(() => showInfo(osp), (i) => i.blackout === 'black');
    expect(info.blackout).toBe('black');
    await shot(osp, AUD, 'fresh-audience-black');
    await key(osp, 'presenter', 'Escape'); // first Esc lifts the blackout
    info = await waitFor(() => showInfo(osp), (i) => i.blackout === null);
    expect(info.blackout).toBeNull();
    expect(info.running).toBe(true);
    await key(osp, 'audience', ',');
    info = await waitFor(() => showInfo(osp), (i) => i.blackout === 'white');
    expect(info.blackout).toBe('white');
    await key(osp, 'audience', ',');
    await key(osp, 'audience', 'Right');
    await key(osp, 'audience', 'Right');
    await sleep(1200);
    const last = (await showInfo(osp)).index;

    // Esc in the audience window: the Player leaves present mode, OSP ends the show.
    await key(osp, 'audience', 'Escape');
    await waitFor(() => osp.ev(() => !!(globalThis as any).__osp.activeShow()), (v) => !v);
    expect(await osp.ev(() => !!(globalThis as any).__osp.activeShow())).toBe(false);
    const route = await waitFor(
      () => osp.ev(() => (globalThis as any).__osp.sessions().at(-1).route.path as string),
      (p) => p.endsWith(`p=${(last ?? 0) + 1}`),
    );
    expect(route).toContain(`p=${(last ?? 0) + 1}`);
    await shot(osp, CONTENT, 'fresh-deck-after-show');

    // F5 in the deck window starts the show from the first page, like a clicker's start button.
    await key(osp, 'deck', 'F5');
    await waitFor(() => showInfo(osp), (i) => i.running, 20_000);
    expect((await showInfo(osp)).index).toBe(0);
    await key(osp, 'audience', 'F5'); // a clicker's start/stop sends F5 again: nothing happens
    await sleep(500);
    expect((await showInfo(osp)).running).toBe(true);
    await endShow(osp);

    expect(listing(deck('fresh'))).toEqual(before);
  });

  test('zip with node_modules from another machine, caches and a foreign lockfile', async () => {
    const { state, ms } = await openDeck(osp, zip('foreign-node-modules.zip'));
    test.info().annotations.push({ type: 'open-ms', description: String(ms) });
    expect(state.mode).toBe('ready');
    const log = await sessionLog(osp);
    expect(log).toContain('No install needed');
    const ws = await osp.ev(() => {
      const s = (globalThis as any).__osp.sessions().at(-1);
      return s.workspace as string;
    });
    // open-slide itself writes node_modules/.open-slide/current.json once it runs;
    // the foreign install must be gone.
    expect(existsSync(path.join(ws, 'node_modules', '@rolldown'))).toBe(false);
    expect(existsSync(path.join(ws, 'node_modules', 'react'))).toBe(false);
    expect(existsSync(path.join(ws, '.vite'))).toBe(false);
    expect(existsSync(path.join(ws, 'dist'))).toBe(false);
    expect(existsSync(path.join(ws, 'package-lock.json'))).toBe(true);
    await exerciseShow(osp, 'foreign');
    await endShow(osp);
  });

  test('zip with a wrapper folder and __MACOSX: notes, animation, interaction, steps', async () => {
    const { state } = await openDeck(osp, zip('wrapper-macosx.zip'));
    expect(state.mode).toBe('ready');
    expect(await sessionLog(osp)).toContain('Deck found in Conference talk/slides-final');
    expect(state.presentations.map((p) => p.title)).toEqual(['Notes and motion']);
    await sleep(1000);
    await shot(osp, CONTENT, 'notes-deck-view');
    expect(await play(osp)).toBe(true);
    await sleep(1000);
    await expectText(osp, PRES, 'NOTE-ONE');
    // Animated: the CSS animation runs on the projector.
    const t1 = await evalIn<number>(osp, AUD, `document.getAnimations().length`);
    expect(t1).toBeGreaterThan(0);
    await shot(osp, PRES, 'notes-presenter-1');

    await key(osp, 'presenter', 'Right');
    await waitFor(() => showInfo(osp), (i) => i.index === 1);
    await sleep(600);
    await expectText(osp, PRES, 'NOTE-TWO');
    // Interactive: the button on the projector reacts and keeps no focus.
    await evalIn(osp, AUD, `[...document.querySelectorAll('[data-testid=counter]')].at(-1).click(); 0`);
    await sleep(300);
    await expectText(osp, AUD, 'Clicked 1 times');
    const focused = await evalIn<string>(osp, AUD, 'document.activeElement.tagName');
    expect(focused).toBe('BODY');
    await shot(osp, AUD, 'notes-audience-interactive');

    // Steps: Space reveals step by step before moving on (open-slide's own logic).
    await key(osp, 'audience', 'Right');
    await waitFor(() => showInfo(osp), (i) => i.index === 2);
    await key(osp, 'audience', 'Space');
    let info = await waitFor(() => showInfo(osp), (i) => (i.stepIndex ?? 0) >= 1);
    expect(info.index).toBe(2);
    expect(info.stepIndex).toBe(1);
    await key(osp, 'audience', 'Space');
    info = await waitFor(() => showInfo(osp), (i) => (i.stepIndex ?? 0) >= 2);
    await sleep(500);
    await expectText(osp, PRES, 'NOTE-THREE');
    await shot(osp, PRES, 'notes-presenter-steps');
    await endShow(osp);
  });

  test('one workspace with two presentations', async () => {
    const { state } = await openDeck(osp, deck('multi'));
    expect(state.mode).toBe('ready');
    expect(state.presentations.map((p) => p.id)).toEqual(['alpha', 'beta']);
    expect(state.currentSlideId).toBeNull();
    await sleep(800);
    await shot(osp, CONTENT, 'multi-home');
    await shot(osp, SHELL, 'multi-toolbar');
    // Play on the home grid asks which presentation; pick Beta.
    await osp.ev(() => {
      (globalThis as any).__pick = 'Beta';
    });
    expect(await play(osp)).toBe(true);
    const menus = await osp.ev(() => (globalThis as any).__menus as string[][]);
    expect(menus.at(-1)).toEqual(['Play which presentation?', 'Alpha', 'Beta']);
    await expectText(osp, AUD, 'Beta one');
    await endShow(osp);
    const route = await waitFor(
      () => osp.ev(() => (globalThis as any).__osp.sessions().at(-1).route.slideId as string | null),
      (id) => id === 'beta',
    );
    expect(route).toBe('beta');
    // The toolbar switcher lists both and switches without a reload.
    await osp.ev(() => {
      (globalThis as any).__pick = 'Alpha';
      (globalThis as any).__osp.sessions().at(-1).switchMenu();
    });
    const slide = await waitFor(
      () => osp.ev(() => (globalThis as any).__osp.sessions().at(-1).route.slideId as string | null),
      (id) => id === 'alpha',
    );
    expect(slide).toBe('alpha');
    expect(await play(osp)).toBe(true);
    await expectText(osp, AUD, 'Alpha one');
    await endShow(osp);
  });

  test('zip with two decks asks which one', async () => {
    const { state } = await openDeck(osp, zip('two-decks.zip'));
    expect(state.mode).toBe('ready');
    const dialogs = await osp.ev(() => (globalThis as any).__dialogs as string[]);
    expect(dialogs).toContain('This contains more than one deck.');
  });

  test('zip with path traversal is refused', async () => {
    const { state } = await openDeck(osp, zip('evil.zip'));
    expect(state.mode).toBe('error');
    expect(state.error).toMatch(/unsafe path|cannot be read/);
    expect(existsSync(path.join(tmpdir(), 'osp-escape.txt'))).toBe(false);
    await sleep(500);
    await shot(osp, SHELL, 'evil-error');
  });

  test('reopening a known zip is instant and skips unpacking', async () => {
    const { state, ms } = await openDeck(osp, zip('foreign-node-modules.zip'));
    expect(state.mode).toBe('ready');
    test.info().annotations.push({ type: 'reopen-ms', description: String(ms) });
    expect(await sessionLog(osp)).toContain('Opened before: using the prepared copy.');
    expect(await sessionLog(osp)).not.toContain('Unpacking');
  });

  test('a slide that imports an extra package is installed with npm', async () => {
    const { state } = await openDeck(osp, deck('extra-dep'), 300_000);
    expect(state.mode).toBe('ready');
    const log = await sessionLog(osp);
    expect(log).toContain('The deck imports: canvas-confetti');
    expect(log).toContain('$ npm install');
    await sleep(1000);
    await expectText(osp, CONTENT, 'Confetti function');
  });

  test('a bun deck is installed with npm and says so', async () => {
    const { state } = await openDeck(osp, deck('bun-deck'), 300_000);
    expect(state.mode).toBe('ready');
    expect(state.notices.join(' ')).toContain('uses bun');
    await sleep(500);
    await shot(osp, SHELL, 'bun-toolbar-notice');
  });

  test('a broken lockfile is retried once without it', async () => {
    const { state } = await openDeck(osp, deck('bad-lock'), 300_000);
    expect(state.mode).toBe('ready');
    expect(state.notices.join(' ')).toContain('package-lock.json did not work');
    expect(await sessionLog(osp)).toContain('$ npm ci');
  });

  test('a deck that pins an older core runs its own core (native binding from the cache)', async () => {
    const { state } = await openDeck(osp, deck('own-core'), 300_000);
    expect(state.mode).toBe('ready');
    const log = await sessionLog(osp);
    expect(log).toContain('so the deck\'s own version is installed');
    expect(log).toMatch(/open-slide\s+v2\.5\.0/);
    await sleep(1000);
    await expectText(osp, CONTENT, 'Legacy one');
    expect(await play(osp)).toBe(true);
    await endShow(osp);
  });

  test('welcome window lists recent decks', async () => {
    await osp.ev(() => {
      for (const s of (globalThis as any).__osp.sessions()) s.window.close();
    });
    const w = await waitFor(() => osp.ev(() => !!(globalThis as any).__osp.welcome()), (v) => v, 5000);
    expect(w).toBe(true);
    await sleep(1500);
    await shot(osp, 'globalThis.__osp.welcome().webContents', 'welcome-recent');
    const text = await pageText(osp, 'globalThis.__osp.welcome().webContents');
    expect(text).toContain('fresh');
    expect(text).toContain('Recent');
  });
});

test.describe.serial('offline, displays and processes', () => {
  test('no internet: cached decks open, a new deck that needs packages explains why', async () => {
    const userData = newUserData();
    let osp = await launch(userData);
    expect((await openDeck(osp, deck('extra-dep'), 300_000)).state.mode).toBe('ready');
    await osp.close();

    osp = await launch(userData, { OSP_TEST_REGISTRY: 'http://127.0.0.1:9/' });
    const cached = await openDeck(osp, deck('extra-dep'));
    expect(cached.state.mode).toBe('ready');
    expect(await sessionLog(osp)).not.toContain('$ npm');
    test.info().annotations.push({ type: 'offline-reopen-ms', description: String(cached.ms) });

    const changed = mkdtempSync(path.join(tmpdir(), 'osp-offline-'));
    cpSync(deck('extra-dep'), changed, { recursive: true });
    writeFileSync(path.join(changed, 'slides', 'party', 'index.tsx'), "import c from 'canvas-confetti';\nexport default [() => <div>{typeof c} changed</div>];\n");
    const fresh = await openDeck(osp, changed, 300_000);
    expect(fresh.state.mode).toBe('error');
    expect(fresh.state.error).toContain('Connect to the internet once');
    await sleep(500);
    await shot(osp, SHELL, 'offline-error');
    await osp.close();
  });

  test('unplugging the projector mid-talk keeps the slide and moves the show', async () => {
    test.skip(!CAN_UNPLUG, 'needs OSP_E2E_UNPLUG=1 and a BetterDisplay virtual projector');
    const osp = await launch(newUserData());
    try {
      expect((await openDeck(osp, deck('notes-anim'))).state.mode).toBe('ready');
      expect(await play(osp)).toBe(true);
      await key(osp, 'audience', 'Right');
      await waitFor(() => showInfo(osp), (i) => i.index === 1);
      betterDisplay(AUDIENCE_DISPLAY, false);
      const info = await waitFor(() => showInfo(osp), (i) => i.audience?.display === PRESENTER_DISPLAY, 10_000);
      expect(info.running).toBe(true);
      expect(info.index).toBe(1);
      expect(info.audience?.visible).toBe(true);
      expect(info.presenter?.visible).toBe(false);
      await shot(osp, AUD, 'unplug-audience-on-laptop');
      // Still controllable with one display; P shows the presenter view instead.
      await key(osp, 'audience', 'Right');
      await waitFor(() => showInfo(osp), (i) => i.index === 2);
      await key(osp, 'audience', 'P');
      const single = await waitFor(() => showInfo(osp), (i) => !!i.presenter?.visible);
      expect(single.presenter?.visible).toBe(true);
      expect(single.audience?.visible).toBe(false);
      await key(osp, 'presenter', 'P');
      await waitFor(() => showInfo(osp), (i) => !!i.audience?.visible);
      betterDisplay(AUDIENCE_DISPLAY, true);
      const back = await waitFor(() => showInfo(osp), (i) => i.audience?.display === AUDIENCE_DISPLAY, 15_000);
      expect(back.audience?.display).toBe(AUDIENCE_DISPLAY);
      expect(back.presenter?.display).toBe(PRESENTER_DISPLAY);
      expect(back.presenter?.visible).toBe(true);
      expect(back.index).toBe(2);
      await endShow(osp);
    } finally {
      betterDisplay(AUDIENCE_DISPLAY, true);
      await osp.close();
    }
  });

  test('quitting during a show leaves no processes behind', async () => {
    const osp = await launch(newUserData());
    const pid = osp.app.process().pid as number;
    expect((await openDeck(osp, deck('fresh'))).state.mode).toBe('ready');
    expect(await play(osp)).toBe(true);
    const tree = descendants(pid).filter((p) => /node/.test(p.command));
    expect(tree.length).toBeGreaterThan(0);
    await osp.close();
    await sleep(4000);
    expect(alive(tree.map((p) => p.pid))).toEqual([]);
  });

  test('quitting during an install leaves no processes behind', async () => {
    const osp = await launch(newUserData());
    const pid = osp.app.process().pid as number;
    const changed = mkdtempSync(path.join(tmpdir(), 'osp-quit-'));
    cpSync(deck('extra-dep'), changed, { recursive: true });
    writeFileSync(path.join(changed, 'package.json'), JSON.stringify({ name: 'quit-test', dependencies: { '@open-slide/core': '^2.6.0', 'canvas-confetti': '1.9.4', three: '0.170.0' } }));
    writeFileSync(path.join(changed, 'slides', 'party', 'index.tsx'), "import 'three';\nimport c from 'canvas-confetti';\nexport default [() => <div>{typeof c}</div>];\n");
    await osp.ev((_e, p: string) => (globalThis as any).__osp.open(p), changed);
    const installing = await waitFor(
      async () => descendants(pid).filter((p) => /npm/.test(p.command)),
      (l) => l.length > 0,
      60_000,
      100,
    );
    expect(installing.length).toBeGreaterThan(0);
    const tree = descendants(pid);
    await osp.close();
    await sleep(5000);
    expect(alive(tree.map((p) => p.pid))).toEqual([]);
  });
});
