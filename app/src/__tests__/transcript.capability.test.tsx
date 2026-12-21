import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { buildRows, ToolCard, workerActivity, WorkerActivityList } from '../renderer/src/components/Transcript';
import { EngineStore } from '../renderer/src/engine.store';
import type { Outbound } from '../renderer/src/protocol';
import type { TranscriptItem } from '../renderer/src/engine.state';
import type {} from '../renderer/src/global';

test('read activity distinguishes a listing, a mixed selection and a file with listing-like text', () => {
  const card = (input: object, listedDirectories?: string[]) => renderToStaticMarkup(<ToolCard call={{
    id:'read', toolName:'ReadFileTool', status:'success', startTime:new Date().toISOString(),
    input:JSON.stringify(input), listedDirectories, output:'[Directory "apps/mobile". Immediate names only.]',
  }} />);
  expect(card({path:'apps/mobile'}, ['apps/mobile'])).toContain('>Listed<');
  expect(card({path:'apps/mobile',relatedPaths:['README.md']}, ['apps/mobile'])).toContain('>Explored<');
  expect(card({path:'README.md'})).toContain('>Read<');
});

/**
 * Opening any folder printed "Code index: degraded. Indexing 1 changed or new files. Search results are
 * incomplete…" at the top of the chat, and it never went away. The engine reports the index degraded
 * while it syncs and recovered when it finishes — both in the same millisecond on a small folder (measured
 * live) — but the transcript kept the warning and dropped the recovery as chatter. Capability notices
 * belong to the banner, which clears them on recovery.
 */

const notice = (id: string, state: 'degraded' | 'ready', level: 'warn' | 'success', reason: string) => ({
  t: 'event', name: 'message', args: [{
    id, role: 'system', level, timestamp: '2026-09-29T01:41:53.800Z',
    content: `Code index: ${state === 'ready' ? 'recovered' : state}. ${reason}`,
    payload: { capabilityStatus: {
      id: 'code-index:/tmp/proj', label: 'Code index', state, reason,
      impact: state === 'ready' ? 'Index coverage is current.' : 'Search results are incomplete; absence from results does not prove absence from the project.',
      action: state === 'ready' ? '' : 'Use file search for exact tokens. Further searches retry indexing.',
      observedAt: '2026-09-29T01:41:53.800Z',
    } },
  }],
}) as unknown as Outbound;

function storeAfter(...events: Outbound[]): EngineStore {
  const store = new EngineStore();
  for (const msg of events) store.dispatch({ type: 'outbound', msg });
  return store;
}

test('a capability that degrades and recovers leaves nothing in the chat or the banner', () => {
  const store = storeAfter(
    notice('capability-1', 'degraded', 'warn', 'Indexing 1 changed or new files.'),
    notice('capability-2', 'ready', 'success', 'Index synchronization completed.'),
  );
  expect(buildRows(store.domains.transcript.getSnapshot().items)).toEqual([]);
  expect(store.domains.workspace.getSnapshot().capabilities).toEqual({});
});

test('a capability still degraded is shown by the banner, not written into the chat', () => {
  const store = storeAfter(notice('capability-1', 'degraded', 'warn', 'Indexing 1 changed or new files.'));
  expect(buildRows(store.domains.transcript.getSnapshot().items)).toEqual([]);
  expect(Object.keys(store.domains.workspace.getSnapshot().capabilities)).toEqual(['code-index:/tmp/proj']);
});

test('an ordinary warning still reaches the chat', () => {
  const store = storeAfter({
    t: 'event', name: 'message',
    args: [{ id: 'w1', role: 'system', level: 'warn', content: 'Provider rejected the API key.', timestamp: '2026-09-29T01:41:53.800Z' }],
  } as unknown as Outbound);
  const rows = buildRows(store.domains.transcript.getSnapshot().items);
  expect(rows.map((r) => r.key)).toEqual(['w1']);
});

