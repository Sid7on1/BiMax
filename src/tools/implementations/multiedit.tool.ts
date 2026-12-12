import type { IGovernor } from '../../core/interfaces';
import { buildTool } from '../tool.factory';
import { applyExactPatch } from '../exact.patch';

export const createMultiEditTool = (governor: IGovernor) => buildTool({
  name: 'MultiEditTool',
  description: `Validates a batch of exact-string replacements across one or more files before writing. Use this for coordinated refactors (e.g. rename a symbol across files or change a signature and its callers).

# Instructions
- Provide an \`edits\` array. Each entry: { path, oldString, newString, replaceAll? }.
- Copy each \`oldString\` from a current ReadFileTool, GrepTool, or CodeSearchTool excerpt. It must match its file exactly and be unique unless \`replaceAll: true\`.
- Multiple edits to the same file are applied in array order; write later edits against the result of earlier ones.
- If ANY edit fails validation, the whole batch is rejected and no file is modified.`,
  // Governance is enforced per-file inside execute, so the factory wrapper stays out of the way.
  isDestructive: false,
  isConcurrencySafe: false,
  approvalHandledInternally: true,
  schema: {
    type: 'object',
    properties: {
      edits: {
        type: 'array',
        description: 'The list of edits to validate and approve as one batch.',
        items: {
          type: 'object',
          properties: {
            path: { type: 'string', description: 'File to edit (supports ~/).' },
            oldString: { type: 'string', description: 'Exact text to replace.' },
            newString: { type: 'string', description: 'Replacement text.' },
            replaceAll: { type: 'boolean', description: 'Replace every occurrence (default false).' },
          },
          required: ['path', 'oldString', 'newString'],
        },
      },
    },
    required: ['edits'],
  },
  execute: (args, context) => applyExactPatch('MultiEditTool', args, governor, context),
}, governor);
