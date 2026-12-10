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
  | { kind: 'typing'; active: boolean };

type Listener = (msg: BridgeMsg) => void;

const listeners = new Map<number, Set<Listener>>();
let installed = false;

function isBridgeMsg(msg: unknown): msg is BridgeMsg {
  const kind = (msg as { kind?: unknown } | null)?.kind;
  return kind === 'route' || kind === 'present' || kind === 'state' || kind === 'typing';
}

export function onBridge(contents: WebContents, listener: Listener): () => void {
  if (!installed) {
    installed = true;
    ipcMain.on('osp:bridge', (e, msg: unknown) => {
      if (!isBridgeMsg(msg)) return;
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
