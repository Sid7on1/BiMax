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
  expect(result).toContain('"pathsWithUnknownGitStatus":2');
  expect(result).not.toContain('"unresolved":');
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

function display(command: string, stdout: string) {
  const result = list(stdout, 'display');
  result[0].tool_calls![0].function.arguments = JSON.stringify({ command });
  return result;
}

test.each(["sed -n '1,80p' guide.md", 'head -20 guide.md', 'cat -- "past results.md"', 'tail -n 7 guide.md', 'cat guide.md 2>/dev/null | head -200'])(
  'labels documentary shell input without treating its contents as a listing: %s', command => {
    const messages = [user, ...display(command, 'src/other.ts\nsrc/new.ts\n')];
    const cache = new ReportInventory();
    expect(cache.record(messages, root).listed.size).toBe(0);
    expect(cache.takeGuideSample()).toBe(false);
    const text = String(reportEvidence(messages).at(-1)?.content);
    expect(text).toContain('documentarySources');
    expect(text).not.toContain('inventoryScope');
    cache.record([...messages, ...list(inventory)], root);
    expect(cache.takeGuideSample()).toBe(true);
    expect(cache.takeGuideSample()).toBe(false);
    cache.record([{ ...user }, ...list(inventory)], root);
    expect(cache.takeGuideSample()).toBe(false);
  },
);

test('guide references rank only listed, byte-verified code and cannot inject new paths', async () => {
  const history = [{ ...user, content: 'Review this' }, ...list('src/other.ts\nsrc/pricing.ts'),
    ...display('cat guide.md', 'See src/other.ts:1 and src/rules.ts and ../private.ts')];
  const sampled = async () => String((await moduleEvidence(history, root))?.content);
  expect(await sampled()).toContain('return 1999');
  expect(await sampled()).not.toContain('Math.floor');
  fs.writeFileSync(path.join(root, 'src/other.ts'), 'export function unrelated() { return 2026; }');
  expect(await sampled()).not.toMatch(/1999|2026/);
});

test('ambiguous or unconfirmed displays cannot promote guide references', () => {
  for (const command of ['cat $(echo x.md)', 'echo cat x.md', 'cat a.md | wc', 'sed -i 1d a.md', 'cat a.md']) {
    const result = display(command, 'See src/other.ts');
    if (command === 'cat a.md') result[1].commandResult = { exitCode: 1 };
    const cache = new ReportInventory();
    expect(cache.record([user, ...list(inventory), ...result], root).references.size).toBe(0);
    expect(cache.takeGuideSample()).toBe(false);
  }
});

test('separates a documented class and an injected type from construction in a test', async () => {
  fs.writeFileSync(path.join(root, 'src/adapter.ts'), [
    'export class DemoAdapter {}',
    'interface Options { adapter: DataPort; }',
    'interface DataPort { start(): void }',
    '// new DemoAdapter()',
    'const note = "new DemoAdapter()";',
  ].join('\n'));
  fs.writeFileSync(path.join(root, 'src/adapter.test.ts'), 'const demo = new DemoAdapter();');
  await index.sync();
  const messages = [user, ...list('src/adapter.ts\nsrc/adapter.test.ts'), ...display('cat history.md', 'DemoAdapter is our DataPort.')];
  const evidence = String((await moduleEvidence(messages, root))?.content);
  expect(JSON.parse(evidence.split('\n')[1]).staticSites).toEqual([
    expect.objectContaining({kind: 'declaration', name: 'DemoAdapter'}),
    expect.objectContaining({kind: 'type declaration', name: 'DataPort', line: 3}),
    expect.objectContaining({path: 'src/adapter.test.ts', line: 1, kind: 'construction', name: 'DemoAdapter'}),
    expect.objectContaining({kind: 'dependency type', name: 'DataPort', line: 2}),
  ]);
  fs.writeFileSync(path.join(root, 'src/adapter.test.ts'), '// gone');
  expect(String((await moduleEvidence(messages, root))?.content)).not.toContain('"kind":"construction"');
  const files = new Set(['src/adapter.ts']);
  const names = new Set(['DemoAdapter']);
  expect(await index.guideBindings(path.dirname(root), files, names)).toEqual([]);
  expect(await index.guideBindings(root, files, names, AbortSignal.abort())).toEqual([]);
});

test('mixed shell output carries documentary provenance without promoting it to a confirmed file read', () => {
  const history = [user, ...display('ls -la && cat RELEASE.md', 'app.ts\nRollout on 1 April')];
  const evidence = JSON.parse(String(reportEvidence(history).at(-1)?.content).split('\n')[1]);
  expect(evidence.documentarySources).toEqual(['RELEASE.md']);
  expect(evidence.scope).toContain('not current runtime');
  const cache = new ReportInventory();
  cache.record([...history, ...list(inventory)], root);
  expect(cache.takeGuideSample()).toBe(false);
});

