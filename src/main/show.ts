import { type BaseWindow, BrowserWindow, powerSaveBlocker, screen, type Session, type WebContents } from 'electron';
import { type BridgeMsg, onBridge, type PresenterState, sendCommand } from './bridge-hub';
import { inputKeyCode, type KeyInput, normalizeKey, showAction, type WindowRole } from './keys';
import { displayChoice, presenterViewOn } from './display-choice';
import { centeredWindow, computeLayout } from './layout';
import { applyContentPolicy, contentWebPreferences } from './security';
import { exportPageJs, stepExportJs } from './static';
import { focus, reveal, showDisplays as displays } from './test-env';

const READY_TIMEOUT_MS = 20_000;
const START_KEY_INTERVAL_MS = 300;

export type ShowHost = {
  deckId: string;
  origin: string;
  session: Session;
  bridgePreload: string;
  deckWindow: BaseWindow;
  // Deck window contents (toolbar + deck page). During a show they drive it.
  deckContents: () => WebContents[];
  onEnded: (last: { slideId: string; index: number } | null, error?: string) => void;
};

type Phase = 'starting' | 'running' | 'ended';

export class Show {
  private phase: Phase = 'starting';
  private audience: BrowserWindow;
  private presenter: BrowserWindow;
  private state: PresenterState | null = null;
  private slideId: string;
  private swapped = false;
  private placedFrom: { deckDisplayId: number | null; primaryId: number | null } | null = null;
  // One display: which of the two views fills it.
  private singleView: 'audience' | 'presenter' = 'audience';
  private presenterHidden: boolean;
  // Play in Window: the presenter view has been placed once; after that it
  // stays where the user moved it.
  private presenterPlaced = false;
  private present = { active: false, warming: true };
  private blocker: number | null = null;
  private cleanups: (() => void)[] = [];
  private layoutTimer: NodeJS.Timeout | null = null;
  private readyResolve: (() => void) | null = null;

  constructor(
    private readonly host: ShowHost,
    slideId: string,
    private readonly startIndex: number,
    // Play in Window: normal windows the user can move and resize, for
    // sharing one window in a video call. The presenter view starts hidden.
    readonly windowed = false,
    // `export`: an HTML export of open-slide (static.ts). Only the slides
    // window, no open-slide Player and no presenter view; OSP drives its keys.
    readonly mode: 'player' | 'export' = 'player',
  ) {
    this.slideId = slideId;
    this.presenterHidden = windowed || mode === 'export' || !presenterViewOn();
    const make = (role: 'audience' | 'presenter') =>
      new BrowserWindow({
        show: false,
        backgroundColor: '#000000',
        fullscreenable: false,
        title: 'OpenSlidePlayer Show',
        webPreferences: contentWebPreferences(host.bridgePreload, host.session),
        ...(windowed
          ? { minWidth: 320, minHeight: 180, ...(role === 'audience' ? { titleBarStyle: 'hidden' as const } : {}) }
          : {
              frame: false,
              hasShadow: false,
              roundedCorners: false,
              enableLargerThanScreen: true,
              minimizable: false,
              skipTaskbar: true,
            }),
      });
    this.audience = make('audience');
    this.presenter = make('presenter');
    if (windowed) {
      // Like Keynote's Play in Window: the slides window has no title bar and
      // stays 16:9. Esc or ⌘W ends the show; its top edge moves it.
      this.audience.setWindowButtonVisibility(false);
      this.audience.setAspectRatio(16 / 9);
      this.audience.webContents.on('dom-ready', () => {
        void this.audience.webContents
          .executeJavaScript(
            `(() => { const d = document.createElement('div'); d.setAttribute('data-osp-drag', ''); d.style.cssText = 'position:fixed;top:0;left:0;right:0;height:24px;z-index:2147483647;-webkit-app-region:drag;app-region:drag'; document.documentElement.append(d); })()`,
          )
          .catch(() => {});
      });
    }
    this.presenter.setBackgroundColor('#0a0a0a');
    for (const [win, role] of [
      [this.audience, 'audience'],
      [this.presenter, 'presenter'],
    ] as const) {
      applyContentPolicy(win.webContents, { origin: () => host.origin });
      win.webContents.on('before-input-event', (e, input) => this.onKey(role, e, input));
      win.on('closed', () => this.end());
      // Two windows with the page's title look the same in a video call's
      // window list: name what each one shows.
      win.on('page-title-updated', (e, title) => {
        e.preventDefault();
        win.setTitle(`${title} · ${role === 'audience' ? 'Slides' : 'Presenter View'}`);
      });
      // In a window, closing the presenter view only hides it, like P.
      if (windowed && role === 'presenter')
        win.on('close', (e) => {
          if (this.phase !== 'running') return;
          e.preventDefault();
          this.togglePresenter();
        });
      win.webContents.on('render-process-gone', () => this.end('The show window stopped unexpectedly.'));
    }
    // Only the audience plays sound. The presenter's slide previews and the deck
    // window behind the show would otherwise play a video slide's audio again.
    this.presenter.webContents.setAudioMuted(true);
    for (const wc of host.deckContents()) {
      if (wc.isAudioMuted()) continue;
      wc.setAudioMuted(true);
      this.cleanups.push(() => {
        if (!wc.isDestroyed()) wc.setAudioMuted(false);
      });
    }
    this.cleanups.push(onBridge(this.audience.webContents, (m) => this.onAudience(m)));
    this.cleanups.push(onBridge(this.presenter.webContents, (m) => this.onPresenter(m)));
  }