test('terminal and mixed tool runs share one row while messages and actionable results retain their places', () => {
  const tool = (id: string, name: string, status: 'running' | 'success' | 'error' = 'success', parentId?: string) =>
    ({ kind: 'tool', call: { id, toolName: name, status, input: '', output: '', startTime: '', parentId } }) as const;
  const first = tool('one', 'BashTool');
  const commands = [first, tool('two', 'BashTool', 'error'), tool('three', 'BashTool', 'running')];
  const message: TranscriptItem = {
    kind: 'msg', msg: { id: 'progress', role: 'assistant', content: 'Checking the files.', timestamp: '' },
  };
  const rich: TranscriptItem = { ...tool('artifact', 'OutputTool'),
    call: { ...tool('artifact', 'OutputTool').call,
      parts: [{ kind: 'output', id: 'version', outputId: 'example', versionId: 'v1', title: 'Example' }] } };

  expect(buildRows(commands)).toEqual([{
    kind: 'group', key: buildRows([first])[0].key, kindOf: 'command', entries: commands,
  }]);

  const read = tool('read', 'ReadFileTool');
  const edit = tool('edit', 'EditFileTool');
  expect(buildRows([tool('plan', 'TodoWriteTool'), edit])[0]).toMatchObject({ kind: 'group', kindOf: 'mixed' });
  const worker = tool('worker', 'BashTool', 'success', 'subagent');
  expect(buildRows([...commands, message, read, edit, rich, worker, tool('after', 'BashTool')])).toEqual([
    expect.objectContaining({ kind: 'group', key: 't-one' }),
    expect.objectContaining({ kind: 'msg', key: 'progress' }),
    expect.objectContaining({ kind: 'group', key: 't-read', kindOf: 'mixed', entries: [read, edit] }),
    expect.objectContaining({ kind: 'tool', key: 't-artifact', call: rich.call }),
    expect.objectContaining({ kind: 'tool', key: 't-worker' }),
    expect.objectContaining({ kind: 'tool', key: 't-after' }),
  ]);
});

test('folds completed approvals into the ordered tool activity while keeping the current decision visible', () => {
  const tool = (id: string, toolName: string): TranscriptItem =>
    ({ kind: 'tool', call: { id, toolName, status: 'success', input: '', output: '', startTime: '' } });
  const approval = (id: string, state: string): TranscriptItem => ({
    kind: 'msg', msg: { id, role: 'system', uiComponent: 'approval-activity', content: 'Move README.md to the Bin',
      payload: { state }, timestamp: '' },
  });
  const remove = tool('remove', 'DeleteTool');
  const verify = tool('verify', 'BashTool');
  const accepted = approval('approve', 'approved');
  const waiting = approval('wait', 'waiting');
  const rows = buildRows([remove, accepted, verify, waiting]);
  expect(rows).toEqual([
    { kind: 'group', key: 't-remove', kindOf: 'mixed', entries: [remove, accepted, verify] },
    { kind: 'msg', key: 'wait', item: waiting },
  ]);
  expect(buildRows([remove, approval('refused', 'declined')]).map(row => row.kind)).toEqual(['tool', 'msg']);
});

