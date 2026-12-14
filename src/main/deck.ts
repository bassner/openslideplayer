import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { BaseWindow, clipboard, dialog, Menu, screen, WebContentsView } from 'electron';
import { type BridgeMsg, onBridge, type PresenterState } from './bridge-hub';
import { type DeckCache, type DeckMeta, hashFile, hashWorkspace, isStatic, removeRootCaches } from './cache';
import { patchCore } from './core-patch';
import { resumeRoute } from './route';
import { sourceSignature, watchSource } from './watch';
import { buildUnsupportedMessage, coreSupport, newerMessage, unsupportedMessage } from './support';
import { displayChoice, presenterViewOn, setDisplayChoice, setPresenterViewOn } from './display-choice';
import { choiceFor, computeLayout, type DisplayChoice, type DisplayInfo, displayMenuLabel, displayName } from './layout';
import { findWorkspaces, listPresentations, workspaceName } from './detect';
import { copyFolder, extractZip, IntakeError, inputKind } from './intake';
import { askForLocalNetwork, deckLanHosts } from './lan';
import { PrepareError, prepareWorkspace, type Runtime } from './prepare';
import { applyContentPolicy, contentWebPreferences, deckSession } from './security';
import { coreBinFor, DeckServer } from './server';
import {
  type BuildInfo,
  EXPORT_ID,
  EXPORT_NOTICE,
  exportPageJs,
  findStaticDecks,
  prettyId,
  readBuild,
  StaticServer,
  stepExportJs,
  staticLabel,
} from './static';
import { startAction } from './keys';
import { Show } from './show';
import { presentationTitle, staticTrustDetail, trustDetail } from './trust';
import { focus, homeWorkArea, reveal, showDisplays } from './test-env';

const TOOLBAR_HEIGHT = 52;
const CHANGED_BAR_HEIGHT = 40;
const LOG_LIMIT = 1024 * 1024;

export type ShellMode = 'preparing' | 'error' | 'ready';

export type Presentation = { id: string; title: string };

export type ShellState = {
  mode: ShellMode;
  title: string;
  step: string;
  error: string | null;
  notices: string[];
  // The folder or zip the deck came from changed since it was opened.
  sourceChanged: 'folder' | 'zip' | 'html' | null;
  presentations: Presentation[];
  currentSlideId: string | null;
  show: 'idle' | 'starting' | 'running';
  showError: string | null;
  displays: number;
  // Where slides and presenter view go, for the toolbar's display button.
  displayHint: string;
};

export type AppContext = {
  cache: DeckCache;
  runtime: () => Runtime;
  shellHtml: string;
  shellPreload: string;
  bridgePreload: string;
  // Returns the session that already owns this deck, after registering the caller if none does.
  // True while the deck's cached copy is being deleted.
  forgetting: (deckId: string) => boolean;
  claim: (deckId: string, session: DeckSession) => DeckSession;
  release: (session: DeckSession) => void;
  activeShow: () => Show | null;
  setActiveShow: (show: Show | null) => void;
  // The user picked displays for slides and presenter view, or only turned
  // the presenter view on or off (`keepSwap`: an X swap stays).
  displaysPicked: (keepSwap?: boolean) => void;
};

// The label of open-slide's Present button in each of its languages (core/src/locale).
const PRESENT_LABELS = ['Present', 'Presentar', '発表', '演示', '簡報'];
const HIDE_PRESENT_CSS = `${PRESENT_LABELS.map((l) => `header div:has(> button[aria-label="${l}"])`).join(', ')} { display: none !important; }`;

function displayCount(): number {
  return showDisplays().length;
}


