import path from 'node:path';
import type { VerificationInputs } from './verification.inputs';

export interface Example {
  file: string;
  symbol: string;
  input: Record<string, unknown>;
}

// Only use an exact local import exercised by a visible positive assertion.
// No test text, expectation, generated source or model output becomes code.
export function probeCommand(root: string, inputs: VerificationInputs, examples: Example[]): string | undefined {
  // Cover distinct exports first. A second, populated example of an
  // export can exercise fields absent from its first example.
  const rows: Example[] = [];
  const alternatives: Example[] = [];
  const seen = new Set<string>();
  for (const {file, symbol, input} of examples) {
    const relative = path.relative(root, file);
    if (!inputs.has(file) || inputs.get(file)?.entry || !/^(?:[\w-][\w.-]*\/)*[\w-][\w.-]*\.mjs$/.test(relative) ||
        !/^[A-Za-z_$][\w$]*$/.test(symbol)) continue;
    if (!Object.keys(input).length || examples.some(e => e.symbol === symbol && e.file !== file)) continue;
    const row = {file:relative,symbol,input};
    const key = JSON.stringify(row);
    if (seen.has(key) || key.length > 4094) continue;
    seen.add(key);
    (rows.some(r => r.symbol === symbol) ? alternatives : rows).push(row);
    if (rows.length === 4) break;
  }
  if (!rows.length) return undefined;
  for (const row of alternatives) {
    if (rows.length === 4) break;
    if (JSON.stringify([...rows, row]).length <= 4096) rows.push(row);
  }
  const data = JSON.stringify(rows);
  // eslint-disable-next-line no-control-regex -- reject control bytes in command arguments
  if (data.length > 4096 || /[\u0000-\u001f\u007f\u2028\u2029]/.test(data)) return undefined;
  return "node --input-type=module -e '" + runner + "' '" + data.replaceAll("'", "\\u0027") + "'";
}

// Observe, never infer requirements. In particular an optional field can
// legitimately be omitted. Only vary one dimension at a time, and try a
// returned record as a second control only if the API actually accepts it.
// This is an ordinary, visible, sandboxed command with the usual approvals.
const runner = `
import {isDeepStrictEqual} from "node:util";
const record=x=>x && typeof x==="object" && !Array.isArray(x) && Object.getPrototypeOf(x)===Object.prototype;
let tested=0;
for(const {file,symbol,input} of JSON.parse(process.argv[1])){
  const mod=await import("./"+file);
  if(!Object.hasOwn(mod,symbol)||typeof mod[symbol]!=="function")throw Error("Unavailable export");
  const fn=mod[symbol];
  async function sample(value){
    const arg=structuredClone(value);
    try{
      const result=await fn(arg);
      return {result,changed:!isDeepStrictEqual(value,arg)};
    }catch{return null}
  }
  async function inspect(value,label){
    const control=await sample(value);
    if(!control)return;
    let remaining=32;
    const accepted=[],rejected=[],returnedTrue=[],returnedFalse=[];
    function* variants(obj,keys=[]){
      if(!obj||typeof obj!=="object"||keys.length>5||remaining<=0)return;
      for(const key of Object.keys(obj).slice(0,12)){
        if(remaining<=0)return;
        const item=obj[key],route=keys.concat(key),field=route.join(".");
        if(!Array.isArray(obj)){
          yield [route,"omit "+field];
          if((typeof item==="number"||typeof item==="string"&&/^[+-]?\\d+(?:\\.\\d+)?$/.test(item))&&Number.isFinite(Number(item))){
            for(const n of new Set([0,-Number(item)])){
              const v=typeof item==="number"?n:String(n);
              if(v!==item)yield [route,field+"="+JSON.stringify(v),v];
            }
          }
        }
        yield* variants(item,route);
      }
    }
    for(const [route,description,replacement] of variants(value)){
      if(remaining--<=0)break;
      const copy=structuredClone(value);
      const key=route.at(-1),parent=route.slice(0,-1).reduce((v,k)=>v[k],copy);
      if(replacement===undefined)Reflect.deleteProperty(parent,key);
      else parent[key]=replacement;
      const observation=await sample(copy);
      // A boolean is an observation, not an inferred validation contract.
      if(typeof observation?.result==="boolean")
        (observation.result?returnedTrue:returnedFalse).push(description);
      else (observation?accepted:rejected).push(description);
      tested++;
    }
    console.log("Boundary observation",symbol,label,JSON.stringify({accepted,rejected,
      ...(typeof control.result==="boolean"?{controlResult:control.result}:{}),
      ...(returnedTrue.length||returnedFalse.length?{returnedTrue,returnedFalse}:{}),
      controlInputMutated:control.changed}));
    return control.result;
  }
  const next=await inspect(input,"test input");
  if(record(next)&&Object.keys(next).some(k=>Object.hasOwn(input,k))&&!isDeepStrictEqual(next,input)){
    try{
      const text=JSON.stringify(next);
      if(text.length<=4096&&isDeepStrictEqual(next,JSON.parse(text)))await inspect(next,"returned record");
    }catch{}
  }
}
if(!tested)throw Error("No usable control");
console.log("Examples checked",tested);
`;
