import { ReviewManager } from '../review/review.manager';
import { EpistemicLedger, __setEpistemicLedger } from '../mind/epistemic.ledger';
import { observeCommandOutcome } from '../mind/outcome.sensor';
import { getTracer } from '../telemetry/trace';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { AgentLoop, type AgentLoopOptions } from '../core/agent.loop';
import type { ChatEvent, LLMProvider } from '../core/llm.provider';
import { readRunCheckpoint } from '../core/run.checkpoint';
import { engineEvents } from '../engine/events';
import { GlobalPrompter } from '../engine/prompter';
import * as selfModel from '../mind/self.model';
import { CompletionChecks, __setCompletionChecks } from '../outcome/completion.check';
import { OutcomeManager, __setOutcomeManager } from '../outcome/outcome.manager';
import { HeadlessSession } from '../protocol/headless.session';
import { requestedVerificationCommand, trackTurnEvidence } from '../protocol/turn.evidence';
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
  ['Please run npm run lint.', 'npm run lint'],
  ['Please do not run npm run lint.', undefined],
  ['Fix calc.cjs. Run node verify.cjs.', 'node verify.cjs'],
  ['Explain when to run `npm test`.', undefined],
  ['Fix calc.cjs. Do not run `npm test`.', undefined],
  ['Run `npm test` and run `npm run build`.', undefined],
])('recognizes one explicit supported verification directive in %s', (input, command) => {
  expect(requestedVerificationCommand(input)).toBe(command);
});

test('a requested check without an edit gets one reminder and requires a result', () => {
  const evidence = trackTurnEvidence(Date.now(), [], requested);
  try {
    expect(evidence.verificationContinuation()).toContain(requested);
    expect(evidence.verificationContinuation()).toBeUndefined();
    expect(evidence.report()?.incomplete).toBe(true);
    engineEvents.emit('review_change', { file: 'checkout.cjs' });
    expect(evidence.verificationContinuation()).toBeUndefined();
    engineEvents.emit('review_evidence', { command: requested, ok: true });
    expect(evidence.report()?.incomplete).toBe(false);
  } finally { evidence.dispose(); }
});

test('a check before the edit and a denied attempt cannot complete the run or trigger another attempt', () => {
  const evidence = trackTurnEvidence(Date.now(), [], requested);
  try {
    const check = { toolName: 'BashTool', input: JSON.stringify({ command: requested }) };
    engineEvents.emit('tool_call', check);
    engineEvents.emit('review_evidence', { command: requested, ok: true });
    engineEvents.emit('review_change', { file: 'calc.cjs' });
    engineEvents.emit('tool_call', check);
    engineEvents.emit('tool_call_result', { ...check, status: 'error', outcome: 'blocked', output: 'Permission denied' });
    expect(evidence.verificationContinuation()).toBeUndefined();
    expect(evidence.report()).toMatchObject({ incomplete: true, pendingCheck: requested,
      text: expect.stringContaining('blocked or declined') });
  } finally { evidence.dispose(); }
});

test('a rejected early draft does not consume the verification attempt for later edits', () => {
  const evidence = trackTurnEvidence(Date.now(), [], requested);
  try {
    engineEvents.emit('tool_call', { toolName: 'BashTool', input: JSON.stringify({ command: requested, timeout: 'invalid' }) });
    engineEvents.emit('review_change', { file: 'calc.cjs' });
    expect(evidence.verificationContinuation()).toContain(requested);
    expect(evidence.verificationContinuation()).toBeUndefined();
  } finally { evidence.dispose(); }
});

