import * as fs from 'fs/promises';
import * as path from 'path';
import * as os from 'os';
import { createEditFileTool, closestRegion } from '../tools/implementations/edit.tool';
import { createMultiEditTool } from '../tools/implementations/multiedit.tool';
import { IGovernor } from '../core/interfaces';

const governor = { approveTaskExecution: jest.fn().mockResolvedValue(undefined) } as unknown as IGovernor;

describe('exact edits and actionable near-miss hints', () => {
  let dir: string;
  beforeEach(async () => { dir = await fs.mkdtemp(path.join(os.tmpdir(), 'bimax-fuzzy-')); });
  afterEach(async () => { await fs.rm(dir, { recursive: true, force: true }); });

  const indented = [
    'class Rule {',
    '  evaluate() {',
    '                                verdicts.push({',
    '                                  kind: "JWT",',
    '                                  evidence: count,',
    '                                });',
    '  }',
    '}',
    '',
  ].join('\n');

  it('MultiEdit refuses an indentation near-miss and shows the actual lines', async () => {
    const file = path.join(dir, 'rule.ts');
    await fs.writeFile(file, indented, 'utf8');
    const res = await createMultiEditTool(governor).execute(
      {
        edits: [{
          path: file,
          oldString: 'verdicts.push({\n  kind: "JWT",\n  evidence: count,\n});',
          newString: 'verdicts.push({\n  kind: "JWT",\n  evidence: count,\n  severity: severityFromEvidenceCount(count),\n});',
        }],
      } as any,
      { cwd: dir },
    );
    expect(String(res)).toMatch(/not found.*closest region/is);
    expect(String(res)).toContain('                                  evidence: count,');
    expect(await fs.readFile(file, 'utf8')).toBe(indented);
  });

  it('a genuine miss returns the closest region (line-numbered) instead of a bare "not found"', async () => {
    const file = path.join(dir, 'rule.ts');
    await fs.writeFile(file, indented, 'utf8');
    // Near-miss the fuzzy chain genuinely can't resolve (different first + last lines, so BlockAnchor
    // and ContextAware both fail), yet a middle line ("evidence: count,") matches the file exactly —
    // so the hint should still surface the real region.
    const res = String(await createEditFileTool(governor).execute(
      {
        path: file,
        oldString: 'verdicts.append({\n  evidence: count,\n  weight: 9,\n})',
        newString: 'x',
      } as any,
      { cwd: dir },
    ));
    expect(res).toMatch(/not found/i);
    expect(res).toMatch(/closest region/i);
    expect(res).toMatch(/verdicts\.push/); // shows the real nearby text with a line number
  });

  it('shows a multiline near-miss when the requested oldString was flattened to one line', async () => {
    const file = path.join(dir, 'ledger.mjs');
    const content = [
      'export function buildBalances(transactions) {',
      '  const balances = new Map();',
      '',
      '  for (const transaction of transactions) {',
      '    balances.set(transaction.account, transaction.cents);',
      '  }',
      '',
      '  return balances;',
      '}',
      '',
    ].join('\n');
    await fs.writeFile(file, content, 'utf8');

    const res = String(await createEditFileTool(governor).execute(
      {
        path: file,
        oldString: content.replace(/\s+/g, ' ').trim(),
        newString: 'replacement',
      } as any,
      { cwd: dir },
    ));

    expect(res).toMatch(/not found/i);
    expect(res).toMatch(/closest region/i);
    expect(res).toContain('export function buildBalances(transactions) {');
    expect(res).toMatch(/Copy oldString VERBATIM/);
  });

  it('rejects an unobserved block shape before syntax or permission checks', async () => {
    const file = path.join(dir, 'ledger.mjs');
    const content = [
      'export function buildBalances(transactions) {',
      '  const balances = new Map();',
      '',
      '  for (const transaction of transactions) {',
      '    balances.set(',
      '      transaction.account,',
      '      (balances.get(transaction.account) ?? 0) + transaction.cents,',
      '    );',
      '  }',
      '',
      '  return balances;',
      '}',
      '',
    ].join('\n');
    const oldString = content.split('\n').filter(line => line !== '').join('\n').trimEnd();
    const newString = [
      'export function buildBalances(transactions) {',
      '  const balances = new Map();',
      '  const seen = new Set();',
      '  for (const transaction of transactions) {',
      '    if (seen.has(transaction.id)) continue;',
      '    seen.add(transaction.id);',
      '    balances.set(transaction.account, transaction.cents);',
      '  }',
      '  return balances;',
      '}',
    ].join('\n');
    await fs.writeFile(file, content, 'utf8');

    const res = String(await createEditFileTool(governor).execute(
      { path: file, oldString, newString } as any,
      { cwd: dir },
    ));

    expect(res).toMatch(/not found.*closest region/is);
    expect(res).toContain('Copy oldString VERBATIM');
    expect(await fs.readFile(file, 'utf8')).toBe(content);
  });

  it('closestRegion returns null when nothing in the file resembles oldString', () => {
    expect(closestRegion('const a = 1;\nconst b = 2;\n', 'completely unrelated zzzzz qqqqq')).toBeNull();
  });
});

it('anchors a unique multiline excerpt to its actual block even when its opening line repeats', () => {
  const target = '  return {\n    key: current,\n  };';
  const content = 'if (prior) {\n  return {\n    key: prior,\n  };\n}\n' + target;
  expect(closestRegion(content, target)).toContain('7      key: current,');
  expect(closestRegion(content, target)).not.toContain('key: prior');
});