test('an observed package manifest retains the actual task keys after compaction, never inferred script aliases', async () => {
  const cache = new ReportInventory();
  const paths = [user, ...list(inventory)];
  const read = list('', 'manifest');
  read[0].tool_calls![0].function = { name:'ReadFileTool', arguments: JSON.stringify({path:'package.json'}) };
  const body = JSON.stringify({scripts:{'quality:ci': 'node imaginary-task.js ' + 'x'.repeat(500), test:'node suite.js'}});
  read[1].content = '<untrusted source="file: package.json">\n' + body + '\n</untrusted>';
  cache.record([...paths, ...read], root);
  const facts = JSON.parse(String((await moduleEvidence(paths, root, undefined, cache))?.content).split('\n')[1]);
  expect(facts.observedManifests[0].declaredScriptNames).toEqual(['quality:ci','test']);
  expect(facts.observedManifests[0].count).toBe(2);
  expect(JSON.stringify(facts.observedManifests)).not.toContain('imaginary-task');
  expect(cache.record([{...user}, ...read.slice(0,1), {...read[1], observationFailed:true}], root).manifests.size).toBe(0);
});

test('exact intersections keep asymmetric filenames separate even across three similarly named directories', async () => {
  const { matchingPaths } = await import('../context/report.inventory');
  const result = matchingPaths(['a/x.ts','a/y.ts','a/adapter.ts','b/x.ts','b/y.ts','c/adapter.ts','c/y.ts']);
  expect(result).toContainEqual({directories:['a','b'],sharedNames:['x.ts','y.ts']});
  expect(result).toHaveLength(2);
});

test('lossless path grouping keeps the prefix stable on append and leaves failures, counts and originals intact', async () => {
  const { shareCommandOutput } = await import('../context/history');
  const files = Array.from({length:120},(_,i) => './project/workspace/services/file-' + i + '.ts');
  files.push('./other/workspace/services/file-0.ts', 'root.ts');
  const [cmd, res] = list(files.join('\n'));
  const raw = [user, cmd, res];
  const projected = shareCommandOutput(raw,true);
  const packed = JSON.parse(String(projected[2].content).split('\n')[1]).stdout;
  const unpacked = packed.split('\n').slice(1).flatMap((line:string) => {
    const [folder,names] = line.split('  ');
    return names.split(' ').map(name => folder + name);
  });
  expect(unpacked).toEqual(files);
  expect(packed.length).toBeLessThan(files.join('\n').length / 2);
  expect(shareCommandOutput([...raw,...list('more','more')],true).slice(0,3)).toEqual(projected);
  expect(res.content).toContain(files.at(-1));
  const failed = {...res,commandResult:{exitCode:1}};
  expect(shareCommandOutput([cmd,failed],true)[1]).toBe(failed);
  const withCounts = list('123 src/a.ts\n'.repeat(300));
  expect(shareCommandOutput(withCounts,true)).toBe(withCounts);
});

test('a shell manifest followed by a guide retains exact script names without treating guide text as code', async () => {
  const cache = new ReportInventory();
  const body = JSON.stringify({scripts:{'report:ci':'node runner.js'}}, null, 2);
  const mixed = display("cat package.json && echo '===NOTES===' && head -120 GUIDE.md",
    body + '\n===NOTES===\nsrc/imaginary.ts\nsrc/other.ts\n');
  const paths = [user, ...list(inventory, 'paths')];
  const state = cache.record([...paths, ...mixed], root);
  expect(state.listed.has('src/imaginary.ts')).toBe(false);
  expect(cache.hasDocumentation).toBe(true);
  expect(cache.takeGuideSample()).toBe(false);
  expect(String((await moduleEvidence(paths, root, undefined, cache))?.content)).toContain('"declaredScriptNames":["report:ci"]');
  const report = String(reportEvidence([user, ...mixed]).at(-1)?.content);
  expect(report).toContain('"documentarySources":["GUIDE.md"]');
  expect(report).not.toContain('inventoryScope');
});

test.each(['cat package.json | sed s/old/new/', 'echo ok && cat package.json', 'cat package.json.bak'])(
  'cannot assign shell output to a manifest from %s', command => {
    const state = new ReportInventory().record([user, ...display(command, '{"scripts":{"fake":"x"}}')], root);
    expect(state.manifests.size).toBe(0);
  },
);

test('a long failure retains its exact summary and representative diagnostics from that command', () => {
  const [call, result] = display('npm run lint', '');
  const summary = '✖ 33 problems (30 errors, 3 warnings)';
  const stdout = ['src/view.ts', ...Array.from({length:30}, (_,i) => '  '+(i+1)+':7  error  Unresolved import'),
    summary, ''].join('\n');
  result.commandResult = { exitCode: 1 };
  result.content = fenceUntrusted('BashTool', '{}', JSON.stringify({exitCode:1, stdout}));
  const evidence = JSON.parse(String(reportEvidence([user, call, result]).at(-1)?.content).split('\n')[1]);
  expect(evidence.processOutcome).toBe('failed');
  expect(evidence.diagnosticExcerpts).toContain(summary);
  expect(evidence.diagnosticExcerpts.join('\n')).toContain('1:7  error  Unresolved import');
  expect(evidence.diagnosticExcerpts.length).toBeLessThanOrEqual(3);
});

test('a reproduced failure leaves a single soft-limit decision after reading the implementation', () => {
  const cache = new ReportInventory();
  const read = list('file data', 'read');
  read[0].tool_calls![0].function = {name:'ReadFileTool',arguments:JSON.stringify({path:'src/pricing.ts'})};
  cache.record([user, ...read],root);
  expect(cache.takeSourceOpportunity(false)).toBe(false);
  expect(cache.takeSourceOpportunity(true)).toBe(true);
  expect(cache.takeSourceOpportunity(true)).toBe(false);
  cache.record([{...user}],root);
  expect(cache.takeSourceOpportunity(true)).toBe(false);
});
