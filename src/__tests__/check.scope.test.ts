import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { CheckExamples, checkScope, contrastCases, passingCheckScope } from '../core/check.scope';
import { FailedVerificationCache } from '../core/failed.verification';
import { hashFileText } from '../memory/file-state-cache';

test('test examples and unchanged exports come only from visible, revision-matched check inputs', async () => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'scope-')));
  function save(name: string, text: string) {
    const file = path.join(root, name);
    writeFileSync(file, text);
    return { file, text, hash: hashFileText(text) };
  }
  try {
    save('package.json', JSON.stringify({ scripts: { test: 'node harness.mjs' } }));
    save('harness.mjs', "import {spawnSync} from 'node:child_process'; spawnSync(process.execPath, ['--test','unit.mjs']);");
    const unit = save('unit.mjs', "import { convert as run } from './units.mjs'; import { print } from './render.mjs'; print(run(4));");
    const first = save('units.mjs', 'export function convert(x) { return x + 1; }');
    const other = save('render.mjs', 'export function print(x) { return String(x); }');
    const unrelated = save('unrelated.mjs', 'export function print(x) { return x; }');
    const cache = new FailedVerificationCache();
    const start = async () => {
      const attempt = (await cache.inspect('npm test', root))!;
      expect(await attempt.beforeLaunch()).toBeUndefined();
      return attempt;
    };
    const before = await start();
    expect(before.inputRevision?.()).toBeDefined();
    before.record(1, 'failed');
    save('unrelated.mjs', 'export const y = 8');
    const retry = await start();
    expect(retry.inputRevision?.()).toEqual(before.inputRevision?.());
    retry.record(1, 'failed');
    const next = save('units.mjs', 'export function convert(x) { return x * 2; }');
    cache.noteEdits([{ path: next.file, hash: next.hash }]);
    const fixed = await start();
    expect(fixed.inputRevision?.()).not.toBe(before.inputRevision?.());
    const scope = (...visible: typeof first[]) => checkScope(root, fixed.observedInputs!()!, fixed.editedSources!()!,
      visible, 'Update convert and print');
    expect(scope(other, first, unit, unrelated, next)).toEqual({
      namedSources: [
        { file: 'render.mjs', edited: false, symbols: ['print'], excerpt: other.text },
        { file: 'units.mjs', edited: true, symbols: ['convert'] },
      ],
      callSites: [{ file: 'unit.mjs', line: 1, example: 'print(run(4))' }, { file: 'unit.mjs', line: 1, example: 'run(4)' }],
    });
    expect(scope(first, unrelated, { ...unit, text: 'run(5000)' })).toBeUndefined();
    expect(scope(other)?.callSites).toEqual([]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('compaction retains observations only within the same test revision, never raw assertions', () => {
  const cache = new CheckExamples();
  const text = "import assert from 'node:assert'; import {fn} from './a.js'; assert.equal(fn({x: 6}), 'opaque');";
  const file = '/work/check.mjs';
  const hash = hashFileText(text);
  const inputs = new Map([[file, {hash, mode: 420, entry: true}]]);
  const scope = (visible: Array<{file: string; hash: string; text: string}>) =>
    checkScope('/work', inputs, new Map(), visible, '', cache);
  const first = scope([{file, hash, text}]);
  expect(first?.assertionExamples?.[0].symbol).toBe('fn');
  expect(scope([])?.assertionExamples).toEqual(first?.assertionExamples);
  expect(JSON.stringify(scope([]))).not.toContain('opaque');
  inputs.set(file, {hash: hashFileText(text + ' '), mode: 420, entry: true});
  expect(scope([])).toBeUndefined();
});

test('contrasts requested output keys with visible property accesses, without claiming runtime coverage', () => {
  const test = "import assert from 'node:assert'; import {render} from './render.js'; assert.deepEqual(render({x: 1}), {y: 2});";
  const file = '/work/render.js';
  const testFile = '/work/check.js';
  const cache = new CheckExamples();
  function observe(expression: string) {
    const text = 'export function render(data) { ' + expression + ' }';
    const hash = hashFileText(text);
    const inputs = new Map([[testFile, {hash: hashFileText(test), entry: true, mode: 420}], [file, {hash, entry: false, mode: 420}]]);
    return checkScope('/work', inputs, new Map([[file, hash]]), [{file, text, hash},
      {file: testFile, text: test, hash: hashFileText(test)}], 'render y', cache)?.assertionExamples?.[0];
  }
  expect(observe('return {y: data.x};')).toMatchObject({ expectedFieldsWithoutExplicitPropertyAccess: ['y'] });
  for (const access of ['return data.y;', "return data['y'];", 'const {y: value} = data; return value;'])
    expect(observe(access)).not.toHaveProperty('expectedFieldsWithoutExplicitPropertyAccess');
});

test('correction contrasts are derived from actual samples without assuming which cases should pass', () => {
  const file = '/work/check.mjs';
  const text = "import assert from 'node:assert'; import { f } from './f.mjs'; " +
    "assert.equal(f({x: '-7', y: 0}), 1); assert.equal(f({x:'5'}), 2);";
  const hash = hashFileText(text);
  const scope = checkScope('/work', new Map([[file, { hash, entry:true, mode:420 }]]), new Map(), [{file, text, hash}], '');
  const before = JSON.stringify(scope);
  expect(contrastCases(scope)).toMatchObject([{
    symbol: 'f', fieldsNeverOmittedFromLiteralObjects: ['x'],
    signsAbsentFromLiteralInputs: [{field: 'x', type:'string', signs:[0]}, {field:'y',type:'number',signs:[-1,1]}],
  }]);
  expect(JSON.stringify(scope)).toBe(before);
  expect(contrastCases(undefined)).toBeUndefined();
});

test('alternating test entries accumulate once per revision even if never visible together', () => {
  const cache = new CheckExamples();
  const entry = (name: string, body: string) => {
    const text = "import assert from 'node:assert'; import {convert} from './convert.js'; " + body;
    return {file:'/work/' + name + '.js', hash:hashFileText(text), text};
  };
  const a = entry('a', 'assert.deepEqual(convert({x:1}), {items:[{label:"out"}]});');
  const b = entry('b', 'assert.throws(() => convert({items:[]}));');
  const inputs = new Map([a,b].map(e => [e.file,{hash:e.hash, entry:true, mode:420}]));
  const scope = (...entries: typeof a[]) => checkScope('/work', inputs, new Map(), entries, 'convert', cache);
  expect(scope(a)?.assertionExamples?.[0].directCallSites).toBe(1);
  const both = scope(b)?.assertionExamples;
  expect(both?.[0]).toMatchObject({directCallSites:2, exceptionAssertions:1, expectedFieldsAbsentFromLiteralInputs:['items[].label']});
  expect(scope(a,b)?.assertionExamples).toEqual(both);
  expect(scope()?.assertionExamples).toEqual(both);
  inputs.delete(a.file);
  expect(scope(b)?.assertionExamples?.[0].directCallSites).toBe(1);
  expect(scope()?.assertionExamples?.[0].expectedFieldsAbsentFromLiteralInputs).toBeUndefined();
});

test('a passing receipt surfaces missing literal contrasts even without an unexecuted range', () => {
  const file = '/work/examples.mjs';
  const collect = (additional = '') => {
    const text = "import assert from 'node:assert'; import { render } from './format.mjs'; " +
      "assert.deepEqual(render({ rows:[{ value:'1.00' }] }), [{ key: 'a' }]);" + additional;
    const hash = hashFileText(text);
    const inputs = new Map([[file, {hash,entry:true,mode:420}]]);
    const scope = checkScope('/work', inputs, new Map(), [{file,text,hash}], '');
    return passingCheckScope(scope);
  };
  const first = collect();
  expect(first?.assertionExamples?.[0]).toMatchObject({
    decimalStringPlaces: [{ field:'rows[].value', max:2, missing:[0,1] }],
    fieldsNeverOmittedFromLiteralObjects: ['rows','rows[].value'],
    onlySingletonArrays: ['rows'],
    signsAbsentFromLiteralInputs: [{ field:'rows[].value', type:'string', signs:[-1,0] }],
  });
  expect(first).not.toHaveProperty('executionGaps');
  const more = collect("assert.throws(() => render({rows:[{value:'0'}, {value:'-0.5'}, {}]}));");
  const row = more?.assertionExamples?.[0];
  expect(row).toMatchObject({exceptionAssertions:1,fieldsNeverOmittedFromLiteralObjects:['rows']});
  expect(row).not.toHaveProperty('onlySingletonArrays');
  expect(row?.decimalStringPlaces).toBeUndefined();
  expect(row).not.toHaveProperty('signsAbsentFromLiteralInputs');
});

test('quoted names are compared only with the matching complete source revision', () => {
  const file = '/work/codec.mjs';
  const text = 'export function encode(input) { return input; }';
  const hash = hashFileText(text);
  const inputs = new Map([[file, {hash,entry:false,mode:420}]]);
  const request = '- `encode(input)` rejects malformed data with `RangeError`.\n- `decode()` uses `CodecError`.';
  const collect = (body: string) => checkScope('/work',inputs,new Map([[file,hash]]),
    [{file,hash,text:body}],request);
  expect(collect(text)?.namedSources).toEqual([{file:'codec.mjs', symbols:['encode'], edited:true,
    quotedNamesAbsentFromFile:['RangeError']}]);
  expect(collect(text.slice(0,-1))).toBeUndefined();
  expect(collect(text + ' // RangeError')).toBeUndefined();
});

test('static CommonJS forwarding tracks the suite and refuses external changes or ambiguous launches', async () => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'forward-')));
  const save = (file: string, text: string) => writeFileSync(path.join(root, file), text);
  const command = 'node verify.cjs';
  const args = "(process.execPath, ['--test', '--test-reporter=spec', 'unit.cjs'], {stdio:'inherit'})";
  const requireChild = "require('node:child_process')";
  try {
    save('unit.cjs', "require('./math.cjs')");
    save('math.cjs', 'module.exports = 1');
    for (const prefix of [requireChild + '.spawnSync', 'const {spawnSync: run} = ' + requireChild + '; run']) {
      save('verify.cjs', prefix + args);
      const cache = new FailedVerificationCache();
      const first = (await cache.inspect(command, root))!;
      await first.beforeLaunch();
      expect(first.observedInputs?.()?.get(path.join(root, 'unit.cjs'))?.entry).toBe(true);
      first.record(1, 'failed');
      save('unit.cjs', "require('./math.cjs'); // outside edit");
      expect((await cache.inspect(command, root))?.refusal).toBeDefined();
      save('unit.cjs', "require('./math.cjs')");
    }
    for (const suffix of [args.replace("'unit.cjs'", 'process.argv[2]'), args.replace("stdio:'inherit'", 'shell:true'),
      args.replace('process.execPath', "'other'"), args + '; extra()']) {
      save('verify.cjs', requireChild + '.spawnSync' + suffix);
      const attempt = (await new FailedVerificationCache().inspect(command, root))!;
      await attempt.beforeLaunch();
      expect(attempt.observedInputs?.()).toBeUndefined();
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});