  get running(): boolean {
    return this.phase !== 'ended';
  }

  async start(): Promise<void> {
    if (this.mode === 'export') return this.startExport();
    const { origin } = this.host;
    const id = encodeURIComponent(this.slideId);
    this.applyLayout(false);
    const ready = new Promise<void>((resolve) => {
      this.readyResolve = resolve;
    });
    // The deadline covers loading too, so a stalled page cannot leave Play on "Starting…".
    let loadError: string | null = null;
    const loadFailed = (err: unknown) => {
      if (!/ERR_ABORTED/.test(String((err as Error)?.message ?? err))) loadError = String((err as Error)?.message ?? err);
    };
    this.audience.loadURL(`${origin}/s/${id}?p=${this.startIndex + 1}`).catch(loadFailed);
    this.presenter.loadURL(`${origin}/s/${id}/presenter`).catch(loadFailed);
    // Keeps Player controls from holding keyboard focus (see bridge.ts).
    this.audience.webContents.on('dom-ready', () => this.audience.webContents.send('osp:audience'));

    // open-slide has no URL that starts present mode; its Return shortcut does
    // (slide.tsx). Repeat until the Player is mounted; Return does nothing in
    // the Player itself, so extra presses are harmless.
    const keyTimer = setInterval(() => {
      if (this.present.active || !this.running || this.audience.webContents.isLoading()) return;
      this.audience.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Return' });
      this.audience.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Return' });
    }, START_KEY_INTERVAL_MS);
    const failed = new Promise<'failed'>((resolve) => {
      const check = setInterval(() => {
        if (loadError || !this.running) {
          clearInterval(check);
          resolve('failed');
        }
      }, 200);
      void ready.then(() => clearInterval(check));
    });
    const timeout = new Promise<'timeout'>((resolve) => setTimeout(() => resolve('timeout'), READY_TIMEOUT_MS));
    const result = await Promise.race([ready.then(() => 'ready' as const), timeout, failed]);
    clearInterval(keyTimer);
    if (!this.running) return;
    if (result === 'failed') {
      this.end(`The slides could not be loaded (${loadError}).`);
      return;
    }
    if (result === 'timeout') {
      this.end('The slides did not start within 20 seconds.');
      return;
    }
    this.begin();
  }

