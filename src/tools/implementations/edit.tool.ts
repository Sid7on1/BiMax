import type { IGovernor } from '../../core/interfaces';
import { buildTool } from '../tool.factory';
import { applyExactPatch } from '../exact.patch';
export { closestRegion } from '../exact.patch';

export const createEditFileTool = (governor: IGovernor) => buildTool({
  name: 'EditFileTool',
  description: `Performs an exact string replacement inside an existing file. This is the correct tool for modifying code: it is surgical, reviewable, and never rewrites the rest of the file. Prefer it over WriteFileTool (full overwrite) and over \`sed\` via BashTool.

# Instructions
- **oldString** must match the file content EXACTLY, including indentation and line breaks.
- Copy it from a current ReadFileTool, GrepTool, or CodeSearchTool excerpt.
- **Keep oldString SMALL** — prefer one line, or a few lines, anchored on a single unique line. Large multi-line blocks with deep indentation are error-prone to reproduce verbatim and are the #1 cause of failed edits. Make several small edits instead of one big one.
- **oldString must be unique** in the file, or the edit fails — include just enough surrounding context to disambiguate. Alternatively pass \`replaceAll: true\` to replace every occurrence.
- **newString** must differ from oldString.
- The file must already exist; use WriteFileTool to create new files.`,
  isDestructive: true,
  approvalHandledInternally: true,
  schema: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'Path to the file to edit (supports ~/ for home dir).' },
      oldString: { type: 'string', description: 'The exact text to replace (must match the file verbatim).' },
      newString: { type: 'string', description: 'The replacement text.' },
      replaceAll: { type: 'boolean', description: 'Replace every occurrence instead of requiring uniqueness (default false).' },
    },
    required: ['path', 'oldString', 'newString'],
  },
  execute: (args, context) => applyExactPatch('EditFileTool', args, governor, context),
}, governor);
