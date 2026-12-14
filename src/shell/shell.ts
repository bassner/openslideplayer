// OSP's own UI: the welcome window, and the deck window's preparing/error
// screens and toolbar. Deck names come from untrusted package.json files, so
// all text goes in through textContent, never innerHTML.

type Presentation = { id: string; title: string };
type ShellState = {
  mode: 'preparing' | 'error' | 'ready';
  title: string;
  step: string;
  error: string | null;
  notices: string[];
  sourceChanged: 'folder' | 'zip' | 'html' | null;
  presentations: Presentation[];
  currentSlideId: string | null;
  show: 'idle' | 'starting' | 'running';
  showError: string | null;
  displays: number;
  displayHint: string;
};
type Recent = { id: string; name: string; lastOpened: number; source: string; kind: string; folder: string };
type UpdateState =
  | { kind: 'none' | 'checking' | 'upToDate' }
  | { kind: 'available'; version: string; size: number | null; canInstall: boolean }
  | { kind: 'downloading'; version: string; percent: number; transferred: number; total: number }
  | { kind: 'verifying' | 'ready'; version: string }
  | { kind: 'failed'; version: string | null; reason: string };
type Update = { state: UpdateState; version: string; showRunning: boolean };
type Anchor = { x: number; y: number };

declare global {
  interface Window {
    osp: {
      invoke: (action: string, arg?: unknown) => Promise<unknown>;
      onState: (l: (s: ShellState) => void) => () => void;
      onLog: (l: (text: string) => void) => () => void;
      onLogReset: (l: () => void) => () => void;
      onRecentChanged: (l: () => void) => () => void;
      onUpdateChanged: (l: () => void) => () => void;
      pathForFile: (file: File) => string;
    };
  }
}

const ICONS = {
  play: '<svg viewBox="0 0 16 16"><path d="M4 2.8v10.4c0 .6.7 1 1.2.6l8.1-5.2a.7.7 0 0 0 0-1.2L5.2 2.2A.7.7 0 0 0 4 2.8Z" fill="currentColor"/></svg>',
  stop: '<svg viewBox="0 0 16 16"><rect x="3.5" y="3.5" width="9" height="9" rx="1.5" fill="currentColor"/></svg>',
  folder:
    '<svg viewBox="0 0 16 16"><path d="M1.75 3.5c0-.7.55-1.25 1.25-1.25h3.1l1.6 1.6h5.3c.7 0 1.25.55 1.25 1.25v6.9c0 .7-.55 1.25-1.25 1.25H3c-.7 0-1.25-.55-1.25-1.25Z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/></svg>',
  flame:
    '<svg class="flame" viewBox="0 0 32 32" aria-hidden="true"><defs><linearGradient id="osp-flame" x1="0" y1="1" x2="0" y2="0"><stop offset="0" stop-color="#e0330f"/><stop offset="0.55" stop-color="#f06a1d"/><stop offset="1" stop-color="#ffb02e"/></linearGradient></defs><path fill="url(#osp-flame)" d="M16 3c1.2 4.2 5.6 6.6 7.4 10.6 1.9 4.3.6 9.6-3.4 12.1-1.2.8-2.6 1.3-4 1.3-4.9 0-8.9-3.8-8.9-8.6 0-3 1.4-5.2 3.2-7.2.3 2.1 1.2 3.6 2.6 4.4C12.6 11.4 13.8 6.6 16 3z"/><path class="core" fill="#ffd66b" d="M16.2 16.5c2 1.9 3.6 3.6 3.6 6.1 0 2.3-1.8 4.1-4 4.1s-3.9-1.7-3.9-3.9c0-1.6.8-2.8 2-3.9.2 1 .7 1.7 1.4 2 .1-1.6.3-3 .9-4.4z"/></svg>',
  refresh:
    '<svg viewBox="0 0 16 16"><path d="M13.2 6.4A5.3 5.3 0 0 0 3.4 4.6M2.8 9.6a5.3 5.3 0 0 0 9.8 1.8" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/><path d="M13.6 2.6v3.9H9.7M2.4 13.4V9.5h3.9" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  x: '<svg viewBox="0 0 12 12"><path d="m3 3 6 6M9 3 3 9" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>',
  chevronDown: '<svg viewBox="0 0 10 10"><path d="m2 3.5 3 3 3-3" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  chevronRight: '<svg viewBox="0 0 10 10"><path d="m3.5 2 3 3-3 3" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  alert: '<svg viewBox="0 0 20 20"><path d="M10 6v5m0 3.2v.1" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
  info: '<svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="6.3" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M8 7.2v4M8 4.9v.1" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>',
  oneDisplay:
    '<svg viewBox="0 0 16 16"><rect x="1.5" y="2.5" width="13" height="8.5" rx="1.3" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M5.5 13.5h5" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>',
  twoDisplays:
    '<svg viewBox="0 0 16 16"><rect x="0.8" y="4" width="7.5" height="5.5" rx="1" fill="none" stroke="currentColor" stroke-width="1.2"/><rect x="9.2" y="2.5" width="6" height="8.5" rx="1" fill="none" stroke="currentColor" stroke-width="1.2"/><path d="M2.5 12.5h4M10.5 13.5h3.5" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"/></svg>',
};

