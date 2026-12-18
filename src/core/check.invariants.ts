import path from 'node:path';
import type * as ts from 'typescript';
import { loadCompiler } from '../utils/compiler';
import { hashFileText } from '../memory/file-state-cache';
import type { VerificationInputs } from './verification.inputs';

// Keep only bounded structural observations from the already parsed dependency
// graph. Never retain test bodies, execute source here, or change retry identity.
interface Shape {
  comparisons: Set<string>;
  calls: Set<string>;
  partition?: string;
  options?: Record<string, boolean | number>;
  cyclic?: boolean;
}
const shapes = new WeakMap<object, Shape>();

export function observeShape(input: object, source: ts.SourceFile) {
  const ts = loadCompiler();
  if (source.text.length > 65536) return;
  const shape: Shape = { comparisons: new Set(), calls: new Set() };
  const factories = new Map<string, Record<string, boolean | number>>();
  // Compare equivalent indexed lookups even when one sibling names
  // the value first or normalizes its case. Keep transformations such
  // as trimming distinct, so a changed comparison stops matching.
  const aliases = new Map<string,ts.Expression>();
  function indexed(expression:ts.Expression) {
    if(ts.isCallExpression(expression) && !expression.arguments.length &&
       ts.isPropertyAccessExpression(expression.expression) &&
       ['toLowerCase','toUpperCase'].includes(expression.expression.name.text))
      expression=expression.expression.expression;
    return ts.isElementAccessExpression(expression) && ts.isNumericLiteral(expression.argumentExpression)
      ? expression.argumentExpression.text : undefined;
  }
  function visit(node: ts.Node): void {
    if(ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && aliases.size<128)
      aliases.set(node.name.text,node.initializer);
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken &&
        ts.isStringLiteral(node.right) && shape.comparisons.size < 32) {
      const left=ts.isIdentifier(node.left) ? aliases.get(node.left.text) ?? node.left : node.left;
      const index=indexed(left);
      if(index!==undefined) shape.comparisons.add(hashFileText(JSON.stringify([index,node.right.text])));
    }
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer &&
        ts.isCallExpression(node.initializer) && ts.isIdentifier(node.initializer.expression) &&
        node.initializer.arguments.length === 1 && factories.size < 8) {
      const arg = node.initializer.arguments[0];
      if (ts.isObjectLiteralExpression(arg) && arg.properties.length <= 6) {
        const options: Record<string, boolean | number> = Object.create(null);
        for (const prop of arg.properties) {
          if (!ts.isPropertyAssignment(prop) || !ts.isIdentifier(prop.name) ||
              !/^[a-zA-Z][a-zA-Z0-9_]{0,31}$/.test(prop.name.text) || prop.name.text === 'constructor') return;
          const v = prop.initializer;
          if (v.kind === ts.SyntaxKind.TrueKeyword || v.kind === ts.SyntaxKind.FalseKeyword)
            options[prop.name.text] = v.kind === ts.SyntaxKind.TrueKeyword;
          else if (ts.isNumericLiteral(v) && /^[1-9]\d?$/.test(v.text) && Number(v.text) <= 16)
            options[prop.name.text] = Number(v.text);
          else return;
        }
        factories.set(node.name.text, options);
      }
    }
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      const { name, expression } = node.expression;
      if (shape.calls.size < 128) shape.calls.add(name.text);
      const arg = node.arguments[0];
      if (ts.isIdentifier(expression) && arg) {
        if (name.text === 'end' && ts.isStringLiteral(arg)) shape.options = factories.get(expression.text);
        if (name.text === 'push' && ts.isIdentifier(arg) && arg.text === expression.text) shape.cyclic = true;
      }
    }
    if (ts.isNewExpression(node) && ts.isIdentifier(node.expression)) shape.calls.add('new:' + node.expression.text);
    if (ts.isRegularExpressionLiteral(node)) {
      // Decode a literal separator with an optional prefix. Never compile
      // or run a project-provided regular expression.
      const match = /^\/(\\[nrt]|[,;:~-])\?(\\[nrt]|[,;:~-])\/$/.exec(node.text);
      if (match) shape.partition = match.slice(1).map(c => c.startsWith('\\') ? JSON.parse('"'+c+'"') : c).join('');
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  shapes.set(input, shape);
}

