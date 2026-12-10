import { readFileSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { BaseWindow, clipboard, dialog, Menu, WebContentsView } from 'electron';
import { type BridgeMsg, onBridge, type PresenterState } from './bridge-hub';
import { type DeckCache, type DeckMeta, hashFile, hashWorkspace, removeRootCaches } from './cache';
import { findWorkspaces, listPresentations, workspaceName } from './detect';
import { copyFolder, extractZip, IntakeError, inputKind } from './intake';
import { PrepareError, prepareWorkspace, type Runtime } from './prepare';
import { applyContentPolicy, contentWebPreferences, deckSession } from './security';
import { coreBinFor, DeckServer } from './server';
import { startAction } from './keys';
import { Show } from './show';
import { focus, homeWorkArea, reveal, showDisplays } from './test-env';

const TOOLBAR_HEIGHT = 52;
const LOG_LIMIT = 1024 * 1024;

export type ShellMode = 'preparing' | 'error' | 'ready';

export type Presentation = { id: string; title: string };

export type ShellState = {
  mode: ShellMode;
  title: string;
  step: string;
  error: string | null;
  notices: string[];
  presentations: Presentation[];
  currentSlideId: string | null;
  show: 'idle' | 'starting' | 'running';
  showError: string | null;
  displays: number;
};

export type AppContext = {
  cache: DeckCache;
  runtime: () => Runtime;
  shellHtml: string;
  shellPreload: string;
  bridgePreload: string;
  // Returns the session that already owns this deck, after registering the caller if none does.
  claim: (deckId: string, session: DeckSession) => DeckSession;
  release: (session: DeckSession) => void;
  activeShow: () => Show | null;
  setActiveShow: (show: Show | null) => void;
};

function prettyId(id: string): string {
  const words = id.replace(/[-_]+/g, ' ').trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function presentationTitle(workspace: string, id: string): string {
  for (const file of ['index.tsx', 'index.jsx']) {
    try {
      const src = readFileSync(path.join(workspace, 'slides', id, file), 'utf8');
      const m = /export\s+const\s+meta[^=]*=\s*\{[\s\S]*?\btitle\s*:\s*(['"`])([^'"`\n]+)\1/.exec(src);
      if (m?.[2]) return m[2];
    } catch {}
  }
  return prettyId(id);
}

function displayCount(): number {
  return showDisplays().length;
}

export class DeckSession {
  readonly window: BaseWindow;
  private shell: WebContentsView;
  private content: WebContentsView | null = null;
  private server: DeckServer | null = null;
  private deckId: string | null = null;
  private workspace: string | null = null;
  private origin = '';
  private logText = '';
  private closed = false;
  private openToken = 0;
  private abort: AbortController | null = null;
  private lastInput: { kind: 'path'; path: string } | { kind: 'cached'; id: string } | null = null;
  private route: { slideId: string | null; path: string } = { slideId: null, path: '/' };
  private deckState: PresenterState | null = null;
  private handoff = false;
  private state: ShellState = {
    mode: 'preparing',
    title: 'OpenSlidePlayer',
    step: 'Preparing deck…',
    error: null,
    notices: [],
    presentations: [],
    currentSlideId: null,
    show: 'idle',
    showError: null,
    displays: displayCount(),
  };

  constructor(private readonly ctx: AppContext) {
    const work = homeWorkArea();
    const width = Math.min(1440, Math.round(work.width * 0.9));
    const height = Math.min(920, Math.round(work.height * 0.9));
    this.window = new BaseWindow({
      width,
      height,
      x: work.x + Math.round((work.width - width) / 2),
      y: work.y + Math.round((work.height - height) / 2),
      minWidth: 820,
      minHeight: 560,
      show: false,
      title: 'OpenSlidePlayer',
      titleBarStyle: 'hiddenInset',
      trafficLightPosition: { x: 18, y: 18 },
      backgroundColor: '#111113',
    });
    this.shell = new WebContentsView({
      webPreferences: { preload: ctx.shellPreload, sandbox: true, contextIsolation: true, nodeIntegration: false },
    });
    this.shell.setBackgroundColor('#111113');
    this.window.contentView.addChildView(this.shell);
    this.shell.webContents.on('will-navigate', (e) => e.preventDefault());
    this.shell.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    void this.shell.webContents.loadFile(ctx.shellHtml, { hash: 'deck' });
    this.shell.webContents.once('did-finish-load', () => {
      this.pushState();
      if (this.logText) this.shell.webContents.send('osp:log', this.logText);
    });
    this.watchStartKeys(this.shell.webContents);
    this.window.on('resize', () => this.layout());
    this.window.on('close', () => void this.dispose());
    this.layout();
    reveal(this.window);
  }

  get id(): string | null {
    return this.deckId;
  }

  get webContents() {
    return this.shell.webContents;
  }

  ownsContents(id: number): boolean {
    return this.shell.webContents.id === id;
  }

  focus() {
    if (this.window.isMinimized()) this.window.restore();
    reveal(this.window);
    focus(this.window);
  }

  private layout() {
    if (this.window.isDestroyed()) return;
    const { width, height } = this.window.getContentBounds();
    if (this.state.mode === 'ready' && this.content) {
      this.shell.setBounds({ x: 0, y: 0, width, height: TOOLBAR_HEIGHT });
      this.content.setBounds({ x: 0, y: TOOLBAR_HEIGHT, width, height: height - TOOLBAR_HEIGHT });
    } else {
      this.shell.setBounds({ x: 0, y: 0, width, height });
      this.content?.setBounds({ x: 0, y: height, width, height: 0 });
    }
  }

  private set(patch: Partial<ShellState>) {
    this.state = { ...this.state, ...patch };
    if (patch.title) this.window.setTitle(patch.title);
    if ('mode' in patch) this.layout();
    this.pushState();
  }

  private pushState() {
    if (!this.shell.webContents.isDestroyed()) this.shell.webContents.send('osp:shell-state', this.state);
  }

  private log = (text: string) => {
    this.logText += text;
    if (this.logText.length > LOG_LIMIT) this.logText = this.logText.slice(-LOG_LIMIT / 2);
    if (!this.shell.webContents.isDestroyed()) this.shell.webContents.send('osp:log', text);
  };

  private step(text: string) {
    this.log(`\n› ${text}\n`);
    this.set({ step: text });
  }

  updateDisplays() {
    this.set({ displays: displayCount() });
  }

  // --- opening ---------------------------------------------------------

  openPath(input: string) {
    this.lastInput = { kind: 'path', path: input };
    void this.run(() => this.intake(input));
  }

  openCached(id: string) {
    this.lastInput = { kind: 'cached', id };
    void this.run(async () => id);
  }

  retry() {
    if (!this.lastInput) return;
    if (this.state.mode === 'ready') return;
    if (this.lastInput.kind === 'path') this.openPath(this.lastInput.path);
    else this.openCached(this.lastInput.id);
  }

  private async run(resolveId: () => Promise<string | null>) {
    const token = ++this.openToken;
    const live = () => token === this.openToken && !this.closed;
    this.abort?.abort();
    this.abort = new AbortController();
    this.logText = '';
    if (!this.shell.webContents.isDestroyed()) this.shell.webContents.send('osp:log-reset');
    this.set({ mode: 'preparing', error: null, step: 'Preparing deck…' });
    await this.server?.stop();
    this.server = null;
    try {
      const id = await resolveId();
      if (!id || !live()) return;
      const owner = this.ctx.claim(id, this);
      if (owner !== this) {
        owner.focus();
        this.window.close();
        return;
      }
      this.deckId = id;
      await this.startDeck(id, live);
    } catch (err) {
      if (!live()) return;
      const message =
        err instanceof IntakeError || err instanceof PrepareError
          ? err.message
          : `Something went wrong: ${(err as Error).message}`;
      this.log(`\n✕ ${message}\n${err instanceof Error && !(err instanceof IntakeError) && !(err instanceof PrepareError) ? `${err.stack ?? ''}\n` : ''}`);
      this.set({ mode: 'error', error: message });
    }
  }

  // Unpacks or copies the input, finds the workspace, and returns its deck id.
  private async intake(input: string): Promise<string | null> {
    const { cache } = this.ctx;
    const baseName = path.basename(input).replace(/\.zip$/i, '');
    this.set({ title: baseName });
    this.log(`Opening ${input}\n`);
    const kind = await inputKind(input);

    let zipKey: string | null = null;
    if (kind === 'zip') {
      this.step('Checking the zip…');
      zipKey = `zip:${await hashFile(input)}`;
      const known = cache.aliasFor(zipKey);
      if (known && cache.isReady(known)) {
        this.log('Opened before: using the prepared copy.\n');
        return known;
      }
    }

    const staging = await cache.newStagingDir();
    try {
      if (kind === 'zip') {
        this.step('Unpacking…');
        await extractZip(input, staging);
      } else {
        this.step('Copying the deck…');
        await copyFolder(input, staging);
      }
      this.step('Looking for the deck…');
      const roots = findWorkspaces(staging);
      if (roots.length === 0) {
        throw new IntakeError(
          'No open-slide deck found. A deck has a package.json that uses @open-slide/core, or a slides folder.',
        );
      }
      let root = roots[0] as string;
      if (roots.length > 1) {
        const labels = roots.map((r) => path.relative(staging, r) || baseName);
        const { response } = await dialog.showMessageBox(this.window, {
          type: 'question',
          message: 'This contains more than one deck.',
          detail: 'Which one do you want to open?',
          buttons: [...labels.slice(0, 8), 'Cancel'],
          cancelId: Math.min(labels.length, 8),
        });
        if (response >= Math.min(labels.length, 8)) {
          this.window.close();
          return null;
        }
        root = roots[response] as string;
      }
      if (root !== staging) this.log(`Deck found in ${path.relative(staging, root)}\n`);
      await removeRootCaches(root);
      this.step('Checking for changes…');
      const id = await hashWorkspace(root);
      if (zipKey) await cache.setAlias(zipKey, id);
      if (!cache.isReady(id)) {
        await cache.adopt(root, id);
        const name = workspaceName(cache.workspaceDir(id), baseName);
        const old = cache.readMeta(id);
        await cache.writeMeta({
          id,
          name,
          source: input,
          createdAt: old?.createdAt ?? Date.now(),
          lastOpened: Date.now(),
          trusted: old?.trusted ?? false,
          port: old?.port,
          notices: [],
        });
      } else {
        this.log('Opened before: using the prepared copy.\n');
        await cache.updateMeta(id, { source: input });
      }
      return id;
    } finally {
      await fs.rm(staging, { recursive: true, force: true });
    }
  }

  private async startDeck(id: string, live: () => boolean) {
    const { cache } = this.ctx;
    const rt = this.ctx.runtime();
    let meta = cache.readMeta(id);
    if (!meta) throw new IntakeError('This deck is no longer in the cache. Open the zip or folder again.');
    this.set({ title: meta.name });
    const workspace = cache.workspaceDir(id);
    this.workspace = workspace;

    if (!meta.trusted) {
      const { response } = await dialog.showMessageBox(this.window, {
        type: 'warning',
        message: `This deck runs code from “${meta.name}”.`,
        detail:
          'A deck is a small program. Open it only if you trust the person who sent it.\n\nOpenSlidePlayer asks once per deck.',
        buttons: ['Open Deck', 'Cancel'],
        defaultId: 0,
        cancelId: 1,
      });
      if (!live()) return;
      if (response !== 0) {
        this.window.close();
        return;
      }
      meta = (await cache.updateMeta(id, { trusted: true })) as DeckMeta;
    }

    const prepared = meta.prepared;
    const stale =
      !prepared ||
      (prepared.core === 'bundled' && prepared.coreVersion !== rt.coreVersion) ||
      (prepared.core === 'own' &&
        !(await fs.stat(coreBinFor(workspace, 'own', rt.coreBin)).then(
          () => true,
          () => false,
        )));
    if (stale) {
      this.step('Preparing the deck…');
      const { prepared: info, notices } = await prepareWorkspace(rt, workspace, this.log, this.abort?.signal);
      if (!live()) return;
      meta = (await cache.updateMeta(id, { prepared: info, notices })) as DeckMeta;
    }
    await cache.updateMeta(id, { lastOpened: Date.now() });

    this.step('Starting open-slide…');
    const core = meta.prepared?.core ?? 'bundled';
    const server = new DeckServer({
      runtime: rt,
      workspace,
      coreBin: coreBinFor(workspace, core, rt.coreBin),
      cacheDir: cache.viteCacheDir(id),
      preferredPort: meta.port,
      onLog: this.log,
      onCrash: (reason) => {
        if (this.closed || this.server !== server) return;
        this.ctx.activeShow()?.end();
        this.log(`\n✕ ${reason}\n`);
        this.set({ mode: 'error', error: 'open-slide stopped unexpectedly.' });
      },
    });
    this.server = server;
    const url = await server.start();
    if (!live()) {
      await server.stop();
      return;
    }
    this.origin = url;
    if (meta.port !== server.port) await cache.updateMeta(id, { port: server.port });

    const presentations = listPresentations(workspace).map((p) => ({ id: p, title: presentationTitle(workspace, p) }));
    this.ensureContent(id);
    const only = presentations.length === 1 ? presentations[0] : undefined;
    const lastSlide = meta.lastPath ? /^\/s\/([^/?]+)/.exec(meta.lastPath)?.[1] : undefined;
    const resumable = lastSlide && presentations.some((p) => encodeURIComponent(p.id) === lastSlide);
    const start = resumable ? (meta.lastPath as string) : only ? `/s/${encodeURIComponent(only.id)}` : '/';
    this.step('Loading the deck…');
    await this.content?.webContents.loadURL(`${url}${start}`).catch(() => {});
    if (!live()) return;
    this.set({ mode: 'ready', notices: meta.notices, presentations, step: '' });
    this.content?.webContents.focus();
  }

  private ensureContent(id: string) {
    if (this.content) return;
    const ses = deckSession(id);
    const view = new WebContentsView({ webPreferences: contentWebPreferences(this.ctx.bridgePreload, ses) });
    view.setBackgroundColor('#111113');
    this.content = view;
    this.window.contentView.addChildView(view);
    applyContentPolicy(view.webContents, {
      origin: () => this.origin,
      onPresenterRequest: () => this.handOff(),
    });
    onBridge(view.webContents, (msg) => this.onDeckBridge(msg));
    this.watchStartKeys(view.webContents);
    view.webContents.on('render-process-gone', () => {
      if (this.closed) return;
      this.log('\n✕ The deck page stopped unexpectedly.\n');
      void view.webContents.reload();
    });
    this.layout();
  }

  private onDeckBridge(msg: BridgeMsg) {
    if (msg.kind === 'route') {
      this.route = { slideId: msg.slideId, path: msg.path };
      this.set({ currentSlideId: msg.slideId });
      this.saveRoute(msg.path);
    } else if (msg.kind === 'state') {
      this.deckState = msg.state;
    } else if (msg.kind === 'present' && msg.active && !this.ctx.activeShow()) {
      // open-slide's own Present button (or F, Enter, P) started present mode
      // inside the deck window: hand it over to the real show.
      this.handOff();
    }
  }

  private handOff() {
    if (this.handoff || this.ctx.activeShow()) return;
    this.handoff = true;
    const contents = this.content?.webContents;
    if (!contents) {
      this.handoff = false;
      return;
    }
    const slideId = this.route.slideId;
    let waited = 0;
    const exit = () => {
      contents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
      contents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
    };
    exit();
    // Start only after the deck page's own Player is gone, so two Players
    // never share open-slide's presenter channel.
    const check = setInterval(async () => {
      waited += 150;
      const active = await contents
        .executeJavaScript('document.querySelector("[data-osd-chrome]") !== null', true)
        .catch(() => false);
      if (active && waited < 4000) {
        if (waited % 900 === 0) exit();
        return;
      }
      clearInterval(check);
      this.handoff = false;
      if (!active && slideId) void this.play(slideId, this.deckState?.index);
    }, 150);
  }

  private routeTimer: NodeJS.Timeout | null = null;

  private saveRoute(routePath: string) {
    if (this.routeTimer) clearTimeout(this.routeTimer);
    const id = this.deckId;
    if (!id) return;
    this.routeTimer = setTimeout(() => void this.ctx.cache.updateMeta(id, { lastPath: routePath }), 500);
  }

  // Clicker "start" (F5 / Shift+F5) works in the deck window like in PowerPoint.
  private watchStartKeys(contents: Electron.WebContents) {
    contents.on('before-input-event', (e, input) => {
      if (this.ctx.activeShow() || this.state.mode !== 'ready') return;
      const start = startAction(input);
      if (!start) return;
      e.preventDefault();
      void this.play(undefined, start === 'from-first' ? 0 : undefined);
    });
  }

  // --- show ------------------------------------------------------------

  private presentationMenu(anchor: { x: number; y: number } | undefined, onPick: (id: string) => void, heading: string) {
    const items: Electron.MenuItemConstructorOptions[] = [
      { label: heading, enabled: false },
      ...this.state.presentations.map((p) => ({
        label: p.title,
        type: 'checkbox' as const,
        checked: p.id === this.route.slideId,
        click: () => onPick(p.id),
      })),
    ];
    Menu.buildFromTemplate(items).popup({ window: this.window, x: anchor?.x, y: anchor?.y });
  }

  switchMenu(anchor?: { x: number; y: number }) {
    if (this.state.presentations.length < 2) return;
    this.presentationMenu(anchor, (id) => this.navigate(`/s/${encodeURIComponent(id)}`), 'Presentations');
  }

  // In-page navigation (react-router follows popstate), so no reload.
  private navigate(target: string, replace = false) {
    void this.content?.webContents
      .executeJavaScript(
        `history.${replace ? 'replaceState' : 'pushState'}(null, '', ${JSON.stringify(target)}); dispatchEvent(new PopStateEvent('popstate', { state: history.state }));`,
        true,
      )
      .catch(() => {});
  }

  async showNotices() {
    if (!this.state.notices.length) return;
    const { response } = await dialog.showMessageBox(this.window, {
      type: 'info',
      message: 'Notes about this deck',
      detail: this.state.notices.join('\n\n'),
      buttons: ['OK', 'Hide Notes'],
      defaultId: 0,
    });
    if (response === 1) this.dismissNotices();
  }

  async play(slideId?: string, index?: number, anchor?: { x: number; y: number }) {
    if (this.state.mode !== 'ready' || !this.deckId || !this.content) return;
    const existing = this.ctx.activeShow();
    if (existing) return;
    const id = slideId ?? this.route.slideId ?? (this.state.presentations.length === 1 ? this.state.presentations[0]?.id : null);
    if (!id) {
      this.presentationMenu(anchor, (picked) => void this.play(picked, 0), 'Play which presentation?');
      return;
    }
    let startIndex = index ?? 0;
    if (index === undefined && this.route.slideId === id) {
      const p = Number(new URL(this.route.path, 'http://x').searchParams.get('p') ?? '1');
      if (Number.isFinite(p) && p >= 1) startIndex = p - 1;
    }
    const content = this.content;
    const show = new Show(
      {
        deckId: this.deckId,
        origin: this.origin,
        session: deckSession(this.deckId),
        bridgePreload: this.ctx.bridgePreload,
        deckWindow: this.window,
        deckContents: () => [content.webContents, this.shell.webContents],
        onEnded: (last, error) => this.showEnded(show, last, error),
      },
      id,
      startIndex,
    );
    this.ctx.setActiveShow(show);
    this.set({ show: 'starting', showError: null });
    await show.start();
    if (show.running) this.set({ show: 'running' });
  }

  endShow() {
    this.ctx.activeShow()?.end();
  }

  private showEnded(show: Show, last: { slideId: string; index: number } | null, error?: string) {
    if (this.ctx.activeShow() === show) this.ctx.setActiveShow(null);
    this.set({ show: 'idle', showError: error ?? null });
    if (error) this.log(`\n✕ Show: ${error}\n`);
    if (this.closed || !this.content) return;
    this.focus();
    this.content.webContents.focus();
    if (!last) return;
    // Return the deck window to where the talk ended, without a reload:
    // react-router follows a popstate.
    const target = `/s/${encodeURIComponent(last.slideId)}?p=${last.index + 1}`;
    if (this.route.path !== target) this.navigate(target, true);
  }

  // --- shell actions ---------------------------------------------------

  copyLog() {
    clipboard.writeText(this.logText.trim());
  }

  dismissNotices() {
    this.set({ notices: [] });
  }

  reloadDeck() {
    if (this.state.mode === 'ready') this.content?.webContents.reload();
    else this.retry();
  }

  async dispose() {
    if (this.closed) return;
    this.closed = true;
    this.openToken++;
    this.abort?.abort();
    const show = this.ctx.activeShow();
    if (show && this.deckId && this.ownsShow()) show.end();
    this.ctx.release(this);
    const server = this.server;
    this.server = null;
    await server?.stop();
    if (!this.shell.webContents.isDestroyed()) this.shell.webContents.close();
    if (this.content && !this.content.webContents.isDestroyed()) this.content.webContents.close();
  }

  private ownsShow(): boolean {
    return this.state.show !== 'idle';
  }

  get busy(): boolean {
    return this.server !== null;
  }

  async stop(): Promise<void> {
    await this.server?.stop();
    this.server = null;
  }
}
