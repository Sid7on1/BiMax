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
import { engineEvents, type ToolCallEntry } from '../engine/events';
import { GlobalPrompter } from '../engine/prompter';
import * as selfModel from '../mind/self.model';
import { CompletionChecks, __setCompletionChecks } from '../outcome/completion.check';
import { OutcomeManager, __setOutcomeManager } from '../outcome/outcome.manager';
import { HeadlessSession } from '../protocol/headless.session';
import { requestedVerificationCommand, requestedVerificationCommands, trackTurnEvidence } from '../protocol/turn.evidence';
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

test('a green suite cannot hide a separate nonzero exit or expose inline command text', () => {
  const evidence = trackTurnEvidence(Date.now());
  const command = 'node -e "/* private fixture */ process.exit(1)"';
  const emit = (script: string, exitCode: number, extra: object = {}) => engineEvents.emit('tool_call_result',
    { toolName: 'BashTool', input: JSON.stringify({ command: script }), status: 'success', exitCode, ...extra });
  try {
    emit('before edit', 2);
    engineEvents.emit('review_change', { file: 'calc.cjs' });
    emit('background', 2, { commandRunning: true });
    emit('worker', 2, { parentId: 'worker' });
    emit(command, 1);
    emit('node -e "process.exit(0)"', 0);
    emit(smoke, 0);
    engineEvents.emit('review_evidence', { command: smoke, ok: true });
    const report = evidence.report()!;
    expect(report.text).toContain('exited with code 1');
    expect(report.text).not.toContain('private fixture');
    expect(report.text).toContain(smoke);
    expect(report.incomplete).toBe(false);
    expect(evidence.verificationContinuation()).toBeUndefined();
    emit(command, 0);
    expect(evidence.report()?.text).not.toContain('Tool calls');
  } finally { evidence.dispose(); }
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

// Cold CI workers load the real engine. Scope cwd to Jest and pass it explicitly to children
// so a timeout cannot leave the next case inside a deleted project.
const projectCaseTimeout = 30_000;
test.each(['plain folder', 'empty Git index'])('a project with %s can edit an existing file with ordinary approval and answer the follow-up without tools', async disposition => {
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
  const cwd = jest.spyOn(process, 'cwd').mockReturnValue(root);
  try {
    __setCompletionChecks(new CompletionChecks({ sessionId: () => 'folder-edit', directory: () => scratch }));
    __setOutcomeManager(new OutcomeManager());
    if (disposition === 'empty Git index') execFileSync('git', ['init', '-q'], { cwd: root });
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
    cwd.mockRestore();
    rmSync(scratch, { recursive: true, force: true });
  }
}, projectCaseTimeout);

test.each([
  ['wrapped retry', prompt], ['draft', prompt], ['stale draft', prompt],
  ['retry', prompt], ['native', prompt], ['text', prompt], ['ignored', prompt], ['first pass', prompt], ['omitted check', prompt],
  ['receipt', 'Fix the bug in calc.cjs. Run `node verify.cjs` and report the result.'],
  ['no coverage', 'Fix the bug in calc.cjs. Run `node verify.cjs` and report the result.'],
  ['vague', 'Fix the incorrect total.'],
  // These run real Isolated commands. CI runs this suite on macOS as well
  // as Linux, where the production sandbox deliberately refuses this mode.
  ...(process.platform === 'darwin' ? [
    ['partial coverage', 'Fix the incorrect total.'],
    ['supplement', 'Fix the incorrect total.'],
    ['supplement with external edit', 'Fix the incorrect total.'],
  ] : []),
  ['vague', 'The total seems off. Can you sort it out?'],
  ['vague', 'Could you take a look? We are charging one too many.'],
])(
  'verification is grounded on a dirty repository (%s): %s',
  async (profile, request) => {
    const previousCheckpoint = process.env.BIMAX_DESKTOP_RUN_CHECKPOINT;
    const previousRoot = process.env.BIMAX_THREAD_ROOT;
    const scratch = realpathSync(mkdtempSync(path.join(tmpdir(), 'bimax-required-check-')));
    const root = path.join(scratch, 'repo');
    mkdirSync(root);
    const checkpointFile = path.join(scratch, 'run.json');
    const supplemental = profile.startsWith('supplement');
    const external = profile === 'supplement with external edit';
    const extra = 'node -e "console.log(123)"';
    const partial = profile === 'partial coverage' || supplemental;
    const vague = partial || profile === 'vague';
    const isolated = partial ? jest.replaceProperty(process, 'env', { ...process.env, BIMAX_ISOLATED_PROJECT: '1' }) : undefined;
    if (partial) mkdirSync(path.join(scratch, 'scratch'));
    const prefix = partial ? 'function unused() { return 7; }\n' : '';
    const receiptRequest = profile === 'receipt' || profile === 'no coverage';
    const command = receiptRequest ? 'node verify.cjs'
      : vague ? 'node --test --test-reporter=tap verification.cjs' : requested;
    const wrapped = profile === 'wrapped retry';
    const draft = profile.endsWith('draft');
    const firstPass = wrapped || profile === 'retry' || profile === 'first pass' || vague || receiptRequest;
    const fixture = (name: string) => path.join(root, name);
    const getMindRoot = jest.spyOn(selfModel, 'mindSingletonRoot').mockReturnValue(root);
    const reviewPlan = jest.spyOn(GlobalPrompter, 'ask').mockResolvedValue('Approve plan');
    const attempts: ToolCallEntry[] = [];
    const record = (call: ToolCallEntry) => { if (call.toolName === 'BashTool') attempts.push(call); };
    engineEvents.on('tool_call_result', record);
    const messages: string[] = [];
    const capture = ({ role, content }: { role: string; content: string }) => {
      if (role === 'assistant') messages.push(content);
    };
    engineEvents.on('message', capture);
    const cwd = jest.spyOn(process, 'cwd').mockReturnValue(root);
    try {
      process.env.BIMAX_DESKTOP_RUN_CHECKPOINT = checkpointFile;
      process.env.BIMAX_THREAD_ROOT = root;
      __setCompletionChecks(new CompletionChecks({ sessionId: () => 'repair', directory: () => scratch }));
      __setOutcomeManager(new OutcomeManager());
      execFileSync('git', ['init', '-q'], { cwd: root });
      writeFileSync(fixture('calc.cjs'), prefix + 'module.exports = 1 + 1 + 1;\n');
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
      execFileSync('git', ['add', '.'], { cwd: root });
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
      const explanation = { type: 'token', text: 'The extra addend inflated the total. I removed it from the calculation.' } as const;
      const namedCheck: ChatEvent = profile === 'text'
        ? { type: 'token', text: JSON.stringify({ name: 'BashTool', parameters: { command: requested } }) }
        : call('BashTool', { command: wrapped ? command + '; echo "status: $?"' : command }, 'named-check');
      const rounds = [
        ...(profile === 'retry' || wrapped ? [call('BashTool', {
          command: wrapped ? command + ' 2>&1 | tail -20; echo "=== result: ${PIPESTATUS[0]} ==="' : command,
        }, 'baseline')] : []),
        call('ReadFileTool', { path: 'calc.cjs' }),
        call('EditFileTool', { path: 'calc.cjs', oldString: '1 + 1 + 1', newString: '1 + 1' }),
        ...(profile === 'omitted check' || draft ? [] : [firstPass ? namedCheck : call('BashTool', { command: smoke }, 'smoke')]),
        ...(supplemental ? [call('BashTool', {command: extra}, 'extra')]
          : partial ? [call('ReadFileTool', { path: 'calc.cjs' }, 'confirm')] : []),
        draft ? explanation : reply,
        profile === 'ignored' || partial ? reply : namedCheck,
        reply,
      ];
      let round = 0;
      const llm = {
        userModel: 'selected-model', liteModel: 'selected-model',
        async *chat(_messages, options) {
          expect(options.tools?.map(tool => tool.name)).toContain('EditFileTool');
          if (profile === 'stale draft' && round === 3) writeFileSync(fixture('other.txt'), 'external change');
          if (external && round === 4) writeFileSync(fixture('calc.cjs'), 'module.exports = 3;');
          if (partial && round === 5) {
            expect(options.system).toContain('counterexample');
            expect(_messages.filter(m => m.role === 'user')).toHaveLength(1);
            expect(_messages.at(-3)).toMatchObject({ role: 'tool', content: expect.stringContaining('executionGaps') });
            expect(_messages.at(-3)?.content).not.toContain('stdout');
          }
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
      expect(readFileSync(fixture('calc.cjs'), 'utf8')).toBe(external ? 'module.exports = 3;' : prefix + 'module.exports = 1 + 1;\n');
      expect(readFileSync(fixture('user.txt'), 'utf8')).toBe('uncommitted user work\n');
      expect(readFileSync(fixture('scratch.txt'), 'utf8')).toBe('an untracked user file\n');
      expect(reviewPlan).not.toHaveBeenCalled();
      expect(checkpoint.planApproval).toBeUndefined();
      if (supplemental) {
        expect(commands.map(step => step.label)).toEqual([command, extra]);
        expect(commands[0].executionGaps).toEqual(['calc.cjs']);
        expect(commands[1].executionGaps).toBeUndefined();
        expect(checkpoint.verification).toMatchObject({ command, step: commands[0].id, passes: 1 });
        expect(commands[1].supplementalTo).toBe(commands[0].id);
        expect(commands[1].workspaceRevision).toBe(commands[0].workspaceRevision);
        expect(round).toBe(external ? 5 : 6);
        return;
      }
      if (draft) {
        expect(messages.at(-1)?.includes(explanation.text)).toBe(profile === 'draft');
        expect(messages.at(-1)).toContain(reply.text);
        expect(messages.at(-1)).toContain(command);
        expect(checkpoint.status).toBe('completed');
        return;
      }
      if (profile === 'retry' || wrapped) {
        expect(commands.map(step => step.label)).toEqual([command, command]);
        expect(attempts[0].activityId).toBeTruthy();
        expect(attempts[0].exitCode).toBe(1);
        expect(attempts[1]).toMatchObject({ exitCode: 0, recoveredActivityIds: [attempts[0].activityId] });
        expect(messages.at(-1)).toContain(reply.text);
        expect(messages.at(-1)).toContain(command);
        expect(checkpoint.status).toBe('completed');
        return;
      }
      expect(commands.map(step => step.label)).toEqual(firstPass || profile === 'omitted check' ? [command]
        : profile === 'ignored' ? [smoke] : [smoke, command]);
      expect(commands.every(step => step.exitCode === 0)).toBe(true);
      if (profile === 'receipt') expect(checkpoint.verification?.files).toContain('calc.cjs');
      expect(messages.at(-1)).toContain(profile === 'ignored' ? 'has no result after the latest work'
        : vague ? reply.text : `\`${command}\``);
      expect(checkpoint.status).toBe(profile === 'ignored' ? 'failed' : 'completed');
      expect(checkpoint.pendingCheck).toBe(profile === 'ignored' ? command : undefined);
      if (profile === 'ignored') expect(messages.at(-1)).not.toContain(reply.text);
      if (profile === 'first pass' || profile === 'receipt') expect(messages.at(-1)?.split(reply.text)).toHaveLength(2);
      if (vague) {
        expect(round).toBe(partial ? 6 : 4);
        if (partial) {
          expect(messages.at(-1)).toContain('Changed `calc.cjs`.');
          expect(messages.at(-1)).toContain('reported 1 passing test.');
          expect(messages.at(-1)).toContain('left code unexercised in `calc.cjs`');
          expect(commands.at(-1)?.executionGaps).toEqual(['calc.cjs']);
        }
        expect(checkpoint.verification).toMatchObject({ command, passes: 1 });
        expect(execFileSync('git', ['diff', '--name-only'], { cwd: root, encoding: 'utf8' }).trim().split('\n')).toEqual(['calc.cjs', 'user.txt']);
        expect(execFileSync(process.execPath, ['--test', '--test-reporter=tap', 'verification.cjs'], { cwd: root, encoding: 'utf8' })).toContain('# pass 1');
      }
    } finally {
      engineEvents.off('message', capture);
      engineEvents.off('tool_call_result', record);
      reviewPlan.mockRestore();
      __setCompletionChecks(null);
      __setOutcomeManager(null);
      getMindRoot.mockRestore();
      cwd.mockRestore();
      if (previousCheckpoint === undefined) delete process.env.BIMAX_DESKTOP_RUN_CHECKPOINT;
      else process.env.BIMAX_DESKTOP_RUN_CHECKPOINT = previousCheckpoint;
      if (previousRoot === undefined) delete process.env.BIMAX_THREAD_ROOT;
      else process.env.BIMAX_THREAD_ROOT = previousRoot;
      isolated?.restore();
      rmSync(scratch, { recursive: true, force: true });
    }
  },
  projectCaseTimeout,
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

test('a failed explicit check after an edit can trigger one correction and needs fresh proof', () => {
  const evidence = trackTurnEvidence(Date.now(), [], requested);
  try {
    engineEvents.emit('review_change', { file: 'calc.cjs' });
    engineEvents.emit('verification_started', { command: requested });
    engineEvents.emit('review_evidence', { command: requested, ok: false });
    expect(evidence.verificationContinuation()).toContain('failed');
    expect(evidence.verificationContinuation()).toBeUndefined();
    engineEvents.emit('review_change', { file: 'calc.cjs' });
    engineEvents.emit('review_evidence', { command: smoke, ok: true });
    expect(evidence.report()).toMatchObject({ incomplete: true, pendingCheck: requested });
    engineEvents.emit('review_evidence', { command: requested, ok: true });
    expect(evidence.report()?.incomplete).toBe(false);
  } finally { evidence.dispose(); }
});

test('the requested result cannot hide an unrelated failed check, including after another edit', () => {
  const evidence = trackTurnEvidence(Date.now(), ['calc.cjs'], requested);
  try {
    engineEvents.emit('review_evidence', { command: smoke, ok: false });
    engineEvents.emit('review_change', { file: 'calc.cjs' });
    engineEvents.emit('review_evidence', { command: requested, ok: true });
    expect(evidence.report()).toMatchObject({ incomplete: true, text: expect.stringContaining(smoke) });
    expect(evidence.verificationContinuation()).toContain('failed');
    expect(evidence.verificationContinuation()).toBeUndefined();
    engineEvents.emit('review_evidence', { command: smoke, ok: true });
    expect(evidence.report()?.incomplete).toBe(false);
  } finally { evidence.dispose(); }
});

test('a failed result after the missing-check reminder still gets one correction', () => {
  const evidence = trackTurnEvidence(Date.now(), ['calc.cjs'], requested);
  try {
    expect(evidence.verificationContinuation()).toContain(requested);
    engineEvents.emit('review_evidence', { command: requested, ok: false });
    expect(evidence.verificationContinuation()).toContain('failed');
    expect(evidence.verificationContinuation()).toBeUndefined();
  } finally { evidence.dispose(); }
});

test('a newer completion failure supersedes a green check and old snapshots cannot clear it', () => {
  const start = Date.now();
  const evidence = trackTurnEvidence(start, ['calc.cjs'], requested);
  const snapshot = (ok: boolean, offset: number) => engineEvents.emit('completion_check', {
    checkedAt: start + offset, state: ok ? 'passed' : 'failed',
    results: [{ check: { kind: 'command', command: requested }, ok }],
  });
  try {
    engineEvents.emit('review_evidence', { command: requested, ok: true });
    snapshot(false, 2);
    snapshot(true, 1);
    expect(evidence.report()?.incomplete).toBe(true);
    snapshot(true, 3);
    expect(evidence.report()?.incomplete).toBe(false);
  } finally { evidence.dispose(); }
});

test('an opaque retry refused after an edit survives other successful checks without exposing past output', async () => {
  const { FailedVerificationCache } = await import('../core/failed.verification');
  const cwd = mkdtempSync(path.join(tmpdir(), 'bimax-wrapper-'));
  const command = 'npm test';
  const evidence = trackTurnEvidence(Date.now());
  try {
    writeFileSync(path.join(cwd, 'package.json'), JSON.stringify({ scripts: { test: 'node scripts/check.mjs' } }));
    mkdirSync(path.join(cwd, 'scripts'));
    writeFileSync(path.join(cwd, 'scripts/check.mjs'), "import {spawnSync} from 'node:child_process'; spawnSync(process.execPath);");
    const cache = new FailedVerificationCache();
    const first = (await cache.inspect(command, cwd))!;
    await first.beforeLaunch();
    first.record(0, JSON.stringify({ stdout: 'private detail\n# tests 1\n# suites 0\n# pass 0\n# fail 1\n# cancelled 0\n# skipped 0\n# todo 0\n# duration_ms 1' }));
    engineEvents.emit('review_evidence', { command, ok: false });
    engineEvents.emit('review_change', { file: 'src/migrator.mjs' });
    const retry = (await cache.inspect(command, cwd))!;
    expect(retry.refusal?.message).toMatch(/could not confirm/);
    expect(retry.refusal?.message).not.toContain('private detail');
    engineEvents.emit('verification_retry_blocked', { command, reason: retry.refusal!.message });
    engineEvents.emit('review_evidence', { command: 'node scripts/check.mjs', ok: true });
    expect(evidence.verificationContinuation()).toBeUndefined();
    expect(evidence.report()).toMatchObject({ incomplete: true, text: expect.stringContaining('was blocked') });
    expect(evidence.report()?.text).not.toContain('private detail');
    engineEvents.emit('review_evidence', { command, ok: true });
    expect(evidence.report()?.incomplete).toBe(false);
  } finally {
    evidence.dispose();
    rmSync(cwd, { recursive: true, force: true });
  }
});

test('a standalone check that exits before producing a report can be corrected without claiming coverage', async () => {
  const { observeToolOutcome } = await import('../core/tool.outcome.observers');
  const { outcomeOk } = await import('../tools/outcome');
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'bimax-assertions-')));
  const env = jest.replaceProperty(process, 'env', { ...process.env, BIMAX_THREAD_ROOT: root });
  const command = 'node verify.cjs';
  const span = getTracer().startSpan('assertion_result');
  const evidence = trackTurnEvidence(Date.now(), ['unit.cjs'], command);
  const observed = jest.fn();
  engineEvents.on('review_evidence', observed);
  const record = (exitCode: number) => {
    const result = JSON.stringify({ stdout: '', stderr: exitCode ? 'AssertionError' : '' });
    observeToolOutcome({ call: { name: 'BashTool', args: JSON.stringify({ command }), id: String(exitCode) },
      typed: outcomeOk(result, { exitCode, workspaceRevision: 'revision-' + exitCode }), result,
      isError: false, span, durationMs: 1, cwd: root, background: false });
  };
  try {
    record(1);
    expect(evidence.report()?.text).toContain('failed');
    expect(evidence.verificationContinuation()).toContain('failed');
    engineEvents.emit('review_change', { file: 'unit.cjs' });
    record(0);
    expect(observed).toHaveBeenLastCalledWith(expect.objectContaining({ command, ok: true, repoWide: false, settled: 0 }));
    expect(evidence.report()).toMatchObject({ incomplete: false, text: expect.stringContaining('exit code 0') });
    expect(evidence.report()?.text).not.toContain('passing test');
  } finally {
    engineEvents.off('review_evidence', observed);
    evidence.dispose();
    span.end();
    env.restore();
    rmSync(root, { recursive: true, force: true });
  }
});

test.each([
  ['Fix it, then run npm test.', ['npm test']],
  ['Make sure npm test passes.', ['npm test']],
  ['Run `npm test` and run `npm run build`.', ['npm test', 'npm run build']],
  ['Run npm test, npm run lint and npm run typecheck.', ['npm test', 'npm run lint', 'npm run typecheck']],
  ['Fix it and run npm test and npm test.', ['npm test']],
  ['Do not run npm test or npm run lint.', []],
  ['Explain how to make sure npm test passes.', []],
  ['Run `npm test && echo oops`.', []],
  ['Do not run npm test and npm run build.', []],
] as const)('tracks explicit checks without turning prose into commands: %s', (request, commands) => {
  expect(requestedVerificationCommands(request)).toEqual(commands);
});

test('a refusal belongs to its command and never suppresses an unrelated correction', () => {
  const evidence = trackTurnEvidence(Date.now(), ['calc.cjs'], requested);
  try {
    engineEvents.emit('review_evidence', { command: requested, ok: false });
    engineEvents.emit('tool_call_result', { toolName: 'BashTool', input: JSON.stringify({ command: smoke }),
      status: 'error', outcome: 'blocked' });
    expect(evidence.verificationContinuation()).toContain('failed');
    expect(evidence.verificationContinuation()).toBeUndefined();
  } finally { evidence.dispose(); }
});

test('missing checks share a reminder and a late background result from another run cannot satisfy them', () => {
  const evidence = trackTurnEvidence(Date.now(), ['calc.cjs'], [requested, smoke], [], 'current');
  try {
    engineEvents.emit('review_evidence', { command: requested, ok: true, backgroundRunId: 'old' });
    const reminder = evidence.verificationContinuation();
    expect(reminder).toContain(requested);
    expect(reminder).toContain(smoke);
    expect(evidence.verificationContinuation()).toBeUndefined();
    engineEvents.emit('review_evidence', { command: smoke, ok: true, workspaceRevision: 'before' });
    expect(evidence.report()?.pendingCheck).toBe(requested);
    engineEvents.emit('review_evidence', { command: requested, ok: true, workspaceRevision: 'after' });
    expect(evidence.report()).toMatchObject({ pendingCheck: smoke, incomplete: true });
    engineEvents.emit('review_evidence', { command: smoke, ok: true, workspaceRevision: 'after' });
    expect(evidence.report()?.incomplete).toBe(false);
  } finally { evidence.dispose(); }
});
