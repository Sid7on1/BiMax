import type {} from '../renderer/src/global';
import fs from 'fs';
import path from 'path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { composerOverflow, COMPOSER_MAX_HEIGHT, approvalLevel } from '../renderer/src/composer.model';
import { createHoverIntent, HOVER_CLOSE_DELAY_MS } from '../renderer/src/hover.intent';
import { visibleThreads, THREADS_PAGE } from '../renderer/src/threads.list.model';
import { QuickBarLesson } from '../renderer/src/components/ProjectWelcome';
import { ancestorsOf, closeTabs, cycleTab, filesToClose, neighbourAfterClose, tabLabel } from '../renderer/src/workbench.tabs';
// The workbench imports the terminal, whose stylesheet jest cannot load; the terminal is not under test here.
jest.mock('../renderer/src/components/TerminalPanel', () => ({ TerminalPanel: () => null }));
import { Inspector } from '../renderer/src/components/Inspector';
import { MATCH_COUNT_CAP, matchStatus, nearestMatch, statusText } from '../renderer/src/components/FindWidget';
import { EditorSelection, EditorState } from '@codemirror/state';
import { SearchQuery } from '@codemirror/search';
import { inspectorTabs, type WorkbenchTab } from '../renderer/src/inspector.model';
// The renderer's `window.bimax` declaration, which ProjectWelcome compiles against.
import type {} from '../renderer/src/global';
import { CONFIG_WIRE_KEYS } from '../../../src/protocol/config.wire';
import { Markdown } from '../renderer/src/markdown';

/**
 * The owner's UI fix list, 2026-09-30 (`front inspo/14-ui-fix-list-2026-09-30.md`). One block per item,
 * each written to fail against the code the owner reported.
 */

const repo = path.resolve(__dirname, '../../..');
const read = (rel: string): string => fs.readFileSync(path.join(repo, rel), 'utf8');
const css = read('app/src/renderer/src/styles.css');
const settingsCss = read('app/src/renderer/src/components/settings.css');

describe('item 1 — the placeholder never gets a scrollbar', () => {
  test('an empty field never scrolls, however tall its wrapped placeholder measures', () => {
    expect(composerOverflow('', 900)).toBe('hidden');
    expect(composerOverflow('', COMPOSER_MAX_HEIGHT + 1)).toBe('hidden');
  });
  test('typed text scrolls only once it is taller than the cap', () => {
    expect(composerOverflow('short', 40)).toBe('hidden');
    expect(composerOverflow('a lot', COMPOSER_MAX_HEIGHT)).toBe('hidden');
    expect(composerOverflow('a lot', COMPOSER_MAX_HEIGHT + 1)).toBe('auto');
  });
  test('the field applies the rule, refits on width changes, and the placeholder is one line', () => {
    const composer = read('app/src/renderer/src/components/Composer.tsx');
    expect(composer).toContain('ta.style.overflowY = composerOverflow(ta.value, full, maxHeight)');
    expect(composer).toContain('new ResizeObserver(');
    expect(css).toMatch(/\.composer-input::placeholder \{ white-space: nowrap; overflow: hidden; text-overflow: ellipsis; \}/);
  });
});

