import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { EditorView, keymap, lineNumbers, highlightActiveLine, highlightActiveLineGutter, drawSelection } from '@codemirror/view';
import { EditorState } from '@codemirror/state';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { syntaxHighlighting, HighlightStyle, indentOnInput, bracketMatching, foldGutter, foldKeymap } from '@codemirror/language';
import { searchKeymap, highlightSelectionMatches, openSearchPanel } from '@codemirror/search';
import { findWidget } from './FindWidget';
import { closeBrackets, closeBracketsKeymap } from '@codemirror/autocomplete';
import { tags as t } from '@lezer/highlight';
import { javascript } from '@codemirror/lang-javascript';
import { python } from '@codemirror/lang-python';
import { go } from '@codemirror/lang-go';
import { json } from '@codemirror/lang-json';
import { css } from '@codemirror/lang-css';
import { html } from '@codemirror/lang-html';
import { markdown } from '@codemirror/lang-markdown';
import { yaml } from '@codemirror/lang-yaml';
import { buffers, resetEditorBuffers, saveEditorBuffer, setEditorPath, setEditorView } from '../editor.buffers';
import { cn } from '../lib/cn';
import { Markdown } from '../markdown';
import type { EditorArtifactSelection } from './ArtifactSelection';

/**
 * The workbench's file tab: real CodeMirror 6, undo history preserved per file (EditorStates
 * cached in module scope), ⌘S writes to disk via the main process. The user's own edits write
 * directly like any IDE — agent edits still flow through the engine's tools and Edit Shield.
 *
 * It draws no tabs or toolbar of its own: the workbench's file tabs and its file toolbar sit above
 * it (`Inspector.tsx`) — the `@` insert, Reveal in Finder, the save state and find are there.
 */

// --- The editor's theme -----------------------------------------------------------------------

/**
 * Glass, like every other pane, and readable in both themes.
 *
 * The editor used to paint its own `#0d0d0d` — the only opaque slab in a glass window (owner report, 2026-09-30:
 * "when I open a md file the background is black again") — and its colours were hardcoded for that black in BOTH
 * themes, so in Starlight it was a black block on a light panel. Now nothing here paints a ground: the pane under it
 * (`.evidence-studio`, `--pane-veil`) is the surface, and every colour is a `--code-*` token that styles.css defines per
 * theme. Those tokens are held to WCAG AA on the glass by `npm run check:glass-contrast`, which measures the code
 * itself — the syntax colours included, comments too — not just the chrome around it, because this is text people
 * read line by line. Under Increase Contrast and Reduce Transparency the pane goes dense or solid and the code with it.
 *
 * No `dark: true`: which theme applies is decided by the tokens, so the base theme's light/dark defaults are
 * overridden here for everything the editor shows (panels, buttons, text fields, fold markers).
 */