  // An export: load its page and bring it to the deck window's page.
  private async startExport(): Promise<void> {
    this.applyLayout(false);
    this.audience.webContents.on('dom-ready', () => this.audience.webContents.send('osp:audience'));
    let loadError: string | null = null;
    const load = this.audience.loadURL(`${this.host.origin}/`).catch((err: unknown) => {
      if (!/ERR_ABORTED/.test(String((err as Error)?.message ?? err))) loadError = String((err as Error)?.message ?? err);
    });
    const timeout = new Promise<'timeout'>((resolve) => setTimeout(() => resolve('timeout'), READY_TIMEOUT_MS));
    if ((await Promise.race([load, timeout])) === 'timeout') loadError = 'it did not load within 20 seconds';
    if (!this.running) return;
    if (loadError) {
      this.end(`The slides could not be loaded (${loadError}).`);
      return;
    }
    this.exportIndex = await this.audience.webContents.executeJavaScript(stepExportJs(this.startIndex), true).catch(() => 0);
    if (!this.running) return;
    // Its page, for the deck window when the show ends.
    const poll = setInterval(() => {
      if (this.audience.isDestroyed()) return;
      void this.audience.webContents
        .executeJavaScript(exportPageJs, true)
        .then((i: number) => {
          this.exportIndex = i;
        })
        .catch(() => {});
    }, 400);
    this.cleanups.push(() => clearInterval(poll));
    this.begin();
  }

  private exportIndex = 0;
  // An export's black or white screen (OSP's own: the page has none).
  private cover: 'black' | 'white' | null = null;

  private toggleCover(mode: 'black' | 'white') {
    this.cover = this.cover === mode ? null : mode;
    const color = this.cover === 'white' ? '#fff' : '#000';
    void this.audience.webContents
      .executeJavaScript(
        `(() => { let d = document.getElementById('osp-cover'); if (${this.cover === null}) { d?.remove(); return; } if (!d) { d = document.createElement('div'); d.id = 'osp-cover'; d.style.cssText = 'position:fixed;inset:0;z-index:2147483646'; document.documentElement.append(d); } d.style.background = '${color}'; })()`,
        true,
      )
      .catch(() => {});
  }

  // Keys in an export's slides window (also the ones the other windows send
  // here): its page knows arrows, Space, Page Up/Down, Home and End; OSP adds
  // the clicker keys and the black and white screen.
  private onExportKey(event: Electron.Event, input: Electron.Input) {
    if (input.meta || input.control || input.alt || input.type !== 'keyDown') return;
    const key = normalizeKey(input.key);
    const once = (fn: () => void) => {
      event.preventDefault();
      if (!input.isAutoRepeat) fn();
    };
    const arrow = (keyCode: 'Right' | 'Left') => {
      event.preventDefault();
      const wc = this.audience.webContents;
      wc.sendInputEvent({ type: 'keyDown', keyCode });
      wc.sendInputEvent({ type: 'keyUp', keyCode });
    };
    switch (key) {
      case 'Enter':
      case 'MediaTrackNext':
        return arrow('Right');
      case 'Backspace':
      case 'MediaTrackPrevious':
        return arrow('Left');
      case '.':
      case 'b':
        return once(() => this.toggleCover('black'));
      case ',':
      case 'w':
        return once(() => this.toggleCover('white'));
      case 'Escape':
        return once(() => (this.cover ? this.toggleCover(this.cover) : this.end()));
      case 'x':
        return once(() => this.swap());
      case 'p':
      case 'F5':
        event.preventDefault();
        return;
      default:
        return;
    }
  }

