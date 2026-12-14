# How OpenSlidePlayer works

This page explains how OpenSlidePlayer (OSP) runs open-slide decks, with references into open-slide's source.
Source read: `open-slide/open-slide` at commit `94bd950` (2026-12-04), `@open-slide/core` 2.6.0, `@open-slide/cli` 2.0.1. Paths are relative to that repository unless they start with `src/` (OSP's own code).

## Words

open-slide uses some words differently from Keynote:

| open-slide word | What it is | Word used here |
|---|---|---|
| workspace | the folder with `package.json`, `open-slide.config.ts` and `slides/` | **workspace** (what people send as "a deck") |
| slide / `slideId` | one folder `slides/<id>/index.tsx`, a whole talk | **presentation** |
| page | one entry of the `export default [...]` array | **page** (one Keynote slide) |

A workspace can hold several presentations. Play shows one of them.

## How open-slide starts a workspace

The CLI is `node_modules/@open-slide/core/bin.js` → `dist/cli/bin.js` (`packages/core/src/cli/run.ts`).

| Command | What it does | Source |
|---|---|---|
| `open-slide dev [--port N] [--host H] [--no-skills-check]` | Vite dev server with the full UI (editor, agent panel, comments) | `cli/dev.ts` |
| `open-slide build [--out-dir D]` | static site in `dist/` | `cli/build.ts` |
| `open-slide preview` | serves `dist/` with Vite preview | `cli/preview.ts` |

Facts OSP depends on:

- `dev` normally starts a second process for in-app updates. With `OPEN_SLIDE_DEV_SUPERVISED=1` and an IPC channel it runs as one process, sends `{type:'open-slide:listening', port}` over IPC when it is ready, and exits on IPC `disconnect`, so it ends with its parent (`cli/dev.ts:39-70`, `supervision.ts`). Exit code `52` means "restart me".
- `OPEN_SLIDE_CACHE_DIR` moves Vite's cache out of the core package. Without it, Vite writes into `node_modules/@open-slide/core/node_modules/.vite`.
- `OPEN_SLIDE_MANAGED_CORE=1` sets `base: '/'` (`vite/config.ts:78`).
- `preflight.ts`: if the workspace's own `package.json` still lists `vite` (left over from version 1), `dev` and `build` stop with an error.
- `open-slide.config.ts` is loaded with Vite's `loadConfigFromFile`, so it runs Node code from the workspace when the server starts (`vite/open-slide-plugin.ts:319`).
- The core maps `@open-slide/core` in slides to the core that serves them (`vite/config.ts:96`). Slides always render on the running core.
- With one broken presentation in a workspace, `build` fails for the whole workspace. `dev` still serves the other presentations and shows its own error screen for the broken one.
- A `node_modules` folder holds binaries for one platform (`@rolldown/binding-darwin-arm64`, `lightningcss-darwin-arm64`, `@tailwindcss/oxide-darwin-arm64`, `fsevents`). A `node_modules` made on Linux, Windows or an Intel Mac cannot run on an Apple Silicon Mac.
- The core needs Node `^20.19.0 || >=22.12.0` (`packages/core/package.json`, `engines`).

## What OSP does with a deck

- **Finding the workspace.** A `package.json` that lists `@open-slide/core` in `dependencies` or `devDependencies` marks the root (the same rule as open-slide's desktop app, `apps/desktop/src/main/workspace.ts:84`). Without a `package.json`, `open-slide.config.ts` or `slides/*/index.tsx` marks it. OSP skips `node_modules`, `__MACOSX` and dot folders. One match is the root; with several, OSP asks which one.
- **Which core runs it.** OSP ships one `@open-slide/core` and runs every workspace with it. It installs packages only when the slides import something extra, or when the workspace asks for another open-slide version in the supported range; then it runs the workspace's own core. open-slide's desktop app does the same (`needsInstall()`, `workspace.ts:74`): it installs only when `package.json` lists a dependency other than `@open-slide/core`, `react`, `react-dom` and `@types/*`.
- **Runtime.** OSP bundles Node.js 26.15.0 with its npm and the `corepack` package 0.37.0 for pnpm and yarn (`scripts/fetch-node.mjs`). Node removed corepack in version 25. A `bin/` folder with `node`, `npm`, `pnpm` and `yarn` comes first on `PATH`, because install scripts call `node` through `PATH`. The dev server runs on the same Node (`src/main/server.ts`).
- **Package managers.** corepack downloads the pnpm or yarn version named in `packageManager`; this needs the internet the first time. The retry without the lockfile sets `COREPACK_ENABLE_STRICT=0`. Yarn Plug'n'Play decks get `nodeLinker: node-modules` in the copy. bun is not available through corepack, so decks made with bun are installed with npm. A leftover `vite` dependency is removed from the copy's `package.json`.
- **Dev server, not a static build.** One broken presentation does not stop the others, the deck window shows the normal open-slide view, and present mode and the presenter view work the same.
- **Editor off.** The dev server would let the page write edits, notes, comments and agent sessions into the copy. OSP sets open-slide's dev-mode checks in its app code to build values (`src/main/core-patch.ts`: at install and build for the bundled core, at deck start for a deck's own core). It also blocks every non-GET request to the dev server's `/__` endpoints (`src/main/security.ts`, `changesDeck`).
- **Player view.** The same patch makes a few small changes to open-slide's app so it looks like a player: the notes drawer below the slide is back, read-only; the sidebar has no open-slide logo, search field (it only opened the ⌘K menu) or version; Themes shows only when the deck has themes, and the Folders header and Draft only when it has folders; the ⌘K menu lists Themes and Draft only then too. Without folders and themes the overview has no sidebar; ⌘K still opens the menu. Each change finds one short piece of code and is skipped when that code is not there, so a new open-slide version only loses the change. The notes drawer comes back only when it can be made read-only.
- **Supported versions.** Each OSP version supports `SUPPORTED_MIN` (`src/main/support.ts`) up to the version it ships, all in one major version. A deck's own newer version of the same major runs with a notice. Older versions and other majors are refused before the install (range check) and again at every start (installed version), so a deck prepared by an earlier OSP is checked against the current range. open-slide before 1.14.0 never sends the `open-slide:listening` signal OSP waits for.
- **Decks made for open-slide 1** (their range allows only 1.x) run with the shipped core and a notice. open-slide's guide [migrate-to-v2](https://open-slide.dev/docs/migrate-to-v2) says slides made for version 1 need no changes, and everything 1.19.1 exports, 2.6.0 exports too. The running core maps `@open-slide/core` to itself and dedupes React, so the slides see React 19 even when the deck installed React 18.
- **Several presentations.** With one presentation, OSP opens `/s/<id>`. With several, it shows open-slide's overview; Play plays the presentation open in the window, and on the overview Play asks which one.

## Routes

`packages/core/src/app/app.tsx`:

| Route | Use |
|---|---|
| `/` (also `/themes`, `/assets`) | workspace home (list of presentations) |
| `/s/:slideId?p=N` | presentation view (the editor in dev). `p` counts from 1 (`slide.tsx:261`) |
| `/s/:slideId/presenter` | presenter view (current, next, notes, timer, clock) |
| `/s/:slideId/embed` | embeddable player |

No URL parameter starts present mode. Only `p` and `view` are read from the URL.

## Present mode

Keys on the presentation view, only when no modifier is held (`routes/slide.tsx:462-505`):

| Key | Effect |
|---|---|
| `F` | `present('fullscreen')`: the Player calls `element.requestFullscreen()` |
| `Enter` | `present('window')`: the Player fills the window |
| `P` | opens the presenter popup and `present('window')` |
| `O` overview, `D` design panel (dev), `A` agent panel (dev) | |

Player keys (`components/player.tsx:371-458`): → ↓ Space PageDown next (step-aware), ← ↑ PageUp back, Home, End, `B` black, `W` white, `O` overview, `L` laser, `H` or `?` help, `P` presenter popup, `Esc` lifts a black screen, else leaves present mode.

The Player already hides the cursor after 2 seconds (`IDLE_HIDE_MS`, `player.tsx:38`), letterboxes the 1920×1080 canvas in black, and handles black screens, step reveals and transitions. OSP uses all of that.

In `F` mode, leaving browser fullscreen (`fullscreenchange`) ends present mode (`player.tsx:289-293`). OSP therefore uses window mode and makes the Electron window fullscreen itself.

## Sync between slides and presenter view

`components/present/use-presenter-channel.ts`:

- `BroadcastChannel('open-slide:presenter:<slideId>')`, which connects only pages of the same origin in the same browser session.
- The Player is the source of truth. It sends `{type:'state', state}` on every change: `index, pageCount, blackout, startedAt, stepIndex, stepCount, pageTimes`.
- Commands it accepts: `next`, `prev`, `goto {index}` (counts from 0), `toggle-blackout {mode}`, `reset-timer`, `request-state`, `switch-slide {slideId}`.
- The presenter view sends `request-state` when it opens, then only commands. Its own keys: arrows, Space, PageUp, PageDown, B, W (`routes/presenter.tsx:134-160`).

To change the page from outside, a same-origin page posts a command on that channel. To read the page, it listens for `state` messages. The channel works between two separate Electron windows; no relay through the main process is needed.

`localhost:N` and `127.0.0.1:N` are different origins, so the channel and `localStorage` would not connect them. OSP uses `http://127.0.0.1:<port>` everywhere and keeps the port per workspace (`src/main/server.ts`, `meta.port`).

## Speaker notes

`export const notes: (string | undefined)[] = [...]` in `slides/<id>/index.tsx`, one entry per page, plain text (`skills/slide-authoring/SKILL.md:61-80`). An optional `export const durations` (seconds per page) feeds the presenter view's timer per page. The presenter view reads `slide.notes?.[index]` (`presenter.tsx:196`).

## How a show runs

1. The deck window shows `/s/<id>` from the local server, with OSP's toolbar and **Play** above it.
2. Play opens the slides window on `/s/<id>?p=<current page>` and sends the key `Return` (`webContents.sendInputEvent`; the key name must be `Return`, `Enter` does nothing), so the Player starts in window mode. Then the window goes fullscreen on the projector (`src/main/show.ts`).
3. The presenter view opens `/s/<id>/presenter` on the other display. open-slide's channel keeps both in sync. With one display, `P` shows the presenter view as a normal window. Displays the user picked in the toolbar win over the rule; OSP saves them in `displays.json` by id and name and finds a display again by name when macOS gives it a new id (`src/main/layout.ts`, `src/main/display-choice.ts`). **No Presenter View** in the same menu (saved in `presenter-view.json`) starts the show with the presenter view hidden.
   **Play in Window** uses normal windows instead: the slides in a 16:9 window on the deck window's display, the presenter view hidden until `P`. OSP does not move these windows when displays change, and the presenter window's close button only hides it.
4. Keys are read in every show window (`before-input-event`, `src/main/keys.ts`), so it does not matter which window has focus: the presenter view and the deck window send every key on to the slides window, where it runs as if pressed there (page numbers + Return, Esc, Home/End, the deck's own keys). ⌘W ends the show from every window. `X` swaps displays. `Esc` lifts a black screen, else ends the show, and the deck window shows the last page.
5. When a display is added or removed, OSP moves the windows (`display-added`, `display-removed`, `display-metrics-changed`). The page stays, because the slides window is moved, not reloaded.
6. On quit, OSP sends SIGTERM to the server and SIGKILL after 3 seconds. The IPC `disconnect` also ends the server when OSP crashes.

## Builds and HTML exports

When a zip or folder holds no workspace, OSP looks for what open-slide already turned into files (`src/main/static.ts`):

- **Build** (`open-slide build`): a folder whose `index.html` loads a module script that contains `open-slide:presenter:`. It is the whole open-slide app, compiled, with the editor left out (`import.meta.env.DEV` is false in a build). OSP reads what open-slide's Vite plugin compiled into the bundle: the presentation ids from `loadSlide`'s switch (the cases before `Slide not found: `), and the open-slide version and `build` settings from its config module. A build from outside the supported range, or made for another `base` than `/`, does not open; one with `showSlideUi: false` opens but cannot play (its Player has no controls and no presenter sync).
- **HTML export** (**Export as HTML**, `lib/export-html.ts`): an `.html` file with `class="os-stage"` and `id="os-frame"`, plus its `assets` folder when it has images. Each page is rendered once to fixed HTML, with a small script for arrows, Space, Page Up/Down, Home, End and steps. It has no notes and no presenter channel. OSP copies only the page and its `assets` folder.

OSP serves both itself on 127.0.0.1 (GET and HEAD only, inside the cached copy; a build's app routes get `index.html`). No package is installed and no open-slide server runs. The trust question is asked as for a deck, but with its own text and its own approval: approving a build or export at a path never counts for a deck at that path, whose code would run on the Mac.

A build plays like a workspace. An export plays in a show of its own kind (`Show` with `mode: 'export'`): only the slides window, ready when its page has loaded, brought to the deck window's page with its own keys (Home, then Page Down), and the deck window is brought to the last page afterwards. The other windows send every key to it; OSP turns Return and Backspace into arrows there and draws the black and white screen itself.

## Pitfalls found with real decks

| What happens | Source | What OSP does |
|---|---|---|
| open-slide's inspector listens for **I**, **C**, **E** and **V** also in present mode. **E** and **I** switch on the hidden editor, and after that the arrow keys stop moving the slides. | `components/inspector/inspector-provider.tsx:1636-1665` | During a show, C, E and I are held back in every window (`src/main/keys.ts`). V stays allowed: the inspector's V only switches to preview mode. |
| The slide route's own shortcuts (O, F, P, D, A) do nothing in play mode. | `routes/slide.tsx:457-461` | Nothing. |
| Decks register their own keys on `window` (for example V for a backup video). They work only in the window that has focus. | decks | Keys pressed in the presenter view or the deck window are sent to the slides window (`src/main/show.ts`, `forwardKey`). |
| A cross-origin `<iframe>` (a live demo or an embed) can take the keyboard focus in the slides window. Every key, also the clicker's, then goes into that page, and no `focusin` fires in the main page. | `document.activeElement` is the iframe right after the show starts | The slides window's preload takes the focus back on window blur and every 250 ms (`src/preload/bridge.ts`). |
| The presenter view also renders slides with videos. A video slide would play its sound in the slides window, the presenter preview and the deck window. | decks | The presenter view and the deck window are muted during a show. |
| `will-redirect` also fires for iframes. Blocking it there breaks embeds that redirect. | Electron docs (`isMainFrame`) | The local-only guard applies to the main frame only. |
| On the first run of a deck, Vite finds `@open-slide/core` late ("dependency optimized … reloading") and reloads every page. A show window that loads in that second can get two copies of React ("Invalid hook call"). | dev server log | Play waits until the deck page has loaded and Vite has been quiet for 1.5 seconds (`src/main/deck.ts`, `settle()`). Usually there is no wait. |
| macOS blocks an app's first connection to the local network until the user allows it (Apple TN3179). A deck with a live demo from another computer would trigger that question on stage. | TN3179 | `NSLocalNetworkUsageDescription` in Info.plist. When deck sources mention private IPv4 addresses or `.local` hosts, OSP sends one packet to `224.0.0.251:5353` when the deck opens, so macOS asks then (`src/main/lan.ts`). |
| The Player renders only the current page and preloads the next. The deck view renders all pages as thumbnails. | e2e tests | Tests check each page's content while that page is on screen. |
