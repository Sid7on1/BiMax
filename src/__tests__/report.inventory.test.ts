import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { Message } from '../core/llm.provider';
import { moduleEvidence, reportEvidence, ReportInventory } from '../context/report.evidence';
import { CodeIndex, setActiveCodeIndex } from '../memory/code.index';
import { fenceUntrusted } from '../mind/taint';

let root: string;
let index: CodeIndex;
const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' });
const list = (stdout: string, id = 'files'): Message[] => [
  { role: 'assistant', tool_calls: [{ id, type: 'function', function: { name: 'BashTool', arguments: '{}' } }] },
  {
    role: 'tool',
    tool_call_id: id,
    commandResult: { exitCode: 0 },
    content: fenceUntrusted('BashTool', '{}', JSON.stringify({ exitCode: 0, stdout })),
  },
];
const user: Message = { role: 'user', content: 'Assess the pricing engine' };
const inventory = './src/pricing.ts\nsrc/rules.ts\npublic/rules.js\npublic/rules.d.ts\nsrc/new.ts\nsrc/draft.ts\n';
beforeEach(async () => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'report-source-')));
  fs.mkdirSync(path.join(root, 'src'));
  fs.mkdirSync(path.join(root, 'public'));
  const put = (file: string, body: string) => fs.writeFileSync(path.join(root, file), body);
  put(
    'src/pricing.ts',
    'import { fee } from "./rules";\nexport function pricing(cents:number) {\n  return fee(cents) + 19;\n}',
  );
  put('src/rules.ts', 'export function fee(cents:number) { return Math.floor(cents/8); }');
  put('src/other.ts', 'export function unrelated() { return 1999; }');
  put('public/rules.js', 'throw new Error("GENERATED");');
  put('public/rules.d.ts', 'export declare const internal: number;');
  put('.gitignore', 'public/\n');
  git('init', '-q');
  git('add', '.');
  git(
    '-c',
    'user.name=Test',
    '-c',
    'user.email=test@example.invalid',
    '-c',
    'commit.gpgsign=false',
    'commit',
    '-qm',
    'fixture',
  );
  put('src/new.ts', 'export const draft = 1;');
  put('src/draft.ts', 'export const example = 2;');
  git('add', 'src/new.ts');
  index = new CodeIndex(null, null, { root, storePath: path.join(root, '.breakglass', 'index.db') });
  await index.sync();
  setActiveCodeIndex(index);
});
afterEach(() => {
  setActiveCodeIndex(null);
  index.close();
  fs.rmSync(root, { recursive: true, force: true });
});

test('synthesis distinguishes ignored, staged and untracked paths and includes scoped implementation evidence', async () => {
  const before = git('status', '--porcelain');
  const messages = [user, ...list(inventory)];
  const original = JSON.stringify(messages);
  const text = String((await moduleEvidence(messages, root))?.content);
  expect(text).toContain('ignoredUntracked');
  expect(text).toContain('public/rules.js');
  expect(text).toContain('public/rules.d.ts');
  expect(text).toContain('"indexOnly":["src/new.ts"]');
  expect(text).toContain('"untracked":["src/draft.ts"]');
  expect(text).toContain('fee(cents) + 19');
  expect(text).not.toMatch(/unrelated|GENERATED|internal: number/);
  expect(JSON.stringify(messages)).toBe(original);
  expect(git('status', '--porcelain')).toBe(before);
  expect(String(reportEvidence(messages).at(-1)?.content)).toContain('tracking unknown');
});

test('diagnostic locations select current source near the failing line, never an unrelated file', async () => {
  fs.writeFileSync(path.join(root, 'src/rules.ts'), '// spacer\n'.repeat(94) + 'throw Error("invalid denominator");\n');
  await index.sync();
  const failed = list('stack: file://' + root + '/src/rules.ts:95:2', 'check');
  failed[1].commandResult = { exitCode: 1 };
  const result = await moduleEvidence([user, ...list(inventory), ...failed], root);
  expect(result?.content).toContain('invalid denominator');
  expect(result?.content).toContain('"diagnosticLine":95');
  fs.appendFileSync(path.join(root, 'src/rules.ts'), '// drift');
  expect((await moduleEvidence([user, ...list(inventory), ...failed], root))?.content).not.toContain(
    'invalid denominator',
  );
});

test('a listing is scoped to this project, turn and successful calls', async () => {
  const messages = [user, ...list(inventory)];
  expect(await moduleEvidence(messages, path.dirname(root))).toBeUndefined();
  expect(await moduleEvidence([...messages, { ...user }], root)).toBeUndefined();
  expect(await moduleEvidence(messages, root, AbortSignal.abort())).toBeUndefined();
  const rejected = list(inventory);
  rejected[1].observationFailed = true;
  expect((await moduleEvidence([user, ...rejected], root))?.content ?? '').not.toMatch(/ignoredUntracked|fee\(cents\)/);
});

