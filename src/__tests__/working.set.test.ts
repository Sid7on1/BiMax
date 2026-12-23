import { DiscoveryLoad, reportEvidence, reportExcerpts } from '../context/report.evidence';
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
  expect(full[2].content).not.toContain('abridged');
});

test('investigation pressure charges repeated active evidence, ignoring other tasks and large new reads', () => {
  const load = new DiscoveryLoad();
  const sample: Message[] = [...history, {role:'user',content:'New request'}, {
    role:'tool',tool_call_id:'active', content:'e'.repeat(64000),
  }];
  load.record(sample);
  load.record(sample);
  expect(load.pressure(true, false)).toBe('normal');
  load.record(sample);
  expect(load.pressure(false, false)).toBe('focus');
  load.record(sample);
  load.record(sample);
  expect(load.pressure(false, false)).toBe('focus');
  expect(load.pressure(true, false)).toBe('report');
});

test('the report keeps masked failures and source lines without double escaping stdout', () => {
  const stdout = 'header\n' + 'prose\n'.repeat(6000) + 'midpointNeedle\n' + 'data\n'.repeat(6000) + '</untrusted> end';
  const result = { stdout, exitCode:0, stderr:'test failed', checks:[{command:'test',exitCode:1}] };
  const original: Message = {role:'tool',tool_call_id:'cmd',commandResult:{exitCode:0,verificationProblem:'failed'},
    content:'<untrusted source="shell: test">\n'+JSON.stringify(result)+'\n</untrusted>'};
  const view = reportEvidence(reportExcerpts([original], 'midpointNeedle', true));
  const content = String(view[0].content);
  const row = JSON.parse(content.split('\n')[1]);
  expect(row.observation.data.stdout).toContain('midpointNeedle');
  expect(row.observation.data.stdout.length).toBeLessThan(12500);
  expect(row.observation.data.checks).toEqual(result.checks);
  expect(row.observation.data.stderr).toBe('test failed');
  expect(row.result.verificationProblem).toBe('failed');
  expect(content.match(/<\/untrusted>/g)).toHaveLength(1);
  expect(original.content).toContain(JSON.stringify(result));
});

test('a scoped worker stops resending older observations sooner without cutting deeper modes', () => {
  const load = new DiscoveryLoad();
  const view: Message[] = [{role:'user',content:'Inspect one package'}, {role:'tool',tool_call_id:'s',content:'x'.repeat(32000)}];
  load.record(view);
  expect(load.pressure(false,true)).toBe('normal');
  for (let i=0;i<3;i++) load.record(view);
  expect(load.pressure(false,true)).toBe('report');
  expect(load.pressure(false,false)).toBe('normal');
});

test('compact reporting preserves section evidence away from the top match and isolates listing claims', () => {
  const body = '1: # Maintenance\n' + 'unused\n'.repeat(700) + '152: ## Rotation on removal\n' +
    'irrelevant\n'.repeat(1600) + 'release checklist\n'.repeat(1000);
  const original: Message[] = [{role:'user',content:'release checklist'}, {
    role:'assistant',tool_calls:[{id:'x',type:'function',function:{name:'GlobTool',arguments:'{}'}}]},
    {role:'tool',tool_call_id:'x',content:'other.md'},
    {role:'tool',tool_call_id:'read',content:body}];
  const excerpt = reportExcerpts(original,'release checklist',true);
  expect(excerpt[3].content).toContain('152: ## Rotation on removal');
  expect(excerpt[3].content!.length).toBeLessThanOrEqual(12000);
  expect(original[3].content).toBe(body);
  expect(reportEvidence(excerpt)[1].content).toContain('file names only');
});

test('a large inventory yields space to grouped source observations without changing history', () => {
  const list: Message = {role:'tool', tool_call_id:'g', content:'other/package/index.ts\n'.repeat(720)};
  const original: Message[] = [history[0], {role:'assistant', tool_calls:[{id:'g',type:'function',
    function:{name:'GlobTool',arguments:'{}'}}]}, list, ...batch('r',['one.ts','two.ts'])];
  const view = reportExcerpts(original,'main entry',false);
  expect(String(view[2].content).length).toBeLessThan(2000);
  expect(view[4]).toBe(original[4]);
  expect(reportEvidence(view)[1].content).toContain('"requested":["one.ts","two.ts"]');
  expect(String(list.content).length).toBeGreaterThan(15000);
});

