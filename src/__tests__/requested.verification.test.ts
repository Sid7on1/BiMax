import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { AgentLoop, type AgentLoopOptions } from '../core/agent.loop';
import type { ChatEvent, LLMProvider } from '../core/llm.provider';
import { readRunCheckpoint } from '../core/run.checkpoint';
import { engineEvents } from '../engine/events';
import * as selfModel from '../mind/self.model';
import { CompletionChecks, __setCompletionChecks } from '../outcome/completion.check';
import { OutcomeManager, __setOutcomeManager } from '../outcome/outcome.manager';
import { HeadlessSession } from '../protocol/headless.session';
import { repositoryTaskIntent, requestsVerificationReceipt, trackTurnEvidence } from '../protocol/turn.evidence';
import { createBashTool } from '../tools/implementations/bash.tool';
import { createEditFileTool } from '../tools/implementations/edit.tool';
import { createReadFileTool } from '../tools/implementations/file.tool';
import { ToolRegistry } from '../tools/tool.registry';

const requested = 'node --test verification.cjs';
const smoke = 'node --test smoke.cjs';
const prompt = `Fix the bug in calc.cjs. Run \`${requested}\`.`;

test.each([
  [prompt, requested],
  ['Run go test ./...', 'go test ./...'],
  ['Fix calc.cjs. Run node verify.cjs.', 'node verify.cjs'],
  ['Explain when to run `npm test`.', undefined],
  ['Fix calc.cjs. Do not run `npm test`.', undefined],
  ['Run `npm test` and run `npm run build`.', undefined],
])('recognizes one explicit supported verification directive in %s', (input, command) => {
  expect(repositoryTaskIntent(input).verificationCommand).toBe(command);
});

test.each([
  ['Fix calc.cjs. Run `node verify.cjs` and report the result.', true],
  ['Fix calc.cjs. Run `node verify.cjs`.', false],
  ['Fix calc.cjs. Run `node verify.cjs` and report the result. Then run the lint suite.', false],
])('recognizes a terminal receipt-only request in %s', (input, expected) => {
  expect(requestsVerificationReceipt(input, 'node verify.cjs')).toBe(expected);
});

test('a check before the edit and a denied attempt cannot complete the run or trigger another attempt', () => {
  const intent = repositoryTaskIntent(prompt);
  const evidence = trackTurnEvidence(Date.now(), [], requested);
  try {
    const check = { toolName: 'BashTool', input: JSON.stringify({ command: requested }) };
    engineEvents.emit('tool_call', check);
    engineEvents.emit('review_evidence', { command: requested, ok: true });
    engineEvents.emit('review_change', { file: 'calc.cjs' });
    engineEvents.emit('tool_call', check);
    engineEvents.emit('tool_call_result', { ...check, status: 'error', output: 'Permission denied' });
    expect(evidence.verificationContinuation()).toBeUndefined();
    expect(evidence.report(intent)).toMatchObject({ incomplete: true, pendingCheck: requested });
  } finally { evidence.dispose(); }
});