const workbenchTheme = EditorView.theme({
  '&': { backgroundColor: 'transparent', color: 'var(--code-ink)', fontSize: '12.5px', height: '100%' },
  '.cm-content': { fontFamily: "ui-monospace, 'SF Mono', SFMono-Regular, Menlo, Consolas, monospace", caretColor: 'var(--code-caret)', padding: '8px 0' },
  '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--code-caret)' },
  '&.cm-focused': { outline: 'none' },
  '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, ::selection': { backgroundColor: 'var(--code-selection-focused)' },
  '.cm-selectionBackground': { backgroundColor: 'var(--code-selection)' },
  '.cm-activeLine': { backgroundColor: 'var(--code-active-line)' },
  '.cm-gutters': { backgroundColor: 'transparent', color: 'var(--code-gutter)', border: 'none', borderRight: '1px solid var(--code-gutter-rule)' },
  '.cm-activeLineGutter': { backgroundColor: 'var(--code-active-line)', color: 'var(--code-gutter-active)' },
  '.cm-foldGutter .cm-gutterElement': { color: 'var(--code-gutter)' },
  '.cm-matchingBracket': { backgroundColor: 'var(--code-bracket)', outline: 'none' },
  '.cm-searchMatch': { backgroundColor: 'var(--code-match)' },
  '.cm-searchMatch.cm-searchMatch-selected': { backgroundColor: 'var(--code-match-selected)' },
  '.cm-selectionMatch': { backgroundColor: 'var(--code-selection-match)' },
  '.cm-scroller': { overflow: 'auto' },
  // Find floats over the code at the top right, Cursor-style (FindWidget.tsx, UI fix list item 9), instead of
  // docking a full-width bar across the file and pushing it down. The go-to-line dialog shares this slot, so it gets
  // the same floating card; the find widget draws its own.
  '.cm-panels': {
    position: 'absolute', top: '6px', right: '14px', left: 'auto', maxWidth: 'calc(100% - 28px)',
    backgroundColor: 'transparent', color: 'var(--color-ink)', border: 'none', zIndex: '20',
  },
  '.cm-panels.cm-panels-top': { borderBottom: 'none' },
  '.cm-panel:not(.find-widget-host)': {
    backgroundColor: 'var(--float-solid)', border: '1px solid var(--glass-edge-strong)', borderRadius: '10px',
    padding: '6px 8px', boxShadow: 'var(--shadow-pop)',
  },
  '.cm-panel:not(.find-widget-host) input, .cm-textfield': { backgroundColor: 'var(--glass-well)', color: 'var(--color-ink)', border: '1px solid var(--glass-edge-strong)' },
  '.cm-panel:not(.find-widget-host) .cm-button': { backgroundImage: 'none', backgroundColor: 'var(--glass-raise)', color: 'var(--color-ink)', border: '1px solid var(--glass-edge-strong)' },
  '.cm-foldPlaceholder': { backgroundColor: 'var(--glass-raise)', color: 'var(--color-dim)', border: '1px solid var(--glass-edge-strong)' },
});

/**
 * Syntax colour.
 *
 * This was previously a set of greys — #ffffff for keywords, #d1d1ce for strings, #b9b9b5 for
 * numbers — so the editor "highlighted" by font weight alone and read as plain white text. Weight
 * cannot carry the distinctions an editor needs: a string, a number and an identifier all look the
 * same, which is precisely the information highlighting exists to give.
 *
 * The hues are deliberately desaturated rather than the saturated primaries most themes use — the
 * surrounding UI is monochrome, and a code pane glowing in full-strength red and blue would be the
 * loudest thing in the window. Related tokens share a hue family so the eye groups them:
 * declarations warm, data green/gold, callables blue, types violet, and everything structural stays
 * grey so it recedes. The values are `--code-*` tokens (styles.css), one set per theme.
 */
const workbenchHighlight = HighlightStyle.define([
  { tag: [t.comment, t.blockComment, t.lineComment, t.docComment], color: 'var(--code-comment)', fontStyle: 'italic' },
  { tag: [t.keyword, t.controlKeyword, t.moduleKeyword, t.operatorKeyword, t.modifier], color: 'var(--code-keyword)', fontWeight: '600' },
  { tag: [t.definitionKeyword, t.self], color: 'var(--code-keyword)' },
  { tag: [t.string, t.special(t.string)], color: 'var(--code-string)' },
  { tag: [t.regexp, t.escape], color: 'var(--code-regexp)' },
  { tag: [t.number, t.bool, t.null, t.atom], color: 'var(--code-number)' },
  { tag: [t.function(t.variableName), t.function(t.propertyName), t.labelName], color: 'var(--code-function)' },
  { tag: [t.typeName, t.className, t.namespace, t.standard(t.typeName)], color: 'var(--code-type)' },
  { tag: [t.propertyName, t.attributeName], color: 'var(--code-property)' },
  { tag: [t.variableName, t.definition(t.variableName)], color: 'var(--code-variable)' },
  { tag: [t.operator, t.derefOperator], color: 'var(--code-operator)' },
  { tag: [t.punctuation, t.bracket, t.separator, t.paren, t.brace, t.squareBracket], color: 'var(--code-punctuation)' },
  { tag: [t.meta, t.processingInstruction, t.annotation, t.tagName], color: 'var(--code-meta)' },
  { tag: t.heading, color: 'var(--code-keyword)', fontWeight: '600' },
  { tag: t.link, color: 'var(--code-function)', textDecoration: 'underline' },
  { tag: t.emphasis, fontStyle: 'italic' },
  { tag: t.strong, fontWeight: '600' },
  { tag: t.invalid, color: 'var(--code-invalid)' },
  { tag: [t.inserted], color: 'var(--code-string)' },
  { tag: [t.deleted], color: 'var(--code-invalid)' },
]);