describe('items 2, 3, 13 — floating surfaces are readable over live content', () => {
  test('the floating veil is the solid floating tint at 94%, in every theme block', () => {
    const veils = [...css.matchAll(/--float-veil: ([^;]+);/g)].map((m) => m[1]);
    // @theme, .theme-moonlight, .theme-starlight, and the Reduce Transparency override.
    expect(veils).toEqual([
      'color-mix(in srgb, var(--float-solid) 94%, transparent)',
      'color-mix(in srgb, var(--float-solid) 94%, transparent)',
      'color-mix(in srgb, var(--float-solid) 94%, transparent)',
      'var(--float-solid)',
    ]);
  });
  test('menus and dialogs take it: the liquid-glass material and the Settings shell', () => {
    expect(css).toMatch(/\.liquid-glass \{\n {2}position: relative;\n {2}isolation: isolate;\n {2}background: var\(--float-veil\);/);
    expect(settingsCss).toMatch(/\.settings-shell\s*\{[^}]*\bbackground:\s*var\(--float-veil\);/);
  });
});

describe('Profile and Settings on the rail', () => {
  test('Profile gives access to Settings and Themes', () => {
    const sidebar = read('app/src/renderer/src/components/TaskSidebar.tsx');
    const rail = read('app/src/renderer/src/components/SidebarRail.tsx');
    expect(rail).toContain('aria-label="Home"');
    expect(rail.match(/<button\b/g)).toHaveLength(1);
    expect(rail).toContain('label="Profile"');
    expect(rail).toContain('label="Settings"');
    expect(rail).toContain('label="Themes"');
    expect(rail).toContain('role="group" aria-label="Themes"');
    expect(sidebar).not.toContain('onOpenSettings');
    expect(sidebar).not.toContain('Change appearance');
    expect(sidebar).not.toContain('Quick settings');
    expect(sidebar).not.toMatch(/label: 'App health'/);
  });

  test('the full Settings still exposes all five switches', () => {
    const settings = read('app/src/renderer/src/components/SettingsDialog.tsx');
    for (const key of ['notificationBell', 'selfCritic', 'autoVerify', 'gitAutoCommit', 'reducedMotion']) {
      expect(settings).toContain(`key: '${key}'`);
    }
  });
});

describe('item 6 — the Threads list shows five, and its rows are not toolbars', () => {
  const threads = Array.from({ length: 9 }, (_, i) => ({ id: `t${i}` }));
  test('five, then "Show more" for the rest', () => {
    expect(THREADS_PAGE).toBe(5);
    const { shown, hidden } = visibleThreads(threads, null, false);
    expect(shown.map((t) => t.id)).toEqual(['t0', 't1', 't2', 't3', 't4']);
    expect(hidden).toBe(4);
  });
  test('the thread you are in is always visible, and the list stays five long', () => {
    const { shown, hidden } = visibleThreads(threads, 't7', false);
    expect(shown.map((t) => t.id)).toEqual(['t0', 't1', 't2', 't3', 't7']);
    expect(hidden).toBe(4);
    expect(visibleThreads(threads, 't2', false).shown.map((t) => t.id)).toEqual(['t0', 't1', 't2', 't3', 't4']);
  });
  test('expanded, or five or fewer, shows everything', () => {
    expect(visibleThreads(threads, null, true)).toEqual({ shown: threads, hidden: 0 });
    expect(visibleThreads(threads.slice(0, 5), null, false).hidden).toBe(0);
  });
  test('a row offers Resume/Stop, Rename and Bin; the rest is behind "…"', () => {
    const list = read('app/src/renderer/src/components/ThreadsList.tsx');
    for (const visible of ['label="Resume"', 'label="Stop only this thread"', 'label="Rename"', 'label="Move to the Bin"', 'label="More actions for this thread"']) {
      expect([visible, list.includes(visible)]).toEqual([visible, true]);
    }
    // No longer a standing row of text buttons: these live only inside the "…" menu.
    expect(list).not.toContain('Priority: {');
    expect(list).not.toContain("'Link to current'");
    expect(list).toContain('<SeedMenuLabel>Priority</SeedMenuLabel>');
    expect(css).toContain('.thread-row-actions { background: var(--glass-solid);');
  });
});

describe('item 7 — the current recent is marked by glass, not a white strip', () => {
  test('no light bar down the active row, and no sheen line across it', () => {
    expect(css).toContain('.sidebar-shell .glass-row[data-active] { background: var(--glass-raise); }');
    expect(css).not.toMatch(/glass-row\[data-active\][^{]*\{[^}]*inset 2px 0 0/);
    expect(css).toMatch(/\.glass-row\[data-active='true'\] \{\n {2}background: var\(--glass-raise\);\n\}/);
  });
});

describe('item 12 — the permission pill states the engine\'s gates', () => {
  test('each combination of gates names one level', () => {
    expect(approvalLevel({ askBeforeEdits: true, readOnly: false, unattended: false })).toBe('ask');
    expect(approvalLevel({ askBeforeEdits: false, readOnly: false, unattended: false })).toBe('auto');
    expect(approvalLevel({ askBeforeEdits: false, readOnly: true, unattended: false })).toBe('readOnly');
    expect(approvalLevel({ askBeforeEdits: false, readOnly: false, unattended: true })).toBe('unattended');
    // Read-only wins: nothing is written, whatever else is set.
    expect(approvalLevel({ askBeforeEdits: true, readOnly: true, unattended: true })).toBe('readOnly');
    expect(approvalLevel({ askBeforeEdits: false, readOnly: false, unattended: false, turbo: true })).toBe('turbo');
    expect(approvalLevel(undefined)).toBeNull();
  });
  test('the permission pill reads the confirmed engine state', () => {
    const composer = read('app/src/renderer/src/components/Composer.tsx');
    expect(composer).toContain('const engineLevel = approvalLevel(snapshot?.approvals);');
  });
});

describe('item 13 — no decorative thinking budget', () => {
  test('the model window no longer offers it, and the wire no longer carries it', () => {
    const dialog = read('app/src/renderer/src/components/ModelDialog.tsx');
    expect(dialog).not.toContain("onApply('maxThinkingTokens'");
    expect(dialog).not.toContain('function ThinkingTokens(');
    expect(CONFIG_WIRE_KEYS).not.toContain('maxThinkingTokens' as never);
  });
});

describe('The sidebar uses one surface in each theme', () => {
  test('the rail switches between chat and the visible sidebar surface', () => {
    expect(css).toMatch(/\.sidebar-rail \{[^}]*background-color: var\(--workspace-chat-surface\);/);
    expect(css).toMatch(/\[data-sidebar-visible\] \.sidebar-rail \{[^}]*background-color: var\(--sidebar-surface\);/);
    expect(css).toMatch(/\.sidebar-shell \{[^}]*background: var\(--sidebar-surface\);/);
    expect(read('app/src/renderer/src/App.tsx')).toContain('className="sidebar-peek ');
  });

  test('the rail divider remains visible while the sidebar is closed', () => {
    const divider = css.match(/\.sidebar-rail::after \{([^}]*)\}/)?.[1];
    expect(divider).toContain('width: 1px');
    expect(divider).toContain('background: var(--color-line)');
    expect(divider).not.toMatch(/opacity:\s*0/);
    expect(css).not.toContain('[data-sidebar-visible] .sidebar-rail::after');
  });
});

describe('The peek survives the trip from the edge to the panel', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  test('leaving closes only after the delay', () => {
    const seen: boolean[] = [];
    const intent = createHoverIntent((open) => seen.push(open));
    intent.enter();
    intent.leave();
    jest.advanceTimersByTime(HOVER_CLOSE_DELAY_MS - 1);
    expect(seen).toEqual([true]);
    jest.advanceTimersByTime(1);
    expect(seen).toEqual([true, false]);
  });

  test('reaching the panel before the delay keeps it open', () => {
    const seen: boolean[] = [];
    const intent = createHoverIntent((open) => seen.push(open));
    intent.enter();           // the window edge
    intent.leave();           // across the rail
    jest.advanceTimersByTime(HOVER_CLOSE_DELAY_MS / 2);
    intent.enter();           // the panel
    jest.advanceTimersByTime(HOVER_CLOSE_DELAY_MS * 4);
    expect(seen).toEqual([true]);
  });

  test('close is immediate, and a later hover opens it again', () => {
    const seen: boolean[] = [];
    const intent = createHoverIntent((open) => seen.push(open));
    intent.enter();
    intent.close();
    intent.enter();
    expect(seen).toEqual([true, false, true]);
    intent.dispose();
  });

  test('the peek goes through the intent, and its header is not a drag region while peeking', () => {
    const app = read('app/src/renderer/src/App.tsx');
    expect(app).not.toContain('setSidebarPeek(false)');
    expect(app).toContain('onMouseLeave={() => peekIntent.leave()}');
    const chrome = read('app/src/renderer/src/components/TitleBar.tsx');
    expect(chrome).toContain('aria-pressed={pinned}');
    expect(chrome).toContain('onClick={onToggle}');
    expect(app).not.toContain('onPeekSidebar');
    expect(app).toContain('className="sidebar-peek-edge no-drag');
    expect(app).toContain('const sidebarCanPeek = hasProject && !sidebarInLayout;');
    expect(css).toContain('transition: transform var(--sidebar-close-duration) var(--sidebar-close-ease)');
    expect(css).toContain('transition: transform var(--sidebar-open-duration) var(--sidebar-open-ease)');
    expect(read('app/src/renderer/src/pane.flight.ts')).toContain('const timing = open ? sidebarTiming.open : sidebarTiming.close;');
    expect(read('app/src/renderer/src/components/TaskSidebar.tsx')).toContain("!peek && 'drag-region'");
  });
});

