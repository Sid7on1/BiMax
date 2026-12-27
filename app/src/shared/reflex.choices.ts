/** Public names only. These labels cannot execute a tool. */
export const REFLEX_TOOLS = [
  ['ReadFileTool', 'Read a known text file'],
  ['GlobTool', 'List matching filenames'],
  ['GrepTool', 'Search for text in files'],
  ['CodeSearchTool', 'Find code by meaning'],
  ['RelatedTestsTool', 'Run related tests'],
  ['ReadDocumentTool', 'Read a document or image'],
  ['WebSearchTool', 'Search the web'],
  ['WebFetchTool', 'Read a specific web page'],
] as const;
export const REFLEX_OPTIONS = [...REFLEX_TOOLS, ['none', 'No matching tool'], ['ambiguous', 'Ask for clarification']] as const;
export type ChoiceRequest = { action: 'count' } | { action: 'clear'; confirmed: true }
  | { action: 'save'; query: string; choice: string; consent: true };
export type ChoiceResult = { count: number; error?: string };
