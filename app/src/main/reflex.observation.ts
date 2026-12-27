import type { EmbeddedToolsBinding } from './embedded.tools';

/** Produced by the trusted host, never supplied by the provider or parsed from a tool's text. */
export interface ReflexFrame {
  revision: number;
  /** Original observation time in Unix milliseconds. */
  capturedAt: number;
  scope: 'window' | 'dialog';
  controls: {
    label: string;
    role: string;
    layer: 'window' | 'dialog';
    visible: boolean;
    /** Local host evidence only. 88 quantized glyph class scores, no bitmap. */
    iconLogits?: string;
    section?: string;
    origin?: 'ax' | 'ocr' | 'symbol' | 'icon' | 'caption' | 'unclassified' | 'descendant';
    glyph?: boolean;
    enabled: boolean;
    /** Normalized left, top, right, bottom, relative to the observed window. */
    box: [number, number, number, number];
  }[];
}

export const OBSERVE_WINDOW = 'ObserveWindowTool';

/**
 * Bind only in a turn that already has permission to observe one particular window.
 * The callback owns that window and must return undefined if its grant or focus expires.
 * There is no desktop capture, path selection, target parameter or action in this binding.
 */
export function reflexObservationBinding(
  observe: (signal: AbortSignal) => Promise<ReflexFrame | undefined>,
): EmbeddedToolsBinding {
  let closed = false;
  return {
    tools: [{
      name: OBSERVE_WINDOW,
      scopeOnly: true,
      outputSource: 'screen',
      description: 'Check the authorized window for a possible control matching the user request. Read only. No input is sent.',
      schema: { type: 'object', properties: {}, additionalProperties: false },
    }],
    async execute(name, args, signal) {
      if (closed || signal.aborted || name !== OBSERVE_WINDOW || !args || typeof args !== 'object' ||
          Array.isArray(args) || Object.keys(args).length !== 0) return { ok: false };
      try {
        const frame = await observe(signal);
        if (!frame || signal.aborted || closed) return { ok: false };
        // The engine strips this private field before forming any tool receipt.
        return { ok: true, reflexAX: frame };
      } catch {
        return { ok: false };
      }
    },
    close() { closed = true; },
  };
}