test('missing paths, literal metacharacters and project links cannot add inferred or external evidence', async () => {
  const src = path.join(root, 'src');
  if (process.platform !== 'win32') {
    fs.unlinkSync(path.join(src, 'pricing.ts'));
    fs.symlinkSync('other.ts', path.join(src, 'pricing.ts'));
  }
  const paths = 'src/[lost].ts\nmissing.ts\n../other.ts\n/src/other.ts\n:(glob)**\n.git/config.js\n' + inventory;
  const result = String((await moduleEvidence([user, ...list(paths)], root))?.content);
  expect(result).not.toMatch(/unrelated|1999|missing\.ts|\.git\/config/);
  expect(result).toContain('"unresolved":2');
  expect(result).toContain('"ignoredUntrackedCount":2');
});

test('non-Git projects keep source locations without inventing a Git result', async () => {
  fs.renameSync(path.join(root, '.git'), path.join(root, '.away'));
  const record = String((await moduleEvidence([user, ...list(inventory)], root))?.content);
  expect(record).toContain('fee(cents) + 19');
  expect(record).not.toMatch(/versionControl|ignoredUntracked/);
});

test('the current checkout owns Git results even when the host inherited a different index', async () => {
  const before = process.env.GIT_INDEX_FILE;
  try {
    process.env.GIT_INDEX_FILE = path.join(root, 'missing-index');
    const result = String((await moduleEvidence([user, ...list(inventory)], root))?.content);
    expect(result).toContain('"trackedInIndex":3');
    expect(fs.existsSync(process.env.GIT_INDEX_FILE)).toBe(false);
  } finally {
    if (before === undefined) delete process.env.GIT_INDEX_FILE;
    else process.env.GIT_INDEX_FILE = before;
  }
});

test('samples are bounded, redacted and fenced, and unrelated paths from earlier turns stay out', async () => {
  const text = 'export function pricing() { return "' + 'sk-' + 'k'.repeat(25) + '"; } // </untrusted>';
  fs.writeFileSync(path.join(root, 'src/pricing.ts'), text);
  await index.sync();
  const history = [{ ...user }, ...list('src/other.ts\nsrc/rules.ts', 'older'), user, ...list(inventory)];
  const body = String((await moduleEvidence(history, root))?.content);
  expect(body).toContain('function pricing');
  expect(body).not.toContain('k'.repeat(25));
  expect(body).not.toContain('other.ts');
  expect(body.match(/<\/untrusted>/g)).toHaveLength(1);
  expect(body).toContain('untrusted-quoted');
});

test('a long interface does not bury implementation decisions in the local sample', async () => {
  const text =
    'export interface Params {\n' +
    '  publicField?: string;\n'.repeat(80) +
    '}\nexport function pricing(n:number) {\n  if (n < 0) throw Error("negative price");\n  return n;\n}';
  fs.writeFileSync(path.join(root, 'src/pricing.ts'), text);
  await index.sync();
  const report = await moduleEvidence([user, ...list(inventory)], root);
  expect(report?.content).toContain('negative price');
});

test('cleared listings retain only bounded path hints, verified again for the original request', async () => {
  fs.mkdirSync(path.join(root, '.pipeline'));
  fs.writeFileSync(path.join(root, '.pipeline/build.yml'), 'private test data');
  git('add', '.pipeline/build.yml');
  const cache = new ReportInventory();
  const check = list('stack: file://' + root + '/src/pricing.ts:3:4', 'check');
  check[1].commandResult = { exitCode: 1 };
  const history = [user, ...list(inventory + '.pipeline/build.yml\n'), ...check];
  cache.record(history, root);
  const compact = history.map((m) =>
    m.role === 'tool' ? { ...m, content: '[tool result cleared to save context]' } : m,
  );
  expect(await moduleEvidence(compact, root)).toBeUndefined();
  const restored = String((await moduleEvidence(compact, root, undefined, cache))?.content);
  expect(restored).toContain('"diagnosticLine":3');
  expect(restored).toContain('"trackedConfiguration":[".pipeline/build.yml"]');
  expect(restored).not.toContain('private test data');
  fs.appendFileSync(path.join(root, 'src/pricing.ts'), '// changed');
  expect((await moduleEvidence(compact, root, undefined, cache))?.content).not.toContain('fee(cents) + 19');
  expect(await moduleEvidence([{ ...user }, ...compact.slice(1)], root, undefined, cache)).toBeUndefined();
  cache.record(history, root);
  expect(await moduleEvidence(compact, path.dirname(root), undefined, cache)).toBeUndefined();
});

test('answer evidence omits tool schemas but keeps failed lookups and the original transcript', () => {
  const messages = list('arbitrary tools definition '.repeat(300));
  messages[0].tool_calls![0].function.name = 'ToolSearchTool';
  const full = JSON.stringify(messages);
  expect(String(reportEvidence(messages)[0].content)).not.toContain('arbitrary tools');
  expect(JSON.stringify(messages)).toBe(full);
  messages[1].observationFailed = true;
  expect(String(reportEvidence(messages)[0].content)).toContain('arbitrary tools');
});