function langFor(path: string) {
  const ext = path.split('.').pop()?.toLowerCase() ?? '';
  switch (ext) {
    case 'ts': case 'tsx': return javascript({ typescript: true, jsx: true });
    case 'js': case 'jsx': case 'mjs': case 'cjs': return javascript({ jsx: true });
    case 'py': return python();
    case 'go': return go();
    case 'json': return json();
    case 'css': case 'scss': return css();
    case 'html': case 'xml': case 'svg': case 'vue': return html();
    case 'md': case 'markdown': return markdown();
    case 'yaml': case 'yml': return yaml();
    default: return [];
  }
}

export function EditorPane({
  active, project, onClose, onDirty, preview,
}: {
  /** The file this tab is showing. */
  active: string | null;
  project: string;
  /** Called when a file cannot be shown at all — a binary, or a read that failed. */
  onClose: (path: string) => void;
  /** Reported upward: the tab chip's dot and row 2's save state are drawn by the workbench. */
  onDirty: (path: string, isDirty: boolean) => void;
  /** Markdown rendered instead of source. The editor stays mounted underneath it. */
  preview: boolean;
}): React.ReactElement {
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const pane = useRef(Symbol('editor'));
  const activeRef = useRef<string | null>(null);
  const [savedFlash, setSavedFlash] = useState('');
  const [loadError, setLoadError] = useState('');
  const [previewText, setPreviewText] = useState('');

  const [partial, setPartial] = useState(false);

  const markDirty = useCallback((path: string, isDirty: boolean) => { onDirty(path, isDirty); }, [onDirty]);

  const save = useCallback(async (): Promise<boolean> => {
    const path = activeRef.current;
    const view = viewRef.current;
    const buffer = path && buffers.get(path);
    if (!path || !view || !buffer || view.state.doc !== buffer.state.doc || buffer.truncated) return false;
    const clean = await saveEditorBuffer(path);
    if (viewRef.current !== view || buffers.get(path) !== buffer) return false;
    markDirty(path, !clean);
    if (activeRef.current === path) {
      if (clean) {
        setSavedFlash(path.split('/').pop() ?? path);
        setTimeout(() => setSavedFlash(''), 1800);
      } else {
        setLoadError('Unsaved edits remain. Check for newer changes before saving again.');
        setTimeout(() => setLoadError(''), 3500);
      }
    }
    return clean;
  }, [markDirty]);

  const stateFor = useCallback((path: string, doc: string, truncated = false): EditorState => {
    return EditorState.create({
      doc,
      extensions: [
        EditorState.readOnly.of(truncated),
        EditorView.editable.of(!truncated),
        ...(doc.includes('\r\n') ? [EditorState.lineSeparator.of('\r\n')] : []),
        lineNumbers(),
        foldGutter(),
        history(),
        drawSelection(),
        indentOnInput(),
        bracketMatching(),
        closeBrackets(),
        highlightActiveLine(),
        highlightActiveLineGutter(),
        highlightSelectionMatches(),
        findWidget(),
        syntaxHighlighting(workbenchHighlight),
        workbenchTheme,
        langFor(path),
        EditorView.lineWrapping,
        keymap.of([
          { key: 'Mod-s', preventDefault: true, run: () => { void save(); return true; } },
          ...closeBracketsKeymap, ...defaultKeymap, ...searchKeymap, ...historyKeymap, ...foldKeymap, indentWithTab,
        ]),
        EditorView.updateListener.of((u) => {
          const active = activeRef.current === path ? path : null;
          if (active && u.view === viewRef.current) {
            const buf = buffers.get(active);
            if (buf) buf.state = u.state;
            if (u.docChanged) markDirty(active, !!buf && u.state.sliceDoc() !== buf.savedDoc);
          }
          if (u.selectionSet || u.docChanged) {
            u.view.requestMeasure({
              read: (view): EditorArtifactSelection | null => {
                const selection = view.state.selection.main;
                const file = activeRef.current?.split('/').pop();
                if (selection.empty || !file || !view.hasFocus) return null;
                const point = view.coordsAtPos(selection.head);
                if (!point) return null;
                const anchor = view.coordsAtPos(selection.anchor) ?? point;
                return { content: view.state.sliceDoc(selection.from, selection.to),
                  language: file.includes('.') ? file.split('.').pop() : 'text',
                  title: `${file} selection`, x: point.left, top: Math.min(point.top, anchor.top),
                  bottom: Math.max(point.bottom, anchor.bottom), preferBelow: selection.head > selection.anchor };
              },
              write: detail => window.dispatchEvent(new CustomEvent('bimax:editor-artifact-selection', { detail })),
            });
          }
        }),
      ],
    });
  }, [save, markDirty]);

  // One EditorView for the pane; tab switches swap EditorStates in and out of the buffer cache.
  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const view = new EditorView({ parent: host });
    viewRef.current = view;
    setEditorView(view, () => openSearchPanel(view));
    return () => { view.destroy(); viewRef.current = null; setEditorView(null); };
  }, []);

  useLayoutEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    resetEditorBuffers(project);
    activeRef.current = null;
    setEditorPath(null);
    setLoadError('');
    setSavedFlash('');
    setPartial(false);
    setPreviewText('');
    view.setState(EditorState.create({extensions:[EditorState.readOnly.of(true), EditorView.editable.of(false)]}));
    if (!active) return;

    const display = (state: EditorState, truncated: boolean) => {
      view.setState(state);
      activeRef.current = active;
      setEditorPath(active);
      setPartial(truncated);
      setPreviewText(state.doc.toString());
      view.focus();
    };
    const buf = buffers.get(active);
    if (buf) {
      // Recreate callbacks when a parked draft returns in a different pane.
      if (buf.pane !== pane.current) {
        buf.state = stateFor(active, buf.state.sliceDoc(), buf.truncated);
        buf.pane = pane.current;
      }
      display(buf.state, !!buf.truncated);
      return;
    }
    let cancelled = false;
    void window.bimax.files.read(active).then((preview) => {
      if (cancelled || viewRef.current !== view) return;
      if (preview.binary) {
        setLoadError(`${active} is a binary file`);
        setTimeout(() => setLoadError(''), 3000);
        onClose(active);
        return;
      }
      const state = stateFor(active, preview.content, preview.truncated);
      buffers.set(active, { pane: pane.current, state, savedDoc: preview.content, truncated: preview.truncated });
      display(state, preview.truncated);
    }).catch(() => {
      if (!cancelled) { setLoadError(`Could not read ${active}`); setTimeout(() => setLoadError(''), 3000); onClose(active); }
    });
    return () => { cancelled = true; };
  }, [project, active, stateFor, onClose]);

  // Preview reads the LIVE document, not the file on disk: previewing an edit you have not saved
  // yet is the whole reason the toggle sits next to the editor rather than opening a viewer.
  useEffect(() => {
    if (!preview) return;
    setPreviewText(viewRef.current?.state.doc.toString() ?? '');
  }, [preview, active]);

  // No `bg-bg` and no `border-l` on the root below: `bg-bg` is the opaque canvas colour, so this
  // pane was a solid slab inside a glass shell, and the rule down its edge was the seam that came
  // with it. The workbench's own `.evidence-studio` is the one place this side is painted.
  return (
    <div className="relative flex h-full min-w-0 flex-col">
      {partial && <div role="status" className="px-3 py-1 text-xs text-dim">Read-only preview. This file is too large to edit here.</div>}
      {/* The editor host stays mounted under the preview: unmounting it would destroy the
          EditorView, and with it the cursor and the undo history the buffer cache exists to keep. */}
      <div className={cn('relative min-h-0 flex-1', preview && 'invisible absolute inset-0')}>
        <div ref={hostRef} className="h-full [&_.cm-editor]:h-full" />
      </div>
      {preview && (
        <div data-artifact-text="" className="min-h-0 flex-1 overflow-y-auto px-4 py-3 text-[12.5px]">
          <Markdown text={previewText} />
        </div>
      )}
      {(savedFlash || loadError) && (
        <div
          className={cn(
            'anim-fade-up absolute bottom-3 left-1/2 z-10 -translate-x-1/2 rounded-full border border-line px-3 py-1 text-[11.5px] shadow-[0_6px_20px_rgba(0,0,0,0.4)]',
            loadError ? 'bg-rust/15 text-rust' : 'bg-raise text-moss',
          )}
        >
          {loadError || `Saved ${savedFlash}`}
        </div>
      )}
    </div>
  );
}
