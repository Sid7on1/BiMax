import * as path from 'path';
import { resolvePath } from '../path.util';
import { IGovernor } from '../../core/interfaces';
import { buildTool } from '../tool.factory';
import { fileStateCache } from '../../memory/file-state-cache';

interface FreeContextArgs {
  reason: string;
  items: string[];
}

/** Most recent tool results left intact when releasing tool_results (mirrors ContextManager). */
const KEEP_RECENT_TOOL_RESULTS = 6;

/**
 * FreeContextTool — model-driven explicit context release (Bimax-unique).
 *
 * When the model is done working with a set of files or tool results and
 * wants to free context window space, it calls this tool instead of waiting
 * for the ContextManager to evict them automatically. Released files are
 * marked in FileStateCache so they are excluded from post-compact restoration,
 * and "tool_results" ACTUALLY clears eligible historical tool-result bodies
 * from the active session context (measured, not merely acknowledged).
 */
export const createFreeContextTool = (governor: IGovernor) => buildTool({
  name: 'FreeContextTool',
  description: `Explicitly releases context items you no longer need, freeing space in the context window.

Call this when you are done with specific files or have processed a tool result and won't need it again. Released files are excluded from automatic post-compaction restoration.

# When to use
- After reviewing a file to understand something (and you won't edit it)
- After processing a large tool result you've already extracted the key info from
- When the context window is getting full and some of your working set is no longer relevant

# Instructions
- Pass file paths as items (relative or absolute)
- Pass "tool_results" to immediately clear old tool-result bodies from this session (the most recent ${KEEP_RECENT_TOOL_RESULTS} are kept)
- Always provide a reason so the session log is interpretable`,
  isDestructive: false,
  isConcurrencySafe: false,
  schema: {
    type: 'object',
    properties: {
      reason: {
        type: 'string',
        description: 'Why you are releasing this context (e.g. "review complete", "no longer relevant").',
      },
      items: {
        type: 'array',
        items: { type: 'string' },
        description: 'File paths to release from context tracking (relative or absolute), and/or "tool_results" to clear old tool-result history now.',
      },
    },
    required: ['reason', 'items'],
  },
  execute: async (args: FreeContextArgs, context?: any) => {
    const cwd = context?.cwd || process.cwd();
    const released: string[] = [];

    for (const item of args.items) {
      if (!item) continue;
      if (item === 'tool_results') {
        if (!context?.releaseToolResults) {
          released.push('(tool results — no live session context available to this call)');
          continue;
        }
        const { cleared, tokensBefore, tokensAfter } = context.releaseToolResults();
        released.push(cleared > 0
          ? `${cleared} historical tool result(s) cleared — context estimate ${tokensBefore} → ${tokensAfter} tokens (~${tokensBefore - tokensAfter} freed; newest ${KEEP_RECENT_TOOL_RESULTS} kept intact)`
          : `tool results — nothing eligible to clear safely`);
        continue;
      }

      const absPath = resolvePath(item, cwd);
      fileStateCache.markEvicted(absPath);
      released.push(path.relative(cwd, absPath) || item);
    }

    if (released.length === 0) {
      return 'No items released — nothing matched. Paths must be existing files in the project.';
    }

    const lines = [
      `Released ${released.length} context item(s). Reason: ${args.reason}.`,
      ...released.map(r => `  • ${r}`),
      '',
      'Released files will not be restored after the next compaction. Proceed with the current task.',
    ];

    return lines.join('\n');
  },
}, governor);
