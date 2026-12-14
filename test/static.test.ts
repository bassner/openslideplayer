import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { DeckCache } from '../src/main/cache';
import { findStaticDecks, readBuild, StaticServer } from '../src/main/static';

const root = mkdtempSync(path.join(tmpdir(), 'osp-static-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

function write(dir: string, files: Record<string, string>) {
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    writeFileSync(path.join(dir, rel), text);
  }
  return dir;
}

const INDEX = (src: string) =>
  `<!doctype html><html><head><title>open-slide</title><script type="module" crossorigin src="${src}"></script></head><body><div id="root"></div></body></html>`;

// What open-slide 2.6.0's build compiles (shortened from a real bundle).
const ONE = `var cfg={title:"x",build:{showSlideBrowser:!0,showSlideUi:!0,allowHtmlDownload:!0},version:\`2.6.0\`};const ch="open-slide:presenter:";async function Rv(e){if(e===\`getting-started\`)return Pv(()=>import(\`./getting-started-DGMgrgou.js\`),[]);throw Error(\`Slide not found: \`+e)}`;
const MANY = `const ch="open-slide:presenter:";var c={build:{showSlideBrowser:!1,showSlideUi:!1,allowHtmlDownload:!0},version:\`2.4.1\`};async function L(e){switch(e){case\`alpha\`:return P(()=>import(\`./alpha-1.js\`),[]);case\`beta_2\`:return P(()=>import(\`./beta_2-2.js\`),[]);default:throw Error(\`Slide not found: \`+e)}}`;
const EXPORT = `<!doctype html><html><head><title>Talk</title></head><body><div class="os-stage"><div class="os-frame" id="os-frame" data-osd-canvas><div class="os-page" data-idx="0">One</div></div></div><div class="os-counter"><span id="os-cur">1</span> / <span id="os-total">1</span></div></body></html>`;

describe('finding builds and exports', () => {
  it('finds an open-slide build and reads its presentations, version and settings', () => {
    const dir = write(path.join(root, 'b1', 'dist'), { 'index.html': INDEX('/assets/index-a.js'), 'assets/index-a.js': ONE });
    expect(findStaticDecks(path.join(root, 'b1'))).toEqual([{ kind: 'build', dir, entry: 'index.html' }]);
    expect(readBuild(dir)).toEqual({ slideIds: ['getting-started'], version: '2.6.0', showSlideBrowser: true, showSlideUi: true, base: '/' });
  });
  it('reads every presentation of a switch, and the settings that hide open-slide\'s UI', () => {
    const dir = write(path.join(root, 'b2'), { 'index.html': INDEX('./assets/index-b.js'), 'assets/index-b.js': MANY });
    expect(readBuild(dir)).toEqual({ slideIds: ['alpha', 'beta_2'], version: '2.4.1', showSlideBrowser: false, showSlideUi: false, base: '/' });
  });
  it('finds a build made for a sub-path and notices its base', () => {
    // Vite prefixes the URL with the base but keeps the files in assets/.
    const dir = write(path.join(root, 'b3'), { 'index.html': INDEX('/talks/assets/index-c.js'), 'assets/index-c.js': ONE });
    expect(findStaticDecks(dir)).toEqual([{ kind: 'build', dir, entry: 'index.html' }]);
    expect(readBuild(dir).base).toBe('/talks/');
  });
  it('finds the version also when the deck config has keys after build', () => {
    const code = `const ch="open-slide:presenter:";var r={version:"19.3.1"};var c={title:"x",build:{showSlideBrowser:!0,showSlideUi:!0,allowHtmlDownload:!1},port:5173,agent:{model:"m"},version:"2.5.0"};`;
    const dir = write(path.join(root, 'b4'), { 'index.html': INDEX('/assets/i.js'), 'assets/i.js': code });
    expect(readBuild(dir).version).toBe('2.5.0');
  });
  it('does not take any web app for an open-slide build', () => {
    write(path.join(root, 'other'), { 'index.html': INDEX('/assets/app.js'), 'assets/app.js': 'console.log("hi")' });
    expect(findStaticDecks(path.join(root, 'other'))).toEqual([]);
  });
  it('finds HTML exports by their stage and frame, not other pages', () => {
    const dir = write(path.join(root, 'e1'), { 'talk.html': EXPORT, 'notes.html': '<html><body>hi</body></html>', 'assets/x.png': 'png' });
    expect(findStaticDecks(dir)).toEqual([{ kind: 'export', dir, entry: 'talk.html' }]);
  });
});

describe('serving a build or an export', () => {
  const build = write(path.join(root, 'serve'), { 'index.html': INDEX('/assets/i.js'), 'assets/i.js': ONE, 'assets/v.mp4': '0123456789' });
  write(root, { 'secret.txt': 'secret' });
  const server = new StaticServer({ root: build, kind: 'build', entry: 'index.html' });
  afterAll(() => server.stop());

  it('answers app routes with index.html and files with themselves', () => {
    expect(server.resolve('/')).toBe(path.join(build, 'index.html'));
    expect(server.resolve('/s/talk/presenter?x=1')).toBe(path.join(build, 'index.html'));
    expect(server.resolve('/assets/i.js')).toBe(path.join(build, 'assets', 'i.js'));
    expect(server.resolve('/assets/missing.js')).toBeNull();
  });
  it('never serves anything outside its folder', () => {
    for (const p of ['/../secret.txt', '/%2e%2e/secret.txt', '/assets/..%2f..%2fsecret.txt', '/..%5csecret.txt']) {
      const file = server.resolve(p);
      expect(file === null || file === path.join(build, 'index.html')).toBe(true);
    }
  });
  it('serves files read-only, with ranges for videos', async () => {
    const url = await server.start();
    const page = await fetch(`${url}/s/talk`);
    expect(page.status).toBe(200);
    expect(page.headers.get('content-type')).toContain('text/html');
    expect(await page.text()).toContain('<div id="root">');
    expect((await fetch(`${url}/assets/i.js`, { method: 'POST' })).status).toBe(405);
    expect((await fetch(`${url}/../secret.txt`)).status).not.toBe(500);
    const part = await fetch(`${url}/assets/v.mp4`, { headers: { Range: 'bytes=2-5' } });
    expect(part.status).toBe(206);
    expect(part.headers.get('content-range')).toBe('bytes 2-5/10');
    expect(await part.text()).toBe('2345');
  });
  it('shows an export\'s page at / and has no app routes', () => {
    const dir = write(path.join(root, 'e2'), { 'talk.html': EXPORT });
    const s = new StaticServer({ root: dir, kind: 'export', entry: 'talk.html' });
    expect(s.resolve('/')).toBe(path.join(dir, 'talk.html'));
    expect(s.resolve('/s/talk')).toBeNull();
  });
});

describe('trust for builds and exports', () => {
  it('never counts for a deck at the same path, whose code runs on the Mac', async () => {
    const cache = new DeckCache(path.join(root, 'cache'));
    const source = path.join(root, 'talk.zip');
    await cache.trustSource(source, 'static');
    expect(cache.isTrustedSource(source, 'static')).toBe(true);
    expect(cache.isTrustedSource(source)).toBe(false);
    await cache.trustSource(source);
    expect(cache.isTrustedSource(source)).toBe(true);
  });
  it('rebuilding a lost trust file keeps a build or export a static approval', async () => {
    const cache = new DeckCache(path.join(root, 'cache3'));
    const exported = path.join(root, 'talk-export.zip');
    const deckFolder = path.join(root, 'deck-folder-2');
    const base = { createdAt: 1, lastOpened: 1, trusted: true, notices: [] };
    await cache.writeMeta({ ...base, id: 'a1', name: 'talk', source: exported, kind: 'export', entry: 'talk.html' });
    await cache.writeMeta({ ...base, id: 'b2', name: 'deck', source: deckFolder, prepared: { core: 'bundled', coreVersion: '2.6.0', installedWith: null, at: 1 } });
    await cache.migrateTrust();
    expect(cache.isTrustedSource(exported)).toBe(false);
    expect(cache.isTrustedSource(exported, 'static')).toBe(true);
    expect(cache.isTrustedSource(deckFolder)).toBe(true);
  });
  it('a trusted deck path also counts for a build or export there', async () => {
    const cache = new DeckCache(path.join(root, 'cache2'));
    const source = path.join(root, 'deck-folder');
    await cache.trustSource(source);
    expect(cache.isTrustedSource(source, 'static')).toBe(true);
  });
});
