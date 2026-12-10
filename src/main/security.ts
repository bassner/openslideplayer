import { session, shell, type Session, type WebContents } from 'electron';

// No HTML fullscreen: OSP sizes its show windows itself, and a deck page that
// enters present mode on its own is handed over to the show controller.
const ALLOWED_PERMISSIONS = new Set(['clipboard-sanitized-write']);
const deckSessions = new Map<string, Session>();

// Requests that change the deck: open-slide's dev server takes edits, comments,
// uploads, agent sessions and its own update on /__ endpoints, all with a method
// other than GET. Blocked as a second guard next to the editor patch
// (core-patch.ts), also for a deck whose own open-slide could not be patched.
export function changesDeck(method: string, url: string): boolean {
  if (method === 'GET' || method === 'HEAD') return false;
  try {
    const u = new URL(url);
    return (u.hostname === '127.0.0.1' || u.hostname === 'localhost') && u.pathname.startsWith('/__');
  } catch {
    return false;
  }
}

export function isHttpUrl(url: string): boolean {
  return /^https?:\/\//i.test(url);
}

export function sameOrigin(url: string, origin: string): boolean {
  try {
    return new URL(url).origin === origin;
  } catch {
    return false;
  }
}

// One storage partition per deck, shared by its deck, audience and presenter
// views: open-slide's presenter sync needs one origin and one session, and
// unrelated decks must not share localStorage on a reused port.
export function deckSession(deckId: string): Session {
  const ses = session.fromPartition(`persist:osp-${deckId}`);
  if (!deckSessions.has(deckId)) {
    deckSessions.set(deckId, ses);
    ses.setPermissionRequestHandler((_wc, permission, callback, details) => {
      const allowed = ALLOWED_PERMISSIONS.has(permission);
      if (!allowed) console.log(`[osp] denied permission "${permission}" for ${details.requestingUrl}`);
      callback(allowed);
    });
    ses.setPermissionCheckHandler((_wc, permission) => ALLOWED_PERMISSIONS.has(permission));
    ses.webRequest.onBeforeRequest((details, callback) => {
      const cancel = changesDeck(details.method, details.url);
      if (cancel) console.log(`[osp] blocked ${details.method} ${details.url}`);
      callback({ cancel });
    });
  }
  return ses;
}

// Empties the partition of a deck this run has opened. Electron keeps the
// session alive, so deleting its folder alone would leave data in use.
export async function clearDeckSession(deckId: string): Promise<void> {
  await deckSessions.get(deckId)?.clearData();
}

export type ContentPolicy = {
  origin: () => string;
  // A same-origin window.open of the presenter route. Returns nothing: the
  // show controller decides what to open.
  onPresenterRequest?: (slideId: string) => void;
};

function presenterSlide(url: string): string | null {
  try {
    const m = /^\/s\/([^/]+)\/presenter\/?$/.exec(new URL(url).pathname);
    return m?.[1] ? decodeURIComponent(m[1]) : null;
  } catch {
    return null;
  }
}

// Deck content is untrusted code: it may only show pages from its own local
// server. Everything else opens in the default browser or is blocked.
export function applyContentPolicy(contents: WebContents, policy: ContentPolicy): void {
  const guard = (event: Electron.Event, url: string) => {
    if (sameOrigin(url, policy.origin())) return;
    event.preventDefault();
    if (isHttpUrl(url)) void shell.openExternal(url);
  };
  contents.on('will-navigate', (e) => guard(e, e.url));
  // Also fires for iframes: a deck may embed other sites (a video, a live demo)
  // and those may redirect. Only the deck page itself must stay local.
  contents.on('will-redirect', (e) => {
    if (e.isMainFrame) guard(e, e.url);
  });
  contents.on('will-attach-webview', (e) => e.preventDefault());
  contents.setWindowOpenHandler(({ url }) => {
    if (sameOrigin(url, policy.origin())) {
      const slide = presenterSlide(url);
      if (slide) policy.onPresenterRequest?.(slide);
    } else if (isHttpUrl(url)) {
      void shell.openExternal(url);
    }
    return { action: 'deny' };
  });
}

export const contentWebPreferences = (preload: string, ses: Session): Electron.WebPreferences => ({
  preload,
  session: ses,
  sandbox: true,
  contextIsolation: true,
  nodeIntegration: false,
  webviewTag: false,
  spellcheck: false,
  backgroundThrottling: false,
  // Video slides start with sound, like in Keynote.
  autoplayPolicy: 'no-user-gesture-required',
});
