import type { EditorState } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';

// Per-file EditorStates live OUTSIDE React so tab switches and pane close/reopen keep each
// file's undo history and cursor. Only unsaved drafts survive project changes.
interface FileBuffer { pane?: symbol; state: EditorState; savedDoc: string; truncated?: boolean; saving?: boolean }
export const buffers = new Map<string, FileBuffer>();
let buffersProject = '';

const parked = new Map<string, Map<string, FileBuffer>>();

export function resetEditorBuffers(project: string): string[] {
  if (project !== buffersProject) {
    const drafts = new Map([...buffers].filter(([, b]) => b.saving || b.state.sliceDoc() !== b.savedDoc));
    if (drafts.size) parked.set(buffersProject, drafts);
    buffers.clear();
    for (const [key, value] of parked.get(project) ?? []) buffers.set(key, value);
    parked.delete(project);
    buffersProject = project;
    currentPath = null;
  }
  return [...buffers].filter(([, b]) => b.state.sliceDoc() !== b.savedDoc).map(([name]) => name);
}

/**
 * The live view, kept in module scope alongside the buffers.
 *
 * The editor's toolbar is no longer inside this component — it is row 2 of the workbench, above
 * whichever tab is showing — so the two need one way to talk. A module-level handle is the same
 * shape `insertIntoComposer` already uses in FilesPanel, and it cannot go stale the way a ref
 * passed through three components can: there is exactly one EditorView at a time.
 */
let currentView: EditorView | null = null;
/** The file `currentView` is showing; the others are parked in `buffers`. */
let currentPath: string | null = null;
let searchCurrentView: (() => void) | undefined;

export function setEditorView(view: EditorView | null, search?: () => void): void {
  currentView = view;
  searchCurrentView = search;
  if (!view) currentPath = null;
}

export function setEditorPath(path: string | null): void {
  currentPath = path;
}

/** Drop a file's parked undo history. The tab strip owns closing now, so it owns this too. */
export function dropEditorBuffer(path: string): void {
  buffers.delete(path);
}

/**
 * Save a file from outside the pane: closing a tab with unsaved edits chose Save (App.tsx
 * `closeFiles`). The file on screen lives in the view; any other is its parked buffer — which is why
 * a background tab can be saved without being shown first.
 */
export async function saveEditorBuffer(path: string): Promise<boolean> {
  const buffer = buffers.get(path);
  if (!buffer || buffer.truncated || buffer.saving) return false;
  const project = buffersProject;
  const doc = (currentPath === path && currentView ? currentView.state : buffer.state).sliceDoc();
  buffer.saving = true;
  try {
    await window.bimax.files.write(path, doc, buffer.savedDoc, project);
    buffer.savedDoc = doc;
    return project === buffersProject && buffers.get(path) === buffer && buffer.state.sliceDoc() === doc;
  } catch {
    return false;
  } finally { buffer.saving = false; }
}

/** Row 2's search control. Returns false when there is no editor to search. */
export function openEditorSearch(): boolean {
  if (!searchCurrentView) return false;
  searchCurrentView();
  return true;
}
