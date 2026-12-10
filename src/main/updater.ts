import { accessSync, constants, existsSync } from 'node:fs';
import path from 'node:path';
import { app, dialog, autoUpdater as squirrel, shell } from 'electron';
import { autoUpdater } from 'electron-updater';
import { TEST } from './test-env';

// Updates come from the GitHub releases named in app-update.yml (written by
// electron-builder into release builds). electron-updater downloads the zip
// and checks its SHA-512 against latest-mac.yml, then hands it to
// Squirrel.Mac, which checks that the new app is signed by the same developer
// as this one and stages it. Only then does Electron's own autoUpdater emit
// "update-downloaded", so "ready" here means downloaded and checked.
// A staged update installs on the next quit, or at once with Restart to Update.

const RELEASES_PAGE = 'https://github.com/bassner/openslideplayer/releases/latest';
const FIRST_CHECK_MS = 2 * 60_000;
const CHECK_EVERY_MS = 6 * 60 * 60_000;

type Hooks = { changed: () => void; showRunning: () => boolean; quitting: () => boolean };

let hooks: Hooks | null = null;
let ready: string | null = null;
let candidate: string | null = null;
// One update at a time: from the check until Squirrel has staged it or failed.
let busy = false;
let manual = false;

const feedConfig = () => path.join(process.resourcesPath, 'app-update.yml');
// OSP_TEST_UPDATES lets the end-to-end update test run a test build hidden.
export const updatesEnabled = () =>
  app.isPackaged && (!TEST || process.env.OSP_TEST_UPDATES === '1') && existsSync(feedConfig());
export const updateReady = () => ready;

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

// Answers a "Check for Updates…" (only then a dialog). `more` keeps the
// request open, so a later download or signature failure is shown too.
// An alert during a show would take the keys from the slides: it waits for
// the end of the show (the newest one only).
function tell(message: string, detail: string, withReleasePage = false, more = false) {
  if (!manual) return;
  manual = more;
  // An alert would hold up quitting until someone answers it.
  if (hooks?.quitting()) return;
  const buttons = withReleasePage ? ['Open Release Page', 'OK'] : ['OK'];
  const show = () =>
    void dialog
      .showMessageBox({ type: withReleasePage ? 'warning' : 'info', message, detail, buttons, defaultId: buttons.length - 1 })
      .then(({ response }) => withReleasePage && response === 0 && void shell.openExternal(RELEASES_PAGE));
  if (hooks?.showRunning()) waiting = show;
  else show();
}

let waiting: (() => void) | null = null;
export function showEnded() {
  const show = waiting;
  waiting = null;
  if (!hooks?.quitting()) show?.();
}

function failed(err: unknown) {
  busy = false;
  console.warn('update failed:', err);
  const reason = err instanceof Error ? err.message.split('\n')[0] : String(err);
  tell('Could not update OpenSlidePlayer', `${reason}\n\nYou can download the newest version from the release page.`, true);
}

async function check() {
  if (busy || ready) return;
  busy = true;
  try {
    const result = await autoUpdater.checkForUpdates();
    const version = result?.isUpdateAvailable ? result.updateInfo.version : null;
    if (!version) {
      busy = false;
      tell('OpenSlidePlayer is up to date', `You have version ${app.getVersion()}.`);
      return;
    }
    if (!canReplaceApp()) {
      busy = false;
      tell(
        `OpenSlidePlayer ${version} is available`,
        'OpenSlidePlayer cannot replace itself here (no write access to the app). Download it from the release page.',
        true,
      );
      return;
    }
    tell(
      `OpenSlidePlayer ${version} is available`,
      'It downloads in the background. When it is ready, choose Restart to Update in the OpenSlidePlayer menu.',
      false,
      true,
    );
    candidate = version;
    // Resolves when Squirrel has fetched the zip; staging ends with a native event.
    await autoUpdater.downloadUpdate();
  } catch (err) {
    failed(err);
  }
}

export function startUpdater(h: Hooks) {
  if (!updatesEnabled()) return;
  hooks = h;
  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.allowPrerelease = false;
  // Also Squirrel's own errors (a signature that does not match, a failed
  // install on restart) arrive here.
  autoUpdater.on('error', (err) => {
    if (restarting) restartFailed(err);
    else if (busy) failed(err);
  });
  squirrel.on('update-downloaded', () => {
    busy = false;
    manual = false;
    waiting = null; // "is being downloaded" is no longer true
    ready = candidate ?? 'A new version';
    hooks?.changed();
  });
  setTimeout(() => void check(), FIRST_CHECK_MS);
  setInterval(() => void check(), CHECK_EVERY_MS);
}

export function checkNow() {
  if (!updatesEnabled()) return;
  manual = true;
  if (ready) {
    tell(`OpenSlidePlayer ${ready} is ready`, 'Choose Restart to Update in the OpenSlidePlayer menu, or quit OpenSlidePlayer: it updates then.');
  } else if (busy) {
    tell('An update is being downloaded', 'When it is ready, choose Restart to Update in the OpenSlidePlayer menu.', false, true);
  } else {
    void check();
  }
}

let restarting = false;

// The decks are already stopped, so OSP quits; the staged update installs then
// if it can, and the next start offers it again if not.
function restartFailed(err: unknown) {
  restarting = false;
  console.warn('restart to update failed:', err);
  const reason = err instanceof Error ? err.message.split('\n')[0] : String(err);
  void dialog
    .showMessageBox({ type: 'warning', message: 'Could not restart to update', detail: `${reason}\n\nOpenSlidePlayer quits now. Open it again.` })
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
