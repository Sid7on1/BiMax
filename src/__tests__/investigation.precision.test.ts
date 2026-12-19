import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { IGovernor } from '../core/interfaces';
import type { Message } from '../core/llm.provider';
import { createGrepTool } from '../tools/implementations/search.tool';
import { relatedTestStatus } from '../tools/implementations/relatedtests.tool';
import { ReportInventory, reportEvidence, reportExcerpts } from '../context/report.evidence';

it.each([
  ['jest', 'No tests found, exiting with code 0', 'unconfirmed'],
  ['jest', 'Tests: 5 skipped, 5 total', 'unconfirmed'],
  ['jest', 'Tests: 2 passed, 2 total', 'passed'],
  ['vitest', 'Tests  2 passed (2)', 'passed'],
  ['vitest', 'Tests  0 passed (0)', 'unconfirmed'],
  ['go', '?  app   [no test files]', 'unconfirmed'],
  ['go', 'ok   app  0.05s', 'passed'],
] as const)('checks actual %s runner summaries %#', (kind, result, status) => {
  expect(relatedTestStatus(true, result, kind)).toEqual(status);
  expect(relatedTestStatus(false, result, kind)).toEqual('failed');
});

test('capped grep reports a lower bound and does not expand past the last inspected match', async () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'sample-scan-'));
  try {
    const tool = createGrepTool({ approveTaskExecution: jest.fn() } as unknown as IGovernor);
    fs.writeFileSync(path.join(cwd, 'one.ts'), 'needle\nneedle unseen\n');
    const limited = await tool.execute({ pattern: 'needle', maxResults: 1 }, {cwd});
    expect(limited).toMatch(/at least 1 match/);
    expect(limited).not.toContain('unseen');
    expect(limited).toContain('Partial search');
    fs.writeFileSync(path.join(cwd, 'binary'), '\0needle');
    for (const outputMode of ['files','count','content'])
      expect(await tool.execute({ pattern: 'nohit', outputMode }, {cwd})).toContain('Partial search');
  } finally { fs.rmSync(cwd, {recursive:true,force:true}); }
});

function pair(id: string, name: string, content: string, extra: Partial<Message> = {}): Message[] {
  return [{role:'assistant', tool_calls:[{id,type:'function',function:{name,arguments:'{"path":"a.ts"}'}}]},
    {role:'tool',tool_call_id:id,content,...extra}];
}

test('failed shell exploration and skipped reads do not consume the one source opportunity', () => {
  const inventory = new ReportInventory();
  inventory.record([{role:'user',content:'Review'}, ...pair('a','GlobTool','src/a.ts\nsrc/b.ts'),
    ...pair('b','BashTool','listing failed',{commandResult:{exitCode:1}}),
    ...pair('c','ReadFileTool','[Read skipped]')], '/tmp');
  expect(inventory.takeSourceOpportunity()).toBe(true);
  expect(inventory.takeSourceOpportunity()).toBe(false);
});

test('a failed file read cannot promote its payload to source declarations', () => {
  const report = reportEvidence(pair('a','ReadFileTool','<untrusted source="file: a.ts">\n{"rate":18}\n</untrusted>',{observationFailed:true}));
  expect(report[0].content).not.toContain('observedFields');
});

test('a diagnostic in the omitted middle survives both answer sizes with its own exit code', () => {
  const stdout = 'progress\n'.repeat(5100) + 'Error: cannot parse src/source.ts:17\n' + 'progress\n'.repeat(15000);
  const history = pair('a','BashTool','<untrusted source="shell: run">\n'+ JSON.stringify({stdout,exitCode:1}) +
    '\n</untrusted>', {commandResult:{exitCode:1}});
  for (const compact of [true,false]) {
    const report = reportEvidence(reportExcerpts(history, 'review', compact));
    const row = JSON.parse(String(report[0].content).split('\n')[1]);
    expect(row.processOutcome).toEqual('failed');
    expect(row.diagnosticExcerpts).toContain('Error: cannot parse src/source.ts:17');
    expect(row.observation.data.truncated).toBe(true);
  }
});

test('complementary samples fill a blind spot but cannot displace a diagnostic or named file', async () => {
  const { CodeIndex } = await import('../memory/code.index');
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'sample-priority-')));
  const index = new CodeIndex(null,null,{root,storePath:path.join(root,'.breakglass','index.db')});
  try {
    const files = new Set(['src/alpha.ts','src/bravo.ts']);
    fs.mkdirSync(path.join(root,'src'));
    for (const file of files) fs.writeFileSync(path.join(root,file),'export function value() { return 42; }');
    await index.sync();
    const read = new Set(['src/alpha.ts']);
    const sample = async (query:string, anchors = new Map<string,number>()) =>
      (await index.reportSources(root, files, query, anchors, undefined, read))?.samples[0]?.path;
    expect(await sample('overview')).toBe('src/bravo.ts');
    expect(await sample('alpha')).toBe('src/alpha.ts');
    expect(await sample('overview',new Map([['src/alpha.ts',1]]))).toBe('src/alpha.ts');
    fs.appendFileSync(path.join(root,'src/bravo.ts'),'// external edit');
    expect(await sample('overview')).toBe('src/alpha.ts');
  } finally { index.close(); fs.rmSync(root,{force:true,recursive:true}); }
});
