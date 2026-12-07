import type { EditorState } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';

// Per-file EditorStates live OUTSIDE React so tab switches and pane close/reopen keep each
// file's undo history and cursor. Cleared when the project changes.
interface FileBuffer { state: EditorState; savedDoc: string }
export const buffers = new Map<string, FileBuffer>();
let buffersProject = '';

export function resetEditorBuffers(project: string): void {
  if (project !== buffersProject) {
    buffers.clear();
    buffersProject = project;
  }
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
  const doc = currentView && currentPath === path ? currentView.state.doc.toString() : buffer?.state.doc.toString();
  if (doc === undefined) return false;
  try {
    await window.bimax.files.write(path, doc);
    if (buffer) buffer.savedDoc = doc;
    return true;
  } catch {
    return false;
  }
}

/** Row 2's search control. Returns false when there is no editor to search. */
export function openEditorSearch(): boolean {
  if (!searchCurrentView) return false;
  searchCurrentView();
  return true;
}