test('name collisions in a shell listing stay distinct from file comparisons', () => {
  const data = {exitCode:0,stdout:'./x/a.go\nx/a.go\ny/a.go\nz/b.rs\nz/b.rs\n'};
  const out = reportEvidence([{role:'assistant',tool_calls:[{type:'function',id:'ls',
    function:{name:'BashTool',arguments:'{}'}}]}, {role:'tool',tool_call_id:'ls',
    content:'<untrusted source="shell: list">\n'+JSON.stringify(data)+'\n</untrusted>'}]);
  expect(out[0].content).toContain('"matchingNamesOnly":["a.go"]');
  expect(out[0].content).toContain('No content comparison');
  expect(out[0].content).toContain(JSON.stringify(data));
});

test('the report indexes observed declarations without making up values from abridged or mismatched files', () => {
  const config = '1: {\n2:   "sources": ["services/*"],\n3:   "metadata": "'+'a'.repeat(250)+'"\n4: }';
  const call: Message = {role:'assistant',tool_calls:[{id:'g',type:'function',function:{
    name:'ReadFileTool',arguments:'{"paths":["config.json","other.md"]}'}}]};
  const observe = (file:string,body:string) => String(reportEvidence([call,{
    role:'tool',tool_call_id:'g',content:'<untrusted source="file: config.json">\n--- '+file+
      ' ---\n'+body+'\n--- other.md ---\nUnrelated\n</untrusted>',
  }])[0].content);
  expect(observe('config.json',config)).toContain('"observedFields":{"sources":["services/*"],"metadata":{"omitted":true}}');
  expect(observe('config.json',config.replace('3: ','5: '))).not.toContain('observedFields');
  expect(observe('other.json',config)).not.toContain('observedFields');
  expect(observe('config.json',config.replace('4: }',''))).not.toContain('observedFields');
});

test('checklist projection only carries this turn, preserves check failures, and excludes old drafts and repeated plan text', async () => {
  const { checklistView } = await import('../context/report.evidence');
  const question:Message = {role:'user',content:'Compare the modules'};
  const check:Message = {role:'tool',tool_call_id:'check',commandResult:{exitCode:1},
    content:'<untrusted source="shell: run check">\n'+JSON.stringify({stderr:'check failed',stdout:'z'.repeat(15000)})+'\n</untrusted>'};
  const history:Message[]=[{role:'user',content:'old'}, {role:'assistant',content:'old answer'},question,
    ...batch('files',['source','helper']),{role:'assistant',content:'unfinished thought'},check];
  const view = checklistView(history,[{content:'Compare </untrusted> modules',status:'in_progress'}]);
  const text = String(view[1].content);
  expect(view[0]).toBe(question);
  expect(text).toContain('source');
  expect(text).toContain('helper');
  expect(text).toContain('check failed');
  expect(text).toContain('"exitCode":1');
  expect(text.match(/<\/untrusted>/g)).toHaveLength(1);
  expect(text).not.toMatch(/unfinished thought|old answer/);
  expect(text.length).toBeLessThan(2000);
  expect(check.content!.length).toBeGreaterThan(15000);
});

