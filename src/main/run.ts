import { type ChildProcess, spawn } from 'node:child_process';

const ANSI_RE = new RegExp(`${String.fromCharCode(27)}\\[[0-9;?]*[ -/]*[@-~]`, 'g');

export function stripAnsi(text: string): string {
  return text.replace(ANSI_RE, '');
}

export type RunResult = { code: number | null; signal: NodeJS.Signals | null; timedOut: boolean; output: string };

export type RunHandle = { child: ChildProcess; done: Promise<RunResult>; kill: () => void };

const live = new Set<RunHandle>();

// Runs a command in its own process group so stopping it also stops whatever
// it started (package managers spawn lifecycle scripts).
export function run(
  cmd: string,
  args: string[],
  opts: {
    cwd: string;
    env: NodeJS.ProcessEnv;
    timeoutMs?: number;
    onOutput?: (text: string) => void;
    signal?: AbortSignal;
  },
): RunHandle {
  const child = spawn(cmd, args, {
    cwd: opts.cwd,
    env: opts.env,
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: true,
  });
  let output = '';
  let timedOut = false;
  const onData = (buf: Buffer) => {
    const text = stripAnsi(buf.toString('utf8'));
    output = (output + text).slice(-256 * 1024);
    opts.onOutput?.(text);
  };
  child.stdout?.on('data', onData);
  child.stderr?.on('data', onData);

  const killTree = (signal: NodeJS.Signals) => {
    if (child.pid === undefined) return;
    try {
      process.kill(-child.pid, signal);
    } catch {
      child.kill(signal);
    }
  };
  let killTimer: NodeJS.Timeout | undefined;
  const kill = () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    killTree('SIGTERM');
    killTimer ??= setTimeout(() => killTree('SIGKILL'), 3000);
  };
  const timer = opts.timeoutMs
    ? setTimeout(() => {
        timedOut = true;
        kill();
      }, opts.timeoutMs)
    : undefined;

  if (opts.signal?.aborted) kill();
  opts.signal?.addEventListener('abort', kill, { once: true });

  const handle: RunHandle = {
    child,
    kill,
    done: new Promise((resolve) => {
      const finish = (code: number | null, signal: NodeJS.Signals | null) => {
        if (timer) clearTimeout(timer);
        if (killTimer) clearTimeout(killTimer);
        live.delete(handle);
        resolve({ code, signal, timedOut, output });
      };
      child.on('error', (err) => {
        onData(Buffer.from(`${err.message}\n`));
        if (child.pid === undefined) finish(-1, null);
      });
      child.on('close', finish);
    }),
  };
  live.add(handle);
  return handle;
}

export function killAllRuns(): Promise<void> {
  const all = [...live];
  for (const h of all) h.kill();
  return Promise.all(all.map((h) => h.done)).then(() => {});
}
