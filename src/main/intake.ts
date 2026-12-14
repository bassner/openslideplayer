import { constants, createWriteStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import yauzl from 'yauzl';
import { isJunkName, isJunkPath } from './junk';

export class IntakeError extends Error {}

// A zip can be a bomb; real decks without node_modules are far below this.
export const MAX_EXTRACTED_BYTES = 4 * 1024 ** 3;

const S_IFMT = 0o170000;
const S_IFLNK = 0o120000;

// Returns the safe relative path for a zip entry, or throws for a path that
// would land outside the target (absolute, drive letter, or `..` segments).
export function safeEntryPath(fileName: string): string {
  const name = fileName.replace(/\\/g, '/');
  if (name.startsWith('/') || /^[a-zA-Z]:/.test(name) || name.includes('\0')) {
    throw new IntakeError(`The zip contains an unsafe path and was not opened (${fileName}).`);
  }
  const parts = name.split('/').filter((p) => p !== '' && p !== '.');
  if (parts.some((p) => p === '..')) {
    throw new IntakeError(`The zip contains an unsafe path and was not opened (${fileName}).`);
  }
  return parts.join('/');
}

function openZip(file: string): Promise<yauzl.ZipFile> {
  return new Promise((resolve, reject) => {
    // yauzl's own name validation rejects absolute and `..` paths too; we also
    // check ourselves so the rule does not depend on a library default.
    yauzl.open(file, { lazyEntries: true, decodeStrings: true, validateEntrySizes: true }, (err, zip) => {
      if (err || !zip) reject(err ?? new Error('Could not open zip'));
      else resolve(zip);
    });
  });
}

function openEntry(zip: yauzl.ZipFile, entry: yauzl.Entry): Promise<NodeJS.ReadableStream> {
  return new Promise((resolve, reject) => {
    zip.openReadStream(entry, (err, stream) => {
      if (err || !stream) reject(err ?? new Error('Could not read zip entry'));
      else resolve(stream);
    });
  });
}

export async function extractZip(file: string, dest: string): Promise<void> {
  let zip: yauzl.ZipFile;
  try {
    zip = await openZip(file);
  } catch (err) {
    throw new IntakeError(`This zip file cannot be read (${(err as Error).message}).`);
  }
  const root = path.resolve(dest);
  let written = 0;
  try {
    await new Promise<void>((resolve, reject) => {
      zip.on('error', reject);
      zip.on('end', resolve);
      zip.on('entry', (entry: yauzl.Entry) => {
        handle(entry).then(
          () => zip.readEntry(),
          (err) => {
            zip.close();
            reject(err);
          },
        );
      });
      zip.readEntry();
    });
  } catch (err) {
    if (err instanceof IntakeError) throw err;
    const message = (err as Error).message;
    // yauzl's own name check fires before ours for `..` and absolute names.
    if (/invalid relative path|absolute path|invalid characters in fileName/i.test(message)) {
      throw new IntakeError(`The zip contains an unsafe path and was not opened (${message.replace(/^.*?: /, '')}).`);
    }
    throw new IntakeError(`This zip file is damaged (${message}).`);
  }

  async function handle(entry: yauzl.Entry) {
    const rel = safeEntryPath(entry.fileName);
    if (rel === '' || isJunkPath(rel)) return;
    const target = path.resolve(root, rel);
    if (target !== root && !target.startsWith(root + path.sep)) {
      throw new IntakeError(`The zip contains an unsafe path and was not opened (${entry.fileName}).`);
    }
    const mode = (entry.externalFileAttributes >>> 16) & S_IFMT;
    if (mode === S_IFLNK) return;
    if (entry.fileName.endsWith('/')) {
      await fs.mkdir(target, { recursive: true });
      return;
    }
    written += entry.uncompressedSize;
    if (written > MAX_EXTRACTED_BYTES) {
      throw new IntakeError('This zip is larger than 4 GB after unpacking. That is not a normal deck.');
    }
    await fs.mkdir(path.dirname(target), { recursive: true });
    const stream = await openEntry(zip, entry);
    await pipeline(stream, createWriteStream(target, { flags: 'wx' }));
  }
}

// Copies a folder without its junk. Symlinks are followed only when they point
// to a file inside the source folder; anything else is skipped.
export async function copyFolder(src: string, dest: string): Promise<void> {
  const root = await fs.realpath(src);
  async function walk(dir: string, out: string) {
    await fs.mkdir(out, { recursive: true });
    const entries = await fs.readdir(dir, { withFileTypes: true });
    for (const e of entries) {
      const from = path.join(dir, e.name);
      const to = path.join(out, e.name);
      if (e.isDirectory()) {
        if (!isJunkName(e.name, true)) await walk(from, to);
      } else if (e.isFile()) {
        if (!isJunkName(e.name, false)) await fs.copyFile(from, to, constants.COPYFILE_FICLONE);
      } else if (e.isSymbolicLink()) {
        if (isJunkName(e.name, false)) continue;
        const real = await fs.realpath(from).catch(() => null);
        if (!real || !(real === root || real.startsWith(root + path.sep))) continue;
        const stat = await fs.stat(real);
        if (stat.isFile()) await fs.copyFile(real, to, constants.COPYFILE_FICLONE);
      }
    }
  }
  await walk(root, dest);
}

// `html`: a page exported with open-slide's "Export HTML".
export type InputKind = 'zip' | 'folder' | 'html';

export async function inputKind(input: string): Promise<InputKind> {
  const stat = await fs.stat(input).catch(() => null);
  if (!stat) throw new IntakeError('The file or folder no longer exists.');
  if (stat.isDirectory()) return 'folder';
  if (/\.html?$/i.test(input)) return 'html';
  const fd = await fs.open(input, 'r');
  try {
    const head = Buffer.alloc(4);
    await fd.read(head, 0, 4, 0);
    if (head[0] === 0x50 && head[1] === 0x4b) return 'zip';
  } finally {
    await fd.close();
  }
  throw new IntakeError('OpenSlidePlayer opens .zip files and folders with an open-slide deck, and .html files exported from open-slide.');
}
