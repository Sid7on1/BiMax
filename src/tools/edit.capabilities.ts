/** File writers that need both a checkpoint and a post-operation claim. */
export const FILE_WRITERS: ReadonlySet<string> = new Set(['WriteFileTool', 'EditFileTool', 'MultiEditTool', 'SymbolEditTool', 'NotebookEditTool', 'DocumentTool']);

export function isNotebookRead(name: string, args: Record<string, unknown>): boolean {
  return name === 'NotebookEditTool' && String(args.action).toLowerCase() === 'read';
}

export function writesFile(name: string, args: Record<string, unknown>): boolean {
  return FILE_WRITERS.has(name) && !isNotebookRead(name, args)
    && (name !== 'DocumentTool' || ['create', 'finalize'].includes(String(args.action || 'create')));
}