test.each(['plain folder', 'empty Git index'])('a project with %s can edit an existing file with ordinary approval and answer the follow-up without tools', async disposition => {
  const previousCwd = process.cwd();
  const scratch = realpathSync(mkdtempSync(path.join(tmpdir(), 'bimax-folder-edit-')));
  const root = path.join(scratch, 'project');
  mkdirSync(root);
  const file = path.join(root, 'hello.py');
  const other = path.join(root, 'notes.txt');
  const checkpoint = path.join(scratch, 'run.json');
  const env = jest.replaceProperty(process, 'env', { ...process.env, BIMAX_DESKTOP_RUN_CHECKPOINT: checkpoint, BIMAX_THREAD_ROOT: root });
  const getMindRoot = jest.spyOn(selfModel, 'mindSingletonRoot').mockReturnValue(root);
  const reviewPlan = jest.spyOn(GlobalPrompter, 'ask');
  const seen: string[] = [];
  const errors: string[] = [];
  const effects: { status: string; output: string }[] = [];
  const onResult = (effect: { status: string; output: string }) => effects.push(effect);
  const onMessage = ({ role, content }: { role: string; content: string }) => {
    if (role === 'assistant') seen.push(content);
    if (role === 'system' && content.includes('Turn failed:')) errors.push(content);
  };
  engineEvents.on('message', onMessage);
  engineEvents.on('tool_call_result', onResult);
  try {
    process.chdir(root);
    __setCompletionChecks(new CompletionChecks({ sessionId: () => 'folder-edit', directory: () => scratch }));
    __setOutcomeManager(new OutcomeManager());
    if (disposition === 'empty Git index') execFileSync('git', ['init', '-q']);
    writeFileSync(file, 'print("Hello, World!")\n');
    writeFileSync(other, 'Keep this note.\n');
    const allow = jest.fn(async () => expect(readFileSync(file, 'utf8')).toBe('print("Hello, World!")\n'));
    const tools = new ToolRegistry();
    tools.register(createReadFileTool({ approveTaskExecution: async () => {} }));
    tools.register(createEditFileTool({ approveTaskExecution: allow }));
    let round = 0;
    const llm = {
      userModel: 'selected-model', liteModel: 'selected-model',
      async *chat(_messages, options) {
        expect(options.tools?.map(tool => tool.name)).toContain('EditFileTool');
        expect(options.tools?.map(tool => tool.name)).not.toContain('PlanProjectRepair');
        if (round === 0) {
          yield { type: 'tool_call', id: 'read-greeting', name: 'ReadFileTool', args: '{"path":"hello.py"}' };
        } else if (round === 1) {
          yield { type: 'tool_call', id: 'edit-greeting', name: 'EditFileTool',
            args: JSON.stringify({ path: 'hello.py', oldString: 'Hello, World!', newString: 'Hello Sid!' }) };
        } else yield { type: 'token', text: 'Updated the greeting.' };
        round++;
        yield { type: 'done' };
      },
    } satisfies LLMProvider & { userModel: string; liteModel: string };
    const loop = new AgentLoop(llm, tools, null as any);
    const converse = jest.fn(async (_query: string, onToken: (token: string) => void) => { onToken('Yes, I updated the greeting.'); });
    const persona = {
      messages: [],
      converse,
      async execute(query: string, onToken: (token: string) => void, options: AgentLoopOptions) {
        for await (const token of loop.execute([{ role: 'user', content: query }], 'Coding assistant.', options, { cwd: root })) onToken(token);
      },
    };
    const session = new HeadlessSession({
      personas: { bimax: persona as any }, graphStore: {} as any,
      options: { llmAdapter: llm, maxToolIterations: 6 },
    });
    await session.dispatch('make it hello sid', undefined, undefined, 'edit');
    expect(round).toBe(3);
    expect(errors).toEqual([]);
    expect(effects).toEqual([
      expect.objectContaining({ toolName: 'ReadFileTool', status: 'success' }),
      expect.objectContaining({ toolName: 'EditFileTool', status: 'success' }),
    ]);
    expect(readFileSync(file, 'utf8')).toBe('print("Hello Sid!")\n');
    expect(allow).toHaveBeenCalledTimes(1);
    expect(reviewPlan).not.toHaveBeenCalled();
    expect(readRunCheckpoint(checkpoint, root)).toMatchObject({ id: 'edit', status: 'completed',
      steps: [expect.objectContaining({ kind: 'edit', state: 'finished' })] });
    await session.dispatch('did you change it ?', undefined, undefined, 'status');
    expect(converse).toHaveBeenCalledWith('did you change it ?', expect.any(Function),
      expect.objectContaining({ actionStatus: true, useLite: false }));
    expect(seen).toEqual(['Updated the greeting.', 'Yes, I updated the greeting.']);
    expect(allow).toHaveBeenCalledTimes(1);
    expect(readFileSync(other, 'utf8')).toBe('Keep this note.\n');
  } finally {
    engineEvents.off('message', onMessage);
    engineEvents.off('tool_call_result', onResult);
    reviewPlan.mockRestore();
    getMindRoot.mockRestore();
    __setCompletionChecks(null);
    __setOutcomeManager(null);
    env.restore();
    process.chdir(previousCwd);
    rmSync(scratch, { recursive: true, force: true });
  }
});