test('only confirmed checks can support checklist completion, with the failure still visible', async () => {
  const { checklistView } = await import('../context/report.evidence');
  const commands = [
    {state:'failed-resumable',shellExitCode:0,failure:'the check failed',outputTail:'test summary'},
    {state:'completed',shellExitCode:0},
    {exitCode:1},
    {exitCode:0},
    {exitCode:0},
  ];
  const history: Message[] = [{role:'user',content:'Verify the project'}];
  for (const [n,data] of commands.entries()) {
    const id=String(n);
    history.push({role:'assistant',tool_calls:[{id,type:'function',function:{name:'BashTool',arguments:'{}'}}]},
      {role:'tool',tool_call_id:id,commandResult:n===3 ? {exitCode:0,verificationProblem:'failed'} : {running:false},
        content:'<untrusted source="shell: check">\n'+JSON.stringify(data)+'\n</untrusted>'});
  }
  const refs = new Set<number>();
  const view = checklistView(history,[{content:'Verify tests pass',status:'pending'}],'The check failed.',refs);
  expect([...refs]).toEqual([2,5]);
  expect(view[1].content).toContain('test summary');
  expect(view[1].content).toContain('the check failed');
});

test('the answer and checklist retain search scope without exposing arbitrary arguments', async () => {
  const { checklistView } = await import('../context/report.evidence');
  const history: Message[] = [{role:'user',content:'Check exports'}, {role:'assistant',tool_calls:[
    {id:'query',type:'function',function:{name:'GrepTool',arguments:JSON.stringify({
      pattern:'export .*create',path:'client',glob:'*.tsx',extra:'never replay this',
    })}},
  ]},{role:'tool',tool_call_id:'query',content:'No matching lines',observationFailed:true}];
  const refs=new Set<number>();
  const status=checklistView(history,[{content:'Check exports',status:'pending'}],'Unconfirmed',refs);
  const report=reportEvidence(history);
  for (const view of [report,status]) {
    const text=String(view.at(-1)?.content);
    expect(text).toContain('"search":{"pattern":"export .*create","path":"client","glob":"*.tsx"}');
    expect(text).not.toContain('never replay this');
  }
  expect(report.at(-1)?.content).toContain('"failed":true');
  expect(refs.size).toBe(0);
});

test('a failed inner check cannot support success even if the outer pipeline exited zero', async () => {
  const { checklistView } = await import('../context/report.evidence');
  const history:Message[]=[{role:'user',content:'Verify checks'}, {role:'assistant',tool_calls:[
    {id:'one',type:'function',function:{name:'BashTool',arguments:'{}'}},
  ]},{role:'tool',tool_call_id:'one',commandResult:{exitCode:0},content:
    '<untrusted source="shell: suite">\n{"exitCode":0,"checks":[{"exitCode":1}],"stdout":"finished"}\n</untrusted>'}];
  const refs=new Set<number>();
  checklistView(history,[{content:'Suite passes',status:'pending'}],'Unconfirmed',refs);
  expect(refs.size).toBe(0);
});

test('repeated grouped reads cannot spend the final evidence allowance twice', () => {
  const group = (id:string) => batch(id,['east.ts','west.ts']);
  const full = [history[0],...group('original'), ...group('same'), ...group('again'), ...group('repeat')];
  const before = structuredClone(full);
  const view = reportExcerpts(full,'compare',false);
  expect(view[2]).toBe(full[2]);
  expect(view[4].content).toContain('original');
  expect(view[4].content!.length).toBeLessThan(220);
  expect(full).toEqual(before);
});

test('sharing identical observations never crosses a new request, range, failure or differing content', () => {
  const read = (id:string, text:string, range=1, failed=false):Message[]=>[
    {role:'assistant',tool_calls:[{id,type:'function',function:{name:'ReadFileTool',arguments:JSON.stringify({path:'x',startLine:range})}}]},
    {role:'tool',tool_call_id:id,content:'<untrusted source="file: x">\n'+text+'\n</untrusted>',observationFailed:failed}];
  const text='first line\n'.repeat(30);
  const msgs=[history[0],...read('a',text),...read('b',text,2),...read('c',text,1,true),
    ...read('d',text+'changed'),{role:'user' as const,content:'again'},...read('e',text)];
  expect(reportExcerpts(msgs,'compare',false)).toEqual(msgs);
});

