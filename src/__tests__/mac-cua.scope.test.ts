import { randomUUID } from 'node:crypto';
import { ThreadManager, type SavedThread } from '../../app/src/main/thread.manager';

const prompt = 'Work out 4 + 7';
const modelText = '[Native Calculator preview: synthetic test hint]\n\n' + prompt;
function fixture(saved: SavedThread[] = []) {
  const sent: Array<Record<string,unknown>> = [], snapshots: SavedThread[] = [];
  const disk = { fails:false };
  const save = (value: SavedThread) => { if (disk.fails) throw new Error('disk unavailable'); snapshots.push(structuredClone(value)); };
  const manager = new ThreadManager({ engine:() => ({openProject() {}, dispose() {}, sendFromRenderer(msg: unknown) { sent.push(msg as Record<string,unknown>); }}),
    message:() => {}, selected:() => {}, approval:() => {}, changed:() => {}, save, saveNow:save, scheduled:true }, saved);
  const ready = (id:string) => {manager.start(id); manager.receive(id,{t:'ready',protocol:3} as never);};
  const idle = (id:string) => manager.receive(id,{t:'event',name:'spinner_state',args:['idle','']} as never);
  return {manager,sent,snapshots,disk,ready,idle};
}
test('native main dispatches exactly one fixed scope on a real engine frame; neither the scope nor model prompt is journaled/rerun', () => {
  const f = fixture(), id = f.manager.create('/test/project','','project'), input = randomUUID();
  f.manager.select(id); f.ready(id);
  f.manager.submitCalculatorTurn(id,input,prompt,modelText);
  expect(f.sent.at(-1)).toEqual({t:'input',text:modelText,displayText:prompt,inputId:input,toolScope:{names:['MacComputerTool']}});
  expect(f.manager.summary(id).lastInputId).toBe(input);
  const saved = f.snapshots.at(-1)!;
  expect(saved.inputs).toEqual([{id:input,display:prompt,text:prompt,state:'sent',at:expect.any(Number),sentAt:expect.any(Number)}]);
  expect(JSON.stringify(saved)).not.toContain('toolScope');
  const second = fixture([saved]); second.manager.select(id); second.ready(id);
  expect(second.sent.some(m => m.toolScope || m.text === modelText)).toBe(false);
  f.idle(id); f.manager.send(id,{t:'input',text:'ordinary',toolScope:{names:['MacComputerTool','BashTool']}});
  expect(f.sent.at(-1)).toMatchObject({t:'input',text:'ordinary'});
  expect(f.sent.at(-1)).not.toHaveProperty('toolScope');
});

test('a scoped request cannot queue, steer another turn, run in the background, or dispatch when the acceptance save fails', () => {
  const f = fixture(), id = f.manager.create('/test/project','','project'), other = f.manager.create('/test/other','','project');
  f.manager.select(id);
  const submit = () => f.manager.submitCalculatorTurn(id,randomUUID(),prompt,modelText);
  expect(submit).toThrow('idle'); f.ready(id);
  f.manager.select(other); expect(submit).toThrow('idle'); f.manager.select(id);
  f.disk.fails = true; expect(submit).toThrow('save'); expect(f.manager.summary(id).status).toBe('idle');
  expect(f.manager.get(id).inputs).toEqual([]);
  f.disk.fails = false; f.manager.submit(id,'still running'); expect(submit).toThrow('idle');
  expect(f.sent.some(frame => frame.toolScope)).toBe(false);
});

test('a scoped screen tool is hidden and refuses a previously resolved handle on a live transition to a disallowed mode', async () => {
  const {MessageChannel} = await import('node:worker_threads');
  const {bindEmbeddedTools} = await import('../../app/src/main/embedded.tools');
  const {registerEmbeddedHostTools} = await import('../tools/embedded.host');
  const {ToolRegistry} = await import('../tools/tool.registry');
  const port = new MessageChannel(), registry = new ToolRegistry(), execute = jest.fn(async ():Promise<unknown> => true);
  const gov: {mode?:string; approveTaskExecution: () => Promise<void>} = {mode:'interactive',approveTaskExecution:async () => {}};
  const spec = {name:'MacComputerTool',description:'calculator',schema:{type:'object'},scopeOnly:true,outputSource:'screen' as const};
  const release = bindEmbeddedTools(port.port1,{tools:[spec],execute,close:() => {}});
  try {
    registerEmbeddedHostTools(registry,gov,{bimaxEngineRoot:'/',bimaxEnginePort:port.port2,bimaxEmbeddedToolsPort:port.port2,bimaxEmbeddedTools:[spec]});
    const held = registry.getTool(spec.name)!;
    expect(held).toBeDefined();
    for (const mode of ['plan','unattended','strict','unknown',undefined]) {
      gov.mode = mode;
      expect(registry.getTool(spec.name)).toBeUndefined();
      await expect(held.execute({action:'press'},{})).rejects.toThrow(/interactive desktop/);
    }
    expect(execute).not.toHaveBeenCalled();
    gov.mode = 'interactive'; await expect(held.execute({action:'observe'},{})).resolves.toBe(true);
    expect(execute).toHaveBeenCalledTimes(1);
    const { terminalCapabilityBlocker } = await import('../core/agent.tool.round');
    for (const [code,status] of [['declined','rejected'],['outcome_unknown','error'],['not_authorized','blocked']]) {
      execute.mockResolvedValueOnce({ok:false,code});
      const reportOutcome = jest.fn();
      const result = await held.execute({action:'press'}, {reportOutcome});
      expect(terminalCapabilityBlocker(result)).toContain(code + ':');
      expect(reportOutcome).toHaveBeenCalledWith(expect.objectContaining({status}));
    }
  } finally {release();port.port2.close();}
});