  private begin() {
    this.phase = 'running';
    this.blocker = powerSaveBlocker.start('prevent-display-sleep');
    const onDisplays = () => this.scheduleLayout();
    screen.on('display-added', onDisplays);
    screen.on('display-removed', onDisplays);
    screen.on('display-metrics-changed', onDisplays);
    this.cleanups.push(() => {
      screen.off('display-added', onDisplays);
      screen.off('display-removed', onDisplays);
      screen.off('display-metrics-changed', onDisplays);
    });
    for (const wc of this.host.deckContents()) {
      const handler = (e: Electron.Event, input: Electron.Input) => this.onKey('deck', e, input);
      wc.on('before-input-event', handler);
      this.cleanups.push(() => {
        if (!wc.isDestroyed()) wc.off('before-input-event', handler);
      });
    }
    this.applyLayout(true);
  }

  private checkReady() {
    if (this.phase !== 'starting') return;
    // Both windows must run: the audience Player and open-slide's presenter page.
    if (this.present.active && !this.present.warming && this.state && this.presenterMounted) {
      this.readyResolve?.();
      this.readyResolve = null;
    }
  }

  private presenterMounted = false;

  private onAudience(msg: BridgeMsg) {
    if (msg.kind === 'presenter-mounted') {
      this.presenterMounted = true;
      this.checkReady();
    } else if (msg.kind === 'typing') {
      this.typing.audience = msg.active;
    } else if (msg.kind === 'state') {
      this.state = msg.state;
      this.slideId = msg.slideId;
      this.checkReady();
    } else if (msg.kind === 'present') {
      const wasActive = this.present.active;
      this.present = { active: msg.active, warming: msg.warming };
      // The Player left present mode on its own (Esc on the last overlay,
      // or its Exit button): the talk is over.
      if (this.phase === 'running' && wasActive && !msg.active) this.end();
      this.checkReady();
    } else if (msg.kind === 'route' && msg.slideId) {
      this.slideId = msg.slideId;
    }
  }

  // Per window: a text field or menu has the keys (see bridge.ts).
  private typing = { audience: false, presenter: false, deck: false };

  private onPresenter(msg: BridgeMsg) {
    // The presenter page sends its own commands on open-slide's channel; the
    // audience bridge reports the resulting state.
    if (msg.kind === 'typing') this.typing.presenter = msg.active;
    else if (msg.kind === 'presenter-mounted') {
      this.presenterMounted = true;
      this.checkReady();
    }
  }

  command(cmd: Record<string, unknown>) {
    sendCommand(this.audience.webContents, cmd);
  }

  // Mirrors open-slide's jump input (typed digits + Return, 1.2 s idle flush)
  // so clicker Return/Backspace only navigate when no page number is pending.
  private digits = 0;
  private lastDigitAt = 0;

  private digitPending(input: Electron.Input): boolean {
    if (Date.now() - this.lastDigitAt > 1200) this.digits = 0;
    const pending = this.digits > 0;
    if (input.type === 'keyDown' && !input.meta && !input.control && !input.alt) {
      if (/^[0-9]$/.test(input.key)) {
        this.digits++;
        this.lastDigitAt = Date.now();
      } else if (input.key === 'Enter' || input.key === 'Escape' || input.key === ' ') {
        this.digits = 0;
      } else if (input.key === 'Backspace' && this.digits > 0) {
        this.digits--;
      }
    }
    return pending;
  }

