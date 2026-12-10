// Runs in every window that shows the deck's own pages (deck view, audience,
// presenter). It joins open-slide's presenter channel for the talk in the URL
// and relays between that channel and OSP's main process. It also reports
// whether open-slide's Player (present mode) is on screen.
import { ipcRenderer } from 'electron';

type Report =
  | { kind: 'route'; slideId: string | null; path: string }
  | { kind: 'present'; active: boolean; warming: boolean }
  | { kind: 'state'; slideId: string; state: unknown };

const report = (msg: Report) => ipcRenderer.send('osp:bridge', msg);

let slideId: string | null = null;
let channel: BroadcastChannel | null = null;
let lastPath = '';
let lastPresent = '';

function talkFromPath(pathname: string): string | null {
  const m = /^\/s\/([^/]+)/.exec(pathname);
  if (!m?.[1]) return null;
  try {
    return decodeURIComponent(m[1]);
  } catch {
    return null;
  }
}

function bind() {
  const next = talkFromPath(location.pathname);
  if (next === slideId) return;
  channel?.close();
  channel = null;
  slideId = next;
  if (!slideId) return;
  const id = slideId;
  channel = new BroadcastChannel(`open-slide:presenter:${id}`);
  channel.onmessage = (e: MessageEvent) => {
    const data = e.data as { type?: unknown; state?: unknown } | null;
    if (data?.type === 'state') report({ kind: 'state', slideId: id, state: data.state });
  };
}

function poll() {
  bind();
  const path = location.pathname + location.search;
  if (path !== lastPath) {
    lastPath = path;
    report({ kind: 'route', slideId, path });
  }
  const active = document.querySelector('[data-osd-chrome]') !== null;
  // open-slide renders this hidden layer while it preloads a deck's assets;
  // until it is gone the Player ignores page changes.
  const warming = document.querySelector('[data-osd-freeze-motion][aria-hidden]') !== null;
  const key = `${active}:${warming}`;
  if (key !== lastPresent) {
    lastPresent = key;
    report({ kind: 'present', active, warming });
  }
}

setInterval(poll, 250);
window.addEventListener('DOMContentLoaded', poll);

ipcRenderer.on('osp:command', (_e, cmd: unknown) => {
  bind();
  channel?.postMessage(cmd);
});
