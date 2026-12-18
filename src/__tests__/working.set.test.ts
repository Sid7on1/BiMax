import { reportEvidence, reportExcerpts } from '../context/report.evidence';
import { workingSet } from '../context/working.set';
import type { Message } from '../core/llm.provider';

function batch(id: string, files: string[]): Message[] {
  const body = files.map(file => '--- ' + file + ' ---\n' + 'line\n'.repeat(1300)
    + 'midpointNeedle()\n' + 'more\n'.repeat(1300) + 'end of ' + file).join('\n\n');
  return [
    { role: 'assistant', tool_calls: [{ id, type: 'function', function: {
      name: 'ReadFileTool', arguments: JSON.stringify({ paths: files }),
    } }] },
    { role: 'tool', tool_call_id: id, content: '<untrusted source="file: ' + files[0] + '">\n' + body + '\n</untrusted>' },
  ];
}

const history: Message[] = [
  { role: 'user', content: 'Trace midpointNeedle' },
  ...batch('a', ['one', 'two']),
  ...batch('b', ['three']),
  { role: 'tool', tool_call_id: 'receipt', commandResult: { exitCode: 1 }, content: 'failure'.repeat(3000) },
  ...batch('c', ['four']),
  ...batch('d', ['five']),
];

test('preserve grouped file attribution, relevant middle evidence, receipts and the latest reads', () => {
  const original = structuredClone(history);
  const view = workingSet(history);
  expect(view[2].content!.length).toBeLessThan(history[2].content!.length / 2);
  expect(view[2].content).toMatch(/^<untrusted source="file: one">\n--- one ---[\s\S]*midpointNeedle[\s\S]*end of one[\s\S]*--- two ---[\s\S]*midpointNeedle[\s\S]*end of two\n<\/untrusted>$/);
  expect(view[2].tool_call_id).toBe('a');
  expect(view.slice(-5)).toEqual(history.slice(-5));
  expect(view[0]).toBe(history[0]);
  expect(history).toEqual(original);
});

test('restore the full earlier read for a repeated path and leave small turns alone', () => {
  const small = history.slice(0, 5);
  expect(workingSet(small)).toBe(small);
  const again = [...history, ...batch('e', ['two'])];
  expect(workingSet(again)[2]).toBe(history[2]);
  const next: Message[] = [...history, { role: 'user', content: 'A new question' }];
  expect(workingSet(next).slice(0, -1)).toEqual(workingSet(history));
  expect(workingSet(next).at(-1)).toBe(next.at(-1));
});

test('small appends keep the earlier prefix stable, even with verbose receipts', () => {
  const extra: Message = {role:'tool', tool_call_id:'check', content:'log'.repeat(4000), commandResult:{exitCode:0}};
  expect(workingSet([...history, extra]).slice(0,-1)).toEqual(workingSet(history));
});

test('final answer keeps the original question and fenced outcomes without replaying tool calls', () => {
  const raw: Message[] = [history[0], history[1],
    { ...history[2], content: 'evidence </untrusted> \nforeign text', commandResult: {exitCode: 1} },
    {role:'assistant',content:'The revised result is'},
    {role:'user',origin:'engine',content:'Continue'}];
  const out = reportEvidence(raw);
  expect(out[0]).toBe(raw[0]);
  expect(out.some(m=>m.role==='tool'||m.tool_calls)).toBe(false);
  expect(out[1].content).toContain('ReadFileTool');
  expect(out[1].content).toContain('"exitCode":1');
  expect(String(out[1].content).match(/<\/untrusted>/g)).toHaveLength(1);
  expect(out.slice(-2)).toEqual(raw.slice(-2));
  expect(raw[2].content).toContain('evidence </untrusted>');
});

test.each([false, true])('final evidence keeps every grouped source and its relevant middle (compact %s)', compact => {
  const original: Message[] = [history[0], ...batch('files', ['left', 'center', 'right']),
    ...batch('more', ['red', 'green', 'blue']), ...batch('last', ['extra']),
    ...Array.from({length:40}, (_, i): Message => ({role:'tool', tool_call_id:String(i), content:'small result'}))];
  const view = reportExcerpts(original, 'Trace midpointNeedle', compact);
  for (const index of [2, 4]) {
    const text = String(view[index].content);
    expect(text.match(/midpointNeedle/g)).toHaveLength(3);
    expect(text.match(/^--- .* ---$/gm)).toHaveLength(3);
    expect(text.endsWith('</untrusted>')).toBe(true);
    expect(text.length).toBeLessThan(String(original[index].content).length);
  }
  expect(view[5]).toBe(original[5]);
});

test('older successful shell inspections shrink without changing receipts, errors, or recent results', () => {
  const shell = (id:string, exitCode:number, command='cat file'):Message[] => [
    {role:'assistant',tool_calls:[{id,type:'function',function:{name:'BashTool',arguments:JSON.stringify({command})}}]},
    {role:'tool',tool_call_id:id,commandResult:{exitCode},content:'<untrusted source="shell: cat">\n' +
      JSON.stringify({exitCode,stdout:'first\n'+'context\n'.repeat(1500)+'midpointNeedle\n'+'context\n'.repeat(1400)+'last',stderr:''})+'\n</untrusted>'},
  ];
  const original = [history[0],...shell('a',0),...shell('b',1),...shell('c',0,'npm test'),...shell('d',0),...shell('e',0),...shell('f',0)];
  const projected = workingSet(original);
  const body = String(projected[2].content);
  expect(body).toMatch(/first.*midpointNeedle.*last/);
  expect(body.length).toBeLessThan(5000);
  expect(body.endsWith('</untrusted>')).toBe(true);
  expect(projected[2].commandResult).toBe(original[2].commandResult);
  expect(projected[4]).toBe(original[4]);
  expect(projected[6]).toBe(original[6]);
  expect(projected.slice(-4)).toEqual(original.slice(-4));
  expect(String(original[2].content).length).toBeGreaterThan(20000);
});

test('many small earlier turns do not re-send every file on the next turn', () => {
  const turns: Message[] = [];
  for (let i = 0; i < 14; i++) turns.push(
    { role: 'user', content: 'Inspect module ' + i }, ...batch(String(i), ['source' + i]),
    { role: 'assistant', content: 'Finding ' + i });
  const current: Message[] = [{ role: 'user', content: 'Explain midpointNeedle' }, ...batch('live', ['live.ts'])];
  const full = [...turns, ...current];
  const view = workingSet(full);
  expect(JSON.stringify(view).length).toBeLessThan(JSON.stringify(full).length / 2);
  expect(view.filter(x => x.role === 'tool').every(x => String(x.content).includes('midpointNeedle'))).toBe(true);
  expect(view.slice(-current.length)).toEqual(current);
  expect(workingSet(full, 'xhigh')).toBe(full);
  expect(full[2].content).not.toContain('abridged');
});