type Child = Node | string | null | undefined | false;

function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Record<string, unknown> = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') el.className = String(v);
    else if (k === 'html') el.innerHTML = String(v); // constant icons only
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v as EventListener);
    else el.setAttribute(k, String(v));
  }
  for (const c of children) if (c !== null && c !== undefined && c !== false) el.append(c);
  return el;
}

const icon = (svg: string) => h('span', { class: 'icon', html: svg });

function anchorOf(el: Element): Anchor {
  const r = el.getBoundingClientRect();
  return { x: Math.round(r.left), y: Math.round(r.bottom + 4) };
}

function relativeTime(t: number): string {
  const s = Math.max(0, (Date.now() - t) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  const d = Math.floor(s / 86400);
  if (d === 1) return 'yesterday';
  if (d < 30) return `${d} days ago`;
  return new Date(t).toLocaleDateString();
}

function baseName(p: string): string {
  return p.split('/').filter(Boolean).pop() ?? p;
}

const app = document.getElementById('app') as HTMLElement;

// --- drag and drop (both windows) ------------------------------------------

function setupDrop() {
  let depth = 0;
  document.addEventListener('dragenter', (e) => {
    e.preventDefault();
    depth++;
    document.body.classList.add('dragging');
  });
  document.addEventListener('dragleave', () => {
    depth = Math.max(0, depth - 1);
    if (depth === 0) document.body.classList.remove('dragging');
  });
  document.addEventListener('dragover', (e) => e.preventDefault());
  document.addEventListener('drop', (e) => {
    e.preventDefault();
    depth = 0;
    document.body.classList.remove('dragging');
    for (const file of Array.from(e.dataTransfer?.files ?? [])) {
      const p = window.osp.pathForFile(file);
      if (p) void window.osp.invoke('open-path', p);
    }
  });
}

// --- welcome ---------------------------------------------------------------

const MB = (bytes: number) => `${Math.max(1, Math.round(bytes / 1e6))} MB`;
let currentUpdate: Update | null = null;
const versionLine = h('div', { class: 'version' });
const updateSlot = h('div', { class: 'update-slot' });

function updateCard(u: Update): HTMLElement | null {
  const s = u.state;
  const off = u.showRunning;
  const btn = (label: string, action: string, primary = false) =>
    h(
      'button',
      {
        class: primary ? 'btn btn-quiet strong' : 'btn btn-quiet',
        disabled: off,
        title: off ? 'Available after the show' : '',
        onclick: () => void window.osp.invoke(action),
      },
      label,
    );
  const card = (title: string, body: Child[], buttons: Child[]) =>
    h(
      'section',
      { class: 'update-card', 'aria-live': 'polite' },
      h('div', { class: 'update-title' }, title),
      ...body,
      buttons.length ? h('div', { class: 'update-actions' }, ...buttons) : null,
    );
  switch (s.kind) {
    case 'available': {
      const whatsNew = h(
        'button',
        { class: 'link', onclick: () => void window.osp.invoke('open-release-page') },
        'What’s new',
      );
      if (!s.canInstall) {
        return card(
          `Version ${s.version} is available`,
          [h('p', {}, 'OpenSlidePlayer cannot update itself in this folder. Get the new version from the release page.')],
          [btn('Open Release Page', 'open-release-page', true), btn('Later', 'postpone-update')],
        );
      }
      return card(
        `Version ${s.version} is available`,
        [h('p', {}, `You have ${u.version}.`, s.size ? ` Download: ${MB(s.size)}.` : '', ' ', whatsNew)],
        [btn('Download and Install', 'download-update', true), btn('Later', 'postpone-update')],
      );
    }
    case 'downloading': {
      const bar = h('div', { class: 'progress', role: 'progressbar', 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': s.percent });
      // CSSOM, not a style attribute: the page's CSP allows no inline styles.
      const fill = h('span');
      fill.style.width = `${s.percent}%`;
      bar.append(fill);
      return card(
        `Downloading version ${s.version}`,
        [bar, h('p', { class: 'num' }, s.total ? `${MB(s.transferred)} of ${MB(s.total)}` : `${s.percent} %`)],
        [],
      );
    }
    case 'verifying':
      return card('Checking the download…', [h('div', { class: 'progress busy' }, h('span'))], []);
    case 'ready':
      return card(
        `Version ${s.version} is ready`,
        [h('p', {}, 'It installs when you quit OpenSlidePlayer.')],
        [btn('Restart Now', 'restart-to-update', true)],
      );
    case 'failed':
      return card(
        s.version ? `Could not update to ${s.version}` : 'Could not check for updates',
        [h('p', { class: 'reason' }, s.reason || 'Unknown error.')],
        s.version
          ? [btn('Try Again', 'retry-update', true), btn('Open Release Page', 'open-release-page')]
          : [btn('Try Again', 'check-updates', true), btn('Close', 'postpone-update')],
      );
    default:
      return null;
  }
}

function renderUpdate(u: Update) {
  currentUpdate = u;
  const status = u.state.kind === 'checking' ? 'Checking for updates…' : u.state.kind === 'upToDate' ? 'Up to date' : '';
  versionLine.textContent = status ? `Version ${u.version} · ${status}` : `Version ${u.version}`;
  updateSlot.replaceChildren(...[updateCard(u)].filter((x): x is HTMLElement => x !== null));
}

function renderWelcome(recent: Recent[]) {
  const list = recent.length
    ? h(
        'div',
        { class: 'recent', role: 'list' },
        ...recent.map((r) =>
          h(
            'div',
            { class: 'recent-row', role: 'listitem', title: r.source },
            h(
              'button',
              { class: 'recent-open', onclick: () => void window.osp.invoke('open-recent', r.id) },
              h('span', { class: 'name' }, r.name),
              h('span', { class: 'meta' }, h('span', { class: 'kind' }, `${r.kind} ·`), h('span', { class: 'path' }, h('bdi', {}, r.folder))),
            ),
            h('span', { class: 'when num' }, relativeTime(r.lastOpened)),
            h('button', {
              class: 'forget',
              title: 'Remove from list',
              'aria-label': `Remove ${r.name} from list`,
              html: ICONS.x,
              onclick: async () => renderWelcome((await window.osp.invoke('forget-recent', r.id)) as Recent[]),
            }),
          ),
        ),
      )
    : h('div', { class: 'empty' }, 'Decks you open show up here.');

  app.replaceChildren(
    h(
      'div',
      { class: 'welcome' },
      h(
        'section',
        { class: 'welcome-left drag' },
        h('div', { class: 'app-mark', html: ICONS.play }),
        h('h1', {}, 'OpenSlidePlayer'),
        versionLine,
        updateSlot,
        h(
          'div',
          { class: 'open-area' },
          h(
            'button',
            { class: 'btn btn-open', onclick: () => void window.osp.invoke('open-dialog') },
            'Open Deck…',
            h('kbd', {}, '⌘O'),
          ),
          h(
            'div',
            { class: 'dropstrip' },
            h('span', { class: 'cold' }, 'Or drop a .zip file or folder here'),
            // Only while a file is dragged over the window.
            h('span', { class: 'hot' }, h('span', { html: ICONS.flame }), 'Drop it like it’s hot'),
          ),
          h('p', { class: 'open-note' }, 'The first time, some decks need the internet to download packages.'),
        ),
      ),
      h(
        'section',
        { class: 'welcome-right drag' },
        h('h2', { class: 'section-title' }, 'Recent decks'),
        recent.length ? h('p', { class: 'section-note' }, 'Prepared by OpenSlidePlayer. These open without internet.') : null,
        list,
      ),
    ),
  );
  if (currentUpdate) renderUpdate(currentUpdate);
}

async function welcome() {
  setupDrop();
  const loadUpdate = async () => renderUpdate((await window.osp.invoke('update')) as Update);
  const loadRecent = async () => renderWelcome((await window.osp.invoke('recent')) as Recent[]);
  window.osp.onRecentChanged(() => void loadRecent());
  window.osp.onUpdateChanged(() => void loadUpdate());
  window.addEventListener('focus', () => void loadRecent());
  await loadUpdate();
  await loadRecent();
}

// --- deck window -----------------------------------------------------------

const logEl = h('pre', { class: 'log' });
let detailsOpen = false;

function appendLog(text: string) {
  const atBottom = logEl.scrollHeight - logEl.scrollTop - logEl.clientHeight < 24;
  logEl.append(text);
  if (atBottom) logEl.scrollTop = logEl.scrollHeight;
}

function detailsToggle(container: HTMLElement) {
  return h(
    'button',
    {
      class: 'details-toggle',
      onclick: () => {
        detailsOpen = !detailsOpen;
        container.classList.toggle('details-open', detailsOpen);
        if (detailsOpen) logEl.scrollTop = logEl.scrollHeight;
      },
    },
    icon(ICONS.chevronRight),
    'Details',
  );
}

function renderPreparing(s: ShellState) {
  const body = h('div', { class: `stage-body${detailsOpen ? ' details-open' : ''}` });
  body.append(
    h(
      'div',
      { class: 'prep' },
      h('h2', {}, s.title || 'Preparing deck…'),
      h('div', { class: 'step' }, s.step || 'Preparing deck…'),
      h('div', { class: 'bar', role: 'progressbar', 'aria-label': 'Preparing deck' }),
      detailsToggle(body),
    ),
    logEl,
  );
  app.replaceChildren(h('div', { class: 'stage' }, h('div', { class: 'stage-top drag' }), body));
}

function renderError(s: ShellState) {
  const body = h('div', { class: `stage-body${detailsOpen ? ' details-open' : ''}` });
  body.append(
    h(
      'div',
      { class: 'prep' },
      h('div', { class: 'error-icon', html: ICONS.alert }),
      h('h2', {}, `“${s.title}” could not be opened`),
      h('div', { class: 'error-text' }, s.error ?? ''),
      h(
        'div',
        { class: 'actions' },
        h('button', { class: 'btn btn-primary', onclick: () => void window.osp.invoke('retry') }, 'Try Again'),
        h(
          'button',
          {
            class: 'btn btn-quiet',
            onclick: async (e: Event) => {
              await window.osp.invoke('copy-log');
              const b = e.currentTarget as HTMLButtonElement;
              b.textContent = 'Copied';
              setTimeout(() => (b.textContent = 'Copy Log'), 1500);
            },
          },
          'Copy Log',
        ),
      ),
      detailsToggle(body),
    ),
    logEl,
  );
  app.replaceChildren(h('div', { class: 'stage' }, h('div', { class: 'stage-top drag' }), body));
}

function renderToolbar(s: ShellState) {
  const current = s.presentations.find((p) => p.id === s.currentSlideId);
  const many = s.presentations.length > 1;
  const switcherLabel = current?.title ?? (many ? `${s.presentations.length} presentations` : '');
  const switcher = switcherLabel
    ? h(
        'button',
        {
          class: `switcher${many ? '' : ' static'}`,
          title: many ? 'Switch presentation' : undefined,
          onclick: (e: Event) => void window.osp.invoke('switch-menu', anchorOf(e.currentTarget as Element)),
        },
        h('span', {}, switcherLabel),
        many && icon(ICONS.chevronDown),
      )
    : null;

  const notices = s.notices.length
    ? h(
        'button',
        {
          class: 'chip chip-note',
          title: s.notices.join('\n'),
          onclick: () => void window.osp.invoke('show-notices'),
        },
        icon(ICONS.info),
        s.notices.length === 1 ? 'Note' : `${s.notices.length} notes`,
      )
    : null;

  const showError = s.showError
    ? h(
        'button',
        {
          class: 'chip chip-error',
          title: s.showError,
          onclick: (e: Event) => void window.osp.invoke('retry-show', anchorOf(e.currentTarget as Element)),
        },
        icon(ICONS.alert),
        'Show did not start · Retry',
      )
    : null;

  const dual = s.displays > 1;
  const displays = h(
    dual ? 'button' : 'span',
    {
      class: dual ? 'displays displays-pick' : 'displays',
      title: s.displayHint,
      onclick: dual ? (e: Event) => void window.osp.invoke('display-menu', anchorOf(e.currentTarget as Element)) : undefined,
    },
    icon(dual ? ICONS.twoDisplays : ICONS.oneDisplay),
    dual ? `${s.displays} displays` : '1 display',
    dual && h('span', { class: 'icon chevron', html: ICONS.chevronDown }),
  );

  let play: HTMLElement;
  if (s.show === 'running') {
    play = h(
      'button',
      { class: 'btn btn-primary', onclick: () => void window.osp.invoke('end-show') },
      h('span', { class: 'live-dot' }),
      'End Show',
      h('kbd', {}, 'esc'),
    );
  } else if (s.show === 'starting') {
    play = h('button', { class: 'btn btn-primary', disabled: true }, h('span', { class: 'spinner' }), 'Starting…');
  } else {
    play = h(
      'div',
      { class: 'split' },
      h(
        'button',
        {
          class: 'btn btn-primary',
          title: 'Play from the current page',
          onclick: (e: Event) => void window.osp.invoke('play', anchorOf(e.currentTarget as Element)),
        },
        icon(ICONS.play),
        'Play',
        h('kbd', {}, '⌥⌘P'),
      ),
      h('button', {
        class: 'btn btn-primary split-more',
        title: 'More ways to play',
        'aria-label': 'More ways to play',
        html: ICONS.chevronDown,
        onclick: (e: Event) => void window.osp.invoke('play-menu', anchorOf((e.currentTarget as Element).parentElement as Element)),
      }),
    );
  }

  // Under the toolbar while the original folder or zip has changed.
  const changed = s.sourceChanged
    ? h(
        'div',
        { class: 'changed-bar', role: 'status' },
        icon(ICONS.refresh),
        h('span', { class: 'changed-text' }, s.sourceChanged === 'zip' ? 'The zip file of this deck changed.' : s.sourceChanged === 'html' ? 'The file of this deck changed.' : 'The folder of this deck changed.'),
        h(
          'button',
          { class: 'btn btn-quiet strong', onclick: () => void window.osp.invoke('update-from-source') },
          'Update',
        ),
        h('button', {
          class: 'forget changed-close',
          title: 'Dismiss',
          'aria-label': 'Dismiss',
          html: ICONS.x,
          onclick: () => void window.osp.invoke('dismiss-source-changed'),
        }),
      )
    : null;

  app.replaceChildren(
    h(
      'div',
      { class: 'toolbar drag' },
      h(
        'div',
        { class: 'crumbs' },
        h('span', { class: 'deck-name', title: s.title }, s.title),
        switcher && h('span', { class: 'crumb-sep' }, '/'),
        switcher,
      ),
      notices,
      showError,
      displays,
      play,
    ),
    ...(changed ? [changed] : []),
  );
}

function deck() {
  setupDrop();
  window.osp.onLog(appendLog);
  window.osp.onLogReset(() => logEl.replaceChildren());
  window.osp.onState((s) => {
    if (s.mode === 'ready') renderToolbar(s);
    else if (s.mode === 'error') renderError(s);
    else renderPreparing(s);
  });
  renderPreparing({
    mode: 'preparing',
    title: '',
    step: 'Preparing deck…',
    error: null,
    notices: [],
    sourceChanged: null,
    presentations: [],
    currentSlideId: null,
    show: 'idle',
    showError: null,
    displays: 1,
    displayHint: '',
  });
}

if (location.hash === '#welcome') void welcome();
else deck();

export {};