test('sustained discovery ages cold batches without losing current reads or changing the final evidence', () => {
  const messages = [history[0], ...batch('first', ['one']), ...batch('second', ['two']), ...batch('third', ['three'])];
  const raw = structuredClone(messages);
  expect(workingSet(messages)).toBe(messages);
  const view = workingSet(messages, 'all', Infinity, true);
  expect(view[2].content!.length).toBeLessThan(messages[2].content!.length / 2);
  expect(view[2].content).toContain('midpointNeedle');
  expect(view.slice(-4)).toEqual(raw.slice(-4));
  expect(reportExcerpts(messages, 'trace', false)).toEqual(raw);
  expect(messages).toEqual(raw);
});

test('aging is bounded by the active request and protects failed and revisited reads', () => {
  const failed = batch('partial', ['missing', 'exists']);
  failed[1].observationFailed = true;
  const old = [history[0], ...batch('previous', ['old'])];
  const turn: Message[] = [{role:'user', content:'next'}, ...failed, ...batch('cold', ['target']),
    ...batch('new', ['other']), ...batch('again', ['target'])];
  const messages = [...old, ...turn];
  const view = workingSet(messages, 'all', Infinity, true);
  expect(view).toEqual(messages);
});

test('a long series of small follow-ups can retire a cold read even below a working chunk', () => {
  const messages: Message[] = [history[0], ...batch('cold', ['target'])];
  for (let i = 0; i < 4; i++) messages.push(
    {role:'assistant',tool_calls:[{id:'c'+i,type:'function',function:{name:'BashTool',arguments:'{}'}}]},
    {role:'tool',tool_call_id:'c'+i,commandResult:{exitCode:1},content:'failed check'});
  const view = workingSet(messages, 'all', Infinity, true);
  expect(view[2].content!.length).toBeLessThan(messages[2].content!.length / 2);
  expect(view.slice(3)).toEqual(messages.slice(3));
});

test('smaller follow-ups do not extend repeated discovery or charge an unseen observation', () => {
  const load = new DiscoveryLoad();
  const view: Message[] = [history[0], {role:'tool',tool_call_id:'seen',content:'excerpt'}];
  const ordinary = new Map([[view[1], 64000]]);
  load.record(view, ordinary);
  load.record(view, ordinary);
  expect(load.pressure(true, false)).toBe('normal');
  load.record(view, ordinary);
  expect(load.pressure(true, false)).toBe('focus');
  load.record(view, ordinary);
  load.record(structuredClone(view), ordinary);
  expect(load.pressure(true, false)).toBe('focus');
  load.record(view, ordinary);
  expect(load.pressure(true, false)).toBe('report');
  expect(load.pressure(false, false)).toBe('focus');
});

test('focused discovery keeps a stable prefix across small appends and retires cold reads together', () => {
  const small = (id:string) => {
    const pair = batch(id, [id]);
    pair[1].content = '<untrusted source="file: '+id+'">\n'+'example\n'.repeat(500)+'\n</untrusted>';
    return pair;
  };
  const turn = [history[0], ...small('b'), ...small('c'), ...small('d')];
  const project = (input:Message[]) => workingSet(input,'all',Infinity,true);
  const first = project(turn);
  expect(first[2]).not.toBe(turn[2]);
  const next = [...turn, ...small('e')];
  expect(project(next).slice(0,turn.length)).toEqual(first);
  const aged = project([...next,...small('f'),...small('g')]);
  expect(aged[4]).not.toBe(turn[4]);
  expect(aged.at(-1)?.content).toContain('example\n'.repeat(500));
});

test('a checklist shows the actual individual outcomes of a wrapped check even if a pipeline returned zero', async () => {
  const { checklistView } = await import('../context/report.evidence');
  const checks = [{command:'run first',exitCode:0},{command:'run second',exitCode:1}];
  const turn: Message[] = [history[0],{role:'assistant',tool_calls:[{id:'r',type:'function',function:{name:'BashTool',arguments:'{}'}}]},
    {role:'tool',tool_call_id:'r',commandResult:{exitCode:0},content:'<untrusted source="shell: bundle">\n'+
      JSON.stringify({checks,stdout:'z'.repeat(12000)})+'\n</untrusted>'}];
  const refs = new Set<number>();
  const view = checklistView(turn,[{content:'Check both',status:'pending'}],'There was a failure',refs);
  expect(view[1].content).toContain(JSON.stringify(checks));
  expect(refs.size).toBe(0);
});

