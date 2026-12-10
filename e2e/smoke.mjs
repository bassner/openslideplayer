// Quick manual smoke run: node e2e/smoke.mjs <deck path> <out dir>
import { _electron as electron } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const [deck, out] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
const app = await electron.launch({
  args: [path.resolve('.')],
  env: {
    ...process.env,
    OSP_TEST: '1',
    OSP_USER_DATA: path.join(out, 'userdata'),
    OSP_TEST_PRESENTER_DISPLAY: 'OSP-Test-Laptop',
    OSP_TEST_AUDIENCE_DISPLAY: 'OSP-Test-Projector',
  },
});
const ev = (fn, arg) => app.evaluate(fn, arg);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
app.process().stdout.on('data', (d) => process.stdout.write(`[main] ${d}`));
app.process().stderr.on('data', (d) => process.stdout.write(`[main!] ${d}`));
const shot = async (name, expr) => {
  const b64 = await ev(async (_e, expr) => {
    const target = eval(expr);
    const img = await target.capturePage();
    return img.toPNG().toString('base64');
  }, expr);
  writeFileSync(path.join(out, `${name}.png`), Buffer.from(b64, 'base64'));
};
await sleep(1500);
await shot('welcome', 'globalThis.__osp.welcome().webContents');
await ev(({ dialog }) => {
  globalThis.__dialogs = [];
  dialog.showMessageBox = async (_w, opts) => {
    globalThis.__dialogs.push(opts?.message ?? _w?.message);
    return { response: 0 };
  };
}, null);
await ev((_e, p) => globalThis.__osp.open(p), deck);
const t0 = Date.now();
let state;
for (let i = 0; i < 240; i++) {
  state = await ev(() => { const s = globalThis.__osp.sessions()[0]; return s && { ...s.state }; });
  if (state && (state.mode === 'ready' || state.mode === 'error')) break;
  await sleep(250);
}
console.log('open took', Date.now() - t0, 'ms', JSON.stringify(state));
console.log('dialogs', JSON.stringify(await ev(() => globalThis.__dialogs)));
await sleep(2500);
await shot('deck-shell', 'globalThis.__osp.sessions()[0].shell.webContents');
await shot('deck-content', 'globalThis.__osp.sessions()[0].content.webContents');
console.log('log tail:', (await ev(() => globalThis.__osp.sessions()[0].logText)).slice(-1500));
if (process.env.SMOKE_PLAY) {
  await ev(({ app }) => {
    app.on('web-contents-created', (_e, wc) => {
      wc.on('dom-ready', () => wc.executeJavaScript(`window.__log = []; const t0 = performance.now();
        document.addEventListener('focusin', (e) => __log.push(Math.round(performance.now()-t0) + ' focusin ' + (e.target.getAttribute && e.target.getAttribute('aria-label')) + ' ' + new Error().stack.split('\\n').slice(2,5).join('|')), true);
        document.addEventListener('keydown', (e) => __log.push(Math.round(performance.now()-t0) + ' keydown ' + e.key + ' -> ' + (document.activeElement && document.activeElement.tagName) + ' chrome=' + !!document.querySelector('[data-osd-chrome]')), true);
        document.addEventListener('pointerdown', (e) => __log.push('pointerdown'), true); 0`).catch(() => {}));
    });
    globalThis.__osp.sessions()[0].play();
  });
  let show;
  for (let i = 0; i < 120; i++) {
    show = await ev(() => { const s = globalThis.__osp.activeShow(); return s && { phase: s.phase, state: s.state, slideId: s.slideId }; });
    if (show?.phase === 'running') break;
    await sleep(250);
  }
  console.log('show', JSON.stringify(show));
  await sleep(1200);
  console.log('focuslog', await ev(async () => globalThis.__osp.activeShow().audience.webContents.executeJavaScript('JSON.stringify(window.__log)')));
  console.log('probe', await ev(async () => {
    const wc = globalThis.__osp.activeShow().audience.webContents;
    return wc.executeJavaScript(`JSON.stringify({ active: document.activeElement && document.activeElement.outerHTML.slice(0, 160), hover: [...document.querySelectorAll(':hover')].slice(-1).map(e => e.outerHTML.slice(0, 120)), tips: [...document.querySelectorAll('[role=tooltip],[data-side]')].map(e => e.textContent) })`);
  }));
  await shot('audience', 'globalThis.__osp.activeShow().audience.webContents');
  await shot('presenter', 'globalThis.__osp.activeShow().presenter.webContents');
  const bounds = await ev(({ screen }) => { const s = globalThis.__osp.activeShow(); return ['audience','presenter'].map(k => ({ k, b: s[k].getBounds(), d: screen.getDisplayMatching(s[k].getBounds()).label, visible: s[k].isVisible() })); });
  console.log('bounds', JSON.stringify(bounds));
  if (process.env.SMOKE_PROBE_ONLY) { await app.close(); process.exit(0); }
  const key = async (role, keyCode) => ev((_e, [role, keyCode]) => {
    const s = globalThis.__osp.activeShow();
    const wc = role === 'deck' ? globalThis.__osp.sessions()[0].content.webContents : s[role].webContents;
    wc.sendInputEvent({ type: 'keyDown', keyCode });
    wc.sendInputEvent({ type: 'keyUp', keyCode });
  }, [role, keyCode]);
  const idx = async () => ev(() => { const s = globalThis.__osp.activeShow(); return s && { index: s.state?.index, blackout: s.state?.blackout, swapped: s.swapped }; });
  await key('audience', 'Right'); await sleep(700); console.log('after audience Right', JSON.stringify(await idx()));
  await key('presenter', 'Right'); await sleep(700); console.log('after presenter Right', JSON.stringify(await idx()));
  await key('deck', 'PageDown'); await sleep(700); console.log('after deck PageDown', JSON.stringify(await idx()));
  await key('presenter', 'End'); await sleep(700); console.log('after presenter End', JSON.stringify(await idx()));
  await key('presenter', 'Home'); await sleep(700); console.log('after presenter Home', JSON.stringify(await idx()));
  await key('audience', 'B'); await sleep(700); console.log('after audience B', JSON.stringify(await idx()));
  await key('presenter', 'Escape'); await sleep(700); console.log('after presenter Esc (clears blackout)', JSON.stringify(await idx()));
  await key('audience', 'X'); await sleep(700);
  console.log('after X', JSON.stringify(await ev(({ screen }) => { const s = globalThis.__osp.activeShow(); return ['audience','presenter'].map(k => ({ k, d: screen.getDisplayMatching(s[k].getBounds()).label })); })));
  await key('audience', 'X'); await sleep(500);
  await key('audience', 'Right'); await key('audience', 'Right'); await sleep(900);
  console.log('before esc', JSON.stringify(await idx()));
  await key('audience', 'Escape'); await sleep(2500);
  const after = await ev(() => ({ show: !!globalThis.__osp.activeShow(), route: globalThis.__osp.sessions()[0].route, state: globalThis.__osp.sessions()[0].state.show }));
  console.log('after audience Esc', JSON.stringify(after));
  await shot('deck-after-show', 'globalThis.__osp.sessions()[0].content.webContents');
}
await app.close();