  private onKey(role: WindowRole, event: Electron.Event, input: Electron.Input) {
    if (this.phase !== 'running') return;
    if (role !== 'deck' && this.typing[role]) return;
    if (this.mode === 'export') {
      if (role === 'audience') return this.onExportKey(event, input);
      // Everything goes to the slides window, where onExportKey handles it.
      if (input.meta || input.control || input.alt) return;
      event.preventDefault();
      if (input.type === 'keyDown') this.forwardKey(input);
      return;
    }
    // An overview, help or text field is open in the audience window: there
    // it gets every key, OSP's own included, so the other windows send it all.
    if (role !== 'audience' && this.typing.audience && !input.meta && !input.control && !input.alt) {
      event.preventDefault();
      if (input.type === 'keyDown') this.forwardKey(input);
      return;
    }
    const pending = role === 'audience' ? this.digitPending(input) : false;
    const action = showAction(role, input as KeyInput, pending);
    if (action === 'pass') return;
    event.preventDefault();
    switch (action) {
      case 'next':
        return this.command({ type: 'next' });
      case 'prev':
        return this.command({ type: 'prev' });
      case 'black':
        return this.command({ type: 'toggle-blackout', mode: 'black' });
      case 'white':
        return this.command({ type: 'toggle-blackout', mode: 'white' });
      case 'swap':
        return this.swap();
      case 'toggle-presenter':
        return this.togglePresenter();
      case 'forward':
        return this.forwardKey(input);
      default:
        return;
    }
  }

  // Replays a key from the presenter view or the deck window in the audience
  // window. It passes through onKey('audience') there like a key pressed in
  // that window, so every window reacts the same.
  // An open overview, help or text field there gets the key, as it would there.
  private forwardKey(input: Electron.Input) {
    const wc = this.audience.webContents;
    if (wc.isDestroyed()) return;
    const keyCode = inputKeyCode(input.key);
    const modifiers: ('shift' | 'isautorepeat')[] = [];
    // A digit or sign is already resolved by the keyboard layout (Shift+5 is
    // "5" on a French keyboard); Electron would turn Shift+5 into "%".
    if (input.shift && !(input.key.length === 1 && !/[a-z]/i.test(input.key))) modifiers.push('shift');
    if (input.isAutoRepeat) modifiers.push('isautorepeat');
    wc.sendInputEvent({ type: 'keyDown', keyCode, modifiers });
    if (input.key.length === 1) wc.sendInputEvent({ type: 'char', keyCode, modifiers });
    wc.sendInputEvent({ type: 'keyUp', keyCode, modifiers });
  }

  swap() {
    if (this.phase !== 'running' || this.windowed) return;
    if (displays().length >= 2) this.swapped = !this.swapped;
    else if (this.mode === 'export') return;
    else this.singleView = this.singleView === 'audience' ? 'presenter' : 'audience';
    this.applyLayout(true);
  }

  // The user picked other displays: they apply as picked, not swapped.
  // Only turning the presenter view on or off keeps an X swap.
  displaysPicked(keepSwap = false) {
    if (this.windowed) return;
    if (!keepSwap) this.swapped = false;
    this.presenterHidden = this.mode === 'export' || !presenterViewOn();
    if (this.phase === 'running') this.applyLayout(true);
  }

  togglePresenter() {
    if (this.phase !== 'running' || this.mode === 'export') return;
    if (this.windowed || displays().length >= 2) this.presenterHidden = !this.presenterHidden;
    else this.singleView = this.singleView === 'audience' ? 'presenter' : 'audience';
    this.applyLayout(true);
  }

  private scheduleLayout() {
    if (this.layoutTimer) clearTimeout(this.layoutTimer);
    // Display changes arrive in bursts while macOS rearranges screens.
    this.layoutTimer = setTimeout(() => {
      this.layoutTimer = null;
      // Windows stay where the user put them; macOS moves them off a display that is gone.
      if (this.phase === 'running' && !this.windowed) this.applyLayout(true);
    }, 300);
  }

  private place(win: BrowserWindow, rect: Electron.Rectangle, onTop: boolean) {
    if (win.isDestroyed()) return;
    if (onTop) win.setAlwaysOnTop(true, 'screen-saver');
    else win.setAlwaysOnTop(false);
    win.setBounds(rect);
  }

  // What the show's placement depends on, so a display menu opened from any
  // deck window sees the same roles as the running show.
  // Uses the deck display from the last placement: moving the deck window
  // during the show does not move the show.
  layoutBasis() {
    return { ...(this.placedFrom ?? this.currentBasis()), swapped: this.swapped };
  }

