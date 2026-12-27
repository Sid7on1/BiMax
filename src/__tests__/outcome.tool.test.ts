import { RunRecorder, readRunCheckpoint } from '../core/run.checkpoint';
import { AgentLoop } from '../core/agent.loop';
import { ToolRegistry } from '../tools/tool.registry';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { IGovernor } from '../core/interfaces';
import { OutcomeManager, __setOutcomeManager } from '../outcome/outcome.manager';
import { createOutcomeTool } from '../tools/implementations/outcome.tool';
import { createWriteFileTool } from '../tools/implementations/file.tool';

const governor = { approveTaskExecution: jest.fn().mockResolvedValue(undefined) } as unknown as IGovernor;

describe('OutcomeTool', () => {
  let dir: string;
  let manager: OutcomeManager;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bimax-outcome-tool-'));
    manager = new OutcomeManager({ sessionId: () => 'tool-session', directory: () => dir });
    manager.syncSession();
    __setOutcomeManager(manager);
  });

  afterEach(() => {
    manager.shutdown();
    __setOutcomeManager(null);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('allows task verification to recover after a known refusal and propagates unknown failures', async () => {
    manager.define('Check this module', [{ id: 'a', description: 'verified', verification: 'build_test' }]);
    manager.setTasks([{ id: 'task1', title: 'Run check', scope: 'src', criterionIds: ['a'] }]);
    manager.updateTask('task1', 'completed');
    const tool = createOutcomeTool(governor);
    const reportOutcome = jest.fn();
    for (const action of ['update_task', 'validate_task']) {
      const result = await tool.execute({ action, task_id: 'task1', task_status: 'verified' }, { reportOutcome });
      expect(result).toContain('no fresh trusted');
      expect(reportOutcome.mock.calls.at(-1)[0]).toMatchObject({ status: 'error', errorClass: 'invalid_args' });
      expect(manager.task('task1')?.status).toBe('completed');
    }
    expect(await tool.execute({ action: 'update_task', task_id: 'missing', task_status: 'completed' })).toContain('Unknown outcome task');
    expect(await tool.execute({ action: 'set_tasks', tasks: [{ title: 'Broken', depends_on: ['missing'] }] })).toContain('plan is unchanged');
    for (const action of ['confirm_integration', 'integrate_task']) {
      expect(await tool.execute({ action, task_id: 'task1' }, { reportOutcome })).toContain('No isolated assignment');
      expect(reportOutcome.mock.calls.at(-1)[0]).toMatchObject({ status: 'error', errorClass: 'invalid_args' });
    }
    expect(await tool.execute({ action: 'retry_task', task_id: 'task1' })).toContain('not retryable');
    expect(manager.task('task1')?.status).toBe('completed');
    jest.spyOn(manager, 'updateTask').mockImplementationOnce(() => { throw new Error('Disk full'); });
    await expect(tool.execute({ action: 'update_task', task_id: 'task1', task_status: 'verified' })).rejects.toThrow('Disk full');
  });

  it('a goal alone does not imply scheduled work, and reporting does not satisfy its gate', () => {
    manager.define('Investigate this module', [{id:'a',description:'verified',verification:'build_test'}]);
    expect(manager.hasScheduledWork()).toBe(false);
    expect(manager.continuationPrompt()).not.toBe('');
    manager.setTasks([{id:'a1',title:'Run check',scope:'src',criterionIds:['a']}]);
    expect(manager.hasScheduledWork()).toBe(true);
    expect(manager.snapshot()?.canComplete).toBe(false);
  });

  it('returns a recoverable rejection for finish after an invalid definition', async () => {
    const tool = createOutcomeTool(governor);
    const reportOutcome = jest.fn();
    await tool.execute({ action: 'define', objective: 'Task', criteria: [] }, { reportOutcome });
    await tool.execute({ action: 'finish', finish_status: 'verified' }, { reportOutcome });
    expect(reportOutcome).toHaveBeenCalledTimes(2);
    for (const [outcome] of reportOutcome.mock.calls) expect(outcome).toMatchObject({ status: 'error', errorClass: 'invalid_args' });
    expect(manager.current()).toBeNull();
    expect(manager.wasTouchedThisTurn()).toBe(false);
    expect(await tool.execute({ action: 'status' })).toMatch(/No outcome contract/);
  });

  it('rejects missing replacement lists without losing tasks or unresolved gaps', async () => {
    const tool = createOutcomeTool(governor);
    manager.define('Test a change', [{ description: 'Check parsing' }]);
    manager.setTasks([{ title: 'Parser' }]);
    manager.setGaps([{ description: 'Boundary cases' }]);
    const before = manager.current();
    const reportOutcome = jest.fn();
    for (const args of [{ action: 'set_tasks', todos: [{ content: 'Incorrect key' }] },
      { action: 'set_tasks', tasks: [{ title: ' ' }] }, { action: 'set_gaps' },
      { action: 'set_gaps', gaps: [{ description: ' ' }] }]) {
      await tool.execute(args, { reportOutcome });
      expect(reportOutcome).toHaveBeenLastCalledWith(expect.objectContaining({ status: 'error', errorClass: 'invalid_args' }));
      expect(manager.current()).toEqual(before);
    }
    await tool.execute({ action: 'set_tasks', tasks: [] });
    await tool.execute({ action: 'set_gaps', gaps: [] });
    expect(manager.current()).toMatchObject({ tasks: [], gaps: [] });
  });

  it.each([false, true])('avoids a retroactive contract after a real write, active contract = %s', async active => {
    const root = fs.realpathSync(dir);
    if (active) manager.define('Write a note', [{ description: 'Confirm its content' }]);
    const registry = new ToolRegistry();
    registry.register(createOutcomeTool(governor));
    registry.register(createWriteFileTool(governor));
    const offered: boolean[] = [];
    const loop = new AgentLoop({
      async *chat(_messages, options) {
        offered.push(!!options?.tools?.some(tool => tool.name === 'OutcomeTool'));
        if (offered.length === 1) yield {type:'tool_call', id:'write', name:'WriteFileTool',
          args:JSON.stringify({path:'note.txt', content:'project note'})};
        else yield {type:'token', text:'The note was written.'};
        yield {type:'done'};
      },
    }, registry);
    for await (const word of loop.execute([{role:'user', content:'Write a note.'}], 'sys',
      {maxIterations:2}, {cwd:root})) void word;
    expect(fs.readFileSync(path.join(root, 'note.txt'), 'utf8')).toBe('project note');
    expect(offered).toEqual([true, active]);
  });

  it('returns generated IDs and rejects unknown references without changing a live contract', async () => {
    const tool = createOutcomeTool(governor);
    const status = await tool.execute({ action: 'define', objective: 'Inspect',
      criteria: [{ description: 'Document current behavior', verification: 'build_test' }] });
    const id = manager.current()!.criteria[0].id;
    expect(status).toContain(id);
    const before = manager.current();
    const reportOutcome = jest.fn();
    for (const args of [
      { action: 'set_criterion', criterion_id: '1', criterion_status: 'passed' },
      { action: 'set_criterion', criterion_id: id, criterion_status: 'passed', evidence_ids: ['unknown'] },
      { action: 'record_evidence', criterion_ids: ['1'], evidence_summary: 'Proposed', evidence_kind: 'test', evidence_ok: true },
    ]) {
      await tool.execute(args, { reportOutcome });
      expect(manager.current()).toEqual(before);
    }
    expect(reportOutcome).toHaveBeenCalledTimes(3);
    for (const [outcome] of reportOutcome.mock.calls)
      expect(outcome).toMatchObject({status:'error',errorClass:'invalid_args'});
    expect(manager.snapshot()?.canComplete).toBe(false);
  });

  it('a bad criterion reference leaves the next tool usable and a clean checkpoint', async () => {
    const root = fs.realpathSync(dir);
    const file = path.join(root, 'observed.json');
    const run = new RunRecorder(file, {version:1, id:'observed', root, title:'Example', status:'running',
      repair:false, verify:true, steps:[]});
    const registry = new ToolRegistry();
    registry.register(createOutcomeTool(governor));
    const attempts = [
      {action:'define',objective:'Inspection',criteria:[{description:'Identify cause'}]},
      {action:'set_criterion',criterion_id:'1',criterion_status:'passed'},
      {action:'status'},
    ];
    let i = 0;
    const offered: string[][] = [];
    const loop = new AgentLoop({
      async *chat(_messages, options) {
        const outcome = options?.tools?.find(tool => tool.name === 'OutcomeTool');
        if (outcome) offered.push(outcome.input_schema.properties.action.enum);
        if (i < attempts.length) {
          yield {type:'tool_call',id:'call-'+i,name:'OutcomeTool',args:JSON.stringify(attempts[i++])};
        } else yield {type:'token',text:'The check remains unverified.'};
        yield {type:'done'};
      }
    },registry,null!);
    await run.within(async () => {
      for await (const part of loop.execute([{role:'user',content:'Inspect'}],'sys',{maxIterations:6})) void part;
    });
    const saved=readRunCheckpoint(file,root)!;
    expect(i).toBe(3);
    expect(offered[0]).toEqual(['define']);
    expect(offered[1]).toEqual(expect.arrayContaining(['status', 'record_evidence', 'finish']));
    expect(saved.steps.some(step => step.state === 'started')).toBe(false);
    expect(saved.steps.at(-1)).toMatchObject({tool:'OutcomeTool',state:'finished'});
    expect(manager.snapshot()?.canComplete).toBe(false);
  });

  it('keeps the checkpoint usable when finish follows a rejected definition', async () => {
    const root = fs.realpathSync(dir);
    const file = path.join(root, 'run.json');
    const run = new RunRecorder(file, { version: 1, id: 'recovery', root, title: 'Recovery',
      status: 'running', repair: false, verify: true, steps: [] });
    const registry = new ToolRegistry();
    registry.register(createOutcomeTool(governor));
    const attempts = [
      { action: 'define', objective: 'Task', criteria: [{ description: 'Check', verification: 'invalid' }] },
      { action: 'finish' },
      { action: 'finish', finish_status: 'verified' },
      { action: 'status' },
    ];
    let call = 0;
    const loop = new AgentLoop({
      async *chat() {
        if (call < attempts.length) {
          yield { type: 'tool_call', id: 'attempt-' + call, name: 'OutcomeTool', args: JSON.stringify(attempts[call++]) };
        } else yield { type: 'token', text: 'No verified outcome.' };
        yield { type: 'done' };
      },
    }, registry, null!);
    await run.within(async () => {
      for await (const part of loop.execute([{ role: 'user', content: 'Task' }], 'sys', { maxIterations: 6 })) void part;
    });
    const saved = readRunCheckpoint(file, root)!;
    expect(saved.steps.some(step => step.state === 'started')).toBe(false);
    expect(saved.steps.at(-1)).toMatchObject({ tool: 'OutcomeTool', state: 'finished' });
    expect(loop.messages.at(-1)?.content).toContain('No verified outcome');
    expect(manager.current()).toBeNull();
  });

  it('refuses an unsupported Git criterion before a later review can replace the existing objective', async () => {
    const restore = jest.replaceProperty(process, 'env', { ...process.env, BIMAX_UNATTENDED: '1',
      BIMAX_SHIFT_REVIEW: '1', BIMAX_THREAD_ROOT: dir, BIMAX_SHIFT_BRANCH: 'bimax/night-review' });
    try {
      const tool = createOutcomeTool(governor);
      manager.define('A product check', [{ description: 'handles input', verification: 'build_test' }]);
      const original = manager.current();
      for (const verification of ['other', 'user', undefined]) {
        const response = await tool.execute({action:'define',objective:'Review',criteria:[
          {description:'Search for a known hit', verification:'build_test'},
          {description:'git status clean after commit with milestone message', verification},
        ]}, { cwd: dir });
        expect(response).toContain('Git status as tasks');
        expect(manager.current()).toEqual(original);
      }
      expect(manager.snapshot()?.canComplete).toBe(false);
    } finally { restore.restore(); }
  });

  it('reevaluates the same finish after two refusals and fresh trusted evidence', async () => {
    const registry = new ToolRegistry();
    registry.register(createOutcomeTool(governor));
    manager.define('Coverage', [{id:'check', description:'Known results', verification:'build_test'}]);
    const request = jest.spyOn(manager, 'requestFinish');
    let n = 0;
    const loop = new AgentLoop({
      async *chat() {
        if (n === 2) {
          expect(manager.snapshot()?.canComplete).toBe(false);
          manager.onBuildEvidence({command:'node --test', ok:true, repoWide:true});
        }
        if (n < 3) {
          yield { type:'tool_call', id:'finish-' + n++, name:'OutcomeTool',
            args:JSON.stringify({action:'finish',finish_status:'verified'}) };
        } else yield {type:'token',text:'Verified.'};
        yield {type:'done'};
      },
    }, registry, null!);
    for await (const part of loop.execute([{role:'user',content:'Test this'}],'sys',{maxIterations:6})) void part;
    expect(request.mock.results.map(r => r.value.allowed)).toEqual([false, false, true]);
    expect(manager.current()?.phase).toBe('verified');
  });

  it('refuses verified finish until real evidence satisfies the contract', async () => {
    const tool = createOutcomeTool(governor);
    const defined = await tool.execute({
      action: 'define', objective: 'Deliver a tested change',
      criteria: [{ id: 'tests', description: 'The targeted tests pass', verification: 'build_test', files: ['targeted.test.ts'] }],
    });
    expect(defined).toMatch(/Completion gate: CLOSED/);

    const reportOutcome = jest.fn();
    const rejected = await tool.execute({ action: 'finish', finish_status: 'verified' }, { reportOutcome });
    expect(reportOutcome).toHaveBeenCalledWith(expect.objectContaining({ status: 'error', errorClass: 'invalid_args' }));
    expect(rejected).toMatch(/Completion rejected by the engine/);
    expect(rejected).toMatch(/Criterion not passed/);

    const claimed = await tool.execute({
      action: 'record_evidence', evidence_kind: 'test', evidence_summary: 'jest targeted suite passed',
      evidence_source: 'npx jest targeted.test.ts', evidence_ok: true, criterion_ids: ['tests'],
    });
    expect(claimed).toMatch(/Completion gate: CLOSED/);
    manager.onBuildEvidence({ command: 'npx jest targeted.test.ts', ok: true, coveredFiles: ['targeted.test.ts'] });
    expect(manager.snapshot()?.canComplete).toBe(true);
    const finished = await tool.execute({ action: 'finish', finish_status: 'verified' });
    expect(finished).toMatch(/Phase: verified/);
  });
});
