import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { AgentLoop, type AgentLoopOptions } from '../core/agent.loop';
import type { ChatEvent, LLMProvider } from '../core/llm.provider';
import { readRunCheckpoint, reconcileRun } from '../core/run.checkpoint';
import { HeadlessSession } from '../protocol/headless.session';
import { CompletionChecks, __setCompletionChecks } from '../outcome/completion.check';
import { OutcomeManager, __setOutcomeManager } from '../outcome/outcome.manager';
import { createBashTool } from '../tools/implementations/bash.tool';
import { createEditFileTool } from '../tools/implementations/edit.tool';
import { createReadFileTool } from '../tools/implementations/file.tool';
import { ToolRegistry } from '../tools/tool.registry';
import * as selfModel from '../mind/self.model';

test('cross-package API migration resumes at verification after a fresh session, preserving dirty work', async () => {
  const scratch = realpathSync(mkdtempSync(path.join(tmpdir(), 'bimax-migration-')));
  const cwd = process.cwd();
  const env = process.env;
  const root = path.join(scratch, 'repo');
  const file = path.join(scratch, 'run.json');
  const command = 'node --test --test-reporter=tap verify.cjs';
  const request = 'Migrate the price formatter and its consumers. Run `' + command + '`.';
  const mind = jest.spyOn(selfModel, 'mindSingletonRoot').mockReturnValue(root);
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' });
  const queue: ChatEvent[] = [];
  function enqueue(name: string, args: object) {
    queue.push({ type: 'tool_call', name, id: 'migration-' + queue.length, args: JSON.stringify(args) });
  }
  const files: string[] = [];
  function migrate(name: string, before: string, after: string) {
    files.push(name);
    mkdirSync(path.dirname(name), { recursive: true });
    writeFileSync(name, before + '\n');
    enqueue('ReadFileTool', { path: name });
    enqueue('EditFileTool', { path: name, oldString: before, newString: after });
  }
  try {
    mkdirSync(root);
    process.chdir(root);
    process.env = { ...env, BIMAX_THREAD_ROOT: root, BIMAX_DESKTOP_RUN_CHECKPOINT: file };
    __setCompletionChecks(new CompletionChecks({ sessionId: () => 'migration', directory: () => scratch }));
    __setOutcomeManager(new OutcomeManager());
    git('init', '-q');
    migrate('packages/pricing/index.cjs', 'exports.price = dollars => dollars.toFixed(2);',
      'exports.price = ({ cents, currency }) => currency + " " + (cents / 100).toFixed(2);');
    const checks = ["const test = require('node:test'), assert = require('node:assert/strict');"];
    for (const product of ['cart', 'checkout', 'invoice', 'refund', 'renewal', 'quote']) {
      for (const channel of ['web', 'mobile', 'email', 'export']) {
        const name = 'apps/' + product + '/' + channel + '.cjs';
        const prefix = 'const { price } = require("../../packages/pricing"); module.exports = row => ';
        migrate(name, prefix + 'price(row.dollars);', prefix + 'price(row);');
        checks.push(`test('${name}', () => assert.equal(require('./${name}')({ cents: 107, currency: 'EUR', dollars: 1.07 }), 'EUR 1.07'));`);
      }
    }
    writeFileSync('packages/pricing/package.json', '{"main":"index.cjs"}');
    writeFileSync('verify.cjs', checks.join('\n'));
    writeFileSync('notes.md', 'base');
    git('add', '.');
    writeFileSync('notes.md', 'unfinished notes');
    const independent = () => spawnSync(process.execPath, command.split(' ').slice(1), { encoding: 'utf8' });
    expect(independent().stdout).toContain('# fail 24');

    function newSession() {
      const tools = new ToolRegistry();
      const governor = { approveTaskExecution: async () => {} };
      tools.register(createReadFileTool(governor));
      tools.register(createEditFileTool(governor));
      tools.register(createBashTool(governor));
      const llm: LLMProvider & { userModel: string; liteModel: string } = {
        userModel: 'scripted', liteModel: 'scripted',
        async *chat() {
          if (!queue.length && !resuming) { session.interrupt(); return; }
          yield queue.shift() ?? { type: 'token', text: 'Checked.' };
          yield { type: 'done' };
        },
      };
      const loop = new AgentLoop(llm, tools);
      const persona = {
        messages: [],
        async execute(query: string, onToken: (token: string) => void, options: AgentLoopOptions) {
          for await (const token of loop.execute([{ role: 'user', content: query }], 'sys', options, { cwd: root })) onToken(token);
        },
      };
      const session = new HeadlessSession({
        personas: { bimax: persona as any }, graphStore: {} as any,
        options: { llmAdapter: llm, maxToolIterations: 60 },
      });
      return session;
    }

    let resuming = false;
    await newSession().dispatch(request, undefined, undefined, 'migration');
    const interrupted = readRunCheckpoint(file, root)!;
    expect(interrupted.status).toBe('interrupted');
    expect(interrupted.steps.filter(s => s.kind === 'edit' && s.state === 'finished')).toHaveLength(files.length);
    expect(interrupted.steps.some(s => s.kind === 'command')).toBe(false);
    await expect(reconcileRun(interrupted)).resolves.toMatchObject({ complete: false, resumable: true });
    const stamps = () => files.map(f => statSync(f, { bigint: true }).mtimeNs);
    const saved = stamps();
    const patch = git('diff');
    expect(git('diff', '--name-only').trim().split('\n').sort()).toEqual([...files, 'notes.md'].sort());
    resuming = true;
    enqueue('BashTool', { command });
    await newSession().dispatch('/bimax-resume-run migration', undefined, request);
    const done = readRunCheckpoint(file, root)!;
    expect(done.steps.filter(s => s.kind === 'edit')).toHaveLength(files.length);
    expect(done.steps.filter(s => s.kind === 'command').map(s => s.exitCode)).toEqual([0]);
    expect(done.verification).toMatchObject({ command, passes: 24 });
    expect(done.status).toBe('completed');
    expect(stamps()).toEqual(saved);
    expect(git('diff')).toBe(patch);
    expect(git('diff', '--check')).toBe('');
    expect(readFileSync('notes.md', 'utf8')).toBe('unfinished notes');
    const check = independent();
    expect(check.status).toBe(0);
    expect(check.stdout).toContain('# pass 24');
    await expect(reconcileRun(done)).resolves.toMatchObject({ complete: true });
    writeFileSync('verify.cjs', '// external change');
    await expect(reconcileRun(done)).resolves.toMatchObject({ complete: false });
  } finally {
    __setCompletionChecks(null);
    __setOutcomeManager(null);
    mind.mockRestore();
    process.chdir(cwd);
    process.env = env;
    rmSync(scratch, { recursive: true, force: true });
  }
}, 60000);