export class DeckSession {
  readonly window: BaseWindow;
  private shell: WebContentsView;
  private content: WebContentsView | null = null;
  private server: DeckServer | StaticServer | null = null;
  // A build or an HTML export (static.ts), else null.
  private staticDeck: { kind: 'build' | 'export'; build: BuildInfo | null } | null = null;
  private deckId: string | null = null;
  private workspace: string | null = null;
  private origin = '';
  // The folder or zip the deck was opened from.
  private source: string | null = null;
  // sourceSignature() of that original when this window read it.
  private baseline: { path: string; signature: string } | null = null;
  private logText = '';
  // When Vite last rebuilt its dependencies, and when the deck page last
  // finished loading. See settle().
  private optimizedAt = 0;
  private pageLoadedAt = 0;
  private closed = false;
  private openToken = 0;
  private abort: AbortController | null = null;
  private running: Promise<void> = Promise.resolve();
  private disposedResolve: () => void = () => {};
  // Resolves when this window's install and server are gone.
  readonly disposed = new Promise<void>((resolve) => {
    this.disposedResolve = resolve;
  });
  private lastInput: { kind: 'path'; path: string } | { kind: 'cached'; id: string } | null = null;
  private route: { slideId: string | null; path: string } = { slideId: null, path: '/' };
  private deckState: PresenterState | null = null;
  private handoff = false;
  // The deck page's own Player (present mode) is on screen, as its preload reports.
  private deckPresent = false;
  private state: ShellState = {
    mode: 'preparing',
    title: 'OpenSlidePlayer',
    step: 'Preparing deck…',
    error: null,
    notices: [],
    sourceChanged: null,
    presentations: [],
    currentSlideId: null,
    show: 'idle',
    showError: null,
    displays: displayCount(),
    displayHint: '',
  };
  private stopWatching: (() => void) | null = null;
  // A change seen during a show: offered when the show ends.
  private changedDuringShow: 'folder' | 'zip' | 'html' | null = null;
  // Kept across Update, so the new copy opens on the same page.
  private carryPath: string | null = null;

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
    this.state = { ...this.state, ...this.displayState() };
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
    // With the lid closed the presenter view follows the deck window's display.
    this.window.on('moved', () => this.updateDisplays());
    this.window.on('close', () => void this.dispose());
    this.layout();
    reveal(this.window);
  }

  get id(): string | null {
    return this.deckId;
  }

  get showRunning(): boolean {
    return this.state.show !== 'idle';
  }

  get closing(): boolean {
    return this.closed;
  }

  // Claims the deck for this window. A window that is still closing keeps its
  // claim until it has cleaned up; then this one takes over.
  private async claimDeck(id: string): Promise<DeckSession> {
    // Deleted from the recent list just now: wait until it is gone, then prepare it again.
    while (this.ctx.forgetting(id)) await new Promise((r) => setTimeout(r, 100));
    let owner = this.ctx.claim(id, this);
    while (owner !== this && owner.closing) {
      await owner.disposed;
      owner = this.ctx.claim(id, this);
    }
    return owner;
  }

  get webContents() {
    return this.shell.webContents;
  }

  ownsContents(id: number): boolean {
    return this.shell.webContents.id === id;
  }

  ownsDeckPage(id: number): boolean {
    return this.content?.webContents.id === id;
  }

  focus() {
    if (this.window.isDestroyed()) return;
    if (this.window.isMinimized()) this.window.restore();
    reveal(this.window);
    focus(this.window);
  }

  private layout() {
    if (this.window.isDestroyed()) return;
    const { width, height } = this.window.getContentBounds();
    if (this.state.mode === 'ready' && this.content) {
      const top = TOOLBAR_HEIGHT + (this.state.sourceChanged ? CHANGED_BAR_HEIGHT : 0);
      this.shell.setBounds({ x: 0, y: 0, width, height: top });
      this.content.setBounds({ x: 0, y: top, width, height: height - top });
    } else {
      this.shell.setBounds({ x: 0, y: 0, width, height });
      this.content?.setBounds({ x: 0, y: height, width, height: 0 });
    }
  }

  private set(patch: Partial<ShellState>) {
    this.state = { ...this.state, ...patch };
    if (patch.title) this.window.setTitle(patch.title);
    if ('mode' in patch || 'sourceChanged' in patch) this.layout();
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
    this.set(this.displayState());
  }

  // Where the show would go now (before X swaps anything).
  // Where slides and presenter view are now, also after X during a show.
  private layoutNow() {
    const list = showDisplays();
    const bounds = this.window.isDestroyed() ? null : this.window.getBounds();
    const basis = this.ctx.activeShow()?.layoutBasis() ?? {
      deckDisplayId: bounds ? screen.getDisplayMatching(bounds).id : null,
      primaryId: screen.getPrimaryDisplay().id,
      swapped: false,
    };
    return { list, basis, layout: computeLayout(list, { ...basis, choice: displayChoice() }) };
  }

  private displayState(): Pick<ShellState, 'displays' | 'displayHint'> {
    const { list, layout } = this.layoutNow();
    if (layout?.kind !== 'dual') {
      return { displays: list.length, displayHint: 'One display: slides fill the screen. Press P during the show to see the presenter view.' };
    }
    if (!presenterViewOn()) {
      return {
        displays: list.length,
        displayHint: `Slides on ${displayName(layout.audience)}, no presenter view. Click to choose other displays. Press P during the show to see the presenter view.`,
      };
    }
    return {
      displays: list.length,
      displayHint: `Slides on ${displayName(layout.audience)}, presenter view on ${displayName(layout.presenter)}. Click to choose other displays. Press X during the show to swap.`,
    };
  }

  // Lets the user pick the display for the slides and for the presenter view.
  displayMenu(anchor?: { x: number; y: number }) {
    const { list, basis, layout } = this.layoutNow();
    if (layout?.kind !== 'dual') return;
    const { audience, presenter } = layout;
    const saved = displayChoice();
    // Picking the display the other role is on swaps the two.
    const place = (slides: DisplayInfo, pres: DisplayInfo, picked: 'slides' | 'presenter') =>
      pick(choiceFor(slides, pres, picked, saved, list, basis));
    const pick = (choice: DisplayChoice | null) => {
      setDisplayChoice(choice);
      this.ctx.displaysPicked();
    };
    const presenterOn = presenterViewOn();
    const label = (d: DisplayInfo) => displayMenuLabel(d, list);
    Menu.buildFromTemplate([
      { label: 'Slides on', enabled: false },
      ...list.map((d) => ({
        label: label(d),
        type: 'checkbox' as const,
        checked: d.id === audience.id,
        click: () => place(d, d.id === presenter.id ? audience : presenter, 'slides'),
      })),
      { type: 'separator' },
      { label: 'Presenter view on', enabled: false },
      ...list.map((d) => ({
        label: label(d),
        type: 'checkbox' as const,
        checked: presenterOn && d.id === presenter.id,
        click: () => {
          setPresenterViewOn(true);
          place(d.id === audience.id ? presenter : audience, d, 'presenter');
        },
      })),
      {
        label: 'No Presenter View',
        type: 'checkbox',
        checked: !presenterOn,
        click: () => {
          setPresenterViewOn(false);
          this.ctx.displaysPicked(true);
        },
      },
      { type: 'separator' },
      { label: 'Choose Automatically', type: 'checkbox', checked: displayChoice() === null, click: () => pick(null) },
    ]).popup({ window: this.window, x: anchor?.x, y: anchor?.y });
  }

  // --- opening ---------------------------------------------------------

  openPath(input: string) {
    this.lastInput = { kind: 'path', path: input };
    this.running = this.run((live) => this.intake(input, live));
  }

  openCached(id: string) {
    this.lastInput = { kind: 'cached', id };
    this.running = this.run(async () => id);
  }

  retry() {
    if (!this.lastInput) return;
    if (this.state.mode === 'ready') return;
    if (this.lastInput.kind === 'path') this.openPath(this.lastInput.path);
    else this.openCached(this.lastInput.id);
  }

  private async run(resolveId: (live: () => boolean) => Promise<string | null>) {
    const token = ++this.openToken;
    const live = () => token === this.openToken && !this.closed;
    const previous = this.running;
    this.abort?.abort();
    this.abort = new AbortController();
    // One open at a time per window: an older one (Try Again or ⌘R while
    // preparing) must not adopt or install into the same cache folder.
    await Promise.race([previous?.catch(() => {}), new Promise((r) => setTimeout(r, 10_000))]);
    if (!live()) return;
    this.logText = '';
    if (!this.shell.webContents.isDestroyed()) this.shell.webContents.send('osp:log-reset');
    this.stopWatching?.();
    this.stopWatching = null;
    this.changedDuringShow = null;
    this.set({ mode: 'preparing', error: null, step: 'Preparing deck…', sourceChanged: null });
    await this.server?.stop();
    this.server = null;
    try {
      const id = await resolveId(live);
      if (!id || !live()) return;
      const owner = await this.claimDeck(id);
      if (owner !== this) {
        owner.focus();
        this.window.close();
        return;
      }
      // An updated deck is a new copy with its own browser storage.
      if (this.content && this.deckId !== id) {
        this.window.contentView.removeChildView(this.content);
        if (!this.content.webContents.isDestroyed()) this.content.webContents.close();
        this.content = null;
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
  private async intake(input: string, live: () => boolean): Promise<string | null> {
    const { cache } = this.ctx;
    const fileName = path.basename(input).replace(/\.(zip|html?)$/i, '');
    // A build folder is usually called dist: its deck folder names it better.
    const baseName = /^(dist|build|out)$/i.test(fileName) ? path.basename(path.dirname(input)) || fileName : fileName;
    this.set({ title: baseName });
    this.log(`Opening ${input}\n`);
    const kind = await inputKind(input);
    // Before reading it: a save while the deck is prepared then still shows the Update bar.
    this.baseline = { path: input, signature: sourceSignature(input, kind) };

    let zipKey: string | null = null;
    if (kind === 'zip') {
      this.step('Checking the zip…');
      zipKey = `zip:${await hashFile(input)}`;
      const known = cache.aliasFor(zipKey);
      // Not a copy that is being deleted right now: then unpack again.
      if (known && !this.ctx.forgetting(known) && cache.isReady(known)) {
        this.log('Opened before: using the prepared copy.\n');
        // Recent decks then open and watch the zip opened last.
        await cache.updateMeta(known, { source: input });
        return known;
      }
    }

    const staging = await cache.newStagingDir();
    try {
      if (kind === 'zip') {
        this.step('Unpacking…');
        await extractZip(input, staging);
      } else if (kind === 'html') {
        // Only the file itself: never the folder it sits in.
        this.step('Copying the file…');
        await fs.copyFile(input, path.join(staging, path.basename(input)));
      } else {
        this.step('Copying the deck…');
        await copyFolder(input, staging);
      }
      this.step('Looking for the deck…');
      // A real deck wins: a deck folder that also holds its build opens as a deck.
      const roots = findWorkspaces(staging);
      const statics = roots.length === 0 ? findStaticDecks(staging) : [];
      const found = roots.length > 0 ? roots.map((r) => path.relative(staging, r) || baseName) : statics.map((d) => staticLabel(d, staging));
      if (found.length === 0) {
        throw new IntakeError(
          'No open-slide deck found. A deck has a package.json that uses @open-slide/core, or a slides folder. OpenSlidePlayer also opens what "open-slide build" makes and pages from open-slide\'s "Export HTML".',
        );
      }
      let pick = 0;
      if (found.length > 1) {
        const { response } = await dialog.showMessageBox(this.window, {
          type: 'question',
          message: 'This contains more than one deck.',
          detail: 'Which one do you want to open?',
          buttons: [...found.slice(0, 8), 'Cancel'],
          cancelId: Math.min(found.length, 8),
        });
        if (response >= Math.min(found.length, 8)) {
          this.window.close();
          return null;
        }
        pick = response;
      }
      if (!live()) return null;
      const chosen = statics[pick];
      let root = chosen ? chosen.dir : (roots[pick] as string);
      if (chosen?.kind === 'export') {
        // An export is its page and its assets folder, nothing else next to it.
        const only = path.join(staging, '.osp-export');
        await fs.mkdir(only);
        await fs.copyFile(path.join(chosen.dir, chosen.entry), path.join(only, chosen.entry));
        const assets = path.join(chosen.dir, 'assets');
        if (existsSync(assets)) await fs.cp(assets, path.join(only, 'assets'), { recursive: true });
        root = only;
      }
      if (root !== staging && !chosen) this.log(`Deck found in ${path.relative(staging, root)}\n`);
      if (chosen) this.log(`${chosen.kind === 'build' ? 'open-slide build' : 'HTML export'} found: ${found[pick]}\n`);
      if (!chosen) await removeRootCaches(root);
      this.step('Checking for changes…');
      const id = await hashWorkspace(root);
      if (!live()) return null;
      // Claim the deck before touching its cache folder: a second open of the
      // same deck (also while it is still preparing) just focuses this window.
      const owner = await this.claimDeck(id);
      if (owner !== this) {
        owner.focus();
        this.window.close();
        return null;
      }
      // Superseded or closed while waiting: the claim may already be released.
      if (!live()) return null;
      // A zip with several decks keeps asking which one, so only single-deck zips get the shortcut.
      if (zipKey && found.length === 1) await cache.setAlias(zipKey, id);
      if (!live()) return null;
      if (!cache.isReady(id)) {
        await cache.adopt(root, id);
        const name = chosen ? baseName : workspaceName(cache.workspaceDir(id), baseName);
        const old = cache.readMeta(id);
        await cache.writeMeta({
          id,
          ...(chosen ? { kind: chosen.kind, entry: chosen.entry } : {}),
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
    this.staticDeck = null;
    if (isStatic(meta)) return this.startStatic(id, meta, live);

    // Trust belongs to the zip file or folder the person approved: a changed
    // or reopened original from that path is never asked about again.
    const opened = this.lastInput?.kind === 'path' ? this.lastInput.path : meta.source;
    if (!meta.trusted && cache.isTrustedSource(opened)) {
      meta = (await cache.updateMeta(id, { trusted: true })) as DeckMeta;
      this.log('Trusted before: same zip file or folder.\n');
    }
    if (!meta.trusted) {
      const { response } = await dialog.showMessageBox(this.window, {
        type: 'warning',
        message: 'Do you trust this slide deck?',
        detail: trustDetail(workspace, meta.source, rt.coreVersion),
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
      await cache.trustSource(opened);
    }

    const prepared = meta.prepared;
    const stale =
      !prepared ||
      (prepared.core === 'bundled' && prepared.coreVersion !== rt.coreVersion) ||
      // Prepared by an OSP version with another range: decide again (open-slide 1 decks now run on the shipped core).
      (prepared.core === 'own' && coreSupport(prepared.coreVersion, rt.coreVersion) === 'unsupported') ||
      (prepared.core === 'own' &&
        !(await fs.stat(coreBinFor(workspace, 'own', rt.coreBin)).then(
          () => true,
          () => false,
        )));
    if (stale) {
      this.step('Preparing the deck…');
      const { prepared: info, notices } = await prepareWorkspace(rt, workspace, this.log, this.abort?.signal, prepared);
      if (!live()) return;
      meta = (await cache.updateMeta(id, { prepared: info, notices })) as DeckMeta;
    }
    await cache.updateMeta(id, { lastOpened: Date.now() });

    const lan = deckLanHosts(workspace);
    if (lan.length > 0) {
      this.log(`The deck connects to devices on your network (${lan.join(', ')}). macOS may ask once to allow that.\n`);
      void askForLocalNetwork();
    }

    this.step('Starting open-slide…');
    const core = meta.prepared?.core ?? 'bundled';
    // Checked at every start: the deck may have been prepared by an OSP version with another range.
    const notices = [...meta.notices];
    if (core === 'own') {
      const version = meta.prepared?.coreVersion ?? 'unknown';
      const support = coreSupport(version, rt.coreVersion);
      if (support === 'unsupported') throw new PrepareError(unsupportedMessage(version, rt.coreVersion));
      if (support === 'newer') {
        notices.unshift(newerMessage(version, rt.coreVersion));
        this.log(`${newerMessage(version, rt.coreVersion)}\n`);
      }
    }
    // The open-slide OSP ships is patched at build time; a deck's own one here.
    if (core === 'own') {
      let full = false;
      let changed = 0;
      try {
        const result = patchCore(path.join(workspace, 'node_modules', '@open-slide', 'core'));
        full = result.switches > 0 && result.left.length === 0;
        changed = result.changed;
      } catch (err) {
        this.log(`\nPatching open-slide failed: ${(err as Error).message}\n`);
      }
      // Vite's dependency cache would still hold the unpatched code: also
      // when an earlier start patched the files but could not clear it. A
      // failure here stops the start.
      const prebundled = path.join(cache.viteCacheDir(id), 'deps', '@open-slide_core.js');
      const stale = await fs.readFile(prebundled, 'utf8').then((t) => /import\.meta\.env\.(DEV|PROD)\b/.test(t), () => false);
      if (full && (changed > 0 || stale)) await fs.rm(cache.viteCacheDir(id), { recursive: true, force: true });
      // OSP only presents: a deck whose editor stays on does not open.
      if (!full) {
        throw new PrepareError(
          `This deck uses open-slide ${meta.prepared?.coreVersion ?? 'unknown'}. OpenSlidePlayer could not switch off its editor, so it does not open this deck. Check for an OpenSlidePlayer update.`,
        );
      }
    }
    const server = new DeckServer({
      runtime: rt,
      workspace,
      coreBin: coreBinFor(workspace, core, rt.coreBin),
      cacheDir: cache.viteCacheDir(id),
      preferredPort: meta.port,
      onLog: (text) => {
        if (/dependenc(?:y|ies) optimized|dependencies changed|optimizing dependencies/i.test(text)) this.optimizedAt = Date.now();
        this.log(text);
      },
      onCrash: (reason) => {
        if (this.closed || this.server !== server) return;
        if (this.ownsShow()) this.myShow?.end();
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
    await this.openPage(id, meta, url, presentations, notices, true, live);
  }

  // Loads the deck page on the start route and shows it: the page it was
  // left on, else the only presentation, else the deck's overview.
  private async openPage(
    id: string,
    meta: DeckMeta,
    url: string,
    presentations: Presentation[],
    notices: string[],
    hasOverview: boolean,
    live: () => boolean,
  ) {
    this.ensureContent(id);
    const only = presentations.length === 1 ? presentations[0] : undefined;
    const lastPath = resumeRoute(this.carryPath ?? meta.lastPath);
    this.carryPath = null;
    const lastSlide = lastPath ? /^\/s\/([^/?]+)/.exec(lastPath)?.[1] : undefined;
    const resumable = lastSlide && presentations.some((p) => encodeURIComponent(p.id) === lastSlide);
    const first = presentations[0];
    const start =
      this.staticDeck?.kind === 'export'
        ? '/'
        : resumable
          ? (lastPath as string)
          : only
            ? `/s/${encodeURIComponent(only.id)}`
            : !hasOverview && first
              ? `/s/${encodeURIComponent(first.id)}`
              : '/';
    this.step('Loading the deck…');
    try {
      await this.content?.webContents.loadURL(`${url}${start}`);
    } catch (err) {
      // ERR_ABORTED: Vite reloads the page once after optimizing dependencies.
      if (!/ERR_ABORTED/.test((err as Error).message)) {
        throw new PrepareError(`The deck page could not be loaded (${(err as Error).message}).`);
      }
    }
    if (!live()) return;
    const exportPage = this.carryExportPage;
    this.carryExportPage = null;
    if (exportPage && this.staticDeck?.kind === 'export') {
      await this.content?.webContents.executeJavaScript(stepExportJs(exportPage), true).catch(() => {});
    }
    this.set({ mode: 'ready', notices, presentations, step: '' });
    this.content?.webContents.focus();
    // The path this window opened: a byte-identical zip elsewhere shares the cached copy and its saved source.
    this.source = this.lastInput?.kind === 'path' ? this.lastInput.path : meta.source;
    this.watchSource(this.source);
  }

  // A build or an HTML export: no install and no open-slide server. OSP
  // serves the files itself.
  private async startStatic(id: string, meta: DeckMeta, live: () => boolean) {
    const { cache } = this.ctx;
    const rt = this.ctx.runtime();
    const kind = meta.kind === 'export' ? 'export' : 'build';
    const workspace = cache.workspaceDir(id);
    // Its own trust: approving a build or export never counts for a deck
    // (whose code runs on this Mac) at the same path.
    const opened = this.lastInput?.kind === 'path' ? this.lastInput.path : meta.source;
    if (!meta.trusted && cache.isTrustedSource(opened, 'static')) {
      meta = (await cache.updateMeta(id, { trusted: true })) as DeckMeta;
      this.log('Trusted before: same file or folder.\n');
    }
    if (!meta.trusted) {
      const { response } = await dialog.showMessageBox(this.window, {
        type: 'warning',
        message: kind === 'build' ? 'Do you trust this built slide deck?' : 'Do you trust this exported slide deck?',
        detail: staticTrustDetail(kind, meta.source),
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
      await cache.trustSource(opened, 'static');
    }
    await cache.updateMeta(id, { lastOpened: Date.now() });

    const notices: string[] = [];
    let presentations: Presentation[];
    let hasOverview = true;
    if (kind === 'build') {
      const build = readBuild(workspace);
      if (build.base !== '/') {
        throw new PrepareError(
          `This build was made for the web address ${build.base} (the "base" setting). OpenSlidePlayer opens builds made for the site root, which is what "open-slide build" makes by default.`,
        );
      }
      const support = build.version ? coreSupport(build.version, rt.coreVersion) : 'unsupported';
      if (support === 'unsupported') throw new PrepareError(buildUnsupportedMessage(build.version, rt.coreVersion));
      if (support === 'newer') notices.push(newerMessage(build.version as string, rt.coreVersion));
      if (!build.showSlideUi) {
        notices.push(
          'This build hides open-slide\'s slide controls (the "showSlideUi" setting), so it has no presenter view. OpenSlidePlayer shows it, but cannot play it. Open the deck itself to present it.',
        );
      }
      this.log(`open-slide ${build.version}, ${build.slideIds.length} presentation(s): ${build.slideIds.join(', ')}\n`);
      presentations = build.slideIds.map((p) => ({ id: p, title: prettyId(p) }));
      hasOverview = build.showSlideBrowser;
      this.staticDeck = { kind, build };
    } else {
      notices.push(EXPORT_NOTICE);
      presentations = [{ id: EXPORT_ID, title: meta.name }];
      this.staticDeck = { kind, build: null };
    }
    for (const n of notices) this.log(`${n}\n`);

    this.step('Starting…');
    const server = new StaticServer({ root: workspace, kind, entry: meta.entry ?? 'index.html', preferredPort: meta.port });
    this.server = server;
    const url = await server.start();
    if (!live()) {
      await server.stop();
      return;
    }
    this.origin = url;
    if (meta.port !== server.port) await cache.updateMeta(id, { port: server.port });
    await this.openPage(id, meta, url, presentations, notices, hasOverview, live);
  }

  // --- the original changed ----------------------------------------------

  private watchSource(source: string) {
    if (!source || !path.isAbsolute(source)) return;
    void inputKind(source)
      .then((kind) => {
        if (this.closed || this.state.mode !== 'ready' || this.stopWatching) return;
        const baseline = this.baseline?.path === source ? this.baseline.signature : undefined;
        this.stopWatching = watchSource(source, kind, () => this.sourceChanged(kind), { baseline });
      })
      .catch(() => {});
  }

  private sourceChanged(kind: 'folder' | 'zip' | 'html') {
    if (this.closed || this.state.mode !== 'ready') return;
    // The original was moved away or deleted: nothing to update from.
    if (!this.source || !existsSync(this.source)) return;
    // Never during a show: offered when it ends.
    if (this.state.show !== 'idle' || this.ctx.activeShow()) this.changedDuringShow = kind;
    else this.set({ sourceChanged: kind });
  }

  // Update: opens the original again in this window, on the same page.
  async updateFromSource() {
    if (this.state.show !== 'idle' || this.ctx.activeShow()) return;
    const source = this.source;
    if (!source) return;
    this.carryPath = this.route.path !== '/' ? this.route.path : null;
    // An export's page is not in its address: carry its page counter.
    if (this.staticDeck?.kind === 'export') {
      this.carryExportPage = await this.content?.webContents.executeJavaScript(exportPageJs, true).catch(() => null) ?? null;
    }
    this.openPath(source);
  }

  private carryExportPage: number | null = null;

  // After any show ended (also another window's): offer a change seen during it.
  offerPendingChange() {
    if (!this.changedDuringShow || this.closed || this.state.mode !== 'ready') return;
    // Still in a show (this window's ends a moment later): keep it for then.
    if (this.state.show !== 'idle' || this.ctx.activeShow()) return;
    this.set({ sourceChanged: this.changedDuringShow });
    this.changedDuringShow = null;
  }

  dismissSourceChanged() {
    this.set({ sourceChanged: null });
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
      onPresenterRequest: (slide) => this.handOff('popup', slide),
    });
    onBridge(view.webContents, (msg) => this.onDeckBridge(msg));
    // OSP's Play button starts the show. open-slide's own Present button and
    // its menu would do the same (OSP takes over its present mode), so they
    // are hidden. Its shortcuts F, Return and P keep working.
    view.webContents.on('dom-ready', () => void view.webContents.insertCSS(HIDE_PRESENT_CSS).catch(() => {}));
    view.webContents.on('did-stop-loading', () => {
      this.pageLoadedAt = Date.now();
    });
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
    } else if (msg.kind === 'present') {
      this.deckPresent = msg.active;
      if (!msg.active) return;
      // open-slide's own Present button (or F, Enter, P) started present mode
      // inside the deck window. Only OSP's audience window may run a Player:
      // hand over to a show, or leave if one already runs.
      if (this.ctx.activeShow()) this.exitDeckPlayer();
      else this.handOff('present');
    }
  }

  private exitDeckPlayer() {
    const contents = this.content?.webContents;
    if (!contents || contents.isDestroyed()) return;
    contents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
    contents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
  }

  // `popup`: open-slide asked for its presenter window (P), and its Player
  // mounts only after a ~400 ms curtain. `present`: the Player is on screen.
  // Either way the show starts only after the deck page's Player has come and
  // gone, so two Players never share open-slide's presenter channel.
  private handOff(reason: 'popup' | 'present', requestedSlide?: string) {
    if (this.handoff || this.ctx.activeShow()) return;
    const contents = this.content?.webContents;
    if (!contents) return;
    this.handoff = true;
    const slideId = requestedSlide ?? this.route.slideId;
    const startedAt = Date.now();
    let seen = reason === 'present';
    let lastEscape = 0;
    // A busy or hung page must not hold the hand-off: no answer in 500 ms
    // counts as "Player maybe still there", and the 6 s limit below applies.
    // Only a confirmed exit starts the show.
    const isActive = () =>
      Promise.race([
        contents.executeJavaScript('document.querySelector("[data-osd-chrome]") !== null', true).catch(() => true),
        new Promise<boolean>((r) => setTimeout(() => r(true), 500)),
      ]) as Promise<boolean>;
    const tick = async () => {
      if (this.closed || contents.isDestroyed()) {
        this.handoff = false;
        return;
      }
      const active = await isActive();
      const elapsed = Date.now() - startedAt;
      if (active) {
        seen = true;
        if (Date.now() - lastEscape > 800) {
          lastEscape = Date.now();
          this.exitDeckPlayer();
        }
      }
      const waitingForMount = !seen && elapsed < 2500;
      if ((active || waitingForMount) && elapsed < 6000) {
        setTimeout(() => void tick(), 120);
        return;
      }
      this.handoff = false;
      if (!active && slideId) void this.play(slideId, this.deckState?.index, undefined, true);
    };
    void tick();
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

  // The Play button's arrow: full screen or in a window.
  playMenu(anchor?: { x: number; y: number }) {
    if (this.state.mode !== 'ready' || this.ctx.activeShow()) return;
    Menu.buildFromTemplate([
      { label: 'Play', accelerator: 'Alt+CmdOrCtrl+P', registerAccelerator: false, click: () => void this.play() },
      { label: 'Play in Window', click: () => void this.play(undefined, undefined, anchor, false, true) },
    ]).popup({ window: this.window, x: anchor?.x, y: anchor?.y });
  }

  // How the last show started, so Retry starts it the same way.
  private lastWindowed = false;

  retryShow(anchor?: { x: number; y: number }) {
    return this.play(undefined, undefined, anchor, false, this.lastWindowed);
  }

  async play(slideId?: string, index?: number, anchor?: { x: number; y: number }, fromHandOff = false, inWindow = false) {
    if (this.state.mode !== 'ready' || !this.deckId || !this.content) return;
    if (this.staticDeck?.build && !this.staticDeck.build.showSlideUi) {
      this.set({ showError: 'This build hides open-slide\'s slide controls, so it cannot be played. Open the deck itself to present it.' });
      return;
    }
    const exported = this.staticDeck?.kind === 'export';
    const existing = this.ctx.activeShow();
    if (existing || this.state.show === 'starting') return;
    // open-slide's own Player is still leaving the deck page; the hand-off
    // starts the show as soon as it is gone.
    if (this.handoff && !fromHandOff) return;
    const id = slideId ?? this.route.slideId ?? (this.state.presentations.length === 1 ? this.state.presentations[0]?.id : null);
    if (!id) {
      this.presentationMenu(anchor, (picked) => void this.play(picked, 0, undefined, false, inWindow), 'Play which presentation?');
      return;
    }
    let startIndex = index ?? 0;
    if (index === undefined && this.route.slideId === id) {
      const p = Number(new URL(this.route.path, 'http://x').searchParams.get('p') ?? '1');
      if (Number.isFinite(p) && p >= 1) startIndex = p - 1;
    }
    // An export has no page in its address: its page counter tells.
    if (index === undefined && exported) {
      startIndex = await this.content.webContents.executeJavaScript(exportPageJs, true).catch(() => 0);
    }
    this.set({ show: 'starting', showError: null });
    await this.settle();
    // A hand-off that began meanwhile (P pressed while waiting) starts the show
    // itself, and the deck page's own Player must be gone (as its page reports;
    // the hand-off has its own confirmed check, the report can lag 250 ms).
    if (
      this.closed ||
      this.state.mode !== 'ready' ||
      !this.deckId ||
      this.ctx.activeShow() ||
      (!fromHandOff && (this.handoff || this.deckPresent))
    ) {
      this.set({ show: 'idle' });
      return;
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
      inWindow,
      exported ? 'export' : 'player',
    );
    this.lastWindowed = inWindow;
    this.ctx.setActiveShow(show);
    this.myShow = show;
    this.set({ show: 'starting', showError: null });
    await show.start();
    if (show.running) this.set({ show: 'running' });
  }

  // The first time a deck runs, Vite finds the deck's imports late, rebuilds
  // its dependencies and reloads every page. Show windows that load during
  // that second can mix old and new modules (React then fails in the
  // presenter view). So a show starts only once the deck page has loaded and
  // Vite has been quiet for a moment. Usually this waits not at all.
  private async settle() {
    const until = Date.now() + 10_000;
    while (Date.now() < until && !this.closed) {
      const wc = this.content?.webContents;
      const loading = !wc || wc.isDestroyed() || wc.isLoading();
      const now = Date.now();
      if (!loading && now - this.optimizedAt > 1500 && now - this.pageLoadedAt > 1000) return;
      await new Promise((r) => setTimeout(r, 100));
    }
  }

  endShow() {
    if (this.ownsShow()) this.myShow?.end();
  }

  private showEnded(show: Show, last: { slideId: string; index: number } | null, error?: string) {
    if (this.ctx.activeShow() === show) this.ctx.setActiveShow(null);
    if (this.myShow === show) this.myShow = null;
    this.set({ show: 'idle', showError: error ?? null });
    if (error) this.log(`\n✕ Show: ${error}\n`);
    this.offerPendingChange();
    if (this.closed || !this.content) return;
    this.focus();
    this.content.webContents.focus();
    if (!last) return;
    if (this.staticDeck?.kind === 'export') {
      void this.content.webContents.executeJavaScript(stepExportJs(last.index), true).catch(() => {});
      return;
    }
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

  // Every caller waits for the same cleanup, also a caller that comes while it runs.
  private disposing: Promise<void> | null = null;
  dispose(): Promise<void> {
    this.disposing ??= this.disposeOnce();
    return this.disposing;
  }

  private async disposeOnce() {
    this.closed = true;
    this.stopWatching?.();
    this.stopWatching = null;
    this.openToken++;
    this.abort?.abort();
    if (this.ownsShow()) this.myShow?.end();
    // Keep the claim on the deck until its install and server are really
    // gone, so reopening it right away cannot replace files still in use.
    await Promise.race([this.running, new Promise((r) => setTimeout(r, 8000))]);
    const server = this.server;
    this.server = null;
    await server?.stop();
    this.ctx.release(this);
    this.disposedResolve();
    if (!this.shell.webContents.isDestroyed()) this.shell.webContents.close();
    if (this.content && !this.content.webContents.isDestroyed()) this.content.webContents.close();
  }

  // The show this window started, if it is still the running one. Another
  // deck may hold the (single) active show while this one waits to start.
  private myShow: Show | null = null;
  private ownsShow(): boolean {
    return this.myShow !== null && this.ctx.activeShow() === this.myShow;
  }

  get busy(): boolean {
    return this.server !== null;
  }

  async stop(): Promise<void> {
    await this.server?.stop();
    this.server = null;
  }
}
