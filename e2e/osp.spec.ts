import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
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
  consoleErrors,
  muted,
  descendants,
  evalIn,
  fixtures,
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

const deck = (name: string) => path.join(fixtures(), 'decks', name);
const zip = (name: string) => path.join(fixtures(), 'zips', name);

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
    const WELCOME = 'globalThis.__osp.welcome().webContents';
    await sleep(1000);
    await shot(osp, WELCOME, 'welcome-empty');
    const hint = () => evalIn<string>(osp, WELCOME, "document.querySelector('.dropstrip').innerText");
    const flameShown = () => evalIn<boolean>(osp, WELCOME, "!!document.querySelector('.dropstrip svg.flame')?.getClientRects().length");
    expect(await hint()).toContain('Or drop a .zip file or folder here');
    expect(await flameShown()).toBe(false);
    // When the internet is needed: on first open, not for decks in the list.
    const text = await pageText(osp, WELCOME);
    expect(text).toContain('The first time, some decks need the internet to download packages.');
    expect(text).toContain('Decks you open show up here.');
    // A file dragged over the window.
    await evalIn(osp, WELCOME, "document.body.classList.add('dragging')");
    expect(await hint()).toContain('Drop it like it’s hot');
    expect(await flameShown()).toBe(true);
    await shot(osp, WELCOME, 'welcome-drag-hot');
    await evalIn(osp, WELCOME, "document.body.classList.remove('dragging')");
    expect(await hint()).toContain('Or drop a .zip file or folder here');
    expect(await flameShown()).toBe(false);
  });

  test('fresh deck folder: view, play, sync, swap, clicker keys, end; original untouched', async () => {
    const before = listing(deck('fresh'));
    const { state, ms } = await openDeck(osp, deck('fresh'));
    test.info().annotations.push({ type: 'open-ms', description: String(ms) });
    expect(state.mode).toBe('ready');
    expect(state.notices).toEqual([]);
    const dialogs = await osp.ev(() => (globalThis as any).__dialogs as string[]);
    expect(dialogs.some((d) => d.includes('Do you trust this slide deck?'))).toBe(true);
    expect(await sessionLog(osp)).toContain('No install needed');
    await sleep(1500);
    await shot(osp, SHELL, 'fresh-toolbar');
    await shot(osp, CONTENT, 'fresh-deck-view');
    await expectText(osp, CONTENT, 'The slide framework');
    // Only OSP's Play starts a show: open-slide's own Present button is hidden.
    expect(
      await evalIn<string>(osp, CONTENT, `(() => { const b = document.querySelector('header button[aria-label="Present"]'); return b ? getComputedStyle(b.parentElement).display : 'missing'; })()`),
    ).toBe('none');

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

    // open-slide's own "P" (presenter) in the deck window becomes the real
    // show; afterwards only the audience window runs a Player.
    await sleep(800);
    await key(osp, 'deck', 'P');
    await waitFor(() => showInfo(osp), (i) => i.running, 20_000);
    expect((await showInfo(osp)).running).toBe(true);
    await sleep(1500);
    expect(await evalIn<boolean>(osp, CONTENT, 'document.querySelector("[data-osd-chrome]") !== null')).toBe(false);
    expect(await evalIn<boolean>(osp, AUD, 'document.querySelector("[data-osd-chrome]") !== null')).toBe(true);
    await endShow(osp);

    expect(listing(deck('fresh'))).toEqual(before);
  });

  test('play in a window; no presenter view on two displays', async () => {
    const pick = (p: unknown) => osp.ev((_e, v) => void ((globalThis as any).__pick = v), p);
    const menus = () => osp.ev(() => (globalThis as any).__menus as string[][]);

    // The arrow next to Play: Play in Window.
    await pick('Play in Window');
    await osp.ev(() => (globalThis as any).__osp.sessions().at(-1).playMenu());
    expect((await menus()).at(-1)).toEqual(['Play', 'Play in Window']);
    let info = await waitFor(() => showInfo(osp), (i) => i.running, 20_000);
    // A normal window on the deck window's display, not on top; the presenter view starts hidden.
    const win = await osp.ev(({ screen }) => {
      const s = (globalThis as any).__osp.activeShow();
      const w = s.audience as Electron.BrowserWindow;
      return {
        windowed: s.windowed,
        bounds: w.getBounds(),
        content: w.getContentBounds(),
        title: w.getTitle(),
        work: screen.getDisplayMatching(w.getBounds()).workArea,
        resizable: w.isResizable(),
        onTop: w.isAlwaysOnTop(),
      };
    });
    expect(win.windowed).toBe(true);
    expect(info.audience?.display).toBe(PRESENTER_DISPLAY);
    expect(info.audience?.visible).toBe(true);
    expect(info.presenter?.visible).toBe(false);
    expect(win.bounds.width).toBeLessThan(win.work.width);
    expect(win.resizable).toBe(true);
    expect(win.onTop).toBe(false);
    // No title bar: the slides fill the 16:9 window, and the title (for a video call's window list) says which window it is.
    expect(win.content).toEqual(win.bounds);
    expect(Math.abs(win.content.width / win.content.height - 16 / 9)).toBeLessThan(0.01);
    expect(await evalIn<boolean>(osp, AUD, 'document.querySelector("[data-osp-drag]") !== null')).toBe(true);
    expect(win.title).toMatch(/ · Slides$/);

    // Keys drive it, X does nothing, P shows the presenter view as a second window.
    await key(osp, 'audience', 'Right');
    info = await waitFor(() => showInfo(osp), (i) => (i.index ?? 0) > 0 || (i.stepIndex ?? 0) > 0);
    await key(osp, 'audience', 'X');
    await sleep(400);
    expect((await showInfo(osp)).audience?.bounds).toEqual(win.bounds);
    await key(osp, 'audience', 'P');
    info = await waitFor(() => showInfo(osp), (i) => !!i.presenter?.visible);
    expect(info.presenter?.visible).toBe(true);
    expect(await osp.ev(() => (globalThis as any).__osp.activeShow().presenter.getTitle())).toMatch(/ · Presenter View$/);
    await sleep(800);
    await shot(osp, AUD, 'window-audience');
    await shot(osp, PRES, 'window-presenter');
    // Closing the presenter window only hides it; the show goes on.
    await osp.ev(() => (globalThis as any).__osp.activeShow().presenter.close());
    info = await waitFor(() => showInfo(osp), (i) => i.presenter?.visible === false);
    expect(info.running).toBe(true);
    // Esc in the slides window ends the show.
    await key(osp, 'audience', 'Escape');
    await waitFor(() => osp.ev(() => !!(globalThis as any).__osp.activeShow()), (v) => !v);

    // Display menu: No Presenter View. Full screen then shows only the slides; P still shows the view.
    await pick('No Presenter View');
    await osp.ev(() => (globalThis as any).__osp.sessions().at(-1).displayMenu());
    expect((await menus()).at(-1)).toContain('No Presenter View');
    const hint = () => evalIn<string>(osp, SHELL, 'document.querySelector(".displays-pick")?.title ?? ""');
    expect(await waitFor(hint, (t) => t.includes('no presenter view'))).toContain('no presenter view');
    expect(await play(osp)).toBe(true);
    info = await showInfo(osp);
    expect(info.audience?.display).toBe(AUDIENCE_DISPLAY);
    expect(info.presenter?.visible).toBe(false);
    await key(osp, 'audience', 'P');
    info = await waitFor(() => showInfo(osp), (i) => !!i.presenter?.visible);
    expect(info.presenter?.display).toBe(PRESENTER_DISPLAY);
    await endShow(osp);

    // Picking a display for the presenter view turns it on again (kept for the next tests).
    const label = await osp.ev(
      (_e, name: string) => ((globalThis as any).__menus.at(-1) as string[]).find((l) => l.startsWith(name)) as string,
      PRESENTER_DISPLAY,
    );
    await pick({ label, nth: 1 });
    await osp.ev(() => (globalThis as any).__osp.sessions().at(-1).displayMenu());
    expect(await waitFor(hint, (t) => t.includes(`presenter view on ${PRESENTER_DISPLAY}`))).toContain(`presenter view on ${PRESENTER_DISPLAY}`);
    expect(await play(osp)).toBe(true);
    expect((await showInfo(osp)).presenter?.visible).toBe(true);
    await endShow(osp);
    await pick('Choose Automatically');
    await osp.ev(() => (globalThis as any).__osp.sessions().at(-1).displayMenu());
  });

  test('every window reacts the same: page numbers, Esc, ⌘W', async () => {
    expect(await play(osp)).toBe(true);
    // A page number + Return jumps there, whichever window has the focus.
    for (const [role, page] of [
      ['audience', 3],
      ['presenter', 5],
      ['deck', 12],
      ['presenter', 1],
    ] as const) {
      for (const digit of String(page)) await key(osp, role, digit);
      await key(osp, role, 'Return');
      const info = await waitFor(() => showInfo(osp), (i) => i.index === page - 1);
      expect(info.index).toBe(page - 1);
    }
    // With the overview (O) open in the slides window, every key from the other windows goes to it,
    // OSP's own too: "." does not black out the slides behind it, Esc closes it.
    const overlay = () => osp.ev(() => (globalThis as any).__osp.activeShow().typing.audience as boolean);
    await key(osp, 'presenter', 'O');
    expect(await waitFor(overlay, (v) => v)).toBe(true);
    await key(osp, 'presenter', '.');
    await key(osp, 'deck', 'Escape');
    expect(await waitFor(overlay, (v) => !v)).toBe(false);
    await sleep(300);
    expect((await showInfo(osp)).blackout).toBeNull();
    expect((await showInfo(osp)).running).toBe(true);
    // Esc from the deck window first lifts a black screen, as in the slides window.
    await key(osp, 'deck', '.');
    await waitFor(() => showInfo(osp), (i) => i.blackout === 'black');
    await key(osp, 'deck', 'Escape');
    const lifted = await waitFor(() => showInfo(osp), (i) => i.blackout === null);
    expect(lifted.running).toBe(true);
    // ⌘W (File → End Show during a show) ends it and keeps the deck window open.
    const before = await osp.ev(() => (globalThis as any).__osp.sessions().length as number);
    await osp.ev(({ Menu }) => {
      const find = (items: Electron.MenuItem[]): Electron.MenuItem | undefined =>
        items.map((i) => (i.label === 'End Show' && i.accelerator === 'CmdOrCtrl+W' ? i : i.submenu ? find(i.submenu.items) : undefined)).find(Boolean);
      find(Menu.getApplicationMenu()?.items ?? [])?.click();
    });
    await waitFor(() => osp.ev(() => !!(globalThis as any).__osp.activeShow()), (v) => !v);
    expect(await osp.ev(() => (globalThis as any).__osp.sessions().length as number)).toBe(before);
  });

  test('a deck made with open-slide build: list, presenter view with notes, keys', async () => {
    const { state } = await openDeck(osp, deck('static-build'));
    expect(state.mode).toBe('ready');
    expect(state.notices).toEqual([]);
    expect(state.presentations).toEqual([{ id: 'talk', title: 'Talk' }]);
    const dialogs = await osp.ev(() => (globalThis as any).__dialogs as string[]);
    expect(dialogs.some((d) => d.includes('Do you trust this built slide deck?'))).toBe(true);
    await expectText(osp, CONTENT, 'Static one');
    await shot(osp, CONTENT, 'static-build-deck');
    expect(await play(osp)).toBe(true);
    await expectText(osp, PRES, 'Static note one');
    await shot(osp, PRES, 'static-build-presenter');
    await key(osp, 'deck', 'Right');
    expect((await waitFor(() => showInfo(osp), (i) => i.index === 1)).index).toBe(1);
    await expectText(osp, PRES, 'Static note two');
    await key(osp, 'presenter', '3');
    await key(osp, 'presenter', 'Return');
    expect((await waitFor(() => showInfo(osp), (i) => i.index === 2)).index).toBe(2);
    const photo = () => evalIn<number>(osp, AUD, `document.querySelector('[data-testid="photo"]')?.naturalWidth ?? 0`);
    expect(await waitFor(photo, (w) => w > 0)).toBeGreaterThan(0);
    await endShow(osp);
  });

  test('a deck folder that also holds its build opens as a deck; its HTML export opens as zip and as a file', async () => {
    const { state } = await openDeck(osp, deck('static-src'));
    expect(state.mode).toBe('ready');
    expect(await osp.ev(() => (globalThis as any).__osp.sessions().at(-1).staticDeck)).toBeNull();

    // open-slide's own Download → Export as HTML, saved to a temp folder.
    const downloads = mkdtempSync(path.join(tmpdir(), 'osp-export-'));
    await osp.ev((_e, dir: string) => {
      const g = globalThis as any;
      g.__downloads = [];
      g.__osp.sessions().at(-1).content.webContents.session.on('will-download', (_ev: unknown, item: Electron.DownloadItem) => {
        item.setSavePath(`${dir}/${item.getFilename()}`);
        item.once('done', (_d, st) => g.__downloads.push({ file: item.getFilename(), state: st }));
      });
    }, downloads);
    await expectText(osp, CONTENT, 'Static one');
    const click = async (js: string) => {
      const at = await evalIn<{ x: number; y: number }>(
        osp,
        CONTENT,
        `(() => { const e = ${js}; const r = e.getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }; })()`,
      );
      await osp.ev((_e, p: { x: number; y: number }) => {
        const wc = (globalThis as any).__osp.sessions().at(-1).content.webContents;
        wc.sendInputEvent({ type: 'mouseDown', x: p.x, y: p.y, button: 'left', clickCount: 1 });
        wc.sendInputEvent({ type: 'mouseUp', x: p.x, y: p.y, button: 'left', clickCount: 1 });
      }, at);
    };
    await click(`[...document.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === 'Download')`);
    await waitFor(() => evalIn<number>(osp, CONTENT, `document.querySelectorAll('[role=menuitem]').length`), (n) => n > 0);
    await click(`[...document.querySelectorAll('[role=menuitem]')].find((m) => /HTML/.test(m.textContent))`);
    const done = await waitFor(() => osp.ev(() => (globalThis as any).__downloads as { file: string; state: string }[]), (d) => d.length > 0, 30_000);
    expect(done[0]).toEqual({ file: 'talk.zip', state: 'completed' });
    const exportZip = path.join(downloads, 'talk.zip');

    // The zip: the page and its assets folder.
    const opened = await openDeck(osp, exportZip);
    expect(opened.state.mode).toBe('ready');
    expect(opened.state.notices[0]).toContain('HTML export');
    expect(opened.state.presentations).toEqual([{ id: 'export', title: 'talk' }]);
    await expectText(osp, CONTENT, 'Static one');
    await shot(osp, SHELL, 'export-toolbar');
    await evalIn(osp, CONTENT, `dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' })); 1`);
    expect(await play(osp)).toBe(true);
    const page = () => evalIn<string>(osp, AUD, `document.getElementById('os-cur').textContent`);
    // Starts on the deck window's page, and every window drives it the same.
    expect(await waitFor(page, (p) => p === '2')).toBe('2');
    await key(osp, 'deck', 'Right'); // reveals the step on page 2
    await key(osp, 'audience', 'Return');
    expect(await waitFor(page, (p) => p === '3')).toBe('3');
    const photo = () => evalIn<number>(osp, AUD, `document.querySelector('.os-page:not([hidden]) img')?.naturalWidth ?? 0`);
    expect(await waitFor(photo, (w) => w > 0)).toBeGreaterThan(0);
    await key(osp, 'deck', '.');
    await waitFor(() => osp.ev(() => (globalThis as any).__osp.activeShow().cover as string | null), (c) => c === 'black');
    await shot(osp, AUD, 'export-black');
    await key(osp, 'deck', 'Escape');
    await waitFor(() => osp.ev(() => (globalThis as any).__osp.activeShow().cover as string | null), (c) => c === null);
    expect(await osp.ev(() => !!(globalThis as any).__osp.activeShow())).toBe(true);
    await key(osp, 'deck', 'Escape');
    await waitFor(() => osp.ev(() => !!(globalThis as any).__osp.activeShow()), (v) => !v);
    // The deck window is on the page the show ended on.
    expect(await waitFor(() => evalIn<string>(osp, CONTENT, `document.getElementById('os-cur').textContent`), (p) => p === '3')).toBe('3');

    // The page alone, as an .html file.
    const single = path.join(downloads, 'single', 'talk.html');
    mkdirSync(path.dirname(single), { recursive: true });
    writeFileSync(single, execFileSync('unzip', ['-p', exportZip, 'talk.html']));
    const alone = await openDeck(osp, single);
    expect(alone.state.mode).toBe('ready');
    expect(alone.state.notices[0]).toContain('HTML export');
    await expectText(osp, CONTENT, 'Static one');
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

    // Typing a page number into the presenter's jump field: Return jumps there
    // (the field keeps its keys) instead of meaning "next".
    // Type "1" the way React sees it, then press Return as a real key (keyDown + char).
    await evalIn(
      osp,
      PRES,
      `(() => { const i = document.querySelector('input[type=number]'); i.focus();
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, '1');
        i.dispatchEvent(new Event('input', { bubbles: true })); return document.activeElement === i; })()`,
    );
    await sleep(500);
    await osp.ev(() => {
      const wc = (globalThis as any).__osp.activeShow().presenter.webContents;
      wc.sendInputEvent({ type: 'keyDown', keyCode: 'Return' });
      wc.sendInputEvent({ type: 'char', keyCode: '\r' });
      wc.sendInputEvent({ type: 'keyUp', keyCode: 'Return' });
    });
    info = await waitFor(() => showInfo(osp), (i) => i.index === 0, 5000);
    expect(info.index).toBe(0);
    await evalIn(osp, PRES, 'document.activeElement && document.activeElement.blur(); 0');
    await sleep(400);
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
    // Both decks in this zip are already open from earlier tests; OSP would
    // just focus those windows. Close them so the chosen deck opens anew.
    await osp.ev(() => {
      for (const s of (globalThis as any).__osp.sessions()) s.window.close();
    });
    await sleep(1500);
    const { state } = await openDeck(osp, zip('two-decks.zip'));
    expect(state.mode).toBe('ready');
    const count = async () =>
      (await osp.ev(() => (globalThis as any).__dialogs as string[])).filter((d) => d === 'This contains more than one deck.').length;
    expect(await count()).toBe(1);
    // Opening it again asks again (no shortcut to the deck chosen last time).
    await osp.ev(() => {
      for (const s of (globalThis as any).__osp.sessions()) s.window.close();
    });
    await sleep(1500);
    expect((await openDeck(osp, zip('two-decks.zip'))).state.mode).toBe('ready');
    expect(await count()).toBe(2);
  });

  test('zip with path traversal is refused', async () => {
    const { state } = await openDeck(osp, zip('evil.zip'));
    expect(state.mode).toBe('error');
    expect(state.error).toMatch(/unsafe path/);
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

  test('a deck with many npm packages and internet resources renders everything, also in the show', async () => {
    const ZOO = [
      'recharts', 'd3', 'chart.js', 'motion', 'three', 'katex', 'shiki', 'mermaid', 'iconify (network)', 'lucide-react',
      'date-fns', 'canvas-confetti', 'web font (network)', 'image (network)', 'fetch (network)', 'video autoplay (network)',
      'iframe (network)',
    ];
    const PAGES = [
      ['recharts', 'd3', 'chart.js', 'motion'],
      ['three', 'katex', 'shiki', 'mermaid'],
      ['iconify (network)', 'lucide-react', 'date-fns', 'canvas-confetti'],
      ['web font (network)', 'image (network)', 'fetch (network)', 'video autoplay (network)', 'iframe (network)'],
    ];
    const zooIn = (target: string) => evalIn<Record<string, string>>(osp, target, 'window.__zoo ?? {}');
    const allOk = (z: Record<string, string>) => ZOO.every((k) => z[k] === 'ok');
    const errorsBefore = (await consoleErrors(osp)).length;
    const { state } = await openDeck(osp, deck('deps-zoo'), 400_000);
    expect(state.mode).toBe('ready');
    expect(await sessionLog(osp)).toContain('$ npm install');
    const view = await waitFor(() => zooIn(CONTENT), allOk, 60_000, 500);
    expect(view).toEqual(Object.fromEntries(ZOO.map((k) => [k, 'ok'])));
    await shot(osp, CONTENT, 'zoo-deck-view');

    expect(await play(osp, 'zoo')).toBe(true);
    // Only the audience plays sound during the show.
    expect([await muted(osp, AUD), await muted(osp, PRES), await muted(osp, CONTENT)]).toEqual([false, true, true]);
    for (let page = 0; page < 4; page++) {
      let info = await showInfo(osp);
      for (let tries = 0; (info.index ?? 0) < page && tries < 4; tries++) {
        await key(osp, 'audience', 'Right');
        await sleep(400);
        info = await showInfo(osp);
      }
      expect(info.index).toBe(page);
      // The Player only renders the page on screen (and preloads the next), so check this page's items.
      const mine = PAGES[page] as string[];
      const z = await waitFor(() => zooIn(AUD), (v) => mine.every((k) => v[k] === 'ok'), 30_000, 500);
      expect(Object.fromEntries(mine.map((k) => [k, z[k]]))).toEqual(Object.fromEntries(mine.map((k) => [k, 'ok'])));
      await sleep(1500);
      await shot(osp, AUD, `zoo-audience-${page + 1}`);
    }
    // By the last page every item has rendered in the show.
    expect(await zooIn(AUD)).toEqual(Object.fromEntries(ZOO.map((k) => [k, 'ok'])));
    await endShow(osp);
    expect(await muted(osp, CONTENT)).toBe(false);
    expect((await consoleErrors(osp)).slice(errorsBefore)).toEqual([]);
  });

  test('a live demo from another server, V for the backup video from every window, trailer with sound', async () => {
    // Stand-in for the demo computer: /stage redirects to /stage.html, which tells the slide it is ready.
    const hits: string[] = [];
    const server = createServer((req, res) => {
      hits.push(req.url ?? '');
      if (req.url === '/stage') return void res.writeHead(302, { location: '/stage.html' }).end();
      if (req.url === '/stage.html') {
        res.writeHead(200, { 'content-type': 'text/html' });
        return void res.end("<body style=\"background:#0a3865;color:#fff;font:700 120px system-ui\">STAGE LIVE<script>parent.postMessage('stage-ready','*')</script></body>");
      }
      res.writeHead(200, { 'access-control-allow-origin': '*' }).end('ok');
    });
    await new Promise<void>((r) => server.listen(47391, '127.0.0.1', r));
    try {
      const errorsBefore = (await consoleErrors(osp)).length;
      const { state } = await openDeck(osp, deck('live-demo'));
      expect(state.mode).toBe('ready');
      expect(await play(osp, 'live')).toBe(true);
      const live = () => evalIn<Record<string, string>>(osp, AUD, 'window.__live ?? {}');
      // The slide hands the keyboard to the embedded page on purpose.
      expect((await waitFor(live, (l) => !!l.stage, 15_000, 300)).stage).toBe('ready, focused');
      // The embedded page must not keep the keyboard: keys and the clicker drive the slides.
      const focused = () => evalIn<string>(osp, AUD, 'document.activeElement?.tagName ?? ""');
      await waitFor(focused, (t) => t !== 'IFRAME', 3000);
      // ... so the clicker keys move the slides again, there and back.
      await key(osp, 'audience', 'Right');
      await waitFor(() => showInfo(osp), (i) => i.index === 1);
      await key(osp, 'audience', 'Left');
      await waitFor(() => showInfo(osp), (i) => i.index === 0);
      await sleep(1500);
      await waitFor(focused, (t) => t !== 'IFRAME', 3000);
      expect(hits).toEqual(expect.arrayContaining(['/reset', '/stage', '/stage.html']));
      await sleep(500);
      await shot(osp, AUD, 'live-demo-stage');
      // The deck listens for V in the audience window; OSP sends it there from the other windows.
      await key(osp, 'presenter', 'V');
      await waitFor(live, (l) => l.backup === 'playing', 10_000, 300);
      await shot(osp, AUD, 'live-demo-backup');
      await key(osp, 'deck', 'V');
      await waitFor(live, (l) => l.backup === 'off', 10_000, 300);
      await key(osp, 'audience', 'V');
      await waitFor(live, (l) => l.backup === 'playing', 10_000, 300);
      // open-slide's editor letters also reach the audience page; they must not show anything there.
      await key(osp, 'audience', 'V');
      await waitFor(live, (l) => l.backup === 'off', 10_000, 300);
      for (const role of ['deck', 'presenter', 'audience'] as const) for (const k of ['C', 'I', 'A', 'D', 'E']) await key(osp, role, k);
      await sleep(800);
      await shot(osp, AUD, 'live-demo-after-editor-keys');
      // Next slide: the trailer starts by itself, with sound.
      await key(osp, 'audience', 'Right');
      expect((await waitFor(() => showInfo(osp), (i) => i.index === 1)).index).toBe(1);
      expect(await evalIn<string>(osp, AUD, 'document.body.innerText')).toContain('02 / 02');
      const tr = await waitFor(live, (l) => !!l.trailer, 10_000, 300);
      expect(tr.trailer).toBe('sound');
      await endShow(osp);
      expect((await consoleErrors(osp)).slice(errorsBefore)).toEqual([]);
    } finally {
      server.close();
    }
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
    expect(text.toLowerCase()).toContain('recent');
    expect(text).toContain('Prepared by OpenSlidePlayer. These open without internet.');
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
      // macOS moves the slides off the removed display first; OSP's own layout
      // follows a moment later and hides the presenter view.
      const info = await waitFor(
        () => showInfo(osp),
        (i) => i.audience?.display === PRESENTER_DISPLAY && i.presenter?.visible === false,
        10_000,
      );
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
      // macOS moves the other displays back in several steps; wait for the final layout.
      const back = await waitFor(
        () => showInfo(osp),
        (i) => i.audience?.display === AUDIENCE_DISPLAY && i.presenter?.display === PRESENTER_DISPLAY && !!i.presenter?.visible,
        15_000,
      );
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
