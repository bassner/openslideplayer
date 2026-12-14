<div align="center">

<img src="build/icon.png" width="128" height="128" alt="OpenSlidePlayer icon">

# OpenSlidePlayer

**Present [open-slide](https://github.com/open-slide/open-slide) decks on your Mac like Keynote.**<br>
Drop a zip or a folder on the app and press Play.

[![Latest release](https://img.shields.io/github/v/release/bassner/openslideplayer?label=release)](https://github.com/bassner/openslideplayer/releases/latest)
[![macOS 13.5+ on Apple Silicon](https://img.shields.io/badge/macOS-13.5%2B%20%C2%B7%20Apple%20Silicon-000?logo=apple)](#install)
[![Homebrew](https://img.shields.io/badge/Homebrew-bassner%2Ftap-FBB040?logo=homebrew&logoColor=white)](#install)
[![License: AGPL-3.0](https://img.shields.io/github/license/bassner/openslideplayer)](LICENSE)

[Install](#install) · [Open a deck](#open-a-deck) · [Present](#present) · [Known limits](#known-limits)

<br>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/deck-dark.png">
  <img src="docs/images/deck-light.png" width="800" alt="An open-slide deck open in OpenSlidePlayer, with the Play button in the toolbar">
</picture>

</div>

## Features

- No Node, no terminal, no `npm install`. OpenSlidePlayer (OSP) brings its own open-slide and Node.js. You get the normal open-slide view in a window.
- Press **Play**: the slides go fullscreen on the projector, and your laptop shows the notes, the next slide and a timer. If the projector is unplugged during the talk, the show moves to the remaining display and stays on the same slide.
- Most decks need no install. A deck you opened once opens again at once, also without internet. Slides that load things from the web, like fonts, videos or embeds, still need it during the talk.
- OSP works on a copy and never changes your zip or folder. open-slide's editor and agent panel are switched off, so nobody changes the deck by accident during a talk.
- When you change the original while the deck is open, a bar offers **Update**, and OSP shows the new version on the same page.
- OSP tells you when a new version of the app is out and downloads it only after you agree.

## Install

With [Homebrew](https://brew.sh):

```bash
brew install --cask bassner/tap/openslideplayer
```

Or download `OpenSlidePlayer-<version>-arm64.dmg` from the [latest release](https://github.com/bassner/openslideplayer/releases/latest), open it and drag **OpenSlidePlayer** to **Applications**.

Apple Silicon Macs with macOS 13.5 or later.

### Updates

OSP checks for a new release 2 minutes after it starts and then every 6 hours (one request to GitHub). When there is one, the welcome window shows it with its size and a link to what is new, and the menu shows **OpenSlidePlayer → Update to …**. Nothing is downloaded until you choose **Download and Install**; **Later** hides that version until you check again. The welcome window shows the download progress, then OSP checks the update: the download must match the SHA-512 in the release, and macOS checks that the new app is signed by the same developer. Then choose **Restart Now** (or **OpenSlidePlayer → Restart to Update**); if you do not restart, the update installs the next time you quit OSP. Updating is not available during a show. **OpenSlidePlayer → Check for Updates…** checks at once and shows the answer in the welcome window. Homebrew leaves updates to the app.

## Open a deck

Any of these works:

- Drop the `.zip` or folder on the welcome window, on a deck window, or on the Dock icon.
- **File → Open…** (⌘O).
- In Finder: right-click the zip or folder → **Open With → OpenSlidePlayer**. OSP is never made the default app for zips.
- Click a deck in the **Recent decks** list of the welcome window.

<p align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/welcome-dark.png">
  <img src="docs/images/welcome-light.png" width="540" alt="The OpenSlidePlayer welcome window with the Open Deck button, a drop area and the list of recent decks">
</picture>
</p>

The first time you open a deck, OSP asks once whether you trust it: a deck is a small program. The answer belongs to the zip file or folder: when it changes, or you open it again, OSP does not ask again.

What OSP fixes for you:

- Finds the deck anywhere inside the zip or folder (wrapper folders, `__MACOSX`, `.DS_Store` are ignored). If there are several decks, it asks which one.
- Works on a copy in its own folder. Your original zip or folder is never changed.
- Watches the original while the deck is open. When it changes, a bar under the toolbar offers **Update**: OSP opens the changed original in the same window, on the same page. During a show the bar waits until the show ends.
- Drops `node_modules` from other computers, build caches (`.vite`, `dist`, `.next`, …) and leftover settings that would stop open-slide.
- Installs packages only when the slides import something extra. Most decks need no install and open offline. When an install is needed, OSP uses the package manager of the lockfile (npm, pnpm, yarn). If the lockfile is broken, it tries once without it and tells you.
- Remembers every deck it prepared. Opening the same deck again is instant and works without internet.

If something goes wrong, the window shows a short reason, **Try Again** and **Copy Log**.

## Present

Press **Play** in the toolbar, **⌥⌘P**, or **F5** (from the first page) / **Shift+F5** (from the current page).

| Setup | What you see |
|---|---|
| Laptop + projector | Slides fullscreen on the projector, presenter view on the laptop. |
| One display | Slides fullscreen. **P** switches to the presenter view and back. |
| Projector plugged in or out during the talk | The show moves to the remaining display and stays on the same slide. |
| **Play in Window** (the arrow next to **Play**, or the **Play** menu) | Slides in a normal window you can move and resize, for example to share only that window in a video call. **P** opens the presenter view as a second window. |

With more than two displays, OSP puts the slides on the largest external display and the presenter view on the laptop. To choose other displays, click **2 displays** (or 3, 4, …) in the toolbar and pick the display for the slides and for the presenter view, also during a show. OSP remembers the choice and uses it whenever those displays are connected; **Choose Automatically** goes back to the rule. **X** swaps the two during the show. To present without the presenter view, choose **No Presenter View** in the same menu; **P** still shows it during the show.

The keys work no matter which OSP window is in front:

| Key | Action |
|---|---|
| → ↓ Space PageDown Return | Next (reveals steps first) |
| ← ↑ PageUp Backspace | Back |
| Home / End | First / last page |
| B or . | Black screen (again to return) |
| W or , | White screen |
| X | Swap displays (slides ↔ presenter view), full screen only |
| P | Show or hide the presenter view |
| 1 2 3 … Return | Jump to that page |
| O / L / H | Overview / laser pointer / help (open-slide) |
| Esc | Lift a black screen, else end the show |
| ⌘W | End the show |

Presentation clickers work out of the box: they send the keys above (PageDown/PageUp, B or ., F5 and Esc for start/stop).

During a show the slides window has a black background, keeps 16:9, hides the cursor after 2 seconds, and the display does not go to sleep. Only the slides window plays sound; the presenter view and the deck window stay silent.

Keys the deck itself uses (for example **V** for a backup video) work from every window: OSP sends keys pressed in the presenter view or the deck window to the slides. During a show OSP holds back **C**, **E** and **I** (open-slide's editor keys), so a deck cannot use them as its own keys then.

When the show ends, the deck window shows the page you stopped on.

## Builds and HTML exports

OSP also opens decks that open-slide already turned into files. Open them like a deck: the folder, a zip of it, or the `.html` file.

| What | How it plays |
|---|---|
| A build (`open-slide build`, the `dist` folder) | Like a deck, with the presenter view and notes. It shows open-slide's own sidebar, because OSP cannot change a compiled build. Nothing is installed. |
| An HTML export (**Export as HTML**: an `.html` file, or a zip with the page and its `assets` folder) | Only the slides, with a **Note** in the toolbar: no presenter view, no notes, no overview or laser pointer, no interactive slides (an export holds fixed pages). Arrows, Space, Page Up/Down, Home, End, Return, Backspace, black and white screen and Esc work from every window. |

A folder that holds a deck and its `dist` folder opens as the deck. A build must come from open-slide 2.0.0 to 2.6.0 and be made for the site root (the default). If you have the deck itself, open that: it is the only way to get everything.

## A workspace with several presentations

An open-slide workspace can hold several presentations (`slides/<name>/`).

- With one presentation, OSP opens it directly.
- With several, OSP shows open-slide's overview. The toolbar shows which presentation is open; click its name to switch.
- **Play** plays the presentation that is open. On the overview, Play asks which one.
- OSP remembers where you were and opens the deck there next time.

## Known limits

- OSP only presents. open-slide's editor, comments, design panel and agent panel are switched off, and OSP blocks every change to the deck. Notes show below the slide but cannot be edited. To change a deck, edit the original and choose **Update** in the bar that appears.
- A deck from the recent list opens as it was when you last opened the original; OSP watches for changes only while it is open. After changing the original while the deck was closed, open the original again (drop it on the app or use **File → Open…**).
- Decks that import extra packages need the internet the first time they are opened.
- During a show, keys always go to the slides, also when a slide embeds another page (a live demo, a video player). Typing into a text field inside such an embedded page does not work during a show.
- Things a slide loads from the internet while it runs (web fonts, images, videos, embeds, APIs) need the internet during the talk, just like in a browser.
- A deck that shows a live demo from another computer on your network (for example `http://10.20.0.5:8080`) needs macOS's **Local Network** permission. OSP asks for it when such a deck opens, so the question comes before the talk, not on stage. Answer **Allow**. You can change it later in System Settings → Privacy & Security → Local Network.
- Decks made with bun are installed with npm (bun is not bundled).
- Each OSP version supports a fixed range of open-slide versions: this one ships open-slide 2.6.0 and supports 2.0.0 to 2.6.0 (`src/main/support.ts`). A deck that asks for another version in that range installs and runs its own version, which needs the internet the first time. A deck for a newer open-slide 2 opens with a warning (**Note** in the toolbar). A deck made for open-slide 1 runs with the open-slide 2.6.0 OSP ships, because open-slide's [migration guide](https://open-slide.dev/docs/migrate-to-v2) says slides made for version 1 need no changes; it opens with a **Note**, and a slide that uses React features removed in React 19 shows an error. Decks for open-slide 0.x, or for another major version, do not open.
- If OSP is force-quit during a package install, that install can keep running until it finishes.
- A clicker only reaches OSP while OSP is the active app.
- Multi-display behavior was tested with virtual displays. Test once with your real projector before a talk.

## Development

```bash
npm install
npm run fetch-node     # downloads Node.js 26 LTS (SHA-256 checked) + corepack into vendor/
npm run dev            # build and start
npm test               # unit tests
npm run typecheck
npm run pack           # signed .app in release/
npm run dist           # signed .dmg in release/
```

End-to-end tests drive the packaged app on two [BetterDisplay](https://betterdisplay.pro) virtual screens named `OSP-Test-Laptop` and `OSP-Test-Projector`, so they never cover the real screen:

```bash
npx playwright test   # builds the test decks in a temp folder (needs internet), deletes everything afterwards
```

Release (signed, notarized, published on GitHub, cask updated in [bassner/homebrew-tap](https://github.com/bassner/homebrew-tap)):

```bash
# set "version" in package.json, commit, push
scripts/release.sh            # builds and checks everything, publishes nothing
scripts/release.sh --publish  # then: tag, GitHub release, Homebrew cask
```

It needs the Developer ID certificate in the keychain, a `notarytool` keychain profile (`NOTARY_PROFILE`, made once with `xcrun notarytool store-credentials`) and `gh` logged in.

How it works, with references into open-slide's source: [docs/how-it-works.md](docs/how-it-works.md).

## License

OpenSlidePlayer is free software under the [GNU Affero General Public License 3.0](LICENSE) (AGPL-3.0-only).

OSP is not made by or affiliated with the open-slide project. It ships the `@open-slide/core` package (MIT, © 2026 Yiwei Ho) with its editor and agent panel switched off (`scripts/patch-open-slide.mjs`), Electron, Node.js and other open-source packages under their own licenses. The app lists all of them in **Help → Third-Party Licenses** (`THIRD-PARTY-NOTICES.txt`, made by `npm run build`).
