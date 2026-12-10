import { readFileSync } from 'node:fs';
import path from 'node:path';
import { app } from 'electron';
import type { Runtime } from './prepare';

// The repo root in development, the app's Resources folder when packaged.
function resourcesRoot(): string {
  return app.isPackaged ? process.resourcesPath : path.resolve(__dirname, '..', '..');
}

export function nodeHome(): string {
  return app.isPackaged ? path.join(process.resourcesPath, 'node') : path.join(resourcesRoot(), 'vendor', 'node');
}

// Bundled Node loads core as plain files, so it must come from outside app.asar.
export function bundledCoreDir(): string {
  const appPath = app.getAppPath().replace(/app\.asar$/, 'app.asar.unpacked');
  return path.join(appPath, 'node_modules', '@open-slide', 'core');
}

let runtime: Runtime | null = null;

export function getRuntime(): Runtime {
  if (runtime) return runtime;
  const coreDir = bundledCoreDir();
  const pkg = JSON.parse(readFileSync(path.join(coreDir, 'package.json'), 'utf8')) as { version: string };
  runtime = {
    nodeBin: path.join(nodeHome(), 'bin', 'node'),
    shimsDir: path.join(nodeHome(), 'shims'),
    coreBin: path.join(coreDir, 'bin.js'),
    coreVersion: pkg.version,
    dataDir: app.getPath('userData'),
  };
  return runtime;
}

export function assetPath(...parts: string[]): string {
  return path.join(__dirname, '..', ...parts);
}