test.each(['native', 'text', 'ignored', 'first pass', 'omitted check', 'receipt', 'no coverage'])(
  'verification is grounded on a dirty repository with a %s provider script',
  async profile => {
    const previousCwd = process.cwd();
    const previousCheckpoint = process.env.BIMAX_DESKTOP_RUN_CHECKPOINT;
    const scratch = realpathSync(mkdtempSync(path.join(tmpdir(), 'bimax-required-check-')));
    const root = path.join(scratch, 'repo');
    mkdirSync(root);
    const checkpointFile = path.join(scratch, 'run.json');
    const receiptRequest = profile === 'receipt' || profile === 'no coverage';
    const command = receiptRequest ? 'node verify.cjs' : requested;
    const request = receiptRequest ? 'Fix the bug in calc.cjs. Run `node verify.cjs` and report the result.' : prompt;
    const firstPass = profile === 'first pass' || receiptRequest;
    const fixture = (name: string) => path.join(root, name);
    const getMindRoot = jest.spyOn(selfModel, 'mindSingletonRoot').mockReturnValue(root);
    const messages: string[] = [];
    const capture = ({ role, content }: { role: string; content: string }) => {
      if (role === 'assistant') messages.push(content);
    };
    engineEvents.on('message', capture);
    try {
      process.chdir(root);
      process.env.BIMAX_DESKTOP_RUN_CHECKPOINT = checkpointFile;
      __setCompletionChecks(new CompletionChecks({ sessionId: () => 'repair', directory: () => scratch }));
      __setOutcomeManager(new OutcomeManager());
      execFileSync('git', ['init', '-q']);
      writeFileSync(fixture('calc.cjs'), 'module.exports = 1 + 1 + 1;\n');
      writeFileSync(fixture('user.txt'), 'starting work\n');
      writeFileSync(fixture('verification.cjs'), "require('node:test')('sum', () => require('node:assert/strict').equal(require('./calc.cjs'), 2));");
      if (receiptRequest) {
        const args = ['--test', '--test-reporter=spec'];
        if (profile === 'receipt') args.push('--experimental-test-coverage', '--test-reporter-destination=stdout',
          '--test-reporter=lcov', '--test-reporter-destination=stdout');
        args.push('verification.cjs');
        writeFileSync(fixture('verify.cjs'), `process.exitCode=require('node:child_process').spawnSync(process.execPath,${JSON.stringify(args)},{stdio:'inherit'}).status ?? 1;`);
      }
      writeFileSync(fixture('smoke.cjs'), "require('node:test')('smoke', () => {});");
      execFileSync('git', ['add', '.']);
      writeFileSync(fixture('user.txt'), 'uncommitted user work\n');
      writeFileSync(fixture('scratch.txt'), 'an untracked user file\n');

      const tools = new ToolRegistry();
      const approveTaskExecution = jest.fn(async () => {});
      const governor = { approveTaskExecution };
      tools.register(createReadFileTool(governor));
      tools.register(createEditFileTool(governor));
      tools.register(createBashTool(governor));
      const call = (name: string, args: object, id = name): ChatEvent =>
        ({ type: 'tool_call', id, name, args: JSON.stringify(args) });
      const reply = { type: 'token', text: 'The fix and requested verification are complete.' } as const;
      const namedCheck: ChatEvent = profile === 'text'
        ? { type: 'token', text: JSON.stringify({ name: 'BashTool', parameters: { command: requested } }) }
        : call('BashTool', { command }, 'named-check');
      const rounds = [
        call('ReadFileTool', { path: 'calc.cjs' }),
        call('EditFileTool', { path: 'calc.cjs', oldString: '1 + 1 + 1', newString: '1 + 1' }),
        ...(profile === 'omitted check' ? [] : [firstPass ? namedCheck : call('BashTool', { command: smoke }, 'smoke')]),
        reply,
        profile === 'ignored' ? reply : namedCheck,
        reply,
      ];
      let round = 0;
      const llm = {
        userModel: 'selected-model', liteModel: 'selected-model',
        async *chat() { yield rounds[round++] ?? reply; yield { type: 'done' }; },
      } as unknown as LLMProvider;
      const loop = new AgentLoop(llm, tools, null as any);
      const persona = {
        messages: [],
        async execute(query: string, onToken: (token: string) => void, options: AgentLoopOptions) {
          const repairOptions = receiptRequest ? { ...options, initialRepairFiles: ['calc.cjs'] } : options;
          for await (const token of loop.execute([{ role: 'user', content: query }], 'Coding assistant.', repairOptions, { cwd: root })) onToken(token);
        },
      };
      const session = new HeadlessSession({
        personas: { bimax: persona as any }, graphStore: {} as any,
        options: { llmAdapter: llm, maxToolIterations: 8 },
      });
      await session.dispatch(request, undefined, undefined, 'repair');

      const checkpoint = readRunCheckpoint(checkpointFile, root)!;
      const commands = checkpoint.steps.filter(step => step.kind === 'command');
      expect(checkpoint.steps.filter(step => step.kind === 'edit')).toHaveLength(1);
      expect(readFileSync(fixture('calc.cjs'), 'utf8')).toBe('module.exports = 1 + 1;\n');
      expect(readFileSync(fixture('user.txt'), 'utf8')).toBe('uncommitted user work\n');
      expect(readFileSync(fixture('scratch.txt'), 'utf8')).toBe('an untracked user file\n');
      expect(commands.map(step => step.label)).toEqual(firstPass || profile === 'omitted check' ? [command]
        : profile === 'ignored' ? [smoke] : [smoke, requested]);
      expect(commands.every(step => step.exitCode === 0)).toBe(true);
      if (profile === 'receipt') expect(checkpoint.verification?.files).toContain('calc.cjs');
      const expectedRounds = profile === 'receipt' ? 3 : firstPass ? 4 : profile === 'ignored' || profile === 'omitted check' ? 5 : 6;
      expect(round).toBe(expectedRounds);
      expect(messages.at(-1)).toContain(profile === 'ignored'
        ? `The requested check \`${requested}\` has no result`
        : receiptRequest ? '`node verify.cjs` reported 1 passing test.' : `\`${requested}\` finished with exit code 0.`);
      if (profile === 'receipt') expect(loop.messages.at(-1)?.content).toBe(messages.at(-1));
      expect(checkpoint.status).toBe(profile === 'ignored' ? 'failed' : 'completed');
      expect(checkpoint.pendingCheck).toBe(profile === 'ignored' ? requested : undefined);
    } finally {
      engineEvents.off('message', capture);
      __setCompletionChecks(null);
      __setOutcomeManager(null);
      getMindRoot.mockRestore();
      process.chdir(previousCwd);
      if (previousCheckpoint === undefined) delete process.env.BIMAX_DESKTOP_RUN_CHECKPOINT;
      else process.env.BIMAX_DESKTOP_RUN_CHECKPOINT = previousCheckpoint;
      rmSync(scratch, { recursive: true, force: true });
    }
  },
);