type Variation = { kind: 'partition'; options: Record<string, boolean | number>; separator: string }
  | { kind: 'sharing' };
export type Finding = Variation['kind'] | 'siblings';
// The comparison writes its options followed by one reproducible
// difference per line. These are untrusted observations, never commands.
export interface ComparisonCases { header: string; examples: string[] }

export function comparisonCases(output: string): ComparisonCases | undefined {
  if (output.length > 4096) return undefined;
  const [header, ...examples] = output.trim().split('\n');
  if (!header.startsWith('Examples checked: mismatch: {') || !examples.length || examples.length > 8 ||
      examples.some(example => !example.trim()) || new Set(examples).size !== examples.length) return undefined;
  return { header, examples };
}

export function fewerCases(before?: ComparisonCases, after?: ComparisonCases): boolean {
  return !!before && !!after && before.header === after.header && after.examples.length > 0 &&
    after.examples.length < before.examples.length && after.examples.every(example => before.examples.includes(example));
}

export const findingText = {
  partition: 'Equivalent input produced inconsistent stream records. Chunk boundaries or the final record still need review.',
  sharing: 'Shared and independently copied values produced different serialization results. Repeated references still need review.',
  siblings: 'Other requested modules still contain the same comparison that was replaced. Their behavior is unconfirmed.',
};

// Only after a real failed-to-passing repair. Diagnose a single directly
// exercised module, never auto-discover or load a different dependency.
export function repairRisk(root: string, before: VerificationInputs, after: VerificationInputs,
  edits: ReadonlyMap<string, string>, request: string) {
  const entries = [...after.values()].filter(v => v.entry);
  if (entries.length !== 1) return undefined;
  const test = shapes.get(entries[0]);
  if (!test) return undefined;
  const files = [...after].filter(([file, v]) => !v.entry && shapes.has(v) && /\.(?:c?js)$/.test(file));
  for (const [file, now] of files) {
    const prior = before.get(file);
    if (!prior || prior.hash === now.hash || edits.get(file) !== now.hash) continue;
    const relative = path.relative(root, file);
    if (!/^(?:[\w-][\w.-]*\/)*[\w-][\w.-]*\.c?js$/.test(relative)) continue;
    const shape = shapes.get(now)!;
    if (files.length === 1) {
      if (shape.partition && shape.calls.has('new:Transform') && shape.calls.has('split') &&
          test.options && Object.values(test.options).some(v => typeof v === 'number')) {
        return probe(relative, {kind:'partition', options:test.options, separator:shape.partition});
      }
      if (test.cyclic && test.calls.has('throws') && shape.calls.has('stringify') && shape.calls.has('isArray'))
        return probe(relative, {kind:'sharing'});
    }
    // One tested entry may import several parallel implementations. Only
    // flag untouched siblings explicitly named in the request.
    for (const key of shapes.get(prior)?.comparisons ?? []) {
      if (shape.comparisons.has(key)) continue;
      const words = new Set(request.toLowerCase().match(/[a-z0-9]+/g));
      const peers = files.filter(([peer,v]) => {
        const parts = path.parse(peer).name.replace(/([a-z])([A-Z])/g,'$1 $2').toLowerCase().split(/[ _-]+/);
        return peer !== file && path.dirname(peer) === path.dirname(file) &&
          parts.every(stem=>words.has(stem) || words.has(stem+'s')) && shapes.get(v)?.comparisons.has(key);
      });
      if (peers.length) return {kind:'siblings' as const, peers:peers.slice(0,6).map(([p])=>path.relative(root,p))};
    }
  }
  return undefined;
}

function probe(file: string, variation: Variation) {
  const data = JSON.stringify({file,...variation});
  const code = variation.kind === 'sharing' ? sharing : partition;
  if (data.includes("'")) return undefined;
  return {kind:variation.kind, command:"node -e '" + prelude + code + ending + "' '" + data + "'"};
}

