import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { probeCommand, type Example } from '../core/behavior.probe';
import { CheckExamples, checkScope } from '../core/check.scope';
import { hashFileText } from '../memory/file-state-cache';

const root = '/example';
const file = root + '/test.mjs';
const target = root + '/shop.mjs';
const source = `import {place as act} from './shop.mjs';
import assert from 'node:assert/strict';
const input = {item:{code:"'$(touch marker)'"},quantity:'2.5',note:'Hi'};
const saved = act(structuredClone(input));
assert.equal(saved.note,'Hi');`;

function compile(text = source, hash = hashFileText(text), cache = new CheckExamples()) {
  const controls: Example[] = [];
  const inputs = new Map([[file, {hash, entry:true,mode:0}], [target,{hash:'a',entry:false,mode:0}]]);
  const scope = checkScope(root, inputs, new Map(), [{file,hash,text}], 'place', cache, controls);
  return {scope, inputs, controls, cmd:probeCommand(root, inputs, controls)};
}

function run(body: string) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'contrast-'));
  try {
    fs.writeFileSync(path.join(folder, 'shop.mjs'), 'export function place(data){' + body + '}');
    const result = spawnSync('/bin/sh',['-c',compile().cmd!],{cwd:folder,encoding:'utf8'});
    expect(fs.existsSync(path.join(folder,'marker'))).toBe(false);
    expect(result.status).toBe(0);
    return result.stdout.trim().split('\n').slice(0,-1).map(line => JSON.parse(line.slice(line.indexOf('{'))));
  } finally { fs.rmSync(folder,{recursive:true,force:true}); }
}

test('numeric signs and nested omissions distinguish a missing constraint from a corrected one', () => {
  const [before] = run("if(Number(data.quantity)<0)throw Error(); return data");
  expect(before.accepted).toEqual(expect.arrayContaining(['quantity="0"','omit item.code']));
  const [after] = run("if(!data.item?.code||!(Number(data.quantity)>0))throw Error(); return data");
  expect(after.rejected).toEqual(expect.arrayContaining(['quantity="0"','omit item.code']));
  expect(after.accepted).toContain('omit note');
});

test('return records are tested only after successful round trip and changed inputs are reported', () => {
  const [first,second] = run("data.changed=true;return {item:data.item,tags:[{name:'x'}]}");
  expect(first.controlInputMutated).toBe(true);
  expect(second.accepted).toContain('omit tags.0.name');
  expect(run("if(!data.note)throw Error();return {item:data.item}")).toHaveLength(1);
});

test('excludes computed data, negative assertions, stale entries and ambiguous or unverified targets', () => {
  expect(compile(source.replace("'2.5'","read()")).cmd).toBeUndefined();
  expect(compile(source.replace("assert.equal(saved.note,'Hi')","assert.throws(()=>act(input))")).cmd).toBeUndefined();
  expect(compile(source+' ',hashFileText(source)).cmd).toBeUndefined();
  const {inputs,controls} = compile();
  expect(controls).toHaveLength(1);
  expect(probeCommand(root,inputs,[...controls,{...controls[0],file:'/example/other.mjs'}])).toBeUndefined();
  expect(probeCommand(root,new Map(),controls)).toBeUndefined();
  expect(probeCommand(root,inputs,[{...controls[0],file}])).toBeUndefined();
});

test('cached controls are invalidated when test entries change', () => {
  const cache = new CheckExamples();
  expect(compile(source,undefined,cache).cmd).toBeDefined();
  expect(compile(source,undefined,cache).controls).toHaveLength(1);
  expect(compile('export {}',undefined,cache).controls).toHaveLength(0);
});

test('a compacted assertion still supplies a control only on its observed revision', () => {
  const cache = new CheckExamples();
  const {inputs} = compile();
  cache.remember([{file,text:source,hash:hashFileText(source)}]);
  const observed: Example[] = [];
  checkScope(root, inputs, new Map(), [], 'place',cache,observed);
  expect(probeCommand(root,inputs,observed)).toBeDefined();
  inputs.set(file,{hash:'new',entry:true,mode:0});
  const stale: Example[] = [];
  checkScope(root,inputs,new Map(),[],'place',cache,stale);
  expect(stale).toEqual([]);
});

test('a small example must not hide nested fields in another example for the same function', () => {
  const {inputs, controls} = compile();
  const short = {...controls[0], input: {items: []}};
  const full = {...controls[0], input: {items: [{sku: 'a'}]}};
  for (const examples of [[short, full], [full, short]]) {
    const cmd = probeCommand(root, inputs, [...examples, short, full]);
    expect(cmd?.match(/"symbol":"place"/g)).toHaveLength(2);
    expect(cmd).toContain('"sku":"a"');
  }
});

test('only a matching test entry from the same session can supply inputs after a continuation', () => {
  const {inputs} = compile();
  const session = {};
  CheckExamples.forTurn(session).remember([{file,text:source,hash:hashFileText(source)}]);
  function restored(owner: object) {
    const controls: Example[] = [];
    checkScope(root,inputs,new Map(),[], '', CheckExamples.forTurn(owner),controls);
    return controls;
  }
  expect(restored(session)).toHaveLength(1);
  expect(restored({})).toHaveLength(0);
  inputs.get(file)!.hash = 'changed';
  expect(restored(session)).toHaveLength(0);
});

test('false predicate results are observed without describing invalid variants as accepted', () => {
  const [observed] = run('return Number(data.quantity) > 0');
  expect(observed.controlResult).toBe(true);
  expect(observed.returnedFalse).toEqual(expect.arrayContaining(['omit quantity','quantity="0"','quantity="-2.5"']));
  expect(observed.accepted).toEqual([]);
});
