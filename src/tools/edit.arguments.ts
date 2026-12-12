export interface EditHunk {
  path: string;
  oldString: string;
  newString: string;
  replaceAll?: boolean;
}

const EDIT_ALIASES = {
  path: ['file_path', 'filePath'],
  oldString: ['old_string'],
  newString: ['new_string'],
  replaceAll: ['replace_all'],
} as const;

function canonicalHunk(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw;
  const input = { ...(raw as Record<string, unknown>) };
  for (const [name, aliases] of Object.entries(EDIT_ALIASES)) {
    const provided = [name, ...aliases].filter(key => Object.hasOwn(input, key));
    if (provided.length === 0) continue;
    const value = input[provided[0]];
    if (provided.some(key => input[key] !== value)) throw new Error('Conflicting values for ' + name + '.');
    input[name] = value;
    for (const alias of aliases) delete input[alias];
  }
  return input;
}

/** One alias contract for the model harness, direct tool calls, and checkpoints. */
export function normalizePatchArguments(tool: string, args: unknown): unknown {
  if (tool === 'EditFileTool') return canonicalHunk(args);
  if (tool !== 'MultiEditTool' || !args || typeof args !== 'object' || Array.isArray(args)) return args;
  const record = args as Record<string, unknown>;
  let edits = record.edits;
  if (typeof edits === 'string' && edits.trimStart().startsWith('[')) {
    try { edits = JSON.parse(edits); } catch { /* Report malformed input through normal schema validation. */ }
  }
  return Array.isArray(edits) ? { ...record, edits: edits.map(canonicalHunk) } : record;
}
