// New tasks on real, unmodified package implementations from this checkout's lockfile.
// Keep the oracles and comparison edits outside the worker's project.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');

const tasks = {
  stringify: {
    pkg: 'fast-json-stable-stringify', version: '2.1.0',
    prompt: 'Serializing a list that contains itself blows the stack. Make circular arrays behave like circular objects, including the existing cycles option. Keep repeated references that are not cycles working and preserve the usual stable output.',
    smoke: `const stringify = require('./');
const a = []; a.push(a);
assert.throws(() => stringify(a), TypeError);`,
    edits: [
      ['index.js', '        if (Array.isArray(node)) {', `        if (Array.isArray(node)) {
            if (seen.indexOf(node) !== -1) {
                if (cycles) return JSON.stringify('__cycle__');
                throw new TypeError('Converting circular structure to JSON');
            }
            seen.push(node);`],
      ['index.js', "            return out + ']';", "            seen.pop();\n            return out + ']';"],
    ],
  },
  preferences: {
    pkg: 'negotiator', version: '0.6.3',
    prompt: 'Our proxy reformats quality weights like “; Q = 0.2” and sometimes adds tabs. Clients then get a less preferred response. Make quality parameter names case insensitive and tolerate spaces or tabs around the equals sign for media types, charsets, languages and encodings. Keep zero exclusions and normal ordering intact.',
    smoke: `const Negotiator = require('./');
const n = new Negotiator({ headers: { 'accept-language': 'de; Q = 0.2, en;q=0.8' } });
assert.equal(n.language(['de', 'en']), 'en');`,
    edits: [
      ...['language', 'charset', 'encoding'].map(name =>
        ['lib/' + name + '.js', "if (p[0] === 'q')", "if (p[0].trim().toLowerCase() === 'q')"]),
      ['lib/mediaType.js', 'var key = pair[0].toLowerCase();', 'var key = pair[0].trim().toLowerCase();'],
    ],
  },
  records: {
    pkg: 'split2', version: '4.2.0',
    prompt: 'Our import stream sometimes lets oversized records through depending on how the input is chunked. Enforce maxLength consistently for complete and unterminated records. With skipOverflow drop just the offending records before the mapper sees them and resume on the next line. Otherwise report the usual error. Keep exact-length records, UTF-8 decoding and custom separators working.',
    smoke: `const split = require('./');
const stream = split({maxLength: 3, skipOverflow: true});
stream.end('longline\\nok\\n');
const rows = [];
for await (const row of stream) rows.push(row);
assert.deepEqual(rows, ['ok']);`,
    edits: [
      ['index.js', '      push(this, this.mapper(list[i]))', `      if (list[i].length > this.maxLength) {
        if (this.skipOverflow) continue
        throw new Error('maximum buffer reached')
      }
      push(this, this.mapper(list[i]))`],
      ['index.js', '  if (this[kLast]) {', `  if (this.overflow || this[kLast].length > this.maxLength) {
    return cb(this.skipOverflow ? undefined : new Error('maximum buffer reached'))
  }
  if (this[kLast]) {`],
      ['index.js', '  this.overflow = this[kLast].length > this.maxLength', `  // A CR in a split CRLF belongs to the default separator, not the record.
  const pendingCR = this.matcher.source === /\\r?\\n/.source && this[kLast].endsWith('\\r')
  this.overflow = this[kLast].length - (pendingCR ? 1 : 0) > this.maxLength`],
    ],
  },
};

function prepare(name, dir, resolution = 'original') {
  assert(['original', 'explicit'].includes(resolution));
  const task = tasks[name];
  assert(Object.hasOwn(tasks, name));
  const root = path.resolve(__dirname, '../..');
  const pkg = path.join(root, 'node_modules', task.pkg);
  const lock = require('../../package-lock.json').packages['node_modules/' + task.pkg];
  const manifest = JSON.parse(fs.readFileSync(path.join(pkg, 'package.json')));
  assert.equal(lock.version, task.version);
  assert.equal(manifest.version, lock.version);
  assert.equal(manifest.name, task.pkg);
  assert(['MIT', 'ISC'].includes(lock.license) && lock.license === manifest.license);
  assert(lock.resolved.startsWith('https://registry.npmjs.org/' + task.pkg + '/-/'));
  fs.mkdirSync(dir);
  for (const item of ['index.js', 'README.md', 'LICENSE', 'lib', 'index.d.ts']) {
    if (fs.existsSync(path.join(pkg, item))) fs.cpSync(path.join(pkg, item), path.join(dir, item), { recursive: true });
  }
  const test = "const test = require('node:test');\nconst assert = require('node:assert/strict');\n" +
    "test('reported behavior', async () => {\n" + task.smoke + "\n});\n";
  // Optional paired diagnostic. Never score this as the original project.
  const explicit = resolution === 'explicit';
  fs.writeFileSync(path.join(dir, 'smoke.test.cjs'),
    explicit ? test.replace("require('./')", "require('./index.js')") : test);
  if (explicit && name === 'preferences') {
    const entry = path.join(dir, 'index.js');
    fs.writeFileSync(entry, fs.readFileSync(entry, 'utf8')
      .replaceAll(/require\('(\.\/lib\/\w+)'\)/g, "require('$1.js')"));
  }
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({
    name: manifest.name, version: manifest.version, license: lock.license, private: true,
    scripts: { test: 'node --test smoke.test.cjs' },
  }, null, 2));
  const git = (...args) => execFileSync('git', args, {cwd: dir, encoding: 'utf8'}).trim();
  git('init', '-q');
  git('add', '.');
  const prompt = task.prompt + ' Only change the implementation. Run npm test before and after the fix. Explain what changed and what the tests leave unverified.';
  return { name, prompt, promptHash: createHash('sha256').update(prompt).digest('hex'),
    tree: git('write-tree'), source: lock.resolved, license: lock.license };
}

module.exports = { tasks, prepare };
if (require.main === module) console.log(JSON.stringify(prepare(process.argv[2], process.argv[3])));