test('only the answering turn folds, with intact tool details and reversible progress', () => {
  const message = (id: string, turnId: string, segment: 'commentary' | 'response' | 'interrupted'): TranscriptItem =>
    ({ kind: 'msg', msg: { id, role: 'assistant', turnId, segment, content: id, timestamp: '' } });
  const tool = (id: string): TranscriptItem => ({ kind: 'tool', call: {
    id, toolName: 'ReadFileTool', status: 'success', input: '', output: id, startTime: '',
  } });
  const first = message('progress', 'one', 'commentary');
  const second = message('update', 'one', 'commentary');
  const a = tool('a');
  const b = tool('b');
  const active = [first, a, second, b];
  const before = buildRows(active);
  expect(before.map(row => row.kind)).toEqual(['msg', 'tool', 'msg', 'tool']);
  const compact = { kind: 'group', kindOf: 'turn', key: 'calls-one', entries: [a, b] };
  const more = [...active, message('more', 'one', 'commentary'), tool('c')];
  expect(buildRows(more).map(row => row.kind)).toEqual(['msg', 'tool', 'msg', 'tool', 'msg', 'tool']);
  expect(buildRows([...active, message('other', 'two', 'response')]).slice(0, 4)).toEqual(before);
  expect(buildRows(active)).toEqual(before);
  expect(buildRows([...active, message('partial', 'one', 'interrupted')]).slice(0, 4)).toEqual(before);
  const saved = [...active, message('answer', 'one', 'response'), message('next', 'two', 'commentary')];
  expect(buildRows(saved)).toEqual([compact, expect.objectContaining({ key: 'answer' }), expect.objectContaining({ key: 'next' })]);
  expect(buildRows([first, message('done', 'one', 'response')]).map(row => row.key)).toEqual(['done']);
});

test('folding keeps errors, pending decisions and interrupted turns visible across user boundaries', () => {
  const pending: TranscriptItem = { kind: 'msg', msg: { id: 'wait', role: 'system', uiComponent: 'approval-activity',
    content: 'Approve?', payload: { state: 'waiting' }, timestamp: '' } };
  const rows = buildRows([
    { kind: 'msg', msg: { id: 'past', role: 'assistant', segment: 'commentary', turnId: 'old', content: 'Look', timestamp: '' } },
    { kind: 'msg', msg: { id: 'ask', role: 'user', content: 'Next', timestamp: '' } },
    { kind: 'tool', call: { id: 'a', toolName: 'BashTool', input: '', output: '', startTime: '', status: 'error', exitCode: 2 } },
    pending,
    { kind: 'msg', msg: { id: 'warning', role: 'system', level: 'warn', content: 'Blocked', timestamp: '' } },
    { kind: 'msg', msg: { id: 'final', role: 'assistant', segment: 'response', turnId: 'new', content: 'Done', timestamp: '' } },
  ]);
  expect(rows.map(row => row.key)).toEqual(['past', 'ask', 'calls-new', 'wait', 'warning', 'final']);
  expect(rows[2]).toMatchObject({ entries: [{ call: { exitCode: 2 } }] });
});

test('live workers show separate activity without command text, prompts, private results or stale workers', () => {
  const store = new EngineStore();
  const agents = ['a','b','c'].map((taskId, i) => ({ taskId, status: i === 2 ? 'failed' : 'running',
    scope: 'area-' + i, prompt: 'private prompt', result: 'private result', toolCalls: 1,
    progress: i === 0 ? 'Checking inputs.' : undefined }));
  store.dispatch({ type: 'outbound', msg: { t: 'event', name: 'subagent_update', args: [agents] } as unknown as Outbound });
  const items: TranscriptItem[] = agents.map(({ taskId }) => ({ kind: 'tool', call: {
    parentId: taskId, id: taskId, toolName: taskId === 'a' ? 'ReadFileTool' : 'BashTool',
    input: taskId === 'a' ? '{"path":"src/input.ts"}' : '{"command":"private command"}',
    status: 'success', output: 'private output', startTime: '',
  } }));
  const rows = workerActivity(store.getState().subagents, items);
  expect(rows).toMatchObject([{ scope: 'area-0', action: 'Read input.ts', progress: 'Checking inputs.', count: 1 },
    { scope: 'area-1', count: 1 }]);
  expect(JSON.stringify(rows)).not.toContain('private');
  const html = renderToStaticMarkup(<WorkerActivityList workers={rows}/>);
  expect(html).toContain('Checking inputs.');
  expect(html).toContain('Ran a command');
  expect(html).not.toContain('area-2');
  expect(renderToStaticMarkup(<WorkerActivityList workers={workerActivity([], items)}/>)).toBe('');
});
