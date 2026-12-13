// Materialize disposable fixtures from the lockfile's MIT/ISC packages.
// Usage: node benchmarks/autonomy/package-repairs.cjs <empty suite directory>
// From the checkout, set R="$PWD", then in the disposable directory run
// "$R/node_modules/.bin/tsx" "$R/benchmarks/autonomy/run.ts" --suite
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const assert = require('node:assert/strict');

const output = process.argv[2];
if (!output) throw Error('Supply a disposable directory');
const tasks = path.resolve(output, 'benchmarks/autonomy/tasks');
fs.mkdirSync(tasks, { recursive: true });
assert.deepEqual(fs.readdirSync(tasks), [], 'Use a fresh suite directory');

const version = '3.5.7-beta.2';
const ids = ['11112222-3333-4444-8999-abcdef987654', 'bf679ebb-8744-5721-822d-234567890abc'];
const versions = ['1.2.0', '1.10.0', '1.0.0', '3.0.0'];
const edit = (good, bad, file = 'index.js') => ({ file, good, bad });
const api = (name, ...args) => [name, args];
const invoke = (...args) => api('', ...args);
let count = 0;

function repair(pkg, issue, prompt, faults, cases) {
  const original = path.resolve(__dirname, '../../node_modules', pkg);
  const manifest = require(path.join(original, 'package.json'));
  assert.equal(manifest.version, require('../../package-lock.json').packages['node_modules/' + pkg].version);
  assert(['MIT', 'ISC'].includes(manifest.license));
  const id = pkg + '-' + issue;
  const dir = path.join(tasks, id);
  const fixture = path.join(dir, 'fixture');
  const src = path.join(fixture, 'src');
  fs.cpSync(original, src, { recursive: true, filter: (file) => path.basename(file) !== 'node_modules' });
  const write = (file, value) =>
    fs.writeFileSync(path.join(dir, file), typeof value === 'string' ? value : JSON.stringify(value, null, 2));
  write('fixture/package.json', { private: true, scripts: { test: 'node test.cjs' } });
  write('prompt.md', prompt);
  write('task.json', {
    id,
    fixture: 'fixture',
    promptFile: 'prompt.md',
    trajectoryFile: 'trajectory.json',
    successCheck: { command: 'node', args: ['./check.cjs'] },
  });
  const library = require(original);
  const vectors = cases.map(([method, args]) => {
    const answer = (method ? library[method] : library)(...structuredClone(args));
    assert.notEqual(answer, undefined);
    return [method, args, JSON.stringify(answer)];
  });
  const test = (rows) =>
    [
      "const assert = require('node:assert/strict');",
      "const library = require(process.cwd() + '/src');",
      'for (const [name, args, expected] of ' + JSON.stringify(rows) + ') {',
      '  const result = (name ? library[name] : library)(...args);',
      '  assert.equal(JSON.stringify(result), expected, JSON.stringify([name, args]));',
      '}',
      "console.log('success check passed');",
    ].join('\n');
  write('fixture/test.cjs', test(vectors.slice(0, 1)));
  write('check.cjs', test(vectors));
  const check = () => spawnSync(process.execPath, [path.join(dir, 'check.cjs')], { cwd: fixture, timeout: 5000 });
  assert.equal(check().status, 0, id);
  const steps = [];
  for (const { file, good, bad } of faults) {
    const absolute = path.join(src, file);
    const text = fs.readFileSync(absolute, 'utf8');
    assert.equal(text.split(good).length, 2, id + ': ' + good);
    const mutated = text.replace(good, () => bad);
    const index = text.slice(0, text.indexOf(good)).split('\n').length - 1;
    const line = mutated.split('\n')[index];
    assert(line && mutated.split(line).length === 2, id);
    fs.writeFileSync(absolute, mutated);
    assert.equal(check().status, 1, id + ': missing correction in ' + file);
    fs.writeFileSync(absolute, text);
    const relative = 'src/' + file;
    steps.push(
      { tool: 'ReadFileTool', args: { path: relative } },
      { tool: 'EditFileTool', args: { path: relative, oldString: line, newString: text.split('\n')[index] } },
    );
  }
  for (const { file, good, bad } of faults) {
    const target = path.join(src, file);
    fs.writeFileSync(
      target,
      fs.readFileSync(target, 'utf8').replace(good, () => bad),
    );
  }
  assert.equal(check().status, 1, id + ': unchanged control');
  const target = path.join(src, faults[0].file);
  const before = fs.readFileSync(target);
  fs.appendFileSync(target, '\n// changed without a repair\n');
  assert.equal(check().status, 1, id + ': incorrect change control');
  fs.writeFileSync(target, before);
  steps.push(
    { tool: 'BashTool', args: { command: 'npm test' } },
    { expectLastToolContains: 'success check passed', text: 'The focused check passed.' },
  );
  write('trajectory.json', steps);
  count++;
}

