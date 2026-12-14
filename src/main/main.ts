import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { app, BrowserWindow, dialog, ipcMain, Menu, type MenuItemConstructorOptions, screen, shell } from 'electron';
import { DeckCache, isStatic } from './cache';
import { type AppContext, DeckSession } from './deck';
import { assetPath, getRuntime } from './paths';
import { killAllRuns } from './run';
import { clearDeckSession } from './security';
import type { Show } from './show';
import { homeWorkArea, reveal, TEST } from './test-env';
import {
  checkNow,
  downloadUpdate,
  installAndRestart,
  openReleasePage,
  postponeUpdate,
  retryUpdate,
  setUpdateStateForTest,
  startUpdater,
  updateReady,
  updateMenuState,
  updateState,
  updatesEnabled,
} from './updater';

app.setName('OpenSlidePlayer');
// The license notices AGPL section 5(d) asks for, in the About window.
app.setAboutPanelOptions({
  copyright: 'Copyright © 2026 Patrick Bassner',
  credits:
    'Free software under the GNU Affero General Public License 3.0, without any warranty. Source code: https://github.com/bassner/openslideplayer. Licenses: Help menu.',
});

const sessions = new Set<DeckSession>();
const owners = new Map<string, DeckSession>();
let activeShow: Show | null = null;
let welcome: BrowserWindow | null = null;
let quitting = false;
let readyToOpen = false;
const pending: string[] = [];

if (process.env.OSP_USER_DATA) app.setPath('userData', process.env.OSP_USER_DATA);
const cache = new DeckCache(app.getPath('userData'));

const ctx: AppContext = {
  cache,
  runtime: getRuntime,
  shellHtml: assetPath('shell', 'index.html'),
  shellPreload: assetPath('preload', 'shell.js'),
  bridgePreload: assetPath('preload', 'bridge.js'),
  forgetting: (id) => forgetting.has(id),
  claim(id, session) {
    const owner = owners.get(id);
    if (owner && owner !== session && sessions.has(owner)) return owner;
    // One deck per window: an updated deck replaces the one it had.
    for (const [other, s] of owners) if (s === session && other !== id) owners.delete(other);
    owners.set(id, session);
    return session;
  },
  release(session) {
    sessions.delete(session);
    for (const [id, s] of owners) if (s === session) owners.delete(id);
    refreshMenu();
    if (sessions.size === 0 && !quitting) setTimeout(() => sessions.size === 0 && !quitting && showWelcome(), 0);
  },
  activeShow: () => activeShow,
  displaysPicked(keepSwap) {
    // The show first: it drops the X swap, which the toolbar hints then read.
    activeShow?.displaysPicked(keepSwap);
    for (const s of sessions) s.updateDisplays();
  },
  setActiveShow(show) {
    activeShow = show;
    // Toolbar hints follow the show's placement while it runs, their own after it.
    for (const s of sessions) s.updateDisplays();
    refreshMenu();
    welcome?.webContents.send('osp:update-changed');
    if (!show) for (const s of sessions) s.offerPendingChange();
  },
};

function openPath(p: string) {
  if (quitting) return;
  if (!readyToOpen) {
    pending.push(p);
    return;
  }
  const session = new DeckSession(ctx);
  sessions.add(session);
  session.openPath(p);
  welcome?.close();
  refreshMenu();
}

function openCached(id: string) {
  if (quitting || forgetting.has(id)) return;
  const owner = owners.get(id);
  if (owner && sessions.has(owner) && !owner.closing) {
    owner.focus();
    return;
  }
  const session = new DeckSession(ctx);
  sessions.add(session);
  session.openCached(id);
  welcome?.close();
}

async function showOpenDialog(parent?: BrowserWindow) {
  const options: Electron.OpenDialogOptions = {
    title: 'Open Deck',
    message: 'Choose an open-slide deck: a .zip file or a folder, or an .html file exported from open-slide.',
    properties: ['openFile', 'openDirectory'],
    filters: [{ name: 'Deck', extensions: ['zip', 'html', 'htm'] }],
  };
  const res = parent ? await dialog.showOpenDialog(parent, options) : await dialog.showOpenDialog(options);
  if (!res.canceled) for (const p of res.filePaths) openPath(p);
}

