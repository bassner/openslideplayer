import { createReadStream, existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { isJunkName } from './junk';
import { freePort, portIsFree } from './server';

// Decks that open-slide already turned into files: the output of
// `open-slide build` (the whole open-slide app, compiled), or an
// "Export HTML" file (fixed pages and a small script, no presenter view).
// OSP serves them itself: nothing is installed and no open-slide server runs.

export type StaticKind = 'build' | 'export';
export type StaticDeck = { kind: StaticKind; dir: string; entry: string };

const MAX_HTML_BYTES = 20 * 1024 ** 2;

function readText(file: string): string | null {
  try {
    if (statSync(file).size > MAX_HTML_BYTES) return null;
    return readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

// The module script index.html loads: open-slide's app bundle.
function entryScript(html: string): string | null {
  const tag = /<script\b[^>]*\btype=["']module["'][^>]*>/i.exec(html)?.[0];
  return tag ? (/\bsrc=["']([^"']+)["']/i.exec(tag)?.[1] ?? null) : null;
}

function scriptFile(dir: string, src: string): string | null {
  if (/^[a-z]+:|^\/\//i.test(src)) return null;
  // A build for a sub-path (Vite's base) names /<base>/assets/… but keeps the
  // files in assets/ next to index.html.
  const rel = src.replace(/^\.?\//, '');
  for (const candidate of [rel, rel.replace(/^.*?(?=assets\/)/, '')]) {
    const file = path.resolve(dir, candidate);
    if (file.startsWith(path.resolve(dir) + path.sep) && existsSync(file)) return file;
  }
  return null;
}

function isBuild(dir: string): boolean {
  const html = readText(path.join(dir, 'index.html'));
  if (!html || !/<div\s+id=["']root["']/i.test(html)) return false;
  const src = entryScript(html);
  const file = src ? scriptFile(dir, src) : null;
  // The bundle of every open-slide version since 1.x names its presenter channel.
  return file !== null && (readText(file)?.includes('open-slide:presenter:') ?? false);
}

export function isExport(html: string): boolean {
  return /class=["']os-stage["']/.test(html) && /id=["']os-frame["']/.test(html);
}

// Builds and exports below `root`. A build's own folders are not searched.
export function findStaticDecks(root: string): StaticDeck[] {
  const found: StaticDeck[] = [];
  const walk = (dir: string) => {
    if (isBuild(dir)) {
      found.push({ kind: 'build', dir, entry: 'index.html' });
      return;
    }
    let entries: string[] = [];
    try {
      entries = readdirSync(dir).sort();
    } catch {
      return;
    }
    for (const name of entries) {
      if (name.startsWith('.')) continue;
      const full = path.join(dir, name);
      let stat: ReturnType<typeof statSync>;
      try {
        stat = statSync(full);
      } catch {
        continue;
      }
      if (stat.isDirectory()) {
        if (!isJunkName(name, true)) walk(full);
      } else if (/\.html?$/i.test(name) && !isJunkName(name, false)) {
        const html = readText(full);
        if (html && isExport(html)) found.push({ kind: 'export', dir, entry: name });
      }
    }
  };
  walk(root);
  return found;
}

export type BuildInfo = {
  // Presentation ids in the bundle's order; empty when they cannot be read.
  slideIds: string[];
  // open-slide's version that made the build; null when it cannot be read.
  version: string | null;
  showSlideBrowser: boolean;
  showSlideUi: boolean;
  // The site path the build was made for ('/' unless `base` was set).
  base: string;
};

const truthy = (v: string) => v.trim() === '!0' || v.trim() === 'true';

// Reads what open-slide's Vite plugin compiled into the bundle: its config
// module `{ ..., build: { showSlideBrowser, showSlideUi, allowHtmlDownload }, version }`
// and its `loadSlide(id)` switch over the presentation ids, which ends with
// `throw new Error('Slide not found: ' + id)` (1.19 to 2.6 checked).
export function readBuild(dir: string): BuildInfo {
  const html = readText(path.join(dir, 'index.html')) ?? '';
  const src = entryScript(html) ?? '';
  const file = scriptFile(dir, src);
  const code = (file && readText(file)) || '';
  const prefix = /^(.*?)assets\//.exec(src)?.[1] ?? '/';
  const base = prefix === '' || prefix === './' ? '/' : prefix;

  // The plugin spreads the deck's own config first, so `version` follows the
  // build settings but not always right after them (`agent`, `port`, ...).
  const config = /showSlideBrowser\s*:\s*([^,}]+),\s*showSlideUi\s*:\s*([^,}]+),\s*allowHtmlDownload\s*:\s*[^,}]+\}/.exec(code);
  const after = config ? code.slice(config.index + config[0].length, config.index + config[0].length + 20_000) : '';
  const version = /\bversion\s*:\s*(["'`])(\d+\.\d+\.\d+[^"'`]*)\1/.exec(after)?.[2] ?? null;

  const ids: string[] = [];
  const end = code.indexOf('Slide not found: ');
  if (end > 0) {
    const loader = code.slice(Math.max(0, end - 200_000), end);
    const start = Math.max(loader.lastIndexOf('function'), 0);
    const re = /(?:case\s*|===\s*)(["'`])([A-Za-z0-9_-]+)\1\s*[:)]\s*return\b/g;
    for (const m of loader.slice(start).matchAll(re)) if (m[2] && !ids.includes(m[2])) ids.push(m[2]);
  }
  return {
    slideIds: ids,
    version,
    showSlideBrowser: config ? truthy(config[1] as string) : true,
    showSlideUi: config ? truthy(config[2] as string) : true,
    base,
  };
}

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.wasm': 'application/wasm',
  '.pdf': 'application/pdf',
};

export type StaticServerOptions = {
  root: string;
  kind: StaticKind;
  // The page `/` shows: index.html for a build, the html file for an export.
  entry: string;
  preferredPort?: number;
};

// Serves one cached build or export on 127.0.0.1, read only. A build is a
// single-page app: paths without a file (like /s/intro) get index.html.
export class StaticServer {
  port = 0;
  private server: http.Server | null = null;
  private readonly root: string;

  constructor(private readonly opts: StaticServerOptions) {
    this.root = path.resolve(opts.root);
  }

  async start(): Promise<string> {
    const preferred = this.opts.preferredPort;
    const port = preferred && (await portIsFree(preferred)) ? preferred : await freePort();
    const server = http.createServer((req, res) => this.handle(req, res));
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, '127.0.0.1', () => resolve());
    });
    this.server = server;
    this.port = port;
    return `http://127.0.0.1:${port}`;
  }

  async stop(): Promise<void> {
    const server = this.server;
    this.server = null;
    if (!server) return;
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  // The file a request path names inside the root, or null.
  resolve(urlPath: string): string | null {
    let pathname: string;
    try {
      pathname = decodeURIComponent(new URL(urlPath, 'http://x').pathname);
    } catch {
      return null;
    }
    if (pathname.includes('\0')) return null;
    if (pathname === '/') return path.join(this.root, this.opts.entry);
    const file = path.resolve(this.root, `.${pathname}`);
    if (!file.startsWith(this.root + path.sep)) return null;
    if (existsSync(file) && statSync(file).isFile()) return file;
    // An app route like /s/intro/presenter: the app itself.
    if (this.opts.kind === 'build' && !path.extname(pathname)) return path.join(this.root, 'index.html');
    return null;
  }

  private handle(req: http.IncomingMessage, res: http.ServerResponse) {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { Allow: 'GET, HEAD' }).end();
      return;
    }
    const file = this.resolve(req.url ?? '/');
    if (!file || !existsSync(file)) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Not found');
      return;
    }
    const size = statSync(file).size;
    const headers: http.OutgoingHttpHeaders = {
      'Content-Type': TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream',
      'Cache-Control': 'no-cache',
      'Accept-Ranges': 'bytes',
    };
    // Videos seek with range requests.
    const range = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range ?? ''));
    let start = 0;
    let end = size - 1;
    let status = 200;
    if (range && size > 0) {
      if (range[1]) {
        start = Number(range[1]);
        if (range[2]) end = Math.min(Number(range[2]), size - 1);
      } else if (range[2]) {
        start = Math.max(0, size - Number(range[2]));
      }
      if (start > end || start >= size) {
        res.writeHead(416, { 'Content-Range': `bytes */${size}` }).end();
        return;
      }
      status = 206;
      headers['Content-Range'] = `bytes ${start}-${end}/${size}`;
    }
    headers['Content-Length'] = size === 0 ? 0 : end - start + 1;
    res.writeHead(status, headers);
    if (req.method === 'HEAD' || size === 0) {
      res.end();
      return;
    }
    createReadStream(file, { start, end }).on('error', () => res.destroy()).pipe(res);
  }
}

// What `findStaticDecks` found, for the "which one?" question.
export function staticLabel(deck: StaticDeck, root: string): string {
  const rel = path.relative(root, deck.kind === 'export' ? path.join(deck.dir, deck.entry) : deck.dir);
  return rel || (deck.kind === 'export' ? deck.entry : path.basename(deck.dir));
}

export function prettyId(id: string): string {
  const words = id.replace(/[-_]+/g, ' ').trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

// The one "presentation" of an export.
export const EXPORT_ID = 'export';

export const EXPORT_NOTICE =
  'This is an HTML export of an open-slide deck: fixed pages without the open-slide app. It has no presenter view, no notes and no open-slide controls (overview, page numbers, laser pointer). The arrow keys, Space, Page Up/Down, Home, End and black and white screen work.';

// The export page's current page (0-based), from its page counter.
export const exportPageJs = `(() => Math.max(0, Number(document.getElementById('os-cur')?.textContent || 1) - 1))()`;

// Brings an export page to `index` the way its own keys do: Home, then one
// page (or step) forward at a time. Returns the page it reached.
export function stepExportJs(index: number): string {
  return `(() => {
  const cur = () => Number(document.getElementById('os-cur')?.textContent || 1) - 1;
  const key = (k) => dispatchEvent(new KeyboardEvent('keydown', { key: k, cancelable: true }));
  if (cur() > ${index}) key('Home');
  for (let n = 0; cur() < ${index} && n < 5000; n++) key('PageDown');
  return cur();
})()`;
}
