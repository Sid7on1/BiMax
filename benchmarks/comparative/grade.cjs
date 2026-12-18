// Run against an isolated submission. Hidden inputs never enter the project.
const assert = require('node:assert/strict');
const { once } = require('node:events');

function stringify(check, encode) {
  const cycle = [];
  cycle.push(cycle);
  check('direct cycle', () => assert.throws(() => encode(cycle), TypeError));
  check('cycle marker', () => assert.equal(encode(cycle, {cycles: true}), '["__cycle__"]'));
  const a = [0], b = [a];
  a.push(b);
  check('mutual recursion', () => assert.equal(encode(a, {cycles: true}), '[0,["__cycle__"]]'));
  const list = [];
  list.push({link: list});
  check('mixed back edge', () => assert.equal(encode(list, {cycles: true}), '[{"link":"__cycle__"}]'));
  const shared = Object.freeze([2, undefined, null]);
  check('shared subtrees', () => assert.equal(encode({z: shared, a: shared}, {cycles: true}),
    '{"a":[2,null,null],"z":[2,null,null]}'));
  check('stable order', () => assert.equal(encode([{a: 1, b: 2}], (a, b) => b.key.localeCompare(a.key)), '[{"b":2,"a":1}]'));
  const o = {};
  o.self = o;
  check('object cycle', () => assert.throws(() => encode(o), TypeError));
  check('object marker', () => assert.equal(encode(o, {cycles:true}), '{"self":"__cycle__"}'));
}

function preferences(check, Negotiator) {
  for (const [header, method, a, b] of [
    ['accept-language', 'language', 'es', 'de'],
    ['accept-charset', 'charset', 'utf-8', 'iso-8859-1'],
    ['accept-encoding', 'encoding', 'gzip', 'br'],
    ['accept', 'mediaType', 'text/html', 'application/json'],
  ]) {
    const pick = (value, offered) => new Negotiator({ headers: { [header]: value } })[method](offered);
    check(header + ' padded', () => assert.equal(pick(a + ';\tQ \t= 0.1, ' + b + ';q=0.9', [a, b]), b));
    check(header + ' excluded', () => assert.equal(pick(a + '; Q = 0', [a]), undefined));
    check(header + ' reversed', () => assert.equal(pick(a + ';q=0.4,' + b + ';Q=0.2', [b,a]), a));
    check(header + ' tie order', () => assert.equal(pick(b + ',' + a, [a,b]), b));
  }
}

function records(check, split) {
  async function read(parts, overrides = {}, mapper = x => x, delimiter = /\r?\n/) {
    const stream = split(delimiter, mapper, {maxLength: 3, skipOverflow: true, ...overrides});
    const values = [];
    stream.on('data', value => values.push(value));
    const end = once(stream, 'end');
    for (const part of parts) stream.write(part);
    stream.end();
    await end;
    return values;
  }
  check('mapper never sees oversized rows', async () => {
    const seen = [];
    const rows = await read(['a\nabcd\n1234\nzz\n'], {}, x => { seen.push(x); return x.toUpperCase(); });
    assert.deepEqual(seen, ['a','zz']);
    assert.deepEqual(rows, ['A','ZZ']);
  });
  check('overflow at EOF', async () => assert.deepEqual(await read(['abc','def','gh']), []));
  check('split error', () => assert.rejects(read(['ab','cd\n'], {skipOverflow: false}), /maximum buffer reached/));
  check('complete error', () => assert.rejects(read(['abcd\n'], {skipOverflow: false}), /maximum buffer reached/));
  check('skip and resume', async () => assert.deepEqual(await read(['abcde','f\nabcd\nabc\nxy']), ['abc','xy']));
  check('utf8 and boundary', async () => {
    for (const record of ['é中z', 'abc']) {
      const bytes = Buffer.from(record + '\r\n' + record + 'z\nz');
      for (let i = 1; i < bytes.length; i++) {
        assert.deepEqual(await read([bytes.subarray(0,i),bytes.subarray(i)]), [record,'z']);
      }
    }
  });
  check('separator', async () => assert.deepEqual(await read(['123|4567|y|z'], {}, x => x, '|'), ['123','y','z']));
  check('zero length cap', async () => assert.deepEqual(await read(['a\n\nb\n'], {maxLength:0}), ['']));
  check('no limit', async () => assert.deepEqual(await read(['123456\nabc'], {maxLength:undefined}), ['123456','abc']));
}

async function main() {
  const cases = [];
  const name = process.argv[2];
  ({stringify, preferences, records})[name]((label, fn) => cases.push([label, fn]), require(process.cwd() + '/index.js'));
  const failed = [];
  for (const [label, fn] of cases) {
    try { await fn(); } catch { failed.push(label); }
  }
  console.log(JSON.stringify({ name, total: cases.length, passed: cases.length - failed.length, failed }));
  process.exitCode = failed.length ? 1 : 0;
}
main().catch(error => { console.error(error); process.exitCode = 2; });
