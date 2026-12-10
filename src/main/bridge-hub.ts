import { ipcMain, type WebContents } from 'electron';

export type PresenterState = {
  index: number;
  pageCount: number;
  blackout: 'black' | 'white' | null;
  startedAt: number;
  stepIndex: number;
  stepCount: number;
};

export type BridgeMsg =
  | { kind: 'route'; slideId: string | null; path: string }
  | { kind: 'present'; active: boolean; warming: boolean }
  | { kind: 'state'; slideId: string; state: PresenterState }
  | { kind: 'typing'; active: boolean }
  | { kind: 'presenter-mounted' };

type Listener = (msg: BridgeMsg) => void;

const listeners = new Map<number, Set<Listener>>();
let installed = false;

const isInt = (v: unknown, min: number): v is number => typeof v === 'number' && Number.isInteger(v) && v >= min && v < 1e6;

// The presenter state comes from deck code (open-slide's channel), so it is
// checked before the main process uses it.
export function parseState(raw: unknown): PresenterState | null {
  if (!raw || typeof raw !== 'object') return null;
  const s = raw as Record<string, unknown>;
  if (!isInt(s.pageCount, 1) || !isInt(s.index, 0) || s.index >= s.pageCount) return null;
  const blackout = s.blackout === 'black' || s.blackout === 'white' ? s.blackout : null;
  const stepCount = isInt(s.stepCount, 0) ? s.stepCount : 0;
  const stepIndex = isInt(s.stepIndex, 0) ? Math.min(s.stepIndex, stepCount) : 0;
  const startedAt = typeof s.startedAt === 'number' && Number.isFinite(s.startedAt) ? s.startedAt : 0;
  return { index: s.index, pageCount: s.pageCount, blackout, startedAt, stepIndex, stepCount };
}

function parseMsg(msg: unknown): BridgeMsg | null {
  if (!msg || typeof msg !== 'object') return null;
  const m = msg as Record<string, unknown>;
  switch (m.kind) {
    case 'route':
      return typeof m.path === 'string' && (m.slideId === null || typeof m.slideId === 'string')
        ? { kind: 'route', slideId: m.slideId as string | null, path: m.path }
        : null;
    case 'present':
      return { kind: 'present', active: m.active === true, warming: m.warming === true };
    case 'state': {
      const state = parseState(m.state);
      return state && typeof m.slideId === 'string' ? { kind: 'state', slideId: m.slideId, state } : null;
    }
    case 'typing':
      return { kind: 'typing', active: m.active === true };
    case 'presenter-mounted':
      return { kind: 'presenter-mounted' };
    default:
      return null;
  }
}

export function onBridge(contents: WebContents, listener: Listener): () => void {
  if (!installed) {
    installed = true;
    ipcMain.on('osp:bridge', (e, raw: unknown) => {
      // Only the page's main frame runs the preload; anything else is ignored.
      const frame = e.senderFrame;
      const main = e.sender.mainFrame;
      if (!frame || frame.processId !== main.processId || frame.routingId !== main.routingId) return;
      const msg = parseMsg(raw);
      if (!msg) return;
      for (const l of listeners.get(e.sender.id) ?? []) l(msg);
    });
  }
  const id = contents.id;
  let set = listeners.get(id);
  if (!set) {
    set = new Set();
    listeners.set(id, set);
    contents.once('destroyed', () => listeners.delete(id));
  }
  set.add(listener);
  return () => set?.delete(listener);
}

export function sendCommand(contents: WebContents, cmd: Record<string, unknown>): void {
  if (!contents.isDestroyed()) contents.send('osp:command', cmd);
}
