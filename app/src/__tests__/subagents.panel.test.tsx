import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { normalizeSubAgents } from '../renderer/src/protocol.normalize';
import { WorkerPanel } from '../renderer/src/components/ReviewPanel';
import { suggestedWorkers } from '../renderer/src/components/SettingsDialog';
import type {} from '../renderer/src/global';

test('separates waiting, working and reported workers without leaking assignment prompts or task IDs', () => {
  const agents = normalizeSubAgents([
    { taskId: 'hidden-a', scope: 'src/api', phase: 'queued', prompt: 'private' },
    { taskId: 'hidden-b', scope: 'src/db', status: 'running', toolCalls: 2, progress: 'Checking migrations.' },
    { taskId: 'hidden-c', scope: 'src/ui', status: 'done', result: 'Found a missing label.' },
  ]);
  const html = renderToStaticMarkup(<WorkerPanel agents={agents} items={[]} />);
  for (const text of ['src/api', 'Waiting', 'Running', 'Reported', 'Checking migrations.', 'Found a missing label.'])
    expect(html).toContain(text);
  expect(html).not.toMatch(/hidden-[abc]|private/);
});

test('suggests a worker count that leaves a key for the parent when possible and respects host capacity', () => {
  expect([1,2,3,4,5,10].map(n => suggestedWorkers(n, 4))).toEqual([1,1,2,3,4,4]);
  expect(suggestedWorkers(5, 1)).toBe(1);
});
