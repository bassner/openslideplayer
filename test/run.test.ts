import { describe, expect, it } from 'vitest';
import { run } from '../src/main/run';

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

describe('run', () => {
  it('stops workers an installer leaves behind in its process group', async () => {
    // The leader prints the pid of a background worker and exits at once.
    const h = run('/bin/sh', ['-c', 'sleep 30 & echo $!; exit 0'], { cwd: '/tmp', env: { PATH: '/usr/bin:/bin' } });
    const result = await h.done;
    expect(result.code).toBe(0);
    const worker = Number(result.output.trim());
    expect(worker).toBeGreaterThan(0);
    await new Promise((r) => setTimeout(r, 200));
    expect(alive(worker)).toBe(false);
  }, 10_000);
});
