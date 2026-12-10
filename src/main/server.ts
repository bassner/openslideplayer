import { type ChildProcess, fork } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';
import type { Runtime } from './prepare';
import { stripAnsi } from './run';

const LISTEN_TIMEOUT_MS = 60_000;
const STOP_GRACE_MS = 3_000;
// Exit code open-slide uses to ask its supervisor for a restart.
const RESTART_EXIT_CODE = 52;

export function portIsFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = net.createServer();
    probe.unref();
    probe.once('error', () => resolve(false));
    probe.listen(port, '127.0.0.1', () => probe.close(() => resolve(true)));
  });
}

export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.unref();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      probe.close(() => {
        if (address && typeof address === 'object') resolve(address.port);
        else reject(new Error('No free port'));
      });
    });
  });
}

export type ServerOptions = {
  runtime: Runtime;
  workspace: string;
  coreBin: string;
  cacheDir: string;
  preferredPort?: number;
  onLog: (text: string) => void;
  // Called when the server stops on its own after it was ready.
  onCrash: (reason: string) => void;
};

// One open-slide dev server for one deck. It runs as a single process
// (OPEN_SLIDE_DEV_SUPERVISED=1) with an IPC channel; open-slide exits by
// itself when that channel closes, so a crash of OSP leaves no server behind.
export class DeckServer {
  private child: ChildProcess | null = null;
  private stopping = false;
  private exited: Promise<void> = Promise.resolve();
  port = 0;

  constructor(private readonly opts: ServerOptions) {}

  get url(): string {
    return `http://127.0.0.1:${this.port}`;
  }

  async start(): Promise<string> {
    const pref = this.opts.preferredPort;
    this.port = pref && (await portIsFree(pref)) ? pref : await freePort();
    // stop() may have been called while the port was being chosen.
    if (this.stopping) throw new Error('Stopped.');
    await this.spawn();
    return this.url;
  }

  private spawn(): Promise<void> {
    const { runtime, workspace, coreBin, cacheDir, onLog } = this.opts;
    const child = fork(coreBin, ['dev', '--port', String(this.port), '--host', '127.0.0.1', '--no-skills-check'], {
      cwd: workspace,
      execPath: runtime.nodeBin,
      env: {
        PATH: `${runtime.shimsDir}:/usr/bin:/bin:/usr/sbin:/sbin`,
        HOME: process.env.HOME,
        TMPDIR: process.env.TMPDIR,
        LANG: 'en_US.UTF-8',
        OPEN_SLIDE_DEV_SUPERVISED: '1',
        OPEN_SLIDE_MANAGED_CORE: '1',
        OPEN_SLIDE_CACHE_DIR: cacheDir,
        OPEN_SLIDE_SKIP_SKILLS_CHECK: '1',
        FORCE_COLOR: '0',
        NO_COLOR: '1',
      },
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    });
    this.child = child;
    const log = (buf: Buffer) => onLog(stripAnsi(buf.toString('utf8')));
    child.stdout?.on('data', log);
    child.stderr?.on('data', log);
    this.exited = new Promise((resolve) => {
      child.once('exit', () => resolve());
      // A fork that never started emits 'error' and no 'exit'.
      child.once('error', () => {
        if (child.pid === undefined) resolve();
      });
    });

    return new Promise<void>((resolve, reject) => {
      let ready = false;
      const timer = setTimeout(() => {
        if (ready) return;
        reject(new Error('open-slide did not start within 60 seconds.'));
        child.kill('SIGKILL');
      }, LISTEN_TIMEOUT_MS);
      child.on('message', (msg: unknown) => {
        const m = msg as { type?: unknown; port?: unknown } | null;
        if (ready || m?.type !== 'open-slide:listening' || typeof m.port !== 'number') return;
        ready = true;
        clearTimeout(timer);
        this.port = m.port;
        resolve();
      });
      child.once('error', (err) => {
        if (child.pid === undefined && this.child === child) this.child = null;
        if (!ready) {
          clearTimeout(timer);
          reject(err);
        }
      });
      child.once('exit', (code, signal) => {
        clearTimeout(timer);
        if (this.child === child) this.child = null;
        if (!ready) {
          reject(new Error(`open-slide stopped while starting (${signal ? `signal ${signal}` : `exit code ${code}`}).`));
          return;
        }
        if (this.stopping) return;
        if (code === RESTART_EXIT_CODE && !this.stopping) {
          onLog('\nopen-slide asked for a restart.\n');
          this.spawn().catch((err) => this.opts.onCrash((err as Error).message));
          return;
        }
        this.opts.onCrash(signal ? `open-slide stopped (signal ${signal}).` : `open-slide stopped (exit code ${code}).`);
      });
    });
  }

  async stop(): Promise<void> {
    this.stopping = true;
    const child = this.child;
    if (!child || child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
    const timer = setTimeout(() => child.kill('SIGKILL'), STOP_GRACE_MS);
    child.kill('SIGTERM');
    await this.exited;
    clearTimeout(timer);
  }
}

export function coreBinFor(workspace: string, core: 'bundled' | 'own', bundledBin: string): string {
  return core === 'own' ? path.join(workspace, 'node_modules', '@open-slide', 'core', 'bin.js') : bundledBin;
}
