import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { verificationInputs } from '../core/verification.inputs';
import { comparisonCases, fewerCases, repairRisk } from '../core/check.invariants';

describe('independent repair observations', () => {
  let dir: string;
  beforeEach(() => { dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'bimax-observe-'))); });
  afterEach(() => rmSync(dir, {recursive:true, force:true}));

  async function observe(test: string, source: string) {
    const file = path.join(dir,'codec.cjs');
    writeFileSync(path.join(dir,'verify.cjs'),"const api=require('./codec.cjs'); "+test);
    writeFileSync(file, 'module.exports=()=>null');
    const before = await verificationInputs(dir,['verify.cjs']);
    writeFileSync(file,source);
    const after = await verificationInputs(dir,['verify.cjs']);
    expect(after).toBeDefined();
    expect(repairRisk(dir,before!,after!,new Map(), 'unrelated')).toBeUndefined();
    const edits = new Map([[file,after!.get(file)!.hash]]);
    return repairRisk(dir,before!,after!,edits,'unrelated');
  }

  test('a different delimiter and option expose a chunk-dependent transform', async () => {
    const observation = await observe("const parts=api({size:5});parts.end('hello:;');",
      `const {Transform}=require('node:stream');
      module.exports = () => new Transform({readableObjectMode:true,transform(buf,_,done) {
        for(const unit of buf.toString().split(/:?;/)) if(unit) this.push(unit);
        done();
      }});`);
    if (observation?.kind !== 'partition') throw Error('missing observation');
    const output = execFileSync('/bin/sh',['-c',observation.command],{cwd:dir,encoding:'utf8',timeout:5000});
    expect(output).toContain('mismatch:');
  });

  test('reports independent split and EOF failures together and clears only the repaired example', async () => {
    const testCode="const parts=api({limit:4});parts.end('four:;');";
    for(const splitBug of [true,false]) for(const endBug of [true,false]) {
      const observation = await observe(testCode, `
        const { Transform }=require("node:stream");
        module.exports=({limit})=>{
          const decoder=new (require("node:string_decoder").StringDecoder)();let pending="";
          return new Transform({readableObjectMode:true,transform(buf,_,done){
            const pieces=(pending+decoder.write(buf)).split(/:?;/);
            pending=pieces.pop();
            for(const unit of pieces) if(unit.length<=limit)this.push(unit);
            if(${splitBug} && pending.length>limit && pending.endsWith(":")) pending="!";
            done();
          },flush(done){if(pending && (${endBug} || pending.length<=limit))this.push(pending);done()}});
        };`);
      if(observation?.kind!=='partition')throw Error('missing observation');
      const output=execFileSync('/bin/sh',['-c',observation.command],{cwd:dir,encoding:'utf8',timeout:5000});
      expect(output.includes('split at byte 5')).toBe(splitBug);
      expect(output.includes('unterminated')).toBe(endBug);
      expect(output.includes('consistent')).toBe(!splitBug&&!endBug);
      if(splitBug) {
        expect(output).toContain('["xxxx:",";"]');
        expect(output).toContain('4 payload characters + 1 pending separator character');
      }
    }
  });

  test.each(['boundary', 'decoding', 'overflow', 'exact', 'singleBytes', 'correct'])(
    'matches the decoded reference for %s', async defect => {
      const observation=await observe("const parser=api({limit:2});parser.end('ok\\n');",String.raw`
        const {Transform}=require("node:stream");
        module.exports=({limit})=>{
          let buffers=[];
          const defect="${defect}";
          return new Transform({readableObjectMode:true,transform(chunk,_,done){
            buffers.push(chunk); done();
          },flush(done){
            const damaged = defect==="boundary" && buffers.length===2 && buffers[0].at(-1)===13 ||
              defect==="singleBytes" && buffers.length>2 && buffers.every(b=>b.length===1);
            const decoded=defect==="decoding"?buffers.map(b=>b.toString()).join(""):Buffer.concat(buffers).toString();
            const records=decoded.split(/\r?\n/);
            const tail=records.pop();
            for(const r of records)if(r.length<=limit && !damaged)this.push(r);
            if(tail && (defect==="overflow"||tail.length<=limit) && defect!=="exact")this.push(tail);
            done();
          }});
        };`);
      if(observation?.kind!=='partition')throw Error('missing comparison');
      const out=execFileSync('/bin/sh',['-c',observation.command],{cwd:dir,encoding:'utf8',timeout:5000});
      expect(out.includes('consistent')).toBe(defect==='correct');
      if(defect==='decoding')expect(out).toContain('hex');
      if(defect==='boundary')expect(out).toContain('pending separator');
      if(defect==='singleBytes')expect(out).toContain('one-byte writes');
      if(defect==='overflow')expect(out).toContain('unterminated at EOF');
      if(defect==='exact')expect(out).toContain('exact EOF');
    });

  test('opaque options cannot be interpolated into a command', async () => {
    const source = `const {Transform}=require('node:stream');module.exports=()=>new Transform();'foo'.split(/:?;/);`;
    expect(await observe("const parts=api({size:5,text:'untrusted'});parts.end('a');",source)).toBeUndefined();
    expect(await observe("const parts=api({size:50000});parts.end('a');",source)).toBeUndefined();
  });

  test('sharing checks require an exercised cyclic example and distinguish value from identity', async () => {
    const normal = 'module.exports=value=>Array.isArray(value)?JSON.stringify(value):null;';
    const cycle = "const a=[];a.push(a);require('node:assert').throws(()=>api(a));";
    expect(await observe('api([]);',normal)).toBeUndefined();
    for (const [text,expected] of [[normal,'consistent'],[normal.replace('JSON.stringify(value)','JSON.stringify([...new Set(value)])'),'mismatch:']]){
      const observation=await observe(cycle,text);
      if (observation?.kind !== 'sharing') throw Error('missing observation');
      const output=execFileSync('/bin/sh',['-c',observation.command],{cwd:dir,encoding:'utf8',timeout:5000});
      expect(output).toContain(expected);
    }
  });
});


test('only a strict subset of the same reported failures earns another comparison', () => {
  const header = 'Examples checked: mismatch: {"size":9}';
  const both = comparisonCases(header+'\nfirst failure\nsecond failure');
  const one = comparisonCases(header+'\nsecond failure');
  expect(fewerCases(both, one)).toBe(true);
  expect(fewerCases(one, both)).toBe(false);
  expect(fewerCases(both, both)).toBe(false);
  expect(fewerCases(both, comparisonCases(header+'\ndifferent'))).toBe(false);
  expect(fewerCases(both, comparisonCases(header.replace('9','7')+'\nfirst failure'))).toBe(false);
  expect(fewerCases(one, undefined)).toBe(false);
  for(const extra of ['','\none\none',Array.from({length:9},(_,i)=>'\n'+i).join(''),'\n'+'x'.repeat(4200)]) {
    expect(comparisonCases(header+extra)).toBeUndefined();
  }
});