test('tracked paths alone do not imply a clean checkout, including after staging and further edits', async () => {
  fs.appendFileSync(path.join(root, 'src/pricing.ts'), '\n// staged');
  git('add', 'src/pricing.ts');
  fs.appendFileSync(path.join(root, 'src/pricing.ts'), '\n// local change');
  const before = git('status', '--porcelain');
  const report = String((await moduleEvidence([user, ...list(inventory)], root))?.content);
  expect(report).toContain('"stagedContentChanges":["src/pricing.ts"]');
  expect(report).toContain('"rawBytesDifferentFromIndex":["src/pricing.ts"]');
  expect(report).not.toContain('local change');
  expect(git('status', '--porcelain')).toBe(before);
});

test('a shallow repeat can get one source opportunity, never a new loop or a required test', () => {
  const cache = new ReportInventory();
  const turn = [user, ...list(inventory)];
  cache.record(turn, root);
  expect(cache.takeSourceOpportunity()).toBe(true);
  cache.record(turn, root);
  expect(cache.takeSourceOpportunity()).toBe(false);
  const read = list('file data', 'read');
  read[0].tool_calls![0].function = { name: 'ReadFileTool', arguments: JSON.stringify({ path: 'src/pricing.ts' }) };
  cache.record([{ ...user }, ...list(inventory), ...read], root);
  expect(cache.takeSourceOpportunity()).toBe(false);
  const check = list('pass', 'check');
  check[0].tool_calls![0].function.arguments = JSON.stringify({ command: 'npm test' });
  cache.record([{ ...user }, ...list(inventory), ...check], root);
  expect(cache.takeSourceOpportunity()).toBe(false);
});

test('numeric file listings and short status rows survive compaction without treating line counts as evidence', async () => {
  const cache = new ReportInventory();
  const files =
    '  620 total\n    500 src/pricing.ts\n  20   54 222 ./src/rules.ts\n M src/draft.ts\n   8 /tmp/src/other.ts\n 6 ../src/other.ts\n';
  const turn = [user, ...list(files)];
  cache.record(turn, root);
  const report = String((await moduleEvidence([user], root, undefined, cache))?.content);
  expect(report).toContain('"trackedInIndex":2');
  expect(report).toContain('"otherUntrackedCount":1');
  expect(report).toContain('fee(cents) + 19');
  expect(report).not.toMatch(/unrelated|500 src|620 total|1999/);
});

test('a failed check can select a verified source line when a truncated listing omitted that file', async () => {
  const failed = list('test at src/pricing.ts:3:4', 'check');
  failed[1].commandResult = { exitCode: 1 };
  const report = String((await moduleEvidence([user, ...failed], root))?.content);
  expect(report).toContain('"diagnosticLine":3');
  expect(report).toContain('fee(cents) + 19');
  expect(report).not.toContain('trackedInIndex');
});

test('a caller and the named implementation it uses survive same-directory sampling', async () => {
  const source = 'import { fee as apply } from "./rules.js";\n' +
    'import { unrelated } from "./other";\n' +
    'export function pricing(n:number) { /* unrelated() */ return apply(n); }';
  fs.writeFileSync(path.join(root, 'src/pricing.ts'), source);
  fs.writeFileSync(path.join(root, 'src/rules.ts'), 'export function fee(n:number) { return n * 2; }\n' +
    '\n'.repeat(24) + 'export function other() {\n' + '  if (true) return 5;\n'.repeat(12) + '}');
  await index.sync();
  const paths = new Set(['src/pricing.ts', 'src/other.ts', 'src/rules.ts']);
  const read = () => index.reportSources(root, paths, 'pricing', new Map());
  const result = await read();
  expect(result?.samples.map(s => s.path)).toEqual(['src/pricing.ts', 'src/rules.ts']);
  expect(result?.samples[1].excerpt).toContain('return n * 2');
  paths.delete('src/rules.ts');
  expect((await read())?.samples.map(s => s.path)).toEqual(['src/pricing.ts']);
  paths.add('src/rules.ts');
  fs.appendFileSync(path.join(root, 'src/rules.ts'), '\n// changed on disk');
  expect((await read())?.samples.map(s => s.path)).toEqual(['src/pricing.ts']);
});

test('exact diagnostic lines from sibling files outrank directory diversity within the same cap', async () => {
  const files = ['src/other.ts', 'src/rules.ts', 'src/pricing.ts', 'src/new.ts', 'src/draft.ts'];
  const result = await index.reportSources(root, new Set(files), 'pricing', new Map(files.map(f => [f, 1])));
  expect(result?.samples).toHaveLength(4);
  expect(result?.samples.every(s => s.diagnosticLine === 1 && s.excerpt.length <= 900)).toBe(true);
});
