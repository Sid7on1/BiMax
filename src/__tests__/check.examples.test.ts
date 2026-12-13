import * as ts from 'typescript';
import { exampleContrasts } from '../core/check.examples';

function examples(body: string) {
  const source = "import {deepEqual as eq, throws} from 'node:assert/strict'; import {map as convert} from './local.js';\n" + body;
  const tracker = exampleContrasts();
  tracker.inspect(ts.createSourceFile('unit.mjs', source, ts.ScriptTarget.Latest, true));
  return tracker.summary();
}

test('finds two indistinguishable orderings without assuming the intended ordering', () => {
  const [sample] = examples("eq(convert([1,2,3]), [{title:'a',rank:8}, {title:'b',rank:5}, {title:'c',rank:5}])");
  expect(sample.indistinguishableOrdersPerExample).toEqual([['title ascending', 'rank descending']]);
  expect(examples("eq(convert([]), [{a:2,b:'a'},{a:1,b:'c'},{a:3,b:'b'}])")[0].indistinguishableOrdersPerExample).toBeUndefined();
  expect(examples('eq(convert([]), [{a:2,b:2},{a:2,b:3}])')[0].indistinguishableOrdersPerExample).toBeUndefined();
});

test('traces result projections once and compares nested literal examples, without executing source', () => {
  const [sample] = examples(`
    const input = { tag: 4, rows: [] };
    const value = convert(structuredClone(input));
    eq(value.tag, 4);
    eq(value.rows, [{cost: '7.2'}]);
    throws(() => convert({tag: 8, rows: []}));
    throw new Error('never run me')
  `);
  expect(sample).toMatchObject({
    symbol: 'map', directCallSites: 2, exceptionAssertions: 1,
    expectedFieldsAbsentFromLiteralInputs: ['rows[].cost'],
    literalArrays: [{ field: 'rows', lengths: [0] }],
    literalNumericRanges: [{field: 'tag', min: 4, max: 8}],
  });
});

test('actual contrasting inputs replace earlier gaps and unattached calls are not assertions', () => {
  const [sample] = examples(`
    convert({ ignored: 42 });
    eq(convert({ rows: [] }), { rows: [{cost: 5}] });
    eq(convert({ rows: [{cost: '0.10'}, {cost: '-2'}] }), { rows: [] });
  `);
  expect(sample.expectedFieldsAbsentFromLiteralInputs).toBeUndefined();
  expect(sample.literalArrays).toEqual([{ field: 'rows', lengths: [0, 2] }]);
  expect(sample.literalNumericRanges).toEqual([{ field: 'rows[].cost', min: -2, max: 0.1 }]);
  expect(examples('const cycle = cycle.target; eq(cycle, 1)')).toEqual([]);
});

test('caps structural observations for large or cyclic examples', () => {
  expect(JSON.stringify(examples("const cycle = { child: cycle }; eq(convert(cycle), [1]);" +
    "eq(convert([{age:1}]), [{age:3}]);".repeat(500))).length).toBeLessThan(1800);
});

test('same-named exports from different modules do not fill one another’s gaps', () => {
  const rows = examples("import {map as other} from './other.js'; eq(convert({ n: 2 }), 4); throws(() => other({ n: 1 }));");
  expect(rows.map(row => row.exceptionAssertions)).toEqual([0, 1]);
});

test('reports observed signs by type and distinguishes absent fields from fields supplied in every object', () => {
  const [row] = examples(`
    eq(convert([{a: '-2', b: 1}, {a: '2'}, {a: 0}]), []);
  `);
  expect(row.alwaysPresentInLiteralObjects).toEqual(['[].a']);
  expect(row.observedNumericSigns).toEqual([
    {field: '[].a', type: 'string', signs: [-1, 1]}, {field: '[].b', type: 'number', signs: [1]},
    {field: '[].a', type: 'number', signs: [0]},
  ]);
});
