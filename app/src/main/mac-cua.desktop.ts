import { spawn, type ChildProcessByStdio } from 'node:child_process';
import { lstatSync } from 'node:fs';
import path from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { setTimeout as sleep } from 'node:timers/promises';
import { type BrowserWindow, type MessageBoxOptions } from 'electron';
import { createMacCuaBinding, type MacCuaRequest } from './mac-cua.binding';
import type { EmbeddedToolsBinding } from './embedded.tools';

const BUNDLE = 'com.apple.calculator';
const MAX_FRAME = 64 * 1024;
export const STOP_CALCULATOR_ACCELERATOR = 'Command+Alt+Shift+Escape';
export const STOP_CALCULATOR_LABEL = '⌘⌥⇧Esc';
const TIME_LIMIT = 2 * 60_000;

interface Target {
  thread: string;
  ready: boolean;
  window: BrowserWindow;
  inputId?: string;
  running: boolean;
  restricted?: boolean;
}

type Worker = symbol;
type Grant = {
  owner: string;
  window: BrowserWindow;
  worker: Worker;
  expiry: number;
  inputId?: string;
  cancel: AbortController;
  timer: NodeJS.Timeout;
  helper?: CalculatorHelper;
};

/** One helper process and one request at a time. Nothing from the project/provider environment is inherited. */
class CalculatorHelper {
  private child: ChildProcessByStdio<Writable, Readable, null>;
  private chunks: Buffer[] = [];
  private size = 0;
  private stopped = false;
  private pending?: { succeed: (value: unknown) => void; fail: () => void };

  constructor(executable: string) {
    this.child = spawn(executable, ['--bundle', BUNDLE], {
      cwd: path.dirname(executable),
      env: { PATH: '/usr/bin:/bin', LANG: 'C' },
      stdio: ['pipe', 'pipe', 'ignore'],
      shell: false,
    });
    this.child.once('error', () => this.close());
    this.child.once('exit', () => this.close());
    this.child.stdin.on('error', () => this.close());
    this.child.stdout.on('error', () => this.close());
    this.child.stdout.on('data', (bytes: Buffer) => this.receive(bytes));
  }

  private receive(bytes: Buffer): void {
    if (this.stopped) return;
    if (!this.pending || this.size + bytes.length > MAX_FRAME) { this.close(); return; }
    this.chunks.push(bytes);
    this.size += bytes.length;
    const end = bytes.indexOf(10);
    if (end === -1) return;
    if (end !== bytes.length - 1) { this.close(); return; }
    try {
      const value: unknown = JSON.parse(Buffer.concat(this.chunks, this.size).toString('utf8'));
      this.chunks = [];
      this.size = 0;
      this.pending.succeed(value);
    } catch { this.close(); }
  }

  request(args: MacCuaRequest, signal: AbortSignal): Promise<unknown> {
    if (this.stopped || this.pending || signal.aborted) return Promise.reject(new Error('Calculator helper unavailable.'));
    const frame = JSON.stringify(args) + '\n';
    if (Buffer.byteLength(frame) > 8_192) return Promise.reject(new Error('Calculator request is too large.'));
    return new Promise((resolve, reject) => {
      const cancel = () => this.close();
      const timeout = setTimeout(cancel, 3_000);
      const finish = () => {
        clearTimeout(timeout);
        signal.removeEventListener('abort', cancel);
        this.pending = undefined;
      };
      this.pending = { succeed: value => { finish(); resolve(value); }, fail: () => { finish(); reject(new Error('Calculator helper stopped.')); } };
      signal.addEventListener('abort', cancel, { once: true });
      this.child.stdin.write(frame);
    });
  }

  close(): void {
    if (this.stopped) return;
    this.stopped = true;
    this.pending?.fail();
    this.chunks = [];
    this.size = 0;
    this.child.kill('SIGKILL');
    this.child.stdin.destroy();
    this.child.stdout.destroy();
  }
}

/** Native-menu-only grant; tied to one foreground project conversation, its worker and its next composer input. */
export class CalculatorPreview {
  private providers = new Map<string, Worker>();
  private current?: Grant;
  private requesting = false;
  private alerting = false;

  constructor(private readonly deps: {
    enabled: boolean;
    platform: NodeJS.Platform;
    helper: string;
    stopKey: () => boolean;
    target: () => Target | undefined;
    trustedAX: () => boolean;
    ask: (window: BrowserWindow, options: MessageBoxOptions) => Promise<{ response: number }>;
    notice: (owner: string, message: string) => void;
  }) {}

  private helperAvailable(): boolean {
    if (!this.deps.enabled || this.deps.platform !== 'darwin') return false;
    try {
      const info = lstatSync(this.deps.helper);
      return info.isFile() && !!(info.mode & 0o111);
    } catch { return false; }
  }

