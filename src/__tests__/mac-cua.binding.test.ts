import { createMacCuaBinding, type MacCuaConfirmation, type MacCuaOptions, type MacCuaRequest } from '../../app/src/main/mac-cua.binding';

const app = 'com.apple.calculator', textApp = 'com.apple.TextEdit', snapshot = '2b67b893-318a-4411-97b6-05a5b0922196', ref = 'n1';
const observe = { action:'observe' }, press = { action:'press', snapshot, ref };
const control = { ref, role:'AXButton', label:'7', actions:['press'] };
function setup(overrides: Partial<MacCuaOptions> = {}) {
  const requests: MacCuaRequest[] = [], confirmations: MacCuaConfirmation[] = [];
  const opts: MacCuaOptions = { bundle:app, allowed:() => true,
    request:async input => {
      requests.push(input);
      return input.op === 'observe'
        ? { ok:true, app, snapshot, nodes:[control], unexpectedDocumentData:'omit' }
        : { ok:true, performed:true, debug:'omit' };
    },
    confirm:async preview => { confirmations.push(preview); return true; },
    close:jest.fn(), ...overrides };
  const binding = createMacCuaBinding(opts);
  const call = (input: unknown, s = new AbortController().signal) => binding.execute('MacComputerTool',input,s);
  return { binding, call, requests, confirmations, opts };
}

test('opt-in at host plus scoped, screen-tainted tool; no model-supplied app, path or extra parameters', async () => {
  const m = setup({allowed:() => false});
  expect(m.binding.tools).toMatchObject([{name:'MacComputerTool',scopeOnly:true,outputSource:'screen'}]);
  expect(await m.call(observe)).toEqual({ok:false,code:'not_authorized'});
  expect(m.requests).toHaveLength(0);
  expect(() => setup({bundle:'com.example.Other'})).toThrow();
  const live = setup();
  for (const input of [null, {}, {action:'open'}, {...observe,app}, {...observe,path:'unneeded'}, {action:'observe',text:'unexpected'}]) {
    expect(await live.call(input)).toEqual({ok:false,code:'invalid_request'});
  }
  expect(live.requests).toHaveLength(0);
});

test('exact scoped control/preview, minimal response, no approval reuse or auto-replay', async () => {
  const m = setup();
  expect(await m.call(press)).toEqual({ok:false,code:'stale_snapshot'});
  expect(await m.call(observe)).toEqual({ok:true,app,snapshot,nodes:[control]});
  expect(await m.call({...press,ref:'n2'})).toEqual({ok:false,code:'invalid_target'});
  expect(await m.call(press)).toEqual({ok:true,performed:true});
  expect(m.confirmations).toEqual([{app,operation:'press',ref,label:'7'}]);
  expect(m.requests).toEqual([{op:'observe'},{op:'press',snapshot,ref}]);
  expect(await m.call(press)).toEqual({ok:false,code:'stale_snapshot'});
});

test.each(['denied','revoked','cancelled','closed'] as const)('does not dispatch after approval is %s', async kind => {
  let allow = true;
  const ctl = new AbortController();
  const m = setup({allowed:() => allow, confirm:async () => {
    if (kind === 'revoked') allow = false;
    if (kind === 'cancelled') ctl.abort();
    if (kind === 'closed') m.binding.close();
    return kind !== 'denied';
  }});
  await m.call(observe);
  expect(await m.call(press,ctl.signal)).toMatchObject({ok:false});
  expect(m.requests).toEqual([{op:'observe'}]);
});

test('concurrent request rejected, revocation kills outstanding call, no auto-retry on ambiguous result', async () => {
  let unblock!: () => void, dispatched = 0;
  const wait = new Promise<void>(resolve => {unblock = resolve;});
  const m = setup({request:async input => {
    if (input.op === 'observe') return {ok:true,app,snapshot,nodes:[control]};
    dispatched++; await wait; throw new Error('private transport error');
  }});
  await m.call(observe); const change = m.call(press);
  expect(await m.call(observe)).toEqual({ok:false,code:'busy'});
  expect(dispatched).toBe(1);
  m.binding.close(); m.binding.close(); unblock();
  expect(await change).toEqual({ok:false,code:'outcome_unknown'});
  expect(m.opts.close).toHaveBeenCalledTimes(1); expect(dispatched).toBe(1);
  expect(await m.call(observe)).toEqual({ok:false,code:'not_authorized'});
});

test('unexpected app, duplicate refs, concealed label and out-of-scope action invalidate entire observation', async () => {
  for (const raw of [
    {ok:true,app:textApp,snapshot,nodes:[control]}, {ok:true,app,snapshot,nodes:[control,control]},
    {ok:true,app,snapshot,nodes:[{...control,label:'7\u202e8'}]},
    {ok:true,app,snapshot,nodes:[{...control,role:'AXMenuItem'}]},
    {ok:true,app,snapshot,nodes:[{...control,actions:['setValue']}]},
  ]) {
    const m = setup({request:async () => raw});
    expect(await m.call(observe)).toEqual({ok:false,code:'invalid_observation'});
    expect(await m.call(press)).toEqual({ok:false,code:'stale_snapshot'});
  }
});

test('forward only safe errors, never echo host details', async () => {
  for (const code of ['focus_changed','unavailable','outcome_unknown','anything-else']) {
    const m = setup({request:async () => ({ ok:false, code, message:'unrelated text', raw:'unrelated text' })});
    expect(await m.call(observe)).toEqual({ok:false,code:code === 'anything-else' ? 'native_error' : code});
  }
});

test('Calculator cannot become a text or keyboard input surface', async () => {
  expect(() => setup({bundle:textApp})).toThrow('Unsupported');
  const m = setup();
  await m.call(observe);
  for (const input of [{action:'setValue',snapshot,ref,text:'Hello'}, {...press,text:'Hello'}, {action:'key',key:'7'}]) {
    expect(await m.call(input)).toEqual({ok:false,code:'invalid_request'});
  }
  expect(m.confirmations).toEqual([]); expect(m.requests).toEqual([{op:'observe'}]);
});

test('a partial native observation is read-only and never opens an approval', async () => {
  const m = setup({request:async () => ({ok:true,app,snapshot,nodes:[control],truncated:true})});
  expect(await m.call(observe)).toMatchObject({truncated:true,nodes:[{actions:[]}]});
  expect(await m.call(press)).toMatchObject({ok:false,code:'invalid_target'});
  expect(m.confirmations).toEqual([]);
});

test.each(['declined','outcome_unknown'] as const)('terminal %s ends this grant without re-prompting or poisoning a future grant', async code => {
  let allowed = true, prompts = 0;
  const m = setup({allowed:() => allowed, endGrant:() => {allowed = false;},
    confirm:async () => {prompts++;return code !== 'declined';},
    request:async arg => arg.op === 'observe' ? {ok:true,app,snapshot,nodes:[control]} : {ok:false,code:'outcome_unknown'}});
  await m.call(observe); expect(await m.call(press)).toEqual({ok:false,code});
  expect(await m.call(observe)).toEqual({ok:false,code:'not_authorized'});
  expect(prompts).toBe(1); allowed = true; // separate new native grant after the host revokes the old one
  expect(await m.call(press)).toEqual({ok:false,code:'stale_snapshot'});
  expect(await m.call(observe)).toMatchObject({ok:true});
});
