import { engineEvents } from './events';

/** The spinner a permission prompt interrupts, so answering it resumes the turn instead of ending it. */
let spinnerBeforePrompt: { state: string; message: string } = { state: 'idle', message: 'Ready' };
engineEvents.on('spinner_state', (state: string, message?: string) => {
  if (state !== 'vetoing') spinnerBeforePrompt = { state: String(state), message: String(message ?? '') };
});

export class GlobalPrompter {
  private static isPrompting = false;

  public static register() {
    // No longer needs readline interface, React manages UI.
  }

  public static async ask(question: string, options: string[] = ['Yes', 'No', 'Always'], extra?: { body?: string; canResumeAutomatically?: () => boolean }): Promise<string> {
    // Workers without an interactive parent cannot resolve a local prompt.
    // Fail closed instead of leaving the worker waiting for its watchdog.
    if (Number(process.env.BIMAX_SUBAGENT_DEPTH) > 0 && !engineEvents.listenerCount('veto_prompt')) {
      throw new Error('Approval required in the parent chat. The sub-agent did not run this action.');
    }
    if (this.isPrompting) {
      throw new Error('[GlobalPrompter] Cannot prompt while another prompt is active.');
    }

    this.isPrompting = true;
    // The turn does not end when the user answers, so put back what the prompt interrupted ("thinking",
    // "executing") rather than reporting idle. Idle mid-turn hid the activity row after every approved
    // command, and the thread manager took it for the end of the turn.
    const resume = spinnerBeforePrompt;

    try {
      engineEvents.emit('spinner_state', 'vetoing', 'Governor is evaluating safety constraints...');
    } catch {
      this.isPrompting = false;
      throw new Error('[GlobalPrompter] Failed to emit spinner state.');
    }

    return new Promise((resolve) => {
      try {
        engineEvents.emit('veto_prompt', question, options, (answer: string) => {
          this.isPrompting = false;
          engineEvents.emit('spinner_state', resume.state, resume.message);
          resolve(answer.trim());
        }, false, false, extra?.body, extra?.canResumeAutomatically);
      } catch (e) {
        this.isPrompting = false;
        engineEvents.emit('spinner_state', resume.state, resume.message);
        throw e;
      }
    });
  }

  public static isBusy(): boolean {
    return this.isPrompting;
  }
}