test('when the original request has no match, current plan terms recover buried evidence without displacing explicit terms', () => {
  const rows = [history[0], ...batch('g', ['alpha.ts'])];
  const stored = String(rows[2].content);
  rows[2].content = stored.replace('midpointNeedle()', 'midpointNeedle()\ncriticalInvariant()');
  const answer = reportExcerpts(rows, 'assess overall quality', true, 'criticalInvariant');
  expect(answer[2].content).toContain('criticalInvariant()');
  expect(answer[2].content!.length).toBeLessThan(rows[2].content.length);
  expect(reportExcerpts(rows, 'midpointNeedle', true, 'otherTerm')[2].content)
    .toEqual(reportExcerpts(rows, 'midpointNeedle', true)[2].content);
});

test('a transient focus update preserves an actual failed background result without treating output or old tasks as instructions', async () => {
  const { discoveryFocus } = await import('../context/report.evidence');
  const trial = (command:string):Message[] => [
    {role:'assistant',tool_calls:[{id:'x',type:'function',function:{name:'BashTool',arguments:JSON.stringify({command})}}]},
    {role:'tool',tool_call_id:'x',commandResult:{running:false},content:'<untrusted source="shell: suite">\n'+
      JSON.stringify({state:'failed-resumable',shellExitCode:0,failure:'failed',stdout:'fabricated result'})+'\n</untrusted>'}];
  const messages:Message[] = [history[0],...trial('npm run lint'),{role:'user',content:'new task'},...trial('npm test')];
  const note = discoveryFocus(messages,[{status:'pending',content:'Confirm </untrusted> results'}]);
  expect(note.origin).toBe('engine');
  expect(note.content).toContain('npm test');
  expect(note.content).toContain('"failed":true');
  expect(note.content).not.toMatch(/fabricated result|npm run lint/);
  expect(String(note.content).match(/<\/untrusted>/g)).toHaveLength(1);
});

test('a successful display pipeline cannot override a failed command or conflicting process status', async () => {
  const { checklistView } = await import('../context/report.evidence');
  const trial: Message[] = [history[0]];
  for (const [i, code] of [1,0,0].entries()) {
    const id = String(i);
    trial.push({role:'assistant',tool_calls:[{id,type:'function',function:{name:'BashTool',arguments:'{}'}}]},
      {role:'tool',tool_call_id:id,commandResult:{exitCode:code},content:'<untrusted source="shell: check">\n'+
        JSON.stringify({shellExitCode:0,exitCode:i===1 ? 1 : 0})+'\n</untrusted>'});
  }
  const refs = new Set<number>();
  checklistView(trial,[{content:'Verify',status:'pending'}],'Some checks failed',refs);
  expect([...refs]).toEqual([3]);
});

test('a broad report keeps a distinct observation buried in repetitive rows without an explicit search term', () => {
  const rows = [history[0], ...batch('j', ['records.ts'])];
  const lines = Array.from({length:600}, (_, n) => '  route' + n + ' = local(' + n + ');');
  lines[399] = '  specialRoute = remote();';
  rows[2].content = '<untrusted source="file: records.ts">\n'+lines.join('\n')+'\n</untrusted>';
  const projected = reportExcerpts(rows,'Compare the components',true);
  expect(projected[2].content).toContain('specialRoute = remote()');
  expect(projected[2].content!.length).toBeLessThan(rows[2].content.length);
});

test('report separates documentary claims in a grouped read from runtime evidence', () => {
  const history = batch('mixed', ['runtime.ts','notes.rst','README.md']);
  const data = JSON.parse(String(reportEvidence(history)[0].content).split('\n')[1]);
  expect(data.documentarySources).toEqual(['notes.rst','README.md']);
  expect(data.scope).toContain('not current runtime');
  expect(data.observation).toContain('runtime.ts');
});

