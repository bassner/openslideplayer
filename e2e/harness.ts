import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron, type ElectronApplication } from '@playwright/test';

export const APP =
  process.env.OSP_APP ??
  path.resolve('release/mac-arm64/OpenSlidePlayer.app/Contents/MacOS/OpenSlidePlayer');
// Set by setup.ts (generated test decks in a temp folder) or by the caller.
export const fixtures = () => process.env.OSP_FIXTURES ?? path.resolve('e2e-fixtures');
export const EVIDENCE = process.env.OSP_EVIDENCE ?? path.resolve('test-results/evidence');
// Display names (Electron `display.label`) the tests use as laptop and projector.
// Defaults are BetterDisplay virtual screens; real displays work too.
export const PRESENTER_DISPLAY = process.env.OSP_E2E_PRESENTER ?? 'OSP-Test-Laptop';
export const AUDIENCE_DISPLAY = process.env.OSP_E2E_AUDIENCE ?? 'OSP-Test-Projector';
// The unplug test disconnects the projector through BetterDisplay; only for virtual screens.
export const CAN_UNPLUG = process.env.OSP_E2E_UNPLUG === '1';

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function newUserData(): string {
  return mkdtempSync(path.join(tmpdir(), 'osp-e2e-'));
}

export type Osp = {
  app: ElectronApplication;
  ev: <T, A = unknown>(fn: (electron: typeof import('electron'), arg: A) => T | Promise<T>, arg?: A) => Promise<T>;
  close: () => Promise<void>;
};

export async function launch(userData: string, env: Record<string, string> = {}): Promise<Osp> {
  const app = await _electron.launch({
    executablePath: APP,
    args: [],
    env: {
      ...(process.env as Record<string, string>),
      OSP_TEST: '1',
      OSP_USER_DATA: userData,
      OSP_TEST_PRESENTER_DISPLAY: PRESENTER_DISPLAY,
      OSP_TEST_AUDIENCE_DISPLAY: AUDIENCE_DISPLAY,
      ...env,
    },
    timeout: 60_000,
  });
  const ev = ((fn: never, arg: never) => app.evaluate(fn, arg)) as Osp['ev'];
  // Native dialogs would block the run: answer them with the first button and record them.
  await ev(({ app: electronApp, dialog, Menu }) => {
    const g = globalThis as Record<string, unknown>;
    // Console errors from every page (deck view, audience, presenter).
    g.__consoleErrors = [];
    electronApp.on('web-contents-created', (_e, wc) => {
      wc.on('console-message', (event) => {
        if (event.level !== 'error') return;
        // Embedded third-party pages (a YouTube player) log their own warnings; only the deck's own frames count.
        let frameUrl = '';
        try {
          frameUrl = event.frame?.url ?? '';
        } catch {
          // frame already gone
        }
        (g.__consoleErrors as { url: string; frame: string; message: string }[]).push({ url: wc.getURL(), frame: frameUrl, message: event.message });
      });
    });
    g.__dialogs = [];
    g.__menus = [];
    g.__pick = null;
    const record = async (...args: unknown[]) => {
      const opts = (args.find((a) => a && typeof a === 'object' && 'message' in (a as object)) ?? {}) as {
        message?: string;
      };
      (g.__dialogs as string[]).push(opts.message ?? '');
      return { response: 0, checkboxChecked: false };
    };
    dialog.showMessageBox = record as never;
    Menu.prototype.popup = function (this: Electron.Menu) {
      const labels = this.items.map((i) => i.label);
      (g.__menus as string[][]).push(labels);
      // A label, or { label, nth } when the label appears more than once (display menu).
      const pick = g.__pick as string | { label: string; nth: number } | null;
      const wanted = typeof pick === 'string' ? { label: pick, nth: 0 } : pick;
      const item =
        this.items.filter((i) => i.label === wanted?.label)[wanted?.nth ?? 0] ??
        this.items.find((i) => i.enabled && i.click && i.type !== 'separator' && i.label);
      item?.click(undefined as never, undefined as never, undefined as never);
    };
  });
  return {
    app,
    ev,
    close: async () => {
      await app.close().catch(() => {});
    },
  };
}