// Only constant code and validated JSON data enter an ordinary BashTool
// request. A mismatch is an observation to resolve, never a test receipt.
const prelude = `
const {isDeepStrictEqual:eq}=require("node:util");
const p=JSON.parse(process.argv[1]), create=require("./"+p.file);
async function check(){
`;
const sharing = `
  const child=[1], copy=()=>create([[1],[1]]);
  const control=copy();
  if(typeof control!=="string"||copy()!==control)return;
  try{if(create([child,child])===control)return "consistent"}catch{}
  return "mismatch: two references to one child array versus two equal child arrays";
`;
const partition = `
  const sep=p.separator;
  // Evaluate bytes after decoding the entire payload. This oracle never
  // relies on another invocation of the implementation for expected rows.
  const limits=Object.values(p.options).filter(Number.isInteger);
  if(limits.length!==1)return;
  const n=limits[0], delimiter=sep.slice(-1);
  function oracle(bytes){
    const parts=bytes.toString().split(delimiter), tail=parts.pop();
    const complete=parts.map(s=>s.endsWith(sep[0])?s.slice(0,-1):s);
    if(tail)complete.push(tail);
    return complete.filter(s=>s.length<=n);
  }
  async function read(chunks){
    const stream=create({...p.options}), rows=[];
    if(!stream||typeof stream.write!=="function"||!stream[Symbol.asyncIterator])throw Error();
    const collect=(async()=>{for await(const row of stream){if(rows.length>=32)throw Error();rows.push(row)}return rows})();
    for(const chunk of chunks.slice(0,-1))stream.write(chunk);
    stream.end(chunks.at(-1));
    return collect;
  }
  const errors=new Map();
  const describe=rows=>rows.length+(rows.length===1?" row":" rows");
  // Shorter witnesses first within each property. Check all offsets, even
  // after finding a violation. Keep only the smallest reproducing partition.
  for(const char of ["x","λ"]){
    const value=char.repeat(n), long=value+char;
    for(const [kind,input] of [
      ["exact EOF",value],["overflow EOF",long],
      ["separator",value+sep],["separator",value+sep+"y"+sep],
      ["resume",long+sep+"y"+sep],["exact EOF","y"+sep+value]
    ]){
      const bytes=Buffer.from(input), expected=oracle(bytes);
      const variants=[[bytes]];
      for(let i=1;i<bytes.length;i++)variants.push([bytes.subarray(0,i),bytes.subarray(i)]);
      if(bytes.length>2)variants.push(Array.from(bytes,(_,i)=>bytes.subarray(i,i+1)));
      for(const chunks of variants){
        const actual=await read(chunks);
        if(eq(expected,actual))continue;
        if(!eq(actual,await read(chunks)))return;
        const at=chunks[0].length;
        const boundary=chunks.length===2&&bytes[at-1]===sep.charCodeAt(0)&&bytes[at]===sep.charCodeAt(1);
        const utf8=chunks.length===2&&(bytes[at]&192)===128;
        const encoding=chunks.length>2||utf8?"hex":"utf8";
        const key=boundary?"delimiter":utf8?"UTF-8":kind;
        const size=bytes.length*100+chunks.length;
        if(errors.has(key)&&errors.get(key).size<=size)continue;
        const where=chunks.length===1?"one write":chunks.length>2?"one-byte writes":"split at byte "+at;
        const detail=boundary?"; first write has "+(chunks[0].toString().length-1)+" payload characters + 1 pending separator character":"";
        const label=kind==="overflow EOF"?"unterminated at EOF":kind;
        const text=label+", "+where+", "+encoding+" "+JSON.stringify(chunks.map(c=>c.toString(encoding)))+
          " produced "+describe(actual)+", expected "+describe(expected)+(actual.length===expected.length?" (different contents)":"")+detail;
        errors.set(key,{size,text});
      }
    }
  }
  return errors.size?"mismatch: "+JSON.stringify(p.options)+"\\n"+Array.from(errors.values(),x=>x.text).join("\\n"):"consistent";
`;
const ending = `
}
check().then(v=>{if(v)console.log("Examples checked: "+v);else process.exitCode=1},()=>{process.exitCode=1});
`;