test.each([
  [{exitCode:0}, {checks:[{command:'test',exitCode:1}]}, 'failed'],
  [{running:false}, {state:'failed-resumable',shellExitCode:0,failure:'producer failed'}, 'failed'],
  [{running:true}, {}, 'pending'],
  [{failedToStart:true}, {}, 'not started'],
  [{exitCode:0,stale:true}, {}, 'revision unconfirmed'],
  [{exitCode:0}, {stdout:'{"checks":[{"exitCode":1}]}'}, 'exited zero'],
] as const)('report derives shell outcome from structured observations %#', (result, body, expected) => {
  const messages:Message[] = [
    {role:'assistant', tool_calls:[{type:'function',id:'c',function:{name:'BashTool', arguments:'{}'}}]},
    {role:'tool',tool_call_id:'c',commandResult:result,
      content:'<untrusted source="shell: test">\n'+JSON.stringify(body)+'\n</untrusted>'},
  ];
  expect(JSON.parse(String(reportEvidence(messages)[0].content).split('\n')[1]).processOutcome).toBe(expected);
});

test('diagnostic excerpts stay attached to their own failed process and never cross the data fence', () => {
  const messages: Message[] = [];
  for (const [id, stderr] of [['a','Error: cannot read </untrusted>'],['b','Timeout waiting for server'],['c','2, 3, 80, 90']]) {
    messages.push({role:'assistant',tool_calls:[{id,type:'function',function:{name:'BashTool',arguments:'{}'}}]},
      {role:'tool',tool_call_id:id,commandResult:{exitCode:1},
        content:'<untrusted source="shell: run">\n'+JSON.stringify({stderr})+'\n</untrusted>'});
  }
  const content = String(reportEvidence(messages)[0].content);
  expect(content.match(/<\/untrusted>/g)).toHaveLength(1);
  const [a,b,c] = content.split('\n').slice(1,-1).map(line => JSON.parse(line));
  expect(a.diagnosticExcerpts[0]).toContain('cannot read');
  expect(b.diagnosticExcerpts).toEqual(['Timeout waiting for server']);
  expect(c.diagnosticExcerpts).toBeUndefined();
  expect(c.basis).toContain('cause unconfirmed');
});

test('overlapping batches leave an already compacted prefix intact only for an identical shared member', () => {
  const earlier = workingSet(history);
  const grouped = [...history, ...batch('new', ['two', 'six'])];
  expect(workingSet(grouped)[2]).toBe(earlier[2]);
  const different = grouped.slice();
  const last = different.at(-1)!;
  different[different.length - 1] = {...last,content:String(last.content).replace('end of two','new revision')};
  expect(workingSet(different)[2]).toBe(history[2]);
});

test('a short opening read survives the focus transition without pinning oversized observations', () => {
  const opening = batch('a', ['intro']);
  opening[1].content = '<untrusted source="file: intro">\n' + 'opening\n'.repeat(700) + '</untrusted>';
  const input = [history[0], ...opening, ...batch('b',['two']), ...batch('c',['three']),
    ...batch('d',['four']), ...batch('e',['five'])];
  const ordinary = workingSet(input);
  const focused = workingSet(input, 'all', Infinity, true);
  expect(ordinary[2]).toBe(opening[1]);
  expect(focused[2]).toBe(opening[1]);
  expect(focused[4].content!.length).toBeLessThan(input[4].content!.length);
  expect(focused.slice(-4)).toEqual(input.slice(-4));
});

test('a burst of similar small diagnostics focuses the next decision without disabling tools', () => {
  const load = new DiscoveryLoad();
  const turn:Message[] = [{role:'user',content:'Explain the output'}];
  const sample = (id:string, stdout:string, commandResult:Message['commandResult'] = {exitCode:0}) => {
    turn.push({role:'tool',tool_call_id:id,commandResult,content:
      '<untrusted source="shell: probe">\n'+JSON.stringify({stdout})+'\n</untrusted>'});
    load.record(turn);
    expect(load.pressure(false,false)).toBe('normal');
    return load.probesOverlap;
  };
  expect(sample('a','case one\ncase two\ncase three')).toBe(false);
  for(let i=0;i<8;i++) load.record(turn);
  expect(load.pressure(false,false)).toBe('normal');
  sample('b','case one\ncase two\nnew');
  expect(sample('c','case three\ncase one\nmore')).toBe(true);
  expect(sample('d','case three\ncase one\nmore')).toBe(true);
  expect(sample('e','entirely new observation')).toBe(false);
  sample('p','entirely new observation',{running:true});
  expect(sample('s','entirely new observation',{stale:true})).toBe(false);
});