describe('item 18 — no card that looks like a button and goes nowhere', () => {
  test('the Environment and ML Alchemist pages list their inventories instead of dead links', () => {
    const settings = read('app/src/renderer/src/components/SettingsDialog.tsx');
    expect(settings).not.toContain('action="Open Environment"');
    expect(settings).not.toContain('action="Open Alchemist"');
    expect(settings).toContain('<CapabilityList title="Tools on this Mac"');
    expect(settings).toContain('<CapabilityList title="Backends"');
  });
  test('a card with no action does not answer the pointer', () => {
    expect(settingsCss).toMatch(/button\.settings-action-card\s*\{[^}]*cursor:\s*pointer;/);
    expect(settingsCss).toMatch(/button\.settings-action-card:hover\s*\{[^}]*background:/);
    expect(settingsCss).not.toMatch(/(?:^|\n)\.settings-action-card(?:--static)?(?::hover)?\s*\{[^}]*cursor:\s*pointer/);
    expect(settingsCss).not.toMatch(/(?:^|\n)\.settings-action-card(?:--static)?:hover\s*\{/);
    expect(read('app/src/renderer/src/components/SettingsDialog.tsx')).toContain('<div className="settings-action-card settings-action-card--static">');
  });
});

describe('the welcome screen focuses on opening or resuming a project', () => {
  test('offers the project entry path without the draft or sample dashboard', () => {
    const welcome = read('app/src/renderer/src/components/ProjectWelcome.tsx');
    expect(welcome).toContain('Open a project folder to start a chat.');
    expect(welcome).toContain('await window.bimax.pickFolder()');
    expect(welcome).not.toMatch(/welcome-draft|welcome-evidence|Run sample check/);
  });
});

describe('item 21 — ⌘2 is taught by pressing it', () => {
  test('it asks for the key, then confirms once the bar has opened', () => {
    const waiting = renderToStaticMarkup(<QuickBarLesson shortcut="⌘2" initial="waiting" />);
    expect(waiting).toContain('Try it now: press ⌘2.');
    expect(waiting).toContain('Not now');
    const learned = renderToStaticMarkup(<QuickBarLesson shortcut="⌘2" initial="learned" />);
    expect(learned).toContain('That’s the ⌘2 bar.');
    expect(learned).not.toContain('Try it now');
  });
  test('main tells the window when the bar opens, and the lesson listens', () => {
    const main = read('app/src/main/index.ts');
    const show = main.slice(main.indexOf('async function showQuickBar('), main.indexOf('function bimaxModel('));
    expect(show).toContain("broadcast('threads:quick-shown');");
    expect(read('app/src/preload/index.ts')).toContain("onQuickShown: (cb: () => void) => subscribe('threads:quick-shown', cb)");
    expect(read('app/src/renderer/src/components/ProjectWelcome.tsx')).toContain('window.bimax.threads.onQuickShown?.(');
  });
});

describe('item 8 — open files are tabs, and the tree is one click away', () => {
  const FILES = ['src/api/index.ts', 'docs/README.md', 'src/web/index.ts'];

  test('a tab is its name; a folder hint appears only when two open files share a name', () => {
    expect(tabLabel(FILES, 'docs/README.md')).toEqual({ name: 'README.md', hint: '' });
    expect(tabLabel(FILES, 'src/api/index.ts')).toEqual({ name: 'index.ts', hint: 'api' });
    expect(tabLabel(FILES, 'src/web/index.ts')).toEqual({ name: 'index.ts', hint: 'web' });
    // The shortest trailing part that differs, not the whole path.
    expect(tabLabel(['a/x/y.ts', 'b/x/y.ts'], 'a/x/y.ts')).toEqual({ name: 'y.ts', hint: 'a/x' });
  });

  test('closing the tab in front lands on the one that slides under the pointer', () => {
    expect(neighbourAfterClose(FILES, 'src/api/index.ts')).toBe('docs/README.md'); // right
    expect(neighbourAfterClose(FILES, 'src/web/index.ts')).toBe('docs/README.md'); // left, at the end
    expect(neighbourAfterClose(['only.ts'], 'only.ts')).toBeNull();
  });

  test('Close Others, Close to the Right, Close All', () => {
    expect(filesToClose(FILES, 'docs/README.md', 'others')).toEqual(['src/api/index.ts', 'src/web/index.ts']);
    expect(filesToClose(FILES, 'docs/README.md', 'right')).toEqual(['src/web/index.ts']);
    expect(filesToClose(FILES, 'docs/README.md', 'all')).toEqual(FILES);
    expect(filesToClose(FILES, 'gone.ts', 'close')).toEqual([]);
  });

  test('⌃Tab wraps round, and the tree opens on the current file’s folders', () => {
    expect(cycleTab(FILES, 'src/web/index.ts', 1)).toBe('src/api/index.ts');
    expect(cycleTab(FILES, 'src/api/index.ts', -1)).toBe('src/web/index.ts');
    expect(cycleTab(FILES, null, 1)).toBe('src/api/index.ts');
    expect(ancestorsOf('src/api/index.ts')).toEqual(['src', 'src/api']);
    expect(ancestorsOf('README.md')).toEqual([]);
  });

  test('an unsaved tab is shown and asked about; Cancel, or a failed save, keeps it and everything after it', async () => {
    const run = async (answers: ('save' | 'discard' | 'cancel')[], saves = true) => {
      const log: string[] = [];
      const closed = await closeTabs(FILES, {
        isDirty: (p) => p !== 'docs/README.md',
        show: (p) => log.push(`show ${p}`),
        ask: async (p) => { log.push(`ask ${p}`); return answers.shift() ?? 'cancel'; },
        save: async (p) => { log.push(`save ${p}`); return saves; },
        close: (p) => log.push(`close ${p}`),
      });
      return { closed, log };
    };
    const saved = await run(['save', 'discard']);
    expect(saved.closed).toEqual(FILES);
    expect(saved.log).toEqual([
      'show src/api/index.ts', 'ask src/api/index.ts', 'save src/api/index.ts', 'close src/api/index.ts',
      'close docs/README.md',
      'show src/web/index.ts', 'ask src/web/index.ts', 'close src/web/index.ts',
    ]);
    expect((await run(['cancel'])).closed).toEqual([]);
    expect((await run(['save'], false)).closed).toEqual([]);
  });

  function render(active: WorkbenchTab, openFiles = FILES, dirty: string[] = []) {
    return renderToStaticMarkup(
      <Inspector
        items={[]} tabs={inspectorTabs({ review: null, gitStatus: null, hasProject: true })}
        active={active} onTab={() => {}}
        review={null} gitStatus={null} checkpoints={undefined} onRefreshGit={() => {}} onCommand={() => {}}
        project="/p" onOpenFile={() => {}} lastFile={null}
        openFiles={openFiles} dirtyFiles={new Set(dirty)} onCloseFile={() => {}} onCloseFiles={() => {}} onDirty={() => {}}
        wide={false} onToggleWide={() => {}}
      />,
    );
  }

  test('with a file in front: a tab per open file, that one selected, and the tree one click away', () => {
    const html = render({ kind: 'file', path: 'docs/README.md' }, FILES, ['src/web/index.ts']);
    expect(html).toContain('role="tablist"');
    expect(html.match(/role="tab"/g)).toHaveLength(3);
    expect(html).toMatch(/aria-selected="true"[^>]*title="docs\/README.md"/);
    expect(html).toMatch(/aria-pressed="false"[^>]*title="Show the project’s files"/);
    expect(html).toContain('data-dirty="true"');
    // The arrows the tabs replace are gone; the folder is a way back to the tree.
    expect(html).not.toContain('Previous open file');
    expect(html).toContain('show in the file tree');
  });

  test('in the tree the tabs stay, none selected; in Terminal or Review they give the lane its height back', () => {
    const tree = render({ kind: 'lane', id: 'files' });
    expect(tree.match(/role="tab"/g)).toHaveLength(3);
    expect(tree).toContain('aria-label="Right panel pages"');
    expect(tree).not.toContain('Choose what this panel shows');
    expect(tree).not.toContain('aria-selected="true"');
    expect(tree).toMatch(/aria-pressed="true"[^>]*title="Show the project’s files"/);
    expect(render({ kind: 'lane', id: 'review' })).not.toContain('role="tablist"');
    expect(render({ kind: 'lane', id: 'files' }, [])).not.toContain('role="tablist"');
  });

  test('App asks before closing, ⌘W closes the tab in front, ⌃Tab steps', () => {
    const app = read('app/src/renderer/src/App.tsx');
    expect(app).toContain("ask: (path) => window.bimax.files.confirmClose?.(path) ?? Promise.resolve('cancel' as const),");
    expect(app).toContain('onCloseFiles={(paths) => { void closeFiles(paths); }}');
    expect(app).toContain("w: 'close-tab',");
    expect(app).toContain("if (inspectorOpen && activeTab?.kind === 'file') void closeFiles([activeTab.path]);");
    expect(app).toContain("event.key === 'Tab' && tabKeys.current.cycle(event.shiftKey ? -1 : 1)");
    // The no-questions close is only for a file the editor cannot show.
    expect(app).toContain('onCloseFile={closeFile}');
    // The tree, remounted each time it comes back, opens on the file you were in.
    const files = read('app/src/renderer/src/components/FilesPanel.tsx');
    expect(files).toContain('for (const dir of ancestorsOf(activeFile)) loadDir(dir, true);');
    expect(files).toContain("row.scrollIntoView?.({ block: 'center' });");
  });
});

describe('item 9 — find and replace is Cursor’s widget', () => {
  const DOC = 'const response = await fetch(url);\nif (!response.ok) throw new Error(RESPONSE);\nreturn response;';
  const at = (from: number, to: number) => EditorState.create({ doc: DOC, selection: EditorSelection.single(from, to) });
  const first = DOC.indexOf('response');
  const second = DOC.indexOf('response', first + 1);

  test('it counts the matches and says which one you are on', () => {
    const query = new SearchQuery({ search: 'response' });
    expect(matchStatus(at(0, 0), query)).toEqual({ count: 4, current: 0, capped: false });
    expect(statusText(query, matchStatus(at(0, 0), query))).toBe('4 found');
    const onSecond = at(second, second + 'response'.length);
    expect(statusText(query, matchStatus(onSecond, query))).toBe('2 of 4');
    // The toggles change what counts: case, and whole word.
    expect(matchStatus(at(0, 0), new SearchQuery({ search: 'response', caseSensitive: true })).count).toBe(3);
    expect(matchStatus(at(0, 0), new SearchQuery({ search: 'respon', wholeWord: true })).count).toBe(0);
  });

  test('empty, invalid and missing each say so, in words', () => {
    expect(statusText(new SearchQuery({ search: '' }), { count: 0, current: 0, capped: false })).toBe('');
    const broken = new SearchQuery({ search: '(', regexp: true });
    expect(statusText(broken, matchStatus(at(0, 0), broken))).toBe('Invalid pattern');
    const none = new SearchQuery({ search: 'nowhere' });
    expect(statusText(none, matchStatus(at(0, 0), none))).toBe('No results');
  });

  test('a huge count stops at the cap instead of walking the whole file on every keystroke', () => {
    const state = EditorState.create({ doc: 'x '.repeat(MATCH_COUNT_CAP * 3) });
    const query = new SearchQuery({ search: 'x' });
    const status = matchStatus(state, query);
    expect(status).toEqual({ count: MATCH_COUNT_CAP, current: 0, capped: true });
    expect(statusText(query, status)).toBe(`${MATCH_COUNT_CAP}+ found`);
  });

  test('find-as-you-type lands on the next match from the caret, wrapping to the top', () => {
    const query = new SearchQuery({ search: 'response' });
    expect(nearestMatch(at(0, 0), query, first + 1)?.from).toBe(second);
    expect(nearestMatch(at(0, 0), query, DOC.length)?.from).toBe(first);
    expect(nearestMatch(at(0, 0), new SearchQuery({ search: 'nowhere' }), 0)).toBeNull();
  });

  test('find in selection counts only inside the range it was turned on for', () => {
    const scope = { from: 0, to: DOC.indexOf('\n') };
    const query = new SearchQuery({ search: 'response', test: (_m, _s, from, to) => from >= scope.from && to <= scope.to });
    expect(matchStatus(at(0, 0), query).count).toBe(1);
  });

  test('the editor uses it, floating over the code instead of docking across it', () => {
    const editor = read('app/src/renderer/src/components/EditorPane.tsx');
    expect(editor).toContain('findWidget(),');
    expect(editor).toMatch(/'\.cm-panels': \{\s*position: 'absolute', top: '6px', right: '14px', left: 'auto'/);
    // The stock panel's input styling must not reach the widget's fields.
    expect(editor).toContain("'.cm-panel:not(.find-widget-host) input, .cm-textfield'");
    const widget = read('app/src/renderer/src/components/FindWidget.tsx');
    expect(widget).toContain('search({ top: true, createPanel: (view) => new FindPanel(view) })');
    expect(widget).toContain("runScopeHandlers(view, event.nativeEvent, 'search-panel')");
  });
});

describe('item 10 — the sidebar and the conversation are one window', () => {
  const block = (selector: string): string => {
    const at = css.indexOf(`${selector} {`);
    // Declarations only: the comments inside a rule explain what it no longer does.
    return at < 0 ? '' : css.slice(at, css.indexOf('}', at)).replace(/\/\*[\s\S]*?\*\//g, '');
  };

  test('the sidebar and canvas need no per-pane blur', () => {
    expect(block('.sidebar-shell')).not.toContain('backdrop-filter');
    expect(block('.app-surface')).not.toContain('backdrop-filter');
    expect(block('.sidebar-peek .sidebar-shell')).not.toContain('backdrop-filter');
  });

  test('the sidebar’s name is shown whole or not at all — never "Bi…"', () => {
    const sidebar = read('app/src/renderer/src/components/TaskSidebar.tsx');
    expect(sidebar).toContain('<span className="sidebar-title shrink-0 ');
    expect(sidebar).not.toMatch(/<span className="truncate[^"]*">Bimax<\/span>/);
    expect(sidebar).toContain('className="sidebar-header flex h-11');
    expect(css).toContain('.sidebar-header { container-type: inline-size; }');
    expect(css).toMatch(/@container\s*\(max-width:\s*\d+px\)\s*\{\s*\.sidebar-title\s*\{\s*display:\s*none;/);
  });
});

/** A rule's declarations, comments stripped, for the selector exactly as written in styles.css. */
const ruleOf = (selector: string): string => {
  const at = css.indexOf(`${selector} {`);
  return at < 0 ? '' : css.slice(at, css.indexOf('}', at)).replace(/\/\*[\s\S]*?\*\//g, '');
};

describe('item 34 — every control takes clicks over at least 24×24', () => {
  // `npm run check:hit-targets` measures this by clicking in the built app; these pin the source it measured.
  test('`.hit-24` widens the clickable region to 24×24 and paints nothing', () => {
    const ring = ruleOf('.hit-24::after');
    expect(ring).toContain("content: '';");
    expect(ring).toContain('width: max(100%, 24px);');
    expect(ring).toContain('height: max(100%, 24px);');
    expect(ring).toContain('translate: -50% -50%;');
    expect(ring).not.toMatch(/background|border|box-shadow/);
    expect(ruleOf('.hit-24')).toContain('position: relative;');
  });

  test('the small glyphs wear the ring: "Thought for", a tab’s ×, find’s toggles and chevron', () => {
    expect(read('app/src/renderer/src/components/ConversationMessage.tsx')).toContain('conversation-thought-toggle hit-24');
    expect(read('app/src/renderer/src/components/Inspector.tsx')).toContain('className="workbench-tab-close hit-24"');
    const find = read('app/src/renderer/src/components/FindWidget.tsx');
    expect(find).toContain('className="find-toggle hit-24"');
    expect(find).toContain('className="find-expand hit-24"');
  });

  test('toggles 22px wide sit 2px apart, so neighbouring 24px rings meet and do not overlap', () => {
    // At 1px apart each lost the pixel its neighbour's ring covered: measured 22.5px of clickable width.
    expect(css).toMatch(/\n\.find-toggle \{ width: 22px; height: 20px;/);
    expect(ruleOf('.find-field')).toMatch(/gap: 2px;/);
  });

  test('rows stacked edge to edge, and a path that truncates, get real height instead of a ring', () => {
    expect(read('app/src/renderer/src/components/FilesPanel.tsx')).toContain("'group flex min-h-6 w-full cursor-pointer");
    expect(read('app/src/renderer/src/components/TaskSidebar.tsx')).toContain('className="glass-row flex min-h-6 w-full cursor-pointer');
    expect(read('app/src/renderer/src/components/Inspector.tsx')).toContain('className="workbench-crumb min-h-6 min-w-0 flex-1');
  });
});

describe('numeric replies and ordered lists', () => {
  test.each(['56.', '0.', '56)', '\n  007.  \n'])('shows the standalone reply %j as text while streaming and after completion', (text) => {
    for (const streaming of [true, false]) {
      const markup = renderToStaticMarkup(<Markdown text={text} streaming={streaming} />);
      expect(markup).toContain(`<p>${text.trim()}</p>`);
      expect(markup).not.toContain('<ol');
    }
  });

  test('keeps ordered list items, including an empty item, and preserves the starting number', () => {
    const list = renderToStaticMarkup(<Markdown text={'56. Alpha\n57.\n58. **Gamma**'} />);
    expect(list).toContain('<ol start="56"');
    expect(list.match(/<li\b/g)).toHaveLength(3);
    expect(list).toContain('<li class="my-0.5"></li>');
    expect(list).toContain('<strong>Gamma</strong>');
    const zero = renderToStaticMarkup(<Markdown text={'0) First\n1) Second'} />);
    expect(zero).toContain('<ol start="0"');
    expect(zero.match(/<li\b/g)).toHaveLength(2);
  });

  test('keeps indented and fenced numeric code as code', () => {
    for (const text of ['    56.', '```text\n56.\n```']) {
      const markup = renderToStaticMarkup(<Markdown text={text} />);
      expect(markup).toContain('<pre');
      expect(markup).toContain('56.');
    }
  });
});

describe('item 38 — text a comfortable width, numbers that hold still, the code face only for code', () => {
  test('running text in a reply stops near 70 characters; code and tables keep the whole column', () => {
    // Measured in the built app: 66 characters a line in the owner's usual layout, 119 with the right panel closed,
    // 186 on a large window. Inter averages 0.478em a character, so 30–36em is 63–75 characters.
    const rule = /\.md :is\(([^)]*)\), \.md-text \{ max-width: min\(100%, (\d+(?:\.\d+)?)em\); \}/.exec(css);
    expect(rule).not.toBeNull();
    const [, capped, em] = rule!;
    expect(Number(em)).toBeGreaterThanOrEqual(30);
    expect(Number(em)).toBeLessThanOrEqual(36);
    expect(capped.split(',').map((s) => s.trim()).sort()).toEqual(['.md-h', 'blockquote', 'ol', 'p', 'ul']);
    // What the rule reaches in a real reply: the prose is a <p>, the snippet a <pre> the rule does not name.
    const reply = renderToStaticMarkup(<Markdown text={'A sentence of prose.\n\n```ts\nconst a = 1;\n```'} />);
    expect(reply).toMatch(/^<div class="md" data-classic-markdown="true">/);
    expect(reply).toContain('<p>A sentence of prose.</p>');
    expect(reply).toContain('<pre');
  });

  test('your own message wraps at the same width', () => {
    expect(read('app/src/renderer/src/components/conversation-message.css')).toMatch(/max-width:\s*min\(78%,\s*calc\(34em \+ 32px\)\)/);
  });

  test('times, percentages, counts and key badges use the interface face, with digits that hold their width', () => {
    const sidebar = read('app/src/renderer/src/components/TaskSidebar.tsx');
    expect(sidebar).toMatch(/<span className="[^"\n]*\bglass-key\b[^"\n]*">/);
    expect(ruleOf('.glass-key')).not.toContain('var(--font-mono)');
    expect(read('app/src/renderer/src/components/GalleryView.tsx')).toContain("tabular-nums text-dim\">{[date, detail].filter(Boolean).join(' · ')}");
    expect(read('app/src/renderer/src/components/Composer.tsx')).toContain("cn('composer-context shrink-0 text-[10px] tabular-nums', ctxPct >= 85");
    expect(read('app/src/renderer/src/components/ProjectWelcome.tsx')).toContain('<kbd className="glass-key shrink-0 rounded-md px-2 py-1 text-[13px] text-ink">{shortcut}</kbd>');
    expect(read('app/src/renderer/src/components/MachineHealthDialog.tsx')).toContain('text-[16px] font-semibold tabular-nums');
    for (const rule of ['.evidence-count', '.status-chip']) {
      expect(ruleOf(rule)).toContain('var(--font-sans)');
      expect(ruleOf(rule)).toContain('font-variant-numeric: tabular-nums;');
    }
    // The ⌘2 bar's footer counts a turn's seconds live.
    expect(ruleOf('.quick-footer')).toContain('font-variant-numeric: tabular-nums;');
  });
});

describe('items 27, 32, 36 — the motion ladder', () => {
  // `npm run check:morph` holds every flight to the ladder in the built app; these pin the CSS side of it.
  // Items 27/32 once made this a flat 120ms ease-out. The owner felt the text bar's buttons go "soo speedy" and asked
  // for the speeds from before (2026-10-01): pills and rows spring back on the house bounce, buttons on snappy.
  test('the most-pressed controls spring back as they did before items 27/32', () => {
    expect(ruleOf('.glass-pill')).toContain('transform var(--dur-bouncy) var(--ease-bouncy);');
    expect(ruleOf('.glass-row')).toContain('transform var(--dur-bouncy) var(--ease-bouncy);');
    expect(ruleOf('.pressable')).toContain('transition: transform var(--dur-snappy) var(--ease-snappy),');
    for (const rule of ['.glass-pill', '.glass-row', '.pressable']) expect(ruleOf(rule)).not.toContain('120ms ease-out');
  });
  test('under Reduce Motion a driven surface does not move; it fades in', () => {
    expect(css).toContain('.morph-surface[data-reduced] { animation: fade-in 120ms ease-out both; }');
    expect(read('app/src/renderer/src/components/ui/morph/paint.ts')).toContain("surface.toggleAttribute?.('data-reduced', frame.reduced);");
  });
});

describe('item 42 — never status by colour alone', () => {
  test('every attention dot says so in words, to a screen reader and on hover', () => {
    const inspector = read('app/src/renderer/src/components/Inspector.tsx');
    expect(inspector).toContain('aria-label="Needs attention" title="Needs attention"');
    const dots = read('app/src/renderer/src/components/PaneDots.tsx');
    expect(dots).toContain("aria-description={page.attention ? 'Needs attention' : undefined}");
    expect(dots).toContain(' · Needs attention');
    const sidebar = read('app/src/renderer/src/components/TaskSidebar.tsx');
    expect(sidebar).toMatch(/role="img"\s+aria-label="needs attention"\s+title="Needs attention"/);
  });
  test('no dot that is always on and means nothing', () => {
    expect(read('app/src/renderer/src/components/SettingsDialog.tsx')).not.toContain("(entry.id === 'environment' || entry.id === 'alchemist') ? <span");
  });
});

describe('items 25, 26, 43 — a neutral interface with readable quiet type', () => {
  const rgb = (hex: string): number[] => hex.replace('#', '').match(/../g)!.map((s) => parseInt(s, 16));
  const luminance = (channels: number[]): number => channels.map((v) => {
    const s = v / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  }).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
  const contrast = (a: number[], b: number[]): number => {
    const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
  };
  const theme = (name: string): string => css.slice(css.indexOf(`.theme-${name} {\n  color-scheme:`), css.indexOf('\n}', css.indexOf(`.theme-${name} {\n  color-scheme:`)));
  const token = (block: string, name: string): number[] => rgb(new RegExp(`${name}: (#[\\da-f]{6});`).exec(block)![1]);

  test('interface semantic tokens remain silver, as the owner chose; syntax colours have their own system', () => {
    for (const name of ['moonlight', 'starlight']) for (const colour of ['ember', 'moss', 'amber', 'rust']) {
      const values = token(theme(name), `--color-${colour}`);
      expect(Math.max(...values) - Math.min(...values)).toBeLessThanOrEqual(6);
    }
  });
  test('Moonlight surfaces are near-black, with a raised step and a lower well', () => {
    const dark = theme('moonlight');
    for (const colour of ['bg', 'raise', 'well']) {
      const values = token(dark, `--color-${colour}`);
      expect(Math.min(...values)).toBeGreaterThanOrEqual(8);
      expect(Math.max(...values)).toBeLessThanOrEqual(64);
    }
    expect(luminance(token(dark, '--color-raise'))).toBeGreaterThan(luminance(token(dark, '--color-bg')));
    expect(luminance(token(dark, '--color-bg'))).toBeGreaterThan(luminance(token(dark, '--color-well')));
  });
  test('primary ink clears 4.5:1 over the glass backdrops, and each quieter ink is a real step down', () => {
    // Moonlight's pane over white reaches ~95; Starlight's darkest sampled reading surface is #b8bbc1.
    for (const [name, bg] of [['moonlight', '#5f5f5f'], ['starlight', '#b8bbc1']]) {
      const ink = token(theme(name), '--color-ink');
      expect(contrast(ink, rgb(bg))).toBeGreaterThanOrEqual(4.5);
      // The owner's three-step ladder (2026-10-01): item 43 once lifted dim/faint to within 1.1:1 of ink so every label
      // passed over the worst backdrop, and a label and its value read the same ("weird text"). Increase Contrast carries
      // AA for quiet text (check:glass-contrast [2]); the default keeps the hierarchy.
      expect(contrast(ink, token(theme(name), '--color-dim'))).toBeGreaterThanOrEqual(1.5);
      expect(contrast(token(theme(name), '--color-dim'), token(theme(name), '--color-faint'))).toBeGreaterThanOrEqual(1.5);
    }
  });
});