test.each([
  ['native', prompt], ['text', prompt], ['ignored', prompt], ['first pass', prompt], ['omitted check', prompt],
  ['receipt', 'Fix the bug in calc.cjs. Run `node verify.cjs` and report the result.'],
  ['no coverage', 'Fix the bug in calc.cjs. Run `node verify.cjs` and report the result.'],
  ['vague', 'Fix the incorrect total.'],
  ['vague', 'The total seems off. Can you sort it out?'],
  ['vague', 'Could you take a look? We are charging one too many.'],
])(
  'verification is grounded on a dirty repository (%s): %s',
  async (profile, request) => {
    const previousCwd = process.cwd();
    const previousCheckpoint = process.env.BIMAX_DESKTOP_RUN_CHECKPOINT;
    const previousRoot = process.env.BIMAX_THREAD_ROOT;
    const scratch = realpathSync(mkdtempSync(path.join(tmpdir(), 'bimax-required-check-')));
    const root = path.join(scratch, 'repo');
    mkdirSync(root);
    const checkpointFile = path.join(scratch, 'run.json');
    const receiptRequest = profile === 'receipt' || profile === 'no coverage';
    const command = receiptRequest ? 'node verify.cjs'
      : profile === 'vague' ? 'node --test --test-reporter=tap verification.cjs' : requested;
    const firstPass = profile === 'first pass' || profile === 'vague' || receiptRequest;
    const fixture = (name: string) => path.join(root, name);
    const getMindRoot = jest.spyOn(selfModel, 'mindSingletonRoot').mockReturnValue(root);
    const reviewPlan = jest.spyOn(GlobalPrompter, 'ask').mockResolvedValue('Approve plan');
    const messages: string[] = [];
    const capture = ({ role, content }: { role: string; content: string }) => {
      if (role === 'assistant') messages.push(content);
    };
    engineEvents.on('message', capture);
    try {
      process.chdir(root);
      process.env.BIMAX_DESKTOP_RUN_CHECKPOINT = checkpointFile;
      process.env.BIMAX_THREAD_ROOT = root;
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
        async *chat(_messages, options) {
          expect(options.tools?.map(tool => tool.name)).toContain('EditFileTool');
          yield rounds[round++] ?? reply;
          yield { type: 'done' };
        },
      } satisfies LLMProvider & { userModel: string; liteModel: string };
      const loop = new AgentLoop(llm, tools, null as any);
      const persona = {
        messages: [],
        async execute(query: string, onToken: (token: string) => void, options: AgentLoopOptions) {
          for await (const token of loop.execute([{ role: 'user', content: query }], 'Coding assistant.', options, { cwd: root })) onToken(token);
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
      expect(reviewPlan).not.toHaveBeenCalled();
      expect(checkpoint.planApproval).toBeUndefined();
      expect(commands.map(step => step.label)).toEqual(firstPass || profile === 'omitted check' ? [command]
        : profile === 'ignored' ? [smoke] : [smoke, command]);
      expect(commands.every(step => step.exitCode === 0)).toBe(true);
      if (profile === 'receipt') expect(checkpoint.verification?.files).toContain('calc.cjs');
      expect(messages.at(-1)).toContain(profile === 'ignored' ? 'has no result after the latest work'
        : profile === 'vague' ? reply.text : `\`${command}\``);
      expect(checkpoint.status).toBe(profile === 'ignored' ? 'failed' : 'completed');
      expect(checkpoint.pendingCheck).toBe(profile === 'ignored' ? command : undefined);
      if (profile === 'vague') {
        expect(round).toBe(4);
        expect(checkpoint.verification).toMatchObject({ command, passes: 1 });
        expect(execFileSync('git', ['diff', '--name-only'], { encoding: 'utf8' }).trim().split('\n')).toEqual(['calc.cjs', 'user.txt']);
        expect(execFileSync(process.execPath, ['--test', '--test-reporter=tap', 'verification.cjs'], { encoding: 'utf8' })).toContain('# pass 1');
      }
    } finally {
      engineEvents.off('message', capture);
      reviewPlan.mockRestore();
      __setCompletionChecks(null);
      __setOutcomeManager(null);
      getMindRoot.mockRestore();
      process.chdir(previousCwd);
      if (previousCheckpoint === undefined) delete process.env.BIMAX_DESKTOP_RUN_CHECKPOINT;
      else process.env.BIMAX_DESKTOP_RUN_CHECKPOINT = previousCheckpoint;
      if (previousRoot === undefined) delete process.env.BIMAX_THREAD_ROOT;
      else process.env.BIMAX_THREAD_ROOT = previousRoot;
      rmSync(scratch, { recursive: true, force: true });
    }
  },
);

test.each([1, 0])('an explicit LCOV report with %i hit lines bounds the scope of a green root check', hits => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'bimax-coverage-')));
  const mind = jest.spyOn(selfModel, 'mindSingletonRoot').mockReturnValue(root);
  const ledger = new EpistemicLedger(root);
  __setEpistemicLedger(ledger);
  const span = getTracer().startSpan('test_scope');
  try {
    for (const name of ['parser.js', 'formatter.js']) ledger.openClaim('js', 0.9, name);
    const result = observeCommandOutcome(span, {
      command: 'npm test', cwd: root, background: false, exitCode: 0,
      result: JSON.stringify({ stdout: 'SF:parser.js\nLH:' + hits + '\nend_of_record\n' }),
    });
    expect(result).toMatchObject({ ok: true, repoWide: false, coveredFiles: hits ? ['parser.js'] : [] });
    expect(ledger.stats().open).toBe(2 - hits);
  } finally {
    span.end();
    __setEpistemicLedger(null);
    mind.mockRestore();
    rmSync(root, { recursive: true, force: true });
  }
});