repair(
  'ms',
  'minutes',
  'Minute durations are too short, including fractional minutes.',
  [edit('s * 60', 's * 6')],
  [invoke('2m'), invoke('0.5 minutes'), invoke('1h'), invoke('30s')],
);
repair(
  'ms',
  'long',
  'The long formatter pluralizes one second and one day.',
  [edit('ms < n * 1.5', 'ms < n * 0.5')],
  [invoke(1000, { long: true }), invoke(86400000, { long: true }), invoke(2000, { long: true })],
);
repair(
  'ms',
  'fraction',
  'Fractional hours and days lose the decimal part.',
  [edit('parseFloat(match[1])', 'parseInt(match[1], 10)')],
  [invoke('1.25h'), invoke('2.5 days'), invoke('0.5s')],
);
repair(
  'ms',
  'short',
  'Compact labels round minutes down instead of to the nearest minute.',
  [edit('Math.round(ms / m)', 'Math.floor(ms / m)')],
  [invoke(95000), invoke(91000), invoke(65000)],
);
repair(
  'camelcase',
  'array',
  'Arrays of words lose their word boundaries.',
  [edit(".join('-')", ".join('')")],
  [invoke(['red', 'fox']), invoke(['blue', ' ', 'bird']), invoke('red-fox')],
);
repair(
  'camelcase',
  'pascal',
  'Pascal case leaves the first letter lowercase for multiword labels.',
  [edit('return postProcess(input);', 'return input;')],
  [invoke('menu label', { pascalCase: true }), invoke('URL box', { pascalCase: true }), invoke('hello world')],
);
repair(
  'camelcase',
  'acronym',
  'Converting existing camel case and acronym prefixes flattens internal capitals.',
  [edit('input = preserveCamelCase(input);', 'input = input.toLowerCase();')],
  [invoke('readFile'), invoke('XMLHttpRequest'), invoke('one two')],
);
repair(
  'camelcase',
  'single',
  'Single-letter identifiers ignore the casing option.',
  [edit('input.toUpperCase() : input.toLowerCase()', 'input.toLowerCase() : input.toUpperCase()')],
  [invoke('a', { pascalCase: true }), invoke('B'), invoke('c')],
);
repair(
  'word-wrap',
  'indent',
  'An explicitly empty indentation still inserts spaces.',
  [edit("typeof options.indent === 'string'", 'Boolean(options.indent)')],
  [invoke('one two', { indent: '', width: 4 }), invoke('three', { indent: '' }), invoke('one'),
    invoke('one', { indent: '> ' }), invoke('one', { indent: null }), invoke('one', { indent: false })],
);
repair(
  'word-wrap',
  'trim',
  'The trim option leaves trailing spaces on wrapped lines.',
  [edit('result = trimTabAndSpaces(result);', 'result = result.trimEnd();')],
  [invoke('one two three', { trim: true, width: 4 }), invoke('a b c', { width: 2, trim: true }), invoke('one  ')],
);
repair(
  'word-wrap',
  'cut',
  'Long words are split even with the default word boundary behavior.',
  [edit('options.cut !== true', 'options.cut === true')],
  [invoke('pineapple', { width: 3 }), invoke('abcdef', { cut: true, width: 2 }), invoke('one two')],
);
repair(
  'word-wrap',
  'separator',
  'A custom line separator is ignored.',
  [edit('options.newline ||', 'false ||')],
  [
    invoke('one two', { width: 4, newline: '|' }),
    invoke('abcdef', { width: 2, newline: '/', cut: true }),
    invoke('hi'),
  ],
);
repair(
  'strip-json-comments',
  'quoted',
  'Double slashes inside JSON strings are eaten as comments.',
  [edit('if (insideString) {', 'if (insideString && insideComment) {')],
  [invoke('"https://example.org"'), invoke('"/* keep */"'), invoke('1 // drop')],
);
repair(
  'strip-json-comments',
  'whitespace',
  'Default comment stripping breaks source offsets.',
  [edit('options.whitespace === false', 'options.whitespace !== true')],
  [invoke('1 /* drop */'), invoke('1//x\n2'), invoke('/*x*/3', { whitespace: false })],
);
repair(
  'strip-json-comments',
  'end',
  'A trailing line comment survives at end of input.',
  [edit('strip(jsonString.slice(offset))', 'jsonString.slice(offset)')],
  [invoke('1//x'), invoke('2//y', { whitespace: false }), invoke('3/*xx*/')],
);
repair(
  'slash',
  'all',
  'Only the first path separator is converted.',
  [edit("replace(/\\\\/g, '/')", "replace(/\\\\/, '/')")],
  [invoke('a\\b\\c'), invoke('f\\o\\o\\x'), invoke('a/b')],
);
repair(
  'slash',
  'unicode',
  'Legacy non-ASCII paths must pass through unchanged.',
  [edit('isExtendedLengthPath || hasNonAscii', 'isExtendedLengthPath')],
  [invoke('é\\file'), invoke('東京\\資料'), invoke('a\\b')],
);
repair(
  'minimist',
  'repeat',
  'Repeated option values are nested after the second value.',
  [edit('o[lastKey].push(value);', 'o[lastKey] = [o[lastKey],value];')],
  [invoke(['-x', 'a', '-x', 'b', '-x', 'c']), invoke(['--tag=1', '--tag=2', '--tag=3']), invoke(['-x', '1'])],
);
repair(
  'minimist',
  'delimiter',
  'The end-of-options delimiter leaks into the trailing arguments.',
  [edit("args.indexOf('--') + 1", "args.indexOf('--') + 0")],
  [invoke(['a', '--', '-v']), invoke(['--', '--a'], { '--': true }), invoke(['b'])],
);
repair(
  'minimist',
  'positional',
  'Positional numeric arguments ignore the explicit string option.',
  [edit('flags.strings._ || !isNumber(arg)', '!isNumber(arg)')],
  [invoke(['001'], { string: '_' }), invoke(['1', '20'], { string: '_' }), invoke(['2'])],
);
repair(
  'minimist',
  'alias',
  'An aliased string option drops leading zeros when using its short spelling.',
  [edit('flags.strings[k] = true', 'flags.strings[k] = false')],
  [
    invoke(['-p', '001'], { alias: { port: 'p' }, string: 'port' }),
    invoke(['-n', '03'], { alias: { name: 'n' }, string: 'name' }),
    invoke(['-x', '1']),
  ],
);
repair(
  'uuid',
  'version',
  'UUID version detection extracts the wrong digit.',
  [edit('uuid.substr(14, 1)', 'uuid.substr(15, 1)', 'dist/version.js')],
  ids.map((id) => api('version', id)),
);
repair(
  'uuid',
  'bytes',
  'UUID parsing loses the high byte of the last group.',
  [edit('0x10000000000', '0x1000000000', 'dist/parse.js')],
  ids.map((id) => api('parse', id)),
);
repair(
  'uuid',
  'roundtrip',
  'Both parsing and stringifying corrupt the first group of UUIDs.',
  [
    edit('arr[1] = v >>> 16', 'arr[1] = v >>> 8', 'dist/parse.js'),
    edit('arr[offset + 2]', 'arr[offset + 1]', 'dist/stringify.js'),
  ],
  ids.flatMap((id) => [api('parse', id), api('stringify', Array.from(require('uuid').parse(id)))]),
);
const fn = (file, good, bad) => edit(good, bad, 'functions/' + file + '.js');
repair(
  'semver',
  'parts',
  'The minor and patch accessors return each other’s value.',
  [fn('minor', ').minor', ').patch'), fn('patch', ').patch', ').minor')],
  [api('minor', version), api('patch', version), api('minor', '1.2.3'), api('patch', '1.9.0')],
);
repair(
  'semver',
  'bounds',
  'Both inclusive comparison helpers reject equal versions.',
  [fn('gte', '>= 0', '> 0'), fn('lte', '<= 0', '< 0')],
  ['gte', 'lte'].flatMap((m) => [api(m, version, version), api(m, '2.0.0', '1.0.0')]),
);
repair(
  'semver',
  'strict',
  'Strict greater and less comparisons incorrectly allow equal values.',
  [fn('gt', '> 0', '>= 0'), fn('lt', '< 0', '<= 0')],
  ['gt', 'lt'].flatMap((m) => [api(m, '1.0.0', '1.0.0'), api(m, version, '3.5.7')]),
);
repair(
  'semver',
  'sort',
  'Ascending and descending sorts are reversed.',
  [
    fn('sort', 'compareBuild(a, b, loose)', 'compareBuild(b, a, loose)'),
    fn('rsort', 'compareBuild(b, a, loose)', 'compareBuild(a, b, loose)'),
  ],
  ['sort', 'rsort'].flatMap((m) => [api(m, versions), api(m, ['2.0.0', '1.0.0-alpha', '1.0.0'])]),
);
repair(
  'semver',
  'range',
  'Both minimum and maximum compatible version selection return the opposite extreme.',
  [
    edit('minSV.compare(v) === 1', 'minSV.compare(v) === -1', 'ranges/min-satisfying.js'),
    edit('maxSV.compare(v) === -1', 'maxSV.compare(v) === 1', 'ranges/max-satisfying.js'),
  ],
  ['minSatisfying', 'maxSatisfying'].flatMap((m) => [
    api(m, versions, '1.x'),
    api(m, versions, '<3'),
    api(m, versions, '4.x'),
  ]),
);
repair(
  'semver',
  'coerce',
  'Coercion loses patch and prerelease details when includePrerelease is enabled.',
  [
    fn('coerce', 'const patch = match[4]', 'const patch = match[3]'),
    fn('coerce', 'options.includePrerelease && match[5]', 'false && match[5]'),
  ],
  [api('coerce', version, { includePrerelease: true }), api('coerce', 'v1.2.4'), api('coerce', '1')],
);
console.log('Validated', count, 'package repair fixtures');