function showWelcome() {
  if (welcome && !welcome.isDestroyed()) {
    reveal(welcome);
    if (!TEST) welcome.focus();
    return;
  }
  const work = homeWorkArea();
  welcome = new BrowserWindow({
    width: 720,
    height: 560,
    x: work.x + Math.round((work.width - 720) / 2),
    y: work.y + Math.round((work.height - 560) / 2),
    resizable: false,
    fullscreenable: false,
    show: false,
    title: 'OpenSlidePlayer',
    titleBarStyle: 'hiddenInset',
    backgroundColor: '#111113',
    webPreferences: { preload: ctx.shellPreload, sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  welcome.webContents.on('will-navigate', (e) => e.preventDefault());
  welcome.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  void welcome.loadFile(ctx.shellHtml, { hash: 'welcome' });
  welcome.once('ready-to-show', () => welcome && reveal(welcome));
  welcome.on('closed', () => {
    welcome = null;
  });
}

function sessionFor(sender: Electron.WebContents): DeckSession | null {
  for (const s of sessions) if (s.ownsContents(sender.id)) return s;
  return null;
}

function showSession(): DeckSession | null {
  for (const s of sessions) if (s.showRunning) return s;
  return null;
}

function focusedSession(): DeckSession | null {
  for (const s of sessions) if (s.window.isFocused()) return s;
  const owner = [...sessions].find((s) => s.busy);
  return owner ?? null;
}

// For the recent list: "Zip file" or "Folder", and where it is ("~/Talks").
function whereFrom(source: string): { kind: string; folder: string } {
  const home = os.homedir();
  const parent = path.dirname(source);
  return {
    kind: source.toLowerCase().endsWith('.zip') ? 'Zip file' : 'Folder',
    folder: parent === home ? '~' : parent.startsWith(`${home}/`) ? `~${parent.slice(home.length)}` : parent,
  };
}

async function recentDecks() {
  const list = await cache.list();
  return list
    .filter((m) => m.prepared || isStatic(m))
    .slice(0, 12)
    .map((m) => ({ id: m.id, name: m.name, lastOpened: m.lastOpened, source: m.source, ...whereFrom(m.source) }));
}

function anchorArg(arg: unknown): { x: number; y: number } | undefined {
  const a = arg as { x?: unknown; y?: unknown } | null;
  return typeof a?.x === 'number' && typeof a?.y === 'number' ? { x: a.x, y: a.y } : undefined;
}

ipcMain.handle('osp:shell', async (e, action: string, arg: unknown) => {
  const session = sessionFor(e.sender);
  switch (action) {
    case 'play':
      return session?.play(undefined, undefined, anchorArg(arg));
    case 'play-menu':
      return session?.playMenu(anchorArg(arg));
    case 'retry-show':
      return session?.retryShow(anchorArg(arg));
    case 'switch-menu':
      return session?.switchMenu(anchorArg(arg));
    case 'display-menu':
      return session?.displayMenu(anchorArg(arg));
    case 'show-notices':
      return session?.showNotices();
    case 'end-show':
      return session?.endShow();
    case 'copy-log':
      return session?.copyLog();
    case 'retry':
      return session?.retry();
    case 'dismiss-notices':
      return session?.dismissNotices();
    case 'update-from-source':
      return session?.updateFromSource();
    case 'dismiss-source-changed':
      return session?.dismissSourceChanged();
    case 'open-dialog':
      return showOpenDialog(BrowserWindow.fromWebContents(e.sender) ?? undefined);
    case 'open-path':
      if (typeof arg === 'string' && existsSync(arg)) openPath(arg);
      return;
    case 'open-recent':
      if (typeof arg === 'string') openCached(arg);
      return;
    case 'forget-recent':
      if (typeof arg === 'string' && !owners.has(arg)) await forgetDeck(arg);
      return recentDecks();
    case 'recent':
      return recentDecks();
    case 'update':
      return { state: updateState(), version: app.getVersion(), showRunning: activeShow !== null };
    case 'download-update':
      return downloadUpdate();
    case 'postpone-update':
      return postponeUpdate();
    case 'retry-update':
      return retryUpdate();
    case 'check-updates':
      return checkNow();
    case 'open-release-page':
      return openReleasePage();
    case 'restart-to-update':
      return restartToUpdate();
    case 'reveal-source':
      if (typeof arg === 'string' && existsSync(arg)) shell.showItemInFolder(arg);
      return;
    default:
      return;
  }
});

// Files dropped on a deck page (see bridge.ts). Only deck windows may send this.
ipcMain.on('osp:drop', (e, paths: unknown) => {
  if (![...sessions].some((s) => s.ownsDeckPage(e.sender.id))) return;
  if (!Array.isArray(paths)) return;
  for (const p of paths) if (typeof p === 'string' && path.isAbsolute(p) && existsSync(p)) openPath(p);
});

// Decks being deleted: opening one from the recent list waits until it is gone.
const forgetting = new Set<string>();

async function forgetDeck(id: string) {
  if (owners.has(id) || forgetting.has(id)) return;
  forgetting.add(id);
  try {
    await clearDeckSession(id);
    await cache.remove(id);
  } finally {
    forgetting.delete(id);
  }
}

async function clearCache() {
  const { response } = await dialog.showMessageBox({
    type: 'warning',
    message: 'Delete all prepared decks?',
    detail: 'Decks that are open stay. Other decks are prepared again the next time you open them, which can need the internet.',
    buttons: ['Delete', 'Cancel'],
    defaultId: 1,
    cancelId: 1,
  });
  if (response !== 0) return;
  for (const meta of await cache.list()) if (!owners.has(meta.id)) await forgetDeck(meta.id);
  await cache.clearStaging();
  welcome?.webContents.send('osp:recent-changed');
}

// In the app: Contents/Resources. In development: dist/ (or relative to it).
function licensesPath(file: string, devFile = file) {
  return app.isPackaged ? path.join(process.resourcesPath, file) : assetPath(devFile);
}

// One item that follows the update state; the details show in the welcome window.
function updateMenu(showRunning: boolean): MenuItemConstructorOptions[] {
  if (!updatesEnabled()) return [];
  const state = updateMenuState();
  const toWelcome = () => {
    checkNow();
    showWelcome();
  };
  switch (state.kind) {
    case 'available':
      return [{ label: `Update to ${state.version}…`, enabled: !showRunning, click: toWelcome }];
    case 'downloading':
      return [{ label: `Downloading Update… ${state.percent} %`, enabled: false }];
    case 'verifying':
      return [{ label: 'Checking the Update…', enabled: false }];
    case 'ready':
      return [{ label: `Restart to Update to ${state.version}`, enabled: !showRunning, click: () => void restartToUpdate() }];
    case 'checking':
      return [{ label: 'Check for Updates…', enabled: false }];
    case 'failed':
      if (state.version) return [{ label: `Update to ${state.version}…`, enabled: !showRunning, click: toWelcome }];
      return [{ label: 'Check for Updates…', enabled: !showRunning, click: toWelcome }];
    default:
      return [{ label: 'Check for Updates…', enabled: !showRunning, click: toWelcome }];
  }
}

function refreshMenu() {
  const showRunning = activeShow !== null;
  const template: MenuItemConstructorOptions[] = [
    {
      role: 'appMenu',
      submenu: [
        { role: 'about' },
        ...updateMenu(showRunning),
        { type: 'separator' },
        { role: 'services' },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit' },
      ],
    },
    {
      label: 'File',
      submenu: [
        { label: 'Open…', accelerator: 'CmdOrCtrl+O', click: () => void showOpenDialog() },
        { label: 'Show Welcome Window', accelerator: 'Shift+CmdOrCtrl+1', click: () => showWelcome() },
        { type: 'separator' },
        // During a show ⌘W ends it, whichever window is in front (the
        // presenter cannot see which one has focus).
        showRunning
          ? { label: 'End Show', accelerator: 'CmdOrCtrl+W', click: () => activeShow?.end() }
          : { role: 'close' },
        { type: 'separator' },
        { label: 'Show Prepared Decks in Finder', click: () => void shell.openPath(cache.decksDir) },
        { label: 'Delete Prepared Decks…', click: () => void clearCache() },
      ],
    },
    { role: 'editMenu' },
    {
      label: 'View',
      submenu: [
        { label: 'Reload Deck', accelerator: 'CmdOrCtrl+R', click: () => focusedSession()?.reloadDeck() },
        ...(app.isPackaged ? [] : [{ role: 'toggleDevTools' } as MenuItemConstructorOptions]),
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
    {
      label: 'Play',
      submenu: [
        {
          label: 'Play Slideshow',
          accelerator: 'Alt+CmdOrCtrl+P',
          enabled: !showRunning,
          click: () => void focusedSession()?.play(),
        },
        {
          label: 'Play in Window',
          enabled: !showRunning,
          click: () => void focusedSession()?.play(undefined, undefined, undefined, false, true),
        },
        { label: 'End Show', enabled: showRunning, click: () => activeShow?.end() },
        { type: 'separator' },
        { label: 'Swap Displays (X)', enabled: showRunning, click: () => activeShow?.swap() },
        { label: 'Show or Hide Presenter View (P)', enabled: showRunning, click: () => activeShow?.togglePresenter() },
        { type: 'separator' },
        // Also reachable when the slides cover the deck window's toolbar.
        { label: 'Choose Displays…', click: () => (showSession() ?? focusedSession())?.displayMenu() },
      ],
    },
    { role: 'windowMenu' },
    {
      role: 'help',
      submenu: [
        { label: 'open-slide Documentation', click: () => void shell.openExternal('https://open-slide.dev/docs') },
        { type: 'separator' },
        { label: 'License (GNU AGPL 3.0)', click: () => void shell.openPath(licensesPath('LICENSE.txt', '../LICENSE')) },
        { label: 'Third-Party Licenses', click: () => void shell.openPath(licensesPath('THIRD-PARTY-NOTICES.txt')) },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// Read by the end-to-end tests through Playwright's main-process evaluate.
if (TEST) {
  (globalThis as Record<string, unknown>).__osp = {
    sessions: () => [...sessions],
    activeShow: () => activeShow,
    welcome: () => welcome,
    cache,
    open: (p: string) => openPath(p),
    openCached: (id: string) => openCached(id),
    setUpdateState: setUpdateStateForTest,
  };
}

// Paths from `open -a`, Finder "Open With" and the Dock arrive here, also before ready.
app.on('open-file', (e, p) => {
  e.preventDefault();
  openPath(p);
});

function argvPaths(argv: string[]): string[] {
  // Skip the executable (and the app path in development).
  return argv.slice(app.isPackaged ? 1 : 2).filter((a) => !a.startsWith('-') && path.isAbsolute(a) && existsSync(a));
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', (_e, argv) => {
    const paths = argvPaths(argv);
    for (const p of paths) openPath(p);
    if (paths.length === 0 && sessions.size === 0) showWelcome();
  });

  app.whenReady().then(async () => {
    await cache.clearStaging();
    await cache.removeOrphanPartitions();
    await cache.migrateTrust();
    await cache.resetViteCaches(`${app.getVersion()} open-slide ${getRuntime().coreVersion}`);
    refreshMenu();
    startUpdater({
      changed: () => {
        refreshMenu();
        welcome?.webContents.send('osp:update-changed');
      },
      showRunning: () => activeShow !== null,
      quitting: () => quitting,
    });
    readyToOpen = true;
    for (const p of [...pending.splice(0), ...argvPaths(process.argv)]) openPath(p);
    if (sessions.size === 0) showWelcome();
    const onDisplays = () => {
      for (const s of sessions) s.updateDisplays();
    };
    screen.on('display-added', onDisplays);
    screen.on('display-removed', onDisplays);
  });
}

app.on('activate', () => {
  if (sessions.size === 0 && BrowserWindow.getAllWindows().length === 0) showWelcome();
});

app.on('window-all-closed', () => {
  // A Mac app stays open without windows; the Dock icon brings the welcome window back.
});

// Stops every deck and its processes before anything quits. Every caller
// (quit, a second quit, Restart to Update) waits for the same run.
let shutdown: Promise<void> | null = null;
let stopped = false;
function shutDown(): Promise<void> {
  quitting = true;
  shutdown ??= (async () => {
    activeShow?.end();
    await Promise.allSettled([...[...sessions].map((s) => s.dispose()), killAllRuns()]);
    stopped = true;
  })();
  return shutdown;
}

// Electron's quitAndInstall closes the windows before before-quit, so the
// decks are stopped here first. Never during a show.
async function restartToUpdate() {
  if (!updateReady() || activeShow !== null || quitting) return;
  await shutDown();
  installAndRestart();
}

// Electron does not wait for async before-quit work, so quitting is held
// until every owned process is gone, then started again.
app.on('before-quit', (e) => {
  if (stopped) return;
  e.preventDefault();
  void shutDown().then(() => app.quit());
});
