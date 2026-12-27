import { mkdtempSync, mkdirSync, rmSync, existsSync, chmodSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer, type Server } from 'node:net';
import { settingsShadow } from '../main/reflex.shadow';
import type { ReflexFrame } from '../main/reflex.observation';

const original = process.env.BIMAX_REFLEX_AX;
let home: string;
let socket: string;
let file: string;
let listener: Server | undefined;
let observed: ReturnType<typeof settingsShadow>;
const frame = (): ReflexFrame => ({ scope:'dialog', revision:13, capturedAt:Date.now(),
  controls:['Support','General'].map((label,i)=>({ label, visible:true, enabled:true, layer:'dialog', role:'AXButton',
    section:'Section', box:[0,.3*i,.6,.3*i+.2] })) });
const request = {action:'observe' as const,query:'Find customer assistance'};
const focused = () => true;
beforeEach(()=>{
  home=mkdtempSync(join(tmpdir(),'rs-'));
  const dir=join(home,'.bimax-reflex');
  mkdirSync(dir,{mode:0o700});
  socket=join(dir,'ax.sock');file=join(dir,'settings-v1.json');
  observed=settingsShadow(home);
  process.env.BIMAX_REFLEX_AX='shadow';
});
afterEach(()=>{
  listener?.close();listener=undefined;
  rmSync(home,{recursive:true,force:true});
  if(original===undefined)delete process.env.BIMAX_REFLEX_AX;
  else process.env.BIMAX_REFLEX_AX=original;
});
async function listen(reply:unknown) {
  const s=listener=createServer(c=>{c.once('data',()=>c.end(JSON.stringify(reply)+'\n'));});
  await new Promise<void>(resolve=>s.listen(socket,resolve));
  chmodSync(socket,0o600);
}
test('requires opt-in, focus, a clean request and an authorized foreground frame',async()=>{
  await listen({});
  process.env.BIMAX_REFLEX_AX='1';
  expect((await observed.handle(request,frame(),focused)).enabled).toBe(false);
  process.env.BIMAX_REFLEX_AX='shadow';
  expect((await observed.handle(request,frame(),()=>false)).id).toBeUndefined();
  for(const query of ['me@example.org','/Users/test','pay now','a secret'])expect((await observed.handle({...request,query},frame(),focused)).id).toBeUndefined();
  const f=frame(); f.controls[0].visible=false;
  const g=frame(); g.controls[0].label='private user data';
  for(const bad of [f,g,{...frame(),capturedAt:Date.now()-3000}])expect((await observed.handle(request,bad,focused)).id).toBeUndefined();
  expect(existsSync(file)).toBe(false);
});
test('hides predictions, persists only an explicit choice, rejects replays and clears data',async()=>{
  await listen({revision:13,index:1});
  const r=await observed.handle(request,frame(),focused);
  expect(r.id).toBeTruthy();expect(r).not.toHaveProperty('prediction');expect(existsSync(file)).toBe(false);
  const a={action:'save' as const,id:r.id!,target:0,consent:true as const};
  await observed.handle({...a,id:'invalid'},undefined,focused);
  await observed.handle({...a,target:200},undefined,focused);
  await observed.handle({...a,consent:false} as unknown as typeof a,undefined,focused);
  expect(existsSync(file)).toBe(false);
  expect((await observed.handle(a,undefined,focused)).outcome).toBe('corrected');
  const data=JSON.parse(readFileSync(file,'utf8'));
  expect(data[0].target).toBe(0);expect(data[0]).not.toHaveProperty('box');
  expect(statSync(file).mode&0o777).toBe(0o600);
  expect((await observed.handle(a,undefined,focused)).outcome).toBeUndefined();
  await observed.handle({action:'clear',confirmed:true},undefined,focused);
  expect(existsSync(file)).toBe(false);
});
test('accepts no match and ambiguity, discards a revoked trial and deduplicates corrections',async()=>{
  await listen({});
  let trial=await observed.handle(request,frame(),focused);
  observed.discard();
  const a={action:'save' as const,id:trial.id!,target:'none' as const,consent:true as const};
  expect((await observed.handle(a,undefined,focused)).count).toBeUndefined();
  for(const target of ['none','ambiguous'] as const) {
    trial=await observed.handle(request,frame(),focused);
    expect((await observed.handle({...a,id:trial.id!,target},undefined,focused)).count).toBe(1);
  }
  expect(JSON.parse(readFileSync(file,'utf8'))[0].target).toBe('ambiguous');
});
test('wrong observation revision fails closed',async()=>{
  await listen({revision:12,index:1});
  expect((await observed.handle(request,frame(),focused)).id).toBeUndefined();
});