export type ShellState = {
  mode: 'preparing' | 'error' | 'ready';
  title: string;
  error: string | null;
  notices: string[];
  presentations: { id: string; title: string }[];
  currentSlideId: string | null;
  show: string;
  showError: string | null;
  displays: number;
};

export async function openDeck(osp: Osp, input: string, timeoutMs = 180_000) {
  const before = await osp.ev(() => ((globalThis as any).__osp.sessions() as unknown[]).length);
  const t0 = Date.now();
  await osp.ev((_e, p: string) => (globalThis as any).__osp.open(p), input);
  let state: ShellState | null = null;
  while (Date.now() - t0 < timeoutMs) {
    state = await osp.ev((_e, i: number) => {
      const all = (globalThis as any).__osp.sessions();
      const s = all[all.length - 1];
      return all.length > i - 0 && s ? ({ ...s.state } as ShellState) : null;
    }, before);
    if (state && (state.mode === 'ready' || state.mode === 'error')) break;
    await sleep(250);
  }
  return { state: state as ShellState, ms: Date.now() - t0 };
}

export const session = (i = -1) =>
  `(() => { const all = globalThis.__osp.sessions(); return all[${i} < 0 ? all.length + ${i} : ${i}]; })()`;

export async function sessionLog(osp: Osp): Promise<string> {
  return osp.ev(() => {
    const all = (globalThis as any).__osp.sessions();
    return all[all.length - 1].logText as string;
  });
}

export async function play(osp: Osp, slideId?: string) {
  await osp.ev((_e, id?: string) => {
    const all = (globalThis as any).__osp.sessions();
    void all[all.length - 1].play(id);
  }, slideId);
  for (let i = 0; i < 160; i++) {
    const phase = await osp.ev(() => (globalThis as any).__osp.activeShow()?.phase ?? null);
    if (phase === 'running') return true;
    await sleep(250);
  }
  return false;
}

export type ShowInfo = {
  running: boolean;
  index: number | null;
  pageCount: number | null;
  blackout: string | null;
  stepIndex: number | null;
  audience: { display: string; visible: boolean; bounds: Electron.Rectangle } | null;
  presenter: { display: string; visible: boolean; bounds: Electron.Rectangle } | null;
};

export async function showInfo(osp: Osp): Promise<ShowInfo> {
  return osp.ev(({ screen }) => {
    const s = (globalThis as any).__osp.activeShow();
    const win = (w: Electron.BrowserWindow) =>
      w && !w.isDestroyed()
        ? { display: screen.getDisplayMatching(w.getBounds()).label, visible: w.isVisible(), bounds: w.getBounds() }
        : null;
    return {
      running: !!s && s.phase === 'running',
      index: s?.state?.index ?? null,
      pageCount: s?.state?.pageCount ?? null,
      blackout: s?.state?.blackout ?? null,
      stepIndex: s?.state?.stepIndex ?? null,
      audience: s ? win(s.audience) : null,
      presenter: s ? win(s.presenter) : null,
    };
  });
}

export async function key(osp: Osp, role: 'audience' | 'presenter' | 'deck', keyCode: string, modifiers: string[] = []) {
  await osp.ev(
    (_e, [r, k, m]: [string, string, string[]]) => {
      const g = (globalThis as any).__osp;
      const all = g.sessions();
      const s = g.activeShow();
      const wc = r === 'deck' ? all[all.length - 1].content.webContents : s[r].webContents;
      wc.sendInputEvent({ type: 'keyDown', keyCode: k, modifiers: m });
      wc.sendInputEvent({ type: 'keyUp', keyCode: k, modifiers: m });
    },
    [role, keyCode, modifiers] as [string, string, string[]],
  );
}

export async function pageText(osp: Osp, target: string): Promise<string> {
  return osp.ev(
    (_e, t: string) =>
      // biome-ignore lint: test-only eval of a known expression
      (eval(t) as Electron.WebContents).executeJavaScript('document.body.innerText'),
    target,
  );
}

