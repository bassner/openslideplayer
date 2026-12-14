// Runs in every window that shows the deck's own pages (deck view, audience,
// presenter). It joins open-slide's presenter channel for the talk in the URL
// and relays between that channel and OSP's main process. It also reports
// whether open-slide's Player (present mode) is on screen.
import { ipcRenderer, webUtils } from 'electron';

type Report =
  | { kind: 'route'; slideId: string | null; path: string }
  | { kind: 'present'; active: boolean; warming: boolean }
  | { kind: 'state'; slideId: string; state: unknown }
  | { kind: 'typing'; active: boolean }
  | { kind: 'presenter-mounted' };

const report = (msg: Report) => ipcRenderer.send('osp:bridge', msg);

let slideId: string | null = null;
let channel: BroadcastChannel | null = null;
let lastPath = '';
let lastPresent = '';
// null: not reported yet in this document, so a reload always reports it.
let lastTyping: boolean | null = null;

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
    // open-slide's presenter page asks for the state once it has mounted
    // (routes/presenter.tsx), so this shows the presenter view really runs.
    else if (data?.type === 'request-state') report({ kind: 'presenter-mounted' });
  };
}
// Join the channel before the page's own scripts run, so no early message is missed.
bind();

// A text field has focus, or a menu/dialog is open (presenter page jump,
// deck search): then keys belong to the page, not to the slideshow.
function reportTyping() {
  const el = document.activeElement;
  const typing =
    (el instanceof HTMLElement && (el.isContentEditable || el.matches('input, textarea, select'))) ||
    document.querySelector('[role="menu"], [role="listbox"], [role="dialog"]') !== null;
  if (typing !== lastTyping) {
    lastTyping = typing;
    report({ kind: 'typing', active: typing });
  }
}

document.addEventListener('focusin', () => setTimeout(reportTyping, 0), true);
document.addEventListener('focusout', () => setTimeout(reportTyping, 0), true);

function poll() {
  bind();
  reportTyping();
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

// Audience window only: no button may keep keyboard focus. Otherwise Space or
// Return from a clicker both "click" the focused button and trigger the
// Player's shortcut (two pages), and the button's tooltip shows on the
// projector. Text fields in interactive slides keep their focus.
function isTypingTarget(el: Element | null): boolean {
  return el instanceof HTMLElement && (el.isContentEditable || el.matches('input, textarea, select'));
}

function releaseFocus() {
  const el = document.activeElement;
  if (el instanceof HTMLElement && el !== document.body && !isTypingTarget(el)) el.blur();
  // An embedded page (a live demo, a video player) can take the focus too.
  // Then every key, also the clicker's, goes into that page and the slides
  // stop moving. No focusin fires for that, only the window's blur.
  if (el instanceof HTMLIFrameElement && document.hasFocus()) {
    el.blur();
    window.focus();
  }
}

ipcRenderer.on('osp:audience', () => {
  releaseFocus();
  document.addEventListener('focusin', () => setTimeout(releaseFocus, 0), true);
  document.addEventListener('pointerup', () => setTimeout(releaseFocus, 0), true);
  window.addEventListener('blur', () => setTimeout(releaseFocus, 0));
  setInterval(releaseFocus, 250);
});

ipcRenderer.on('osp:command', (_e, cmd: unknown) => {
  bind();
  channel?.postMessage(cmd);
});

// A .zip, folder or exported .html dropped on the deck page opens as a deck in OSP. Other
// drops (images for open-slide's asset manager) stay with the page.
// The page only gets a drop event where dragover was cancelled, so file drags
// are accepted everywhere; the drop handler below still filters.
document.addEventListener(
  'dragover',
  (e: DragEvent) => {
    if (!e.dataTransfer?.types.includes('Files')) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  },
  true,
);
document.addEventListener(
  'drop',
  (e: DragEvent) => {
    const items = Array.from(e.dataTransfer?.items ?? []);
    const paths: string[] = [];
    for (const item of items) {
      if (item.kind !== 'file') continue;
      const file = item.getAsFile();
      const isDir = item.webkitGetAsEntry()?.isDirectory === true;
      if (!file || !(isDir || /\.(zip|html?)$/i.test(file.name))) continue;
      const p = webUtils.getPathForFile(file);
      if (p) paths.push(p);
    }
    if (paths.length === 0) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    ipcRenderer.send('osp:drop', paths);
  },
  true,
);
