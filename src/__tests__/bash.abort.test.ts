import { createBashTool } from '../tools/implementations/bash.tool';
import { IGovernor } from '../core/interfaces';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const governor = { approveTaskExecution: jest.fn().mockResolvedValue(undefined) } as unknown as IGovernor;

// Esc mid-turn aborts the signal threaded into the tool context; a long Bash command must be killed
// at once and surface as "interrupted", not run to completion / its timeout.
describe('BashTool — aborts on signal', () => {
  (process.platform === 'win32' ? it.skip : it)('a timeout also stops a pipeline worker that ignores SIGTERM', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'bimax-pipeline-'));
    try {
      await expect(createBashTool(governor).execute({
        command: `sh -c 'trap "" TERM; echo $$ > worker.pid; exec sleep 12' | cat`,
        timeout: 500,
      }, { cwd })).rejects.toThrow(/timed out/i);
      const pid = Number(readFileSync(join(cwd, 'worker.pid'), 'utf8'));
      expect(pid).toBeGreaterThan(1);
      // Allow the kernel to reap the terminated worker.
      for (let i = 0; i < 20; i++) {
        try { process.kill(pid, 0); } catch (error) {
          expect(error).toMatchObject({ code: 'ESRCH' });
          return;
        }
        await new Promise(resolve => setTimeout(resolve, 25));
      }
      throw new Error('The timed-out pipeline left a worker behind');
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  it('kills a long-running command immediately when its signal aborts', async () => {
    const ac = new AbortController();
    const start = Date.now();
    const p = createBashTool(governor).execute(
      { command: 'sleep 10', timeout: 30_000 },
      { cwd: process.cwd(), signal: ac.signal },
    );
    setTimeout(() => ac.abort(), 100); // user hits esc ~100ms in
    await expect(p).rejects.toThrow(/interrupted/i);
    expect(Date.now() - start).toBeLessThan(3000); // didn't wait out the 10s sleep / 30s timeout
  });
});
