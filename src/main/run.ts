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
  const groupAlive = () => {
    if (child.pid === undefined) return false;
    try {
      process.kill(-child.pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  let killRequested = false;
  let settled = false;
  // Signals the whole process group, also after its leader exited: install
  // scripts it started can still be running.
  const kill = () => {
    if (settled || killRequested) return;
    killRequested = true;
    killTree('SIGTERM');
    // A leader that ignores SIGTERM never closes its pipes; force it.
    setTimeout(() => {
      if (!settled) killTree('SIGKILL');
    }, 3000).unref();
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
      const settle = (code: number | null, signal: NodeJS.Signals | null) => {
        settled = true;
        if (timer) clearTimeout(timer);
        live.delete(handle);
        resolve({ code, signal, timedOut, output });
      };
      // After a stop request, resolve only once the whole group is gone
      // (SIGKILL after 3 s), so quitting never leaves an install behind.
      const finish = async (code: number | null, signal: NodeJS.Signals | null) => {
        // The leader exited on its own but left workers in its group: those
        // would outlive OSP, so they are stopped too.
        if (!killRequested && groupAlive()) {
          killRequested = true;
          killTree('SIGTERM');
        }
        if (killRequested) {
          const t0 = Date.now();
          let escalated = false;
          while (groupAlive() && Date.now() - t0 < 4000) {
            if (!escalated && Date.now() - t0 > 3000) {
              escalated = true;
              killTree('SIGKILL');
            }
            await new Promise((r) => setTimeout(r, 100));
          }
        }
        settle(code, signal);
      };

      child.on('error', (err) => {
        onData(Buffer.from(`${err.message}\n`));
        if (child.pid === undefined) settle(-1, null);
      });
      // Workers left in the group keep the output pipes open, so 'close'
      // would wait for them; stop them once the leader itself has exited.
      child.on('exit', () => {
        if (killRequested || !groupAlive()) return;
        killRequested = true;
        killTree('SIGTERM');
        setTimeout(() => {
          if (!settled) killTree('SIGKILL');
        }, 3000).unref();
      });
      child.on('close', (code, signal) => void finish(code, signal));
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