test('repeated scoped checks keep file coverage independently of claim settlement, without suffix guesses', () => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'bimax-retry-scope-')));
  const mind = jest.spyOn(selfModel, 'mindSingletonRoot').mockReturnValue(root);
  const ledger = new EpistemicLedger(root);
  __setEpistemicLedger(ledger);
  const span = getTracer().startSpan('scoped_retry');
  const review = new ReviewManager();
  try {
    const file = 'src/parser.js';
    review.onChange({ file, tool: 'EditFileTool' });
    ledger.openClaim('js', 0.9, file);
    const check = (target: string) => {
      const evidence = observeCommandOutcome(span, {
        command: 'npm test', cwd: root, background: false, exitCode: 0,
        result: JSON.stringify({ stdout: 'SF:' + target + '\nLH:1\nend_of_record\n' }),
      })!;
      review.onEvidence({ command: 'npm test', ...evidence });
      return review.snapshot();
    };
    expect(check(file).state).toBe('verified');
    expect(ledger.stats().open).toBe(0);
    expect(check(file).state).toBe('verified');
    expect(check('parser.js').state).toBe('unverified');
    expect(check('other/src/parser.js').state).toBe('unverified');
    expect(check(path.join(root, file)).state).toBe('verified');
    expect(check('../src/parser.js').state).toBe('unverified');
  } finally {
    review.shutdown();
    span.end();
    __setEpistemicLedger(null);
    mind.mockRestore();
    rmSync(root, { recursive: true, force: true });
  }
});
