import type { ChildProcess } from 'node:child_process';
import { spawnCommand } from './command.owner';

// A foreground shell can start a whole pipeline. Killing just the shell leaves
// its children writing after cancellation and holding the output pipes open.
export async function runForeground(command: string, sandbox: string[] | null,
  options: { cwd: string; env: NodeJS.ProcessEnv; timeout: number; maxBuffer: number; signal?: AbortSignal },
  progress?: (text: string) => void,
  trace?: { attach(child: ChildProcess): void; collect(): void },
  watch?: (child: ChildProcess, progress: (text: string) => void) => () => void,
): Promise<{ stdout: string; stderr: string }> {
  const { cwd, env, signal, timeout, maxBuffer } = options;
  signal?.throwIfAborted();
  const grouped = process.platform !== 'win32';
  const [bin, ...argv] = sandbox ?? (grouped ? ['/bin/sh', '-c', command] : [command]);
  const child = spawnCommand(bin, argv, { cwd, env, detached: grouped, shell: !grouped && !sandbox, stdio: ['ignore', 'pipe', 'pipe', ...(trace ? ['pipe' as const] : [])] });
  const { stdout: outPipe, stderr: errPipe } = child;
  if (!outPipe || !errPipe) throw new Error('Missing foreground output pipes');
  trace?.attach(child);
  const flush = progress && watch?.(child, progress);
  let failure: Error | undefined;
  let force: ReturnType<typeof setTimeout> | undefined;
  const send = (name: NodeJS.Signals) => {
    if (!child.pid) return;
    try {
      if (grouped) process.kill(-child.pid, name);
      else child.kill(name);
    } catch { /* group already exited */ }
  };
  const stop = (error: Error) => {
    if (failure) return;
    failure = error;
    send('SIGTERM');
    force = setTimeout(() => {
      send('SIGKILL');
      // A process that detached itself can still hold a copy of the pipes.
      outPipe.destroy();
      errPipe.destroy();
    }, 1000);
  };
  const abort = () => stop(new Error('Command interrupted'));
  const timer = timeout ? setTimeout(() => stop(Object.assign(new Error('Command timed out'), { killed: true })), timeout) : undefined;
  signal?.addEventListener('abort', abort, { once: true });
  const collect = (stream: NodeJS.ReadableStream) => {
    let bytes = 0;
    const chunks: string[] = [];
    stream.setEncoding('utf8');
    stream.on('data', (chunk: string) => {
      if (failure) return;
      bytes += Buffer.byteLength(chunk);
      if (bytes > maxBuffer) stop(new Error('Command output exceeded the buffer limit.'));
      else chunks.push(chunk);
    });
    return () => chunks.join('');
  };
  const stdout = collect(outPipe);
  const stderr = collect(errPipe);
  try {
    const code = await new Promise<number | null>((resolve, reject) => {
      child.once('error', reject);
      child.once('close', resolve);
    });
    if (failure) throw failure;
    if (code === null) throw new Error('Command stopped without a confirmed exit.');
    trace?.collect();
    const output = { stdout: stdout(), stderr: stderr() };
    if (code) throw Object.assign(new Error('Command exited with code ' + code), { code, ...output });
    return output;
  } finally {
    clearTimeout(timer);
    clearTimeout(force);
    signal?.removeEventListener('abort', abort);
    if (failure) send('SIGKILL');
    flush?.();
  }
}
