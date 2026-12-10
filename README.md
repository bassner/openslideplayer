<img src="build/icon.png" width="96" height="96" alt="">

# OpenSlidePlayer (OSP)

Open any [open-slide](https://github.com/open-slide/open-slide) deck like a normal Mac app and present it like Keynote.
Drop a `.zip` or a folder on the app. You get the normal open-slide view in a window. Press **Play**: slides go fullscreen on the projector, the presenter view (notes, next slide, timer) on your laptop.

No Node, no terminal, no `npm install`. OSP brings its own open-slide and Node.js.

## Install

1. Open `OpenSlidePlayer-<version>-arm64.dmg` and drag **OpenSlidePlayer** to **Applications**.
2. Start it from Applications. (A build that is not notarized: right-click the app → **Open** the first time.)

Apple Silicon Macs only.

## Open a deck

Any of these works:

- Drop the `.zip` or folder on the welcome window, on a deck window, or on the Dock icon.
- **File → Open…** (⌘O).
- In Finder: right-click the zip or folder → **Open With → OpenSlidePlayer**. OSP is never made the default app for zips.
- Click a deck in the **Recent** list of the welcome window.

The first time you open a deck, OSP asks once whether you trust it: a deck is a small program.

What OSP fixes for you:

- Finds the deck anywhere inside the zip or folder (wrapper folders, `__MACOSX`, `.DS_Store` are ignored). If there are several decks, it asks which one.
- Works on a copy in its own folder. Your original zip or folder is never changed.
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

The keys work no matter which OSP window is in front:

| Key | Action |
|---|---|
| → ↓ Space PageDown Return | Next (reveals steps first) |
| ← ↑ PageUp Backspace | Back |
| Home / End | First / last page |
| B or . | Black screen (again to return) |
| W or , | White screen |
| X | Swap displays (slides ↔ presenter view) |
| P | Show or hide the presenter view |
| 1 2 3 … Return | Jump to that page |
| O / L / H | Overview / laser pointer / help (open-slide) |
| Esc | Lift a black screen, else end the show |

Presentation clickers work out of the box: they send the keys above (PageDown/PageUp, B or ., F5 and Esc for start/stop).

During a show the slides window has a black background, keeps 16:9, hides the cursor after 2 seconds, and the display does not go to sleep. Only the slides window plays sound; the presenter view and the deck window stay silent.

Keys the deck itself uses (for example **V** for a backup video) work from every window: OSP sends letter keys pressed in the presenter view or the deck window to the slides. open-slide's editor keys (**C** comments, **E** edit, **I** inspector, **A** agent) do nothing during a show, so a stray key cannot switch the slides into the editor. A deck cannot use C, E or I as its own keys during a show.

When the show ends, the deck window shows the page you stopped on.

## A workspace with several presentations

An open-slide workspace can hold several presentations (`slides/<name>/`).

- With one presentation, OSP opens it directly.
- With several, OSP shows open-slide's overview. The toolbar shows which presentation is open; click its name to switch.
- **Play** plays the presentation that is open. On the overview, Play asks which one.
- OSP remembers where you were and opens the deck there next time.

## Known limits

- Edits made in the app (visual editor, notes, comments) are saved in OSP's copy of the deck, not in your original zip or folder. **File → Show Prepared Decks in Finder** shows that copy.
- Decks that import extra packages need the internet the first time they are opened.
- During a show, keys always go to the slides, also when a slide embeds another page (a live demo, a video player). Typing into a text field inside such an embedded page does not work during a show.
- Things a slide loads from the internet while it runs (web fonts, images, videos, embeds, APIs) need the internet during the talk, just like in a browser.
- A deck that shows a live demo from another computer on your network (for example `http://10.20.0.5:8080`) needs macOS's **Local Network** permission. OSP asks for it when such a deck opens, so the question comes before the talk, not on stage. Answer **Allow**. You can change it later in System Settings → Privacy & Security → Local Network.
- Decks made with bun are installed with npm (bun is not bundled).
- A deck that asks for a different open-slide version than OSP ships (2.6.0) installs and runs its own version. That needs the internet the first time.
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

Notarized release (uses a `notarytool` keychain profile, made once with `xcrun notarytool store-credentials`):

```bash
npm run pack                                                     # signed .app
ditto -c -k --keepParent release/mac-arm64/OpenSlidePlayer.app /tmp/osp.zip
xcrun notarytool submit /tmp/osp.zip --keychain-profile "$NOTARY_PROFILE" --wait
xcrun stapler staple release/mac-arm64/OpenSlidePlayer.app
npx electron-builder --mac dmg --arm64 --prepackaged release/mac-arm64/OpenSlidePlayer.app -c.mac.identity=null -c.mac.notarize=false
codesign --sign "Developer ID Application: Patrick Bassner (Z64428558B)" --timestamp release/OpenSlidePlayer-0.1.0-arm64.dmg
xcrun notarytool submit release/OpenSlidePlayer-0.1.0-arm64.dmg --keychain-profile "$NOTARY_PROFILE" --wait
xcrun stapler staple release/OpenSlidePlayer-0.1.0-arm64.dmg
```

(electron-builder's own `APPLE_KEYCHAIN` + `APPLE_KEYCHAIN_PROFILE` route did not find this profile, so the steps run by hand.)