export async function evalIn<T>(osp: Osp, target: string, js: string): Promise<T> {
  return osp.ev(
    (_e, [t, code]: [string, string]) => (eval(t) as Electron.WebContents).executeJavaScript(code),
    [target, js] as [string, string],
  );
}

export async function shot(osp: Osp, target: string, name: string) {
  mkdirSync(EVIDENCE, { recursive: true });
  const b64 = await osp.ev(async (_e, t: string) => {
    const wc = eval(t) as Electron.WebContents;
    const img = await wc.capturePage();
    return img.toPNG().toString('base64');
  }, target);
  writeFileSync(path.join(EVIDENCE, `${name}.png`), Buffer.from(b64, 'base64'));
}

export const AUD = 'globalThis.__osp.activeShow().audience.webContents';
export const PRES = 'globalThis.__osp.activeShow().presenter.webContents';
export const CONTENT = `${session()}.content.webContents`;
export const SHELL = `${session()}.shell.webContents`;

/** Polls until `ok` holds; throws with the last value when it never does. */
export async function waitFor<T>(fn: () => Promise<T>, ok: (v: T) => boolean, timeoutMs = 10_000, every = 200): Promise<T> {
  const t0 = Date.now();
  let v = await fn();
  while (!ok(v)) {
    if (Date.now() - t0 >= timeoutMs) throw new Error(`waitFor timed out after ${timeoutMs} ms; last value: ${JSON.stringify(v)?.slice(0, 500)}`);
    await sleep(every);
    v = await fn();
  }
  return v;
}

// All processes below `pid` (children, grandchildren, ...).
export function descendants(pid: number): { pid: number; command: string }[] {
  const out = execFileSync('ps', ['-A', '-o', 'pid=,ppid=,command='], { encoding: 'utf8' });
  const rows = out
    .split('\n')
    .map((l) => /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(l))
    .filter((m): m is RegExpExecArray => m !== null)
    .map((m) => ({ pid: Number(m[1]), ppid: Number(m[2]), command: m[3] as string }));
  const result: { pid: number; command: string }[] = [];
  const queue = [pid];
  while (queue.length) {
    const p = queue.shift() as number;
    for (const r of rows) {
      if (r.ppid === p) {
        result.push({ pid: r.pid, command: r.command });
        queue.push(r.pid);
      }
    }
  }
  return result;
}

export function alive(pids: number[]): number[] {
  return pids.filter((p) => {
    try {
      process.kill(p, 0);
      return true;
    } catch {
      return false;
    }
  });
}

// BetterDisplay answers "Failed." when the screen is already in the wanted state.
export function betterDisplay(name: string, connected: boolean) {
  const want = connected ? 'on' : 'off';
  const now = execFileSync('betterdisplaycli', ['get', `-name=${name}`, '-connected'], { encoding: 'utf8' }).trim();
  if (now !== want) execFileSync('betterdisplaycli', ['set', `-name=${name}`, `-connected=${want}`]);
}

/** Console errors that pages logged since launch, minus open-slide's own known one. */
export async function consoleErrors(osp: Osp): Promise<{ url: string; message: string }[]> {
  const all = await osp.ev(() => (globalThis as Record<string, unknown>).__consoleErrors as { url: string; frame: string; message: string }[]);
  // open-slide 2.6.0 itself logs this for every deck (checked with a fresh `open-slide init` deck).
  const origin = (u: string) => {
    try {
      return new URL(u).origin;
    } catch {
      return '';
    }
  };
  return all
    .filter((e) => !e.frame || origin(e.frame) === origin(e.url))
    .filter((e) => !e.message.startsWith('Encountered a script tag while rendering React component'))
    // Logged when an embedded page (YouTube) calls an API its <iframe> does not allow; Chrome shows the same.
    .filter((e) => !e.message.startsWith('Permissions policy violation:'))
    .map(({ url, message }) => ({ url, message }));
}

export async function muted(osp: Osp, target: string): Promise<boolean> {
  return osp.ev((_e, t: string) => (eval(t) as Electron.WebContents).isAudioMuted(), target);
}