  async arm(): Promise<void> {
    if (this.requesting || this.alerting) return;
    const initial = this.deps.target();
    const worker = initial && this.providers.get(initial.thread);
    if (!initial || !worker) return;
    this.stop();
    this.requesting = true;
    try {
      let blocker: string | undefined;
      if (initial.restricted) blocker = 'Calculator preview needs a foreground conversation with Plan and Unattended disabled.';
      else if (!initial.ready) blocker = 'Wait for this project conversation to finish its current task.';
      else if (!this.helperAvailable()) blocker = 'This build does not include the Mac Calculator helper.';
      else if (!this.deps.stopKey()) blocker = 'The emergency Stop shortcut could not be registered.';
      else if (!this.deps.trustedAX()) blocker = 'Allow Bimax in System Settings → Privacy & Security → Accessibility, then try again. Bimax will not change this setting for you.';
      if (blocker) {
        await this.deps.ask(initial.window, { type: 'info', message: 'Calculator preview unavailable', detail: blocker });
        return;
      }
      const pending = new AbortController();
      const candidate: Grant = {
        owner: initial.thread, window: initial.window, worker, cancel: pending,
        expiry: Date.now() + TIME_LIMIT,
        timer: setTimeout(() => this.revoke(candidate), TIME_LIMIT),
      };
      this.current = candidate;
      const { response } = await this.deps.ask(initial.window, {
        type: 'question',
        message: 'Allow Calculator for the next message?',
        detail: 'Only the built-in macOS Calculator is in scope. Your configured model may receive button labels and numeric values from the Calculator window, and they may appear in chat history. Close Calculator History and use only non-sensitive numbers. No screenshots are shared. Each button press asks first. Send your next message in this conversation, then switch to Calculator. Press ' + STOP_CALCULATOR_LABEL + ' to stop at any time.',
        buttons: ['Cancel', 'Allow next message'], defaultId: 0, cancelId: 0, signal: pending.signal,
      });
      const target = this.deps.target();
      if (response !== 1 || this.current !== candidate || pending.signal.aborted || !target?.ready || target.restricted
        || target.thread !== initial.thread || target.window !== initial.window || target.inputId !== initial.inputId
        || this.providers.get(initial.thread) !== worker) { this.revoke(candidate); return; }
      this.deps.notice(initial.thread, 'Calculator preview is armed for one chat message. Send the calculation, then switch to Calculator. Stop: ' + STOP_CALCULATOR_LABEL + '.');
    } catch {
      this.stop();
    } finally {
      this.requesting = false;
    }
  }

  /** Pre-submit only. A queued/background input or an engine restored after a crash cannot reuse consent. */
  attachInput(owner: string, inputId: string, modelText: string): string {
    const grant = this.current;
    if (!grant || this.requesting || grant.owner !== owner || grant.inputId) return modelText;
    if (!this.valid(grant, true)) { this.revoke(grant); return modelText; }
    grant.inputId = inputId;
    return '[Calculator preview: the person enabled MacComputerTool for this message only. Use it only for this Calculator task and use the observed result, not a simulated click. The person will switch to Calculator. A refused operation is not success.]\n\n' + modelText;
  }

  finish(owner: string): void {
    const grant = this.current;
    if (grant?.owner === owner) this.revoke(grant);
  }

  select(owner: string): void {
    if (this.current && this.current.owner !== owner) this.stop();
  }

  stop(): void {
    if (this.current) this.revoke(this.current);
  }

  private revoke(grant: Grant): void {
    if (this.current !== grant) return;
    this.current = undefined;
    clearTimeout(grant.timer);
    grant.cancel.abort();
    grant.helper?.close();
  }

  private valid(grant: Grant, arming = false): boolean {
    const active = this.deps.target();
    return this.current === grant && grant.expiry > Date.now() && !grant.cancel.signal.aborted
      && this.providers.get(grant.owner) === grant.worker && !!active && !active.restricted && active.thread === grant.owner
      && active.window === grant.window && (arming ? active.ready : active.running && !!grant.inputId && active.inputId === grant.inputId);
  }

  binding(owner: string): EmbeddedToolsBinding | undefined {
    if (!this.helperAvailable()) return undefined;
    this.finish(owner);
    const worker = Symbol();
    this.providers.set(owner, worker);
    const grantForWorker = () => {
      const grant = this.current;
      return grant && grant.owner === owner && grant.worker === worker && this.valid(grant) ? grant : undefined;
    };
    return createMacCuaBinding({
      bundle: BUNDLE,
      allowed: () => !!grantForWorker(),
      request: async (request, signal) => {
        const grant = grantForWorker();
        if (!grant || signal.aborted || (request.op !== 'observe' && request.op !== 'press')) throw new Error('Calculator preview is not active.');
        if (request.op === 'observe') {
          // The first model call may return while the user is still clicking back into Calculator.
          // The helper independently checks the *exact* frontmost app, not merely that BiMax blurred.
          if (!await this.waitForFocusChange(grant, signal)) throw new Error('Bring Calculator to the front and try again.');
        }
        if (!this.valid(grant) || signal.aborted) throw new Error('Calculator preview stopped.');
        return (grant.helper ??= new CalculatorHelper(this.deps.helper)).request(request, AbortSignal.any([signal, grant.cancel.signal]));
      },
      confirm: async ({ operation, label }, signal) => {
        const grant = grantForWorker();
        if (!grant || operation !== 'press' || this.alerting || signal.aborted) return false;
        this.alerting = true;
        try {
          const pending = AbortSignal.any([signal, grant.cancel.signal]);
          const { response } = await this.deps.ask(grant.window, {
            type: 'question',
            message: 'Press this Calculator button?',
            detail: `Button: ${label.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, ' ').slice(0, 160)}\n\nChoose Allow once, then switch back to Calculator within 8 seconds. Stop: ${STOP_CALCULATOR_LABEL}.`,
            buttons: ['Cancel', 'Allow once'], defaultId: 0, cancelId: 0, signal: pending,
          });
          return response === 1 && await this.waitForFocusChange(grant, pending);
        } catch { return false; }
        finally { this.alerting = false; }
      },
      endGrant: () => {
        const grant = grantForWorker();
        if (grant) this.revoke(grant);
      },
      close: () => {
        if (this.providers.get(owner) !== worker) return;
        this.finish(owner);
        this.providers.delete(owner);
      },
    });
  }

  private async waitForFocusChange(grant: Grant, signal: AbortSignal): Promise<boolean> {
    const deadline = Date.now() + 8_000;
    while (this.valid(grant) && !signal.aborted && Date.now() < deadline) {
      if (!grant.window.isFocused()) return true;
      try { await sleep(60, undefined, { signal }); } catch { return false; }
    }
    return false;
  }
}
