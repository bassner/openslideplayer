import { accessSync, constants, existsSync } from 'node:fs';
import path from 'node:path';
import { app, dialog, autoUpdater as squirrel, shell } from 'electron';
import { autoUpdater } from 'electron-updater';
import { TEST } from './test-env';

// Updates come from the GitHub releases named in app-update.yml (written by
// electron-builder into release builds). OSP only looks for a new version on
// its own; it downloads one only after the person chooses Download and
// Install. electron-updater then downloads the zip and checks its SHA-512
// against latest-mac.yml, and hands it to Squirrel.Mac, which checks that the
// new app is signed by the same developer as this one and stages it. Only
// then does Electron's own autoUpdater emit "update-downloaded", so "ready"
// here means downloaded and checked. A staged update installs on the next
// quit, or at once with Restart to Update.

export const RELEASES_PAGE = 'https://github.com/bassner/openslideplayer/releases/latest';
const FIRST_CHECK_MS = 2 * 60_000;
const CHECK_EVERY_MS = 6 * 60 * 60_000;

export type UpdateState =
  | { kind: 'none' }
  | { kind: 'checking' }
  // After Check for Updates… found nothing.
  | { kind: 'upToDate' }
  // `size`: bytes of the full download (a smaller part may be enough).
  | { kind: 'available'; version: string; size: number | null; canInstall: boolean }
  | { kind: 'downloading'; version: string; percent: number; transferred: number; total: number }
  // Downloaded; Squirrel checks the signature and stages it.
  | { kind: 'verifying'; version: string }
  | { kind: 'ready'; version: string }
  | { kind: 'failed'; version: string | null; reason: string };

type Hooks = { changed: () => void; showRunning: () => boolean; quitting: () => boolean };

let hooks: Hooks | null = null;
let state: UpdateState = { kind: 'none' };
// A version the person put off with Later: not shown again until they check by hand.
let later: string | null = null;
// Set by Check for Updates…: its answer shows in the welcome window, also "up to date" and errors.
let manual = false;

const feedConfig = () => path.join(process.resourcesPath, 'app-update.yml');
// OSP_TEST_UPDATES lets the end-to-end update test run a test build hidden.
export const updatesEnabled = () =>
  app.isPackaged && (!TEST || process.env.OSP_TEST_UPDATES === '1') && existsSync(feedConfig());
// What the welcome window shows: a version put off with Later stays out of it.
export const updateState = (): UpdateState => (state.kind === 'available' && state.version === later ? { kind: 'none' } : state);
// What the menu shows: everything.
export const updateMenuState = (): UpdateState => state;
export const updateReady = () => (state.kind === 'ready' ? state.version : null);

function set(next: UpdateState) {
  state = next;
  hooks?.changed();
}

// Squirrel replaces the app bundle in place. Without write access it would
// ask for an administrator password in the middle of a talk, so OSP does not
// try and points to the release page instead.
function canReplaceApp(): boolean {
  const bundle = path.resolve(process.execPath, '..', '..', '..');
  try {
    accessSync(bundle, constants.W_OK);
    accessSync(path.dirname(bundle), constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

const reasonOf = (err: unknown) => (err instanceof Error ? (err.message.split('\n')[0] ?? '') : String(err));

const busy = () => ['checking', 'downloading', 'verifying', 'ready'].includes(state.kind);

async function check(): Promise<boolean> {
  if (busy()) return false;
  const before = state;
  const asked = manual;
  manual = false;
  set({ kind: 'checking' });
  try {
    const result = await autoUpdater.checkForUpdates();
    const info = result?.isUpdateAvailable ? result.updateInfo : null;
    if (!info) {
      set({ kind: asked ? 'upToDate' : 'none' });
      return false;
    }
    set({ kind: 'available', version: info.version, size: info.files[0]?.size ?? null, canInstall: canReplaceApp() });
    return true;
  } catch (err) {
    console.warn('update check failed:', err);
    // A failed background check is not worth a message; one asked for is.
    if (asked) set({ kind: 'failed', version: null, reason: reasonOf(err) });
    else set(before.kind === 'upToDate' || before.kind === 'failed' ? { kind: 'none' } : before);
    return false;
  }
}

export function downloadUpdate() {
  if (state.kind !== 'available' || !state.canInstall) return;
  const { version } = state;
  set({ kind: 'downloading', version, percent: 0, transferred: 0, total: state.size ?? 0 });
  // Resolves when the zip is here; Squirrel's staging ends with "update-downloaded".
  autoUpdater.downloadUpdate().then(
    () => {
      if (state.kind === 'downloading') set({ kind: 'verifying', version });
    },
    (err) => {
      console.warn('update download failed:', err);
      if (state.kind === 'downloading') set({ kind: 'failed', version, reason: reasonOf(err) });
    },
  );
}

// Try Again after a failed download: the person already chose to install it.
export async function retryUpdate() {
  if (state.kind !== 'failed') return;
  const wanted = state.version;
  manual = true;
  // check() changed the state: read it again.
  if ((await check()) && wanted) downloadUpdate();
}

// Later: hide this version until the person checks by hand.
export function postponeUpdate() {
  if (state.kind === 'available') {
    later = state.version;
    hooks?.changed();
  } else if (state.kind === 'failed' || state.kind === 'upToDate') {
    set({ kind: 'none' });
  }
}

export function openReleasePage() {
  void shell.openExternal(RELEASES_PAGE);
}

export function startUpdater(h: Hooks) {
  hooks = h;
  if (!updatesEnabled()) return;
  autoUpdater.autoDownload = false;
  // Only after the person chose Download and Install: then a staged update
  // also installs when they quit.
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.allowPrerelease = false;
  autoUpdater.on('download-progress', (p) => {
    if (state.kind !== 'downloading') return;
    // Whole percents only: each change rebuilds the menu.
    const percent = Math.min(100, Math.floor(p.percent));
    if (percent !== state.percent) set({ ...state, percent, transferred: p.transferred, total: p.total });
  });
  // Also Squirrel's own errors (a signature that does not match, a failed
  // install on restart) arrive here.
  autoUpdater.on('error', (err) => {
    if (restarting) restartFailed(err);
    else if (state.kind === 'downloading' || state.kind === 'verifying')
      set({ kind: 'failed', version: state.version, reason: reasonOf(err) });
  });
  squirrel.on('update-downloaded', () => {
    if (state.kind === 'downloading' || state.kind === 'verifying') set({ kind: 'ready', version: state.version });
  });
  setTimeout(() => void check(), FIRST_CHECK_MS);
  setInterval(() => void check(), CHECK_EVERY_MS);
}

// Check for Updates…: also shows a version put off with Later again.
export function checkNow() {
  if (!updatesEnabled()) return;
  later = null;
  if (busy() || state.kind === 'available') hooks?.changed();
  else {
    manual = true;
    void check();
  }
}

let restarting = false;

// The decks are already stopped, so OSP quits; the staged update installs then
// if it can, and the next start offers it again if not.
function restartFailed(err: unknown) {
  restarting = false;
  console.warn('restart to update failed:', err);
  void dialog
    .showMessageBox({ type: 'warning', message: 'Could not restart to update', detail: `${reasonOf(err)}\n\nOpenSlidePlayer quits now. Open it again.` })
    .then(() => app.quit());
}

// The caller ends shows and stops every deck process first.
export function installAndRestart() {
  restarting = true;
  try {
    autoUpdater.quitAndInstall();
  } catch (err) {
    restartFailed(err);
  }
}

// Test hook: the welcome window's update states without a real release.
export function setUpdateStateForTest(next: UpdateState) {
  if (TEST) set(next);
}