  private currentBasis() {
    const deckBounds = this.host.deckWindow.isDestroyed() ? null : this.host.deckWindow.getBounds();
    return {
      deckDisplayId: deckBounds ? screen.getDisplayMatching(deckBounds).id : null,
      primaryId: screen.getPrimaryDisplay().id,
    };
  }

  private applyLayout(visible: boolean) {
    if (this.windowed) return this.applyWindowed(visible);
    this.placedFrom = this.currentBasis();
    const layout = computeLayout(displays(), { ...this.layoutBasis(), choice: displayChoice() });
    if (!layout) return;
    if (layout.kind === 'dual') {
      this.place(this.audience, layout.audience.bounds, true);
      this.place(this.presenter, layout.presenter.workArea, false);
      if (!visible) return;
      reveal(this.audience);
      if (this.presenterHidden) this.presenter.hide();
      else this.presenter.showInactive();
      // Keys go to the Player, and its cursor hiding needs a focused window.
      focus(this.audience);
      return;
    }
    const { display } = layout;
    const front = this.singleView === 'audience' ? this.audience : this.presenter;
    const back = front === this.audience ? this.presenter : this.audience;
    this.place(front, display.bounds, true);
    this.place(back, display.bounds, false);
    if (!visible) return;
    back.hide();
    reveal(front);
    focus(front);
  }

  // Play in Window: the slides open in a 16:9 window on the deck window's
  // display, the presenter view (P) on the display it would use full screen.
  private applyWindowed(visible: boolean) {
    const list = displays();
    const basis = this.currentBasis();
    const home = list.find((d) => d.id === basis.deckDisplayId) ?? list[0];
    if (!home) return;
    if (!visible) {
      this.audience.setBounds(centeredWindow(home.workArea, 16 / 9, 0.7));
      return;
    }
    if (!this.audience.isVisible()) {
      reveal(this.audience);
      focus(this.audience);
    }
    if (this.presenterHidden) {
      if (!this.presenter.isVisible()) return;
      this.presenter.hide();
      focus(this.audience);
      return;
    }
    if (!this.presenterPlaced) {
      const layout = computeLayout(list, { ...basis, swapped: false, choice: displayChoice() });
      const where = layout?.kind === 'dual' ? layout.presenter : home;
      this.presenter.setBounds(centeredWindow(where.workArea, 16 / 10, 0.8));
      this.presenterPlaced = true;
    }
    reveal(this.presenter);
    focus(this.presenter);
  }

  end(error?: string) {
    if (this.phase === 'ended') return;
    const wasRunning = this.phase === 'running';
    this.phase = 'ended';
    this.readyResolve?.();
    if (this.layoutTimer) clearTimeout(this.layoutTimer);
    if (this.blocker !== null && powerSaveBlocker.isStarted(this.blocker)) powerSaveBlocker.stop(this.blocker);
    for (const c of this.cleanups.splice(0)) c();
    const finish = () => {
      for (const win of [this.audience, this.presenter]) if (!win.isDestroyed()) win.destroy();
      const last =
        this.mode === 'export' ? { slideId: this.slideId, index: this.exportIndex } : this.state ? { slideId: this.slideId, index: this.state.index } : null;
      this.host.onEnded(wasRunning || !error ? last : null, error);
    };
    // An export's page is only known to its page: read it once more (a key
    // pressed just before Esc), out of sight, then close.
    if (this.mode === 'export' && wasRunning && !this.audience.isDestroyed()) {
      for (const win of [this.audience, this.presenter]) if (!win.isDestroyed()) win.hide();
      const read = this.audience.webContents.executeJavaScript(exportPageJs, true).then(
        (i: number) => {
          this.exportIndex = i;
        },
        () => {},
      );
      void Promise.race([read, new Promise((r) => setTimeout(r, 500))]).then(finish);
      return;
    }
    finish();
  }
}
