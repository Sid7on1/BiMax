import { SubAgentBlackboard, scopesOverlap } from '../core/subagent.blackboard';
import { peerContext, teamText } from '../core/subagent.context';

test('peer snapshots include saved notes and reports only from the same team', () => {
  const board = new SubAgentBlackboard();
  board.register('reader', 'BiMax', 'reader', 'assignment', undefined, 'project-task');
  board.register('writer', 'BiMax', 'writer', 'assignment', undefined, 'project-task');
  board.register('foreign', 'BiMax', 'foreign', 'assignment', undefined, 'another-task');
  board.setMemoryNote('writer', 'Sample facts use the A format.');
  board.markDone('foreign', 'PRIVATE FROM ANOTHER TASK');
  let snapshot = peerContext(board.all(), 'project-task', 'reader');
  expect(snapshot).toContain('Sample facts use the A format.');
  expect(snapshot).not.toMatch(/reader|PRIVATE FROM ANOTHER TASK/);
  board.markDone('writer', 'The A format is verified.');
  snapshot = peerContext(board.all(), 'project-task', 'reader');
  expect(snapshot).toContain('The A format is verified.');
});

test('team context masks configured credentials even when they have no recognizable prefix', () => {
  const previous = process.env.NVIDIA_API_KEY;
  process.env.NVIDIA_API_KEY = 'synthetic-picker-a, synthetic-picker-b';
  try {
    expect(teamText('Keys synthetic-picker-a and synthetic-picker-b.', 150))
      .toBe('Keys [redacted:provider-key] and [redacted:provider-key].');
  } finally {
    if (previous === undefined) delete process.env.NVIDIA_API_KEY;
    else process.env.NVIDIA_API_KEY = previous;
  }
});

describe('scopesOverlap', () => {
  it('detects equal, prefix, and disjoint scopes', () => {
    expect(scopesOverlap('src/graph', 'src/graph')).toBe(true);
    expect(scopesOverlap('src', 'src/graph')).toBe(true);       // parent contains child
    expect(scopesOverlap('src/graph/x', 'src/graph')).toBe(true);
    expect(scopesOverlap('src/graph', 'src/mind')).toBe(false); // siblings — disjoint
    expect(scopesOverlap('./src/graph/', 'src/graph')).toBe(true); // normalization
    expect(scopesOverlap('a, b, c', 'x, y, b')).toBe(true);     // any shared token
  });
});

describe('SubAgentBlackboard', () => {
  it('tracks lifecycle and reports overlapping running claims', () => {
    const bb = new SubAgentBlackboard();
    bb.register('t1', 'BiMax', 'src/graph', 'map the graph layer');
    bb.register('t2', 'BiMax', 'src/mind', 'map the mind layer');
    expect(bb.active()).toHaveLength(2);

    // A new agent claiming src/graph/x collides with t1 (running) but not t2.
    const clash = bb.overlapping('src/graph/x');
    expect(clash.map(c => c.taskId)).toEqual(['t1']);

    bb.incTool('t1'); bb.incTool('t1');
    bb.markDone('t1', 'done reading graph');
    expect(bb.active().map(c => c.taskId)).toEqual(['t2']); // t1 no longer running
    // A done claim no longer counts as an overlap.
    expect(bb.overlapping('src/graph')).toHaveLength(0);

    const t1 = bb.all().find(c => c.taskId === 't1')!;
    expect(t1.status).toBe('done');
    expect(t1.toolCalls).toBe(2);
    expect(t1.result).toBe('done reading graph');
  });
});

test('busy teams keep live claims and upstream reports without cutting a record or exposing a saved key', () => {
  const board = new SubAgentBlackboard();
  const previous = process.env.NVIDIA_API_KEY;
  process.env.NVIDIA_API_KEY = 'synthetic-note-key';
  try {
    board.register('active', 'BiMax', 'still editing', '', undefined, 'team');
    for (let i = 0; i < 7; i++) {
      const id = 'reader-' + i;
      board.register(id, 'BiMax', id, '', undefined, 'team');
      board.setMemoryNote(id, 'synthetic-note-key ' + 'a'.repeat(300));
      board.markDone(id, 'first finding' + '"\n'.repeat(300) + 'last finding');
    }
    const parent = peerContext(board.all(), 'team', 'active');
    const data = peerContext(board.all(), 'team', 'child', parent);
    expect(data.length).toBeLessThanOrEqual(3600);
    const layers = data.split('\n').map(line => JSON.parse(line));
    expect(layers).toHaveLength(2);
    expect(layers[0]).toHaveLength(6);
    expect(layers[0]).toContainEqual(expect.objectContaining({ scope: 'still editing', status: 'running' }));
    expect(layers[0]).toContainEqual(expect.objectContaining({ scope: 'reader-6' }));
    expect(data).not.toContain('synthetic-note-key');
    expect(data).toContain('last finding');
  } finally {
    if (previous === undefined) delete process.env.NVIDIA_API_KEY;
    else process.env.NVIDIA_API_KEY = previous;
  }
});

it('keeps the handoff from a direct prerequisite ahead of unrelated newer work', () => {
  const board = new SubAgentBlackboard();
  board.register('prior', 'BiMax', 'schema', 'build', 'schema-v2', 'team');
  board.markDone('prior', 'New column is required');
  for (let i = 0; i < 7; i++) board.register('other' + i, 'BiMax', 'docs' + i, 'read', 'docs' + i, 'team');
  board.register('now', 'BiMax', 'consumer', 'update', 'app', 'team');
  board.active().find(c => c.taskId === 'now')!.dependencies = ['schema-v2'];
  const peers = JSON.parse(peerContext(board.all(), 'team', 'now'));
  expect(peers[0]).toMatchObject({ outcomeTaskId: 'schema-v2', report: 'New column is required' });
  expect(peers.length).toBeLessThanOrEqual(6);
});

it('detects overlapping directory claims with recursive globs and portable separators', () => {
  expect(scopesOverlap('./src/lib/**', 'src/lib/nested/a.ts')).toBe(true);
  expect(scopesOverlap('src\\lib\\**', 'src/lib')).toBe(true);
  expect(scopesOverlap('src/lib/**', 'src/library/a.ts')).toBe(false);
});