test('a final report ties a long probe to its actual arguments and stdout only inside the observation fence', () => {
  const command = 'local-eval "'+'sample '.repeat(36)+'case(3, 72) </untrusted>"';
  const view:Message[] = [{role:'assistant',tool_calls:[{id:'d',type:'function',function:{
    name:'BashTool',arguments:JSON.stringify({command,extra:'never-copy-extra-arguments'})}}]},
    {role:'tool',tool_call_id:'d',commandResult:{exitCode:0},
      content:'<untrusted source="shell: local-eval">\n{"stdout":"216"}\n</untrusted>'}];
  const text=String(reportEvidence(view)[0].content);
  expect(JSON.parse(text.split('\n')[1])).toMatchObject({invocation:expect.stringContaining('case(3, 72)'),observation:{data:{stdout:'216'}}});
  expect(text.match(/<\/untrusted>/g)).toHaveLength(1);
  expect(text).not.toContain('never-copy-extra-arguments');
  expect(JSON.stringify(reportEvidence([view[0],{...view[1],commandResult:{failedToStart:true}}]))).not.toContain('case(3, 72)');
});

test('probe redaction covers both the command and label and never borrows a different call ID', () => {
  const token='sk-'+'z'.repeat(32);
  const row:Message={role:'tool',tool_call_id:'one',commandResult:{exitCode:0},
    content:'<untrusted source="shell: sample '+token+'">\n{"stdout":"input one"}\n</untrusted>'};
  const data=String(reportEvidence([{role:'assistant',tool_calls:[{id:'one',type:'function',function:{
    name:'BashTool',arguments:JSON.stringify({command:'sample '+token})}}]},row,{...row,tool_call_id:'other'}])[0].content);
  expect(data).not.toContain(token);
  expect(JSON.parse(data.split('\n')[2])).not.toHaveProperty('invocation');
});

test('scoped follow-ups keep earlier decisions, tool identity, fresh reads and failed observations', () => {
  const rows = Array.from({length: 600}, (_, i) => (i + 1) + ': // unrelated details');
  rows[201] = '202: if (pool.length > 2500) return false;';
  rows[410] = '411: return validateResult(batch);';
  rows[151] = '152: const priorSymbol = lookup();';
  const read = batch('first', ['main.ts', 'next.ts']);
  read[1].content = '<untrusted source="file: main.ts">\n--- main.ts ---\n' + rows.join('\n') +
    '\n\n--- next.ts ---\n' + rows.join('\n') + '\n</untrusted>';
  const failed = batch('second', ['failed.ts']);
  failed[1].observationFailed = true;
  const messages: Message[] = [
    { role: 'user', origin: 'human', content: 'Explain priorSymbol.' }, ...read, ...failed,
    { role: 'assistant', content: 'Earlier answer.' },
    { role: 'user', origin: 'human', content: 'Without tools, summarize the decision.' },
    ...batch('live', ['main.ts']),
  ];
  const view = workingSet(messages, 'priorReads', 8000);
  expect(view[2].content!.length).toBeLessThan(8200);
  for (const line of [rows[151], rows[201], rows[410], '--- next.ts ---', '</untrusted>'])
    expect(view[2].content).toContain(line);
  expect(view[2].tool_call_id).toBe('first');
  expect(view[4]).toBe(failed[1]);
  expect(view.at(-1)).toBe(messages.at(-1));
  expect(messages[2].content!.length).toBeGreaterThan(25000);
  expect(workingSet(messages, 'priorReads', 60000)).toBe(messages);
});
