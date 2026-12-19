import * as fs from 'fs';
import * as path from 'path';
import { randomUUID } from 'node:crypto';
import { engineEvents, MessageEntry, ToolCallEntry, getSessionTokenEstimate } from './events';
import { sessionDir, newSessionId } from './session';
import { redactSecretsDeep } from '../security/secret.scan';
import {
  startSessionMeta, recordFirstUserMessage, recordSessionProgress, endSessionMeta, resumeSessionMeta,
} from '../db/session.meta';

/**
 * The session recorder — the single producer behind every session surface (/sessions, /resume,
 * the desktop sidebar/gallery/home, ui_snapshot.sessions). It listens on engineEvents and appends the
 * live transcript to `<project>/.breakglass/sessions/<id>.jsonl`, one JSON line per entry:
 *
 *   - chat messages as their MessageEntry shape (the format SessionStore has always read), and
 *   - tool activity as `{ role: 'tool', toolName, input, output, … }` lines. The reader merges a
 *     tracked start and result by activity ID before restoring tool cards or model context.
 *
 * The session (file + meta record) is created LAZILY on the first user/assistant message, so boot
 * chatter and onboarding menus never litter the list with empty "Untitled" threads. `/clear`
 * rotates to a fresh session (the previous one stays resumable — that's what makes "New task"
 * non-destructive), and a true `/resume` calls switchTo() so new turns append to the resumed
 * thread's own file instead of forking a parallel one.
 *
 * Ink-era history: FullScreen owned session persistence; when Ink was retired the producers went
 * with it, leaving every consumer reading files nothing wrote. This restores the producer at the
 * engine layer, where every front-end (TUI, desktop) shares it.
 */

// Persisted tool output is capped so a noisy day-long session can't balloon the file; the /output
// viewer keeps the full text in memory via toolHistory.
const TOOL_OUTPUT_CAP = 20_000;

export class SessionRecorder {
  private id: string | null = null;
  private msgCount = 0;
  private storageWarning?: MessageEntry;

  /** The active session id, or null before the first message of a fresh thread. */
  currentId(): string | null {
    return this.id;
  }

  onMessage(msg: MessageEntry): void {
    if (!msg || typeof msg !== 'object' || !msg.role) return;
    // Before the thread exists, system chatter (boot notices, onboarding menus, status lines) is
    // not a task — only a user or assistant message starts one.
    if (!this.id && msg.role !== 'user' && msg.role !== 'assistant') return;
    if (msg === this.storageWarning || !this.append(msg)) return;
    if (msg.role === 'user' && typeof msg.content === 'string') {
      if (recordFirstUserMessage(msg.content)) engineEvents.emit('session_changed');
    }
    if (msg.role === 'user' || msg.role === 'assistant') {
      this.msgCount++;
      recordSessionProgress(this.msgCount, getSessionTokenEstimate());
    }
  }

  onToolResult(call: ToolCallEntry): void {
    if (!this.id || !call || !call.id) return; // no thread yet → nothing to attach tools to
    this.append({
      role: 'tool',
      id: call.id,
      activityId: call.activityId,
      toolName: call.toolName,
      input: call.input,
      output: String(call.output ?? '').slice(0, TOOL_OUTPUT_CAP),
      status: call.status,
      outcome: call.outcome,
      verificationProblem: call.verificationProblem,
      recoveredActivityIds: call.recoveredActivityIds,
      exitCode: call.exitCode,
      commandRunning: call.commandRunning,
      startTime: call.startTime,
      endTime: call.endTime,
      parentId: call.parentId,
      agentLabel: call.agentLabel,
      timestamp: new Date(),
    });
  }

  /** `/clear` — close the current thread (it stays resumable) and lazily start a fresh one. */
  rotate(): void {
    if (!this.id) return;
    endSessionMeta();
    this.id = null;
    this.msgCount = 0;
    engineEvents.emit('session_changed');
  }

  /** True resume: continue an EXISTING thread — new entries append to its file, meta reattaches. */
  switchTo(id: string, msgCount: number, fallbackTitle?: string): void {
    if (!id || id === this.id) return;
    endSessionMeta();
    this.id = id;
    this.msgCount = msgCount;
    resumeSessionMeta(id, fallbackTitle);
    engineEvents.emit('session_changed');
  }

  /** Engine shutdown — flush the meta record's final counts and mark the session ended. */
  shutdown(): void {
    endSessionMeta();
  }

  private append(line: object): boolean {
    try {
      const data = JSON.stringify(redactSecretsDeep(line)) + '\n';
      if (this.id) {
        fs.appendFileSync(path.join(sessionDir(), `${this.id}.jsonl`), data, 'utf8');
      } else {
        fs.mkdirSync(sessionDir(), { recursive: true });
        const base = newSessionId();
        for (let n = 1; ; n++) {
          const id = n === 1 ? base : `${base}-${n}`;
          try {
            fs.appendFileSync(path.join(sessionDir(), `${id}.jsonl`), data, {flag: 'wx', mode: 0o600});
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'EEXIST') continue;
            throw error;
          }
          // Publish an id only after its first entry has been written.
          this.id = id;
          this.msgCount = 0;
          startSessionMeta(id, process.cwd());
          engineEvents.emit('session_changed');
          break;
        }
      }
      this.storageWarning = undefined;
      return true;
    } catch {
      // Do not recursively record this notice or claim that the missing
      // entry is recoverable. Retry storage on the next real event.
      if (!this.storageWarning) {
        this.storageWarning = { id: randomUUID(), role: 'system', level: 'error', timestamp: new Date(),
          content: 'Chat history could not be saved. Check free space and folder permissions. Copy important output before closing.' };
        engineEvents.emit('message', this.storageWarning);
      }
      return false;
    }
  }

}

let recorder: SessionRecorder | null = null;

/** Attach the recorder to engineEvents (idempotent). Called once from the headless entry. */
export function startSessionRecorder(): SessionRecorder {
  if (recorder) return recorder;
  recorder = new SessionRecorder();
  engineEvents.on('message', (m: MessageEntry) => recorder?.onMessage(m));
  engineEvents.on('steered', ({ text, inputId }: { text: string; inputId?: string }) => {
    recorder?.onMessage({ id: `input-${inputId ?? randomUUID()}`, role: 'user', origin: 'steering', content: text, timestamp: new Date() });
  });
  engineEvents.on('tool_call', (c: ToolCallEntry) => { if (c.activityId) recorder?.onToolResult(c); });
  engineEvents.on('tool_call_result', (c: ToolCallEntry) => recorder?.onToolResult(c));
  engineEvents.on('clear', () => recorder?.rotate());
  engineEvents.on('shutdown', () => recorder?.shutdown());
  return recorder;
}

/** The live recorder, or null when no front-end session is being recorded (workers, tests). */
export function getSessionRecorder(): SessionRecorder | null {
  return recorder;
}
