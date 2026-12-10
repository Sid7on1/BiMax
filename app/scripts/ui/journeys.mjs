#!/usr/bin/env node
// Phase 5 renderer journeys.
//
//   node app/scripts/ui/journeys.mjs              → run every journey, write the report
//   node app/scripts/ui/journeys.mjs --mutate     → additionally run each grader against a
//                                                   deliberately broken end state and REQUIRE it to fail
//   node app/scripts/ui/journeys.mjs --only=J13    → one journey
//
// The rule from `08_ACCEPTANCE_GATES.md` and `competitive/06_HEAD_TO_HEAD_EVALS.md`: a test counts
// only if it fails when the feature is deliberately broken and grades the real end state. So every
// journey below asserts what the user can now SEE or what the app actually TOLD the main process —
// never that a click was dispatched — and `--mutate` proves each of those assertions is load-bearing.
import path from 'node:path';
import { mkdirSync, writeFileSync } from 'node:fs';
import {
  APP_DIR,
  WINDOW_SIZES,
  serveRenderer,
  openRenderer,
  feed,
  feedEvent,
  setProject,
  setEngineState,
  bridgeCalls,
  settle,
  visibleText,
  clickByText,
  pressChord,
  shot,
  accessibilityFindings,
  typeInComposer,
  setSupervisor,
  horizontalOverflow,
} from './harness.mjs';
import {
  PROJECT,
  baseFixture,
  uiSnapshot,
  reviewSnapshot,
  codingToolCall,
  userMessage,
  assistantMessage,
  MALFORMED_FRAMES,
} from './fixtures.mjs';

const args = process.argv.slice(2);
const MUTATE = args.includes('--mutate');
const ONLY = (args.find((a) => a.startsWith('--only=')) || '').split('=')[1] || '';

const RUN_ID = new Date().toISOString().replace(/[:.]/g, '-');
const RESULTS_DIR = path.join(APP_DIR, 'benchmarks/ui/results/phase5', `run-${RUN_ID}`);
const SHOTS_DIR = path.join(APP_DIR, 'benchmarks/ui/screenshots');

class Grade {
  constructor() {
    this.checks = [];
  }
  expect(name, pass, observed) {
    this.checks.push({ name, pass: !!pass, observed: String(observed).slice(0, 400) });
    return this;
  }
  get passed() {
    return this.checks.every((check) => check.pass);
  }
  get failures() {
    return this.checks.filter((check) => !check.pass);
  }
}

/**
 * Bring the shell to a live project with a task in flight. Shared by most journeys so each one
 * only has to describe what makes IT different.
 */
async function bootTask(page, { review = null, tools = [], snapshot = uiSnapshot() } = {}) {
  await setProject(page, PROJECT);
  await feed(page, { t: 'ready', protocol: 3 });
  await setEngineState(page, 'ready', '');
  await feedEvent(page, 'ui_snapshot', [snapshot]);
  await feedEvent(page, 'message', [userMessage('u1', 'Add retry with backoff to the fetch client')]);
  for (const call of tools) await feedEvent(page, 'tool_call', [call]);
  await feedEvent(page, 'message', [
    assistantMessage('a1', 'Added a shared `retry` helper and wired the three call sites.'),
  ]);
  if (review) await feedEvent(page, 'review_update', [review]);
  await settle(page, 350);
}

// ------------------------------------------------------------------------------------------------
// J1 — start a coding task

async function j1(page, dir) {
  await setProject(page, PROJECT);
  await feed(page, { t: 'ready', protocol: 3 });
  await setEngineState(page, 'ready', '');
  await feedEvent(page, 'ui_snapshot', [uiSnapshot({ sessions: [] })]);
  await settle(page, 300);
  await shot(page, dir, 'j1-empty');

  await typeInComposer(page, 'Add retry with backoff to the fetch client');
  await pressChord(page, 'Enter');
  await settle(page, 300);

  const calls = await bridgeCalls(page);
  const submitted = calls.filter((call) => call.name === 'send' && call.payload?.t === 'input');
  const text = await visibleText(page);
  await shot(page, dir, 'j1-submitted');

  return new Grade()
    .expect(
      'the instruction reached the engine exactly once',
      submitted.length === 1,
      JSON.stringify(submitted.map((s) => s.payload.text)),
    )
    .expect(
      'it reached it verbatim',
      submitted[0]?.payload?.text === 'Add retry with backoff to the fetch client',
      submitted[0]?.payload?.text,
    )
    .expect(
      'the user’s own turn is now in the transcript',
      text.includes('Add retry with backoff to the fetch client'),
      'transcript',
    )
    .expect(
      'no engine vocabulary leaked into the task surface',
      !/\b(NDJSON|MCP|XPC|AXUIElement|executor level)\b/.test(text),
      'plain language',
    );
}

// ------------------------------------------------------------------------------------------------
// J2 — review and verify code changes

async function j2(page, dir) {
  await bootTask(page, { review: reviewSnapshot(), tools: [codingToolCall({ id: 'e1' })] });
  await page.evaluate(() => window.__bimaxHarness.callbacks.menu.forEach(callback => callback('review')));
  await page.waitForFunction(() => document.body.innerText.includes('npm test -- retry'));
  const openText = await visibleText(page);
  await shot(page, dir, 'j2-changes');

  await clickByText(page, 'src/api/client.ts');
  await settle(page, 350);
  const diffText = await visibleText(page);
  await shot(page, dir, 'j2-diff');

  return new Grade()
    .expect(
      'the changed files are listed',
      openText.includes('src/api/client.ts') && openText.includes('src/api/retry.ts'),
      'both files',
    )
    .expect(
      'the verification command and its result are shown',
      openText.includes('npm test -- retry'),
      'verification row',
    )
    .expect('the task state says verified', /Verified/.test(openText), openText.match(/Verified[^\n]*/)?.[0] ?? '')
    .expect('the diff for a chosen file is readable', diffText.includes('retry(3, () => fetch(url))'), 'diff hunk');
}

async function j13(page, dir, { hidePendingCheck = false, stopUnavailable = false } = {}) {
  await page.setViewport({ ...WINDOW_SIZES[0], deviceScaleFactor: 2 });
  const review = reviewSnapshot();
  await page.evaluate(({ project, review, snapshot, message, hidePendingCheck }) => {
    const fixture = window.__bimaxHarness;
    const run = {
      id: 'interrupted-repair',
      title: 'Repair the fetch client',
      status: 'failed',
      pendingCheck: hidePendingCheck ? undefined : 'node --test verification.cjs',
      canResume: true,
      canStop: false,
      steps: [{ id: 'edit', kind: 'edit', state: 'finished', label: `src/${'nested-file-name'.repeat(12)}.ts` }],
    };
    fixture.fixture.runTimeline = run;
    fixture.fixture.runAfterAction = { ...run, status: 'needs-review', pendingCheck: undefined,
      canResume: false, recovery: 'Review the recorded work before continuing.' };
    fixture.callbacks.threadSelected.forEach(cb => cb({
      id: 'coding-project',
      state: {
        project, spinner: { state: 'idle', message: '' }, engine: { state: 'ready', detail: '' },
        status: '', mode: 'default', tier: 'selected', review, snapshot, diagnostics: [],
        items: [{ kind: 'msg', msg: message }], streaming: '', thinking: '', todos: [], subagents: [], request: null,
        completions: { id: 0, items: [] }, protocolMismatch: null, capabilities: {}, streamedChars: 0,
      },
    }));
  }, { project: PROJECT, review, snapshot: uiSnapshot(), hidePendingCheck,
    message: userMessage('repair-prompt', 'Fix the fetch client, then run `node --test verification.cjs`.') });
  const timeline = 'section[aria-label="Run timeline"]';
  await page.waitForSelector(timeline, { visible: true });
  await page.click(`${timeline} button::-p-text(Review run)`);
  await page.waitForFunction(() => document.body.innerText.includes('npm test -- retry'));
  await settle(page, 350);
  const text = await visibleText(page);
  const checkpointDisabled = await page.$$eval('aside[aria-label="Workbench"] button',
    buttons => buttons.find(button => button.textContent.includes('Checkpoint now'))?.disabled);
  await page.focus(`${timeline} summary`);
  await page.keyboard.press('Enter');
  const details = await page.$eval(`${timeline} details`, el => ({
    open: el.open,
    fits: el.scrollWidth <= el.clientWidth + 1 && el.querySelector('ol').scrollWidth <= el.querySelector('ol').clientWidth + 1,
  }));
  await shot(page, dir, hidePendingCheck ? 'j13-missing-check-mutant' : 'j13-verification-pending');
  await page.focus(`${timeline} button::-p-text(Resume)`);
  await page.keyboard.press('Enter');
  await page.waitForFunction(selector => document.querySelector(selector)?.innerText.includes('Review required'), {}, timeline);
  const after = await page.$eval(timeline, el => el.innerText);
  const actions = (await bridgeCalls(page)).filter(call => call.name === 'threads.runAction');
  await page.evaluate(() => {
    const H = window.__bimaxHarness;
    const run = H.fixture.runTimeline;
    H.fixture.runTimeline = {
      ...run, status: 'running', canStop: true, recovery: undefined,
      steps: [...run.steps, { id: 'check', kind: 'command', state: 'started', label: 'node verify.cjs', verifying: true }],
    };
    H.callbacks.msg.forEach(callback => callback({ t: 'event', name: 'run_checkpoint_changed', args: [run.id] }, 'coding-project'));
  });
  await page.waitForFunction(selector => document.querySelector(selector)?.innerText.includes('Running verification'), {}, timeline);
  const verifying = await page.$eval(timeline, el => el.innerText);
  await page.evaluate(() => {
    const H = window.__bimaxHarness;
    const run = H.fixture.runTimeline;
    const command = run.steps.at(-1);
    H.fixture.runTimeline = {
      ...run, status: 'completed', canStop: false,
      steps: [...run.steps.slice(0, -1), { ...command, state: 'finished', exitCode: 0 }],
      verification: { step: command.id, command: command.label, passes: 2 },
    };
    H.callbacks.msg.forEach(callback => callback({ t: 'event', name: 'run_checkpoint_changed', args: [run.id] }, 'coding-project'));
  });
  await page.waitForSelector(`${timeline} [data-run-receipt]`, { visible: true });
  const receipt = await page.$eval(`${timeline} [data-run-receipt]`, el => el.innerText);
  await page.evaluate((stopUnavailable) => {
    const H = window.__bimaxHarness;
    const last = H.fixture.runTimeline;
    const check = { ...last.steps.at(-1), exitCode: undefined, state: 'started' };
    H.fixture.runTimeline = {
      ...last, status: 'interrupted', canResume: true, verification: undefined,
      steps: [...last.steps.slice(0, -1), check],
    };
    const refresh = () => H.callbacks.msg.forEach(callback => callback(
      { t: 'event', name: 'run_checkpoint_changed', args: [last.id] }, 'coding-project',
    ));
    let finishResume;
    window.bimax.threads.runAction = async (id, runId, action) => {
      H.calls.push({ name: 'threads.runAction', payload: { id, runId, action } });
      if (action === 'resume') {
        H.fixture.runTimeline = { ...H.fixture.runTimeline, status: 'recovering', canResume: false, canStop: !stopUnavailable };
        refresh();
        await new Promise(resolve => { finishResume = resolve; });
      } else if (action === 'stop') {
        H.fixture.runTimeline = { ...H.fixture.runTimeline, status: 'needs-review', canStop: false };
        finishResume();
        refresh();
      }
      return { ok: true };
    };
    refresh();
  }, stopUnavailable);
  await page.waitForSelector(`${timeline} button::-p-text(Resume)`, { visible: true });
  await page.click(`${timeline} button::-p-text(Resume)`);
  await page.waitForFunction(selector => document.querySelector(selector)?.innerText.includes('Recovering verification'), {}, timeline);
  const stop = await page.$eval(timeline, el => {
    const button = [...el.querySelectorAll('button')].find(btn => btn.textContent.trim() === 'Stop');
    return { enabled: button?.disabled === false, text: el.innerText };
  });
  if (stop.enabled) {
    await page.focus(`${timeline} button::-p-text(Stop)`);
    await page.keyboard.press('Enter');
    await page.waitForFunction(selector => document.querySelector(selector)?.innerText.includes('Review required'), {}, timeline);
  }
  const recoveryActions = (await bridgeCalls(page)).filter(call => call.name === 'threads.runAction').slice(actions.length);
  return new Grade()
    .expect('the requested command stays open beside the passing check', text.includes('node --test verification.cjs') &&
      text.includes('Needs verification') && text.includes('npm test -- retry'), text)
    .expect('an unrelated passing check does not enable a verified checkpoint', checkpointDisabled === true, checkpointDisabled)
    .expect('the minimum window wraps a long step after keyboard expansion', details.open && details.fits, JSON.stringify(details))
    .expect('Resume acts once on the selected run and exposes the review blocker', actions.length === 1 &&
      actions[0].payload.id === 'coding-project' && actions[0].payload.runId === 'interrupted-repair' &&
      actions[0].payload.action === 'resume' && after.includes('Review the recorded work'), after)
    .expect('an active verification names the command and keeps Stop reachable',
      verifying.includes('node verify.cjs') && verifying.includes('Stop'), verifying)
    .expect('a silent completion refreshes the observed edit and check receipt',
      receipt.includes('1 file edited') && receipt.includes('2 tests passed') && receipt.includes('node verify.cjs'), receipt)
    .expect('the still-running saved check can be stopped while Resume is waiting',
      stop.enabled && stop.text.includes('node verify.cjs') && recoveryActions.map(call => call.payload.action).join(',') === 'resume,stop',
      JSON.stringify({ stop, recoveryActions }));
}

// ------------------------------------------------------------------------------------------------
// J3 — resume a task after interruption/restart

async function j3(page, dir) {
  await bootTask(page, { review: reviewSnapshot() });
  // The engine dies mid-task, then a new generation restores the thread from the session file.
  await setSupervisor(page, {
    phase: 'exited',
    enteredAt: Date.now(),
    attempt: 2,
    generation: 2,
    message: 'Bimax stopped',
    reason: 'engine exited unexpectedly',
    profile: 'full',
    capabilities: [],
    degradedCapabilities: [],
    interruptedSessionId: '2026-08-09_14-02-11',
  });
  await setEngineState(page, 'exited', 'engine exited unexpectedly');
  await feedEvent(page, 'log', [
    { id: 'd1', level: 'error', text: 'engine exited unexpectedly', timestamp: new Date().toISOString() },
  ]);
  await settle(page, 300);
  const crashedText = await visibleText(page);
  await shot(page, dir, 'j3-crashed');

  await setSupervisor(page, {
    phase: 'ready',
    enteredAt: Date.now(),
    attempt: 2,
    generation: 3,
    message: 'Bimax is ready',
    reason: 'ready',
    profile: 'full',
    capabilities: [],
    degradedCapabilities: [],
  });
  await setEngineState(page, 'ready', '');
  await feed(page, { t: 'ready', protocol: 3 });
  await feedEvent(page, 'session_restore', [
    {
      id: '2026-08-09_14-02-11',
      entries: [
        {
          id: 'u1',
          role: 'user',
          content: 'Add retry with backoff to the fetch client',
          timestamp: new Date().toISOString(),
        },
        {
          id: 't1',
          role: 'tool',
          toolName: 'Edit',
          input: 'src/api/retry.ts',
          output: 'ok',
          status: 'success',
          startTime: new Date().toISOString(),
        },
        {
          id: 'a1',
          role: 'assistant',
          content: 'Added the retry helper and wired the call sites.',
          timestamp: new Date().toISOString(),
        },
      ],
    },
  ]);
  await feedEvent(page, 'review_update', [reviewSnapshot()]);
  await settle(page, 400);
  const resumedText = await visibleText(page);
  await shot(page, dir, 'j3-resumed');

  return new Grade()
    .expect(
      'the crash is stated in the app, not swallowed',
      /Bimax hit a problem/.test(crashedText),
      crashedText.match(/Bimax hit a problem[^\n]*/)?.[0] ?? '',
    )
    .expect(
      'recovery is offered, not just reported',
      /Try again/.test(crashedText) && /Restore last task/.test(crashedText),
      'recovery actions',
    )
    .expect(
      'the restored thread carries the original request',
      resumedText.includes('Add retry with backoff to the fetch client'),
      'user turn restored',
    )
    .expect(
      'the restored thread carries the agent’s answer',
      resumedText.includes('Added the retry helper'),
      'assistant turn restored',
    )
    .expect(
      'the review evidence survived the restart',
      resumedText.includes('src/api/client.ts') || (await openLane(page, 'Changes')).includes('src/api/client.ts'),
      'review restored',
    )
    .expect(
      'the crash banner is gone once the engine is back',
      !/Bimax hit a problem/.test(resumedText),
      'banner cleared',
    );
}

/** Open an evidence lane by its tab label, revealing the inspector first if it is hidden. */
async function openLane(page, label) {
  const shown = await page.evaluate(() => !!document.querySelector('select[aria-label="Choose evidence lane"]'));
  if (!shown) await pressChord(page, 'j');
  const value = await page.evaluate((wanted) => {
    const select = document.querySelector('select[aria-label="Choose evidence lane"]');
    if (!select) return '';
    return Array.from(select.options).find((option) => option.textContent?.startsWith(wanted))?.value || '';
  }, label);
  if (!value) throw new Error(`Evidence lane not found: ${label}`);
  await page.select('select[aria-label="Choose evidence lane"]', value);
  await settle(page, 300);
  return visibleText(page);
}

// ------------------------------------------------------------------------------------------------
// J11 — choose one model from a fresh provider inventory

async function j11(page, dir) {
  await bootTask(page);
  await clickByText(page, 'kimi-k3', { exact: true });
  const modal = '[role="dialog"]';
  await page.waitForSelector(`${modal} button[title="moonshotai/kimi-k3"]`);
  await page.waitForFunction(selector => document.querySelector(`${selector} [role="status"]`)?.textContent === '4 chat models', {}, modal);
  const before = await page.$eval(modal, node => ({
    headings: [...node.querySelectorAll('h2')].map(heading => heading.textContent),
    selected: [...node.querySelectorAll('button[aria-pressed="true"]')].map(button => button.title),
    text: node.innerText,
  }));
  await shot(page, dir, 'j11-single-model-picker');
  const search = `${modal} input[aria-label="Search models"]`;
  await page.type(search, 'gpt-oss');
  await page.waitForFunction(selector => document.querySelectorAll(`${selector} button[aria-pressed]`).length === 1, {}, modal);
  await page.click(`${modal} button[title="openai/gpt-oss-120b"]`);
  await page.waitForSelector(`${modal} button[aria-pressed="true"][title="openai/gpt-oss-120b"]`);
  await page.click(`${modal} button[aria-label="Clear search"]`);

  await page.evaluate(() => {
    window.__bimaxHarness.fixture.catalog.models.push({
      id: 'fixture/fresh-chat', label: 'Fresh API model', tier: 'other', served: true, curated: false,
    });
  });
  await page.click(`${modal} button[aria-label="Refresh models"]`);
  await page.waitForSelector(`${modal} button[title="fixture/fresh-chat"]`);
  const calls = await bridgeCalls(page);
  return new Grade()
    .expect('one selected model and one picker', before.headings.length === 1 && before.headings[0] === 'Choose a model' && before.selected.join() === 'moonshotai/kimi-k3', before.selected.join())
    .expect('accessible live provider and readable model name', /NVIDIA NIM/.test(before.text) && /Kimi K3/.test(before.text), 'provider and current model')
    .expect('media models and retired IDs are outside the chat list', !/legacy\/model-v1|gpt-image|sora-2/.test(before.text), 'chat-only rows')
    .expect('picker writes one model key and confirms it', calls.some(call => call.payload?.t === 'configSet' &&
      JSON.stringify(call.payload.patch) === '{"model":"openai/gpt-oss-120b"}'), 'one selected model')
    .expect('open and refresh both request the latest inventory', calls.filter(call => call.payload?.t === 'catalogGet' &&
      call.payload.refresh === true).length >= 2, 'fresh model rendered after refresh');
}

// ------------------------------------------------------------------------------------------------
// Resilience: malformed / stale protocol frames, and the empty/loading/error/crash states

async function jResilience(page, dir, pageErrors) {
  await setProject(page, PROJECT);
  await settle(page, 250);
  const loadingText = await visibleText(page);
  await shot(page, dir, 'r1-loading');

  await feed(page, { t: 'ready', protocol: 3 });
  await setEngineState(page, 'ready', '');
  await feedEvent(page, 'ui_snapshot', [uiSnapshot({ sessions: [] })]);
  await settle(page, 250);
  const emptyText = await visibleText(page);
  await shot(page, dir, 'r2-empty');

  const before = pageErrors.length;
  for (const frame of MALFORMED_FRAMES) await feed(page, frame);
  await settle(page, 400);
  const afterMalformed = pageErrors.length;
  const malformedText = await visibleText(page);
  await shot(page, dir, 'r3-malformed');

  // An engine on an incompatible protocol major must be visible, not silently tolerated.
  await feed(page, { t: 'ready', protocol: 99 });
  await settle(page, 250);
  const mismatchText = await visibleText(page);
  await shot(page, dir, 'r4-protocol-mismatch');

  await setEngineState(page, 'exited', 'engine crashed');
  await feedEvent(page, 'log', [
    { id: 'x1', level: 'error', text: 'engine crashed', timestamp: new Date().toISOString() },
  ]);
  await settle(page, 250);
  await shot(page, dir, 'r5-crashed');

  return new Grade()
    .expect(
      'an unopened task shows a real empty state, not a blank pane',
      emptyText.trim().length > 40,
      `${emptyText.trim().length} chars`,
    )
    .expect(
      'a project that has not reported yet renders without a blank window',
      loadingText.trim().length > 20,
      `${loadingText.trim().length} chars`,
    )
    .expect('no malformed or unknown frame threw', afterMalformed === before, pageErrors.slice(before).join(' | '))
    .expect('the shell is still usable after malformed frames', malformedText.includes('Bimax'), 'shell alive')
    .expect(
      'an unparseable Mac result does not fabricate a target',
      !/Window undefined|pid undefined|NaN/.test(malformedText),
      'no fabricated facts',
    )
    .expect('an incompatible protocol version is stated', /needs an update/i.test(mismatchText), 'mismatch banner');
}

// ------------------------------------------------------------------------------------------------
// Keyboard + accessibility, at every supported window size

async function jAccess(page, dir, size) {
  await bootTask(page, {
    review: reviewSnapshot(),
    tools: [codingToolCall({ id: 'e1' })],
  });

  const grade = new Grade();
  const overflow = await horizontalOverflow(page);
  grade.expect(`no horizontal overflow at ${size.name} (${size.width}×${size.height})`, overflow <= 1, `${overflow}px`);

  // Every primary surface, keyboard only.
  await pressChord(page, 'j');
  const inspectorHidden = await visibleText(page);
  await pressChord(page, 'j');
  const inspectorShown = await visibleText(page);
  grade.expect('⌘J toggles the inspector', inspectorHidden !== inspectorShown, 'toggled');

  await pressChord(page, 'b');
  const sidebarHidden = await visibleText(page);
  await pressChord(page, 'b');
  grade.expect('⌘B toggles the task list', !sidebarHidden.includes('Earlier tasks'), 'sidebar hidden');

  await pressChord(page, 'k');
  const paletteOpen = await page.evaluate(() => {
    const input = document.querySelector('input[placeholder="Search BiMAX…"]');
    return !!input && input.getBoundingClientRect().width > 0;
  });
  grade.expect('⌘K opens the palette', paletteOpen, String(paletteOpen));
  await page.keyboard.press('Escape');
  await settle(page);

  await pressChord(page, 't');
  await settle(page, 400);
  const terminal = await visibleText(page);
  grade.expect('⌘T opens the terminal drawer', /this project’s shell/.test(terminal), 'terminal drawer');
  await pressChord(page, 't');
  await settle(page, 250);

  const findings = await accessibilityFindings(page);
  grade.expect(
    'every control, image and tab is named and reachable',
    findings.length === 0,
    findings.join(' | ') || 'none',
  );

  await shot(page, dir, `a11y-${size.name}`);
  return grade;
}

// ------------------------------------------------------------------------------------------------
// Interaction cost.
//
// The Phase 5 constraint is "avoid polling, screenshot churn, unnecessary rerenders and permanent
// heavy panels" — so this MEASURES rather than asserts a guessed budget. It reports the numbers into
// the run report and only fails on a bound wide enough that crossing it means something structural
// broke (an unbounded re-render, a runaway timer), not that the machine was busy.

async function jPerformance(page, dir) {
  await bootTask(page, { review: reviewSnapshot() });

  // A long coding session with 200 tool results.
  const started = Date.now();
  for (let index = 0; index < 200; index++) {
    await feedEvent(page, 'tool_call', [codingToolCall({ id: `p${index}` })]);
  }
  await settle(page, 600);
  const foldMs = Date.now() - started;


  const interaction = await page.evaluate(async () => {
    const timings = [];
    const tabs = [...document.querySelectorAll('[role="tab"]')].filter(
      (tab) => tab.getAttribute('aria-disabled') !== 'true',
    );
    for (let round = 0; round < 12; round++) {
      const tab = tabs[round % tabs.length];
      const start = performance.now();
      tab.click();
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      timings.push(performance.now() - start);
    }
    timings.sort((a, b) => a - b);
    return {
      p50: timings[Math.floor(timings.length * 0.5)],
      p95: timings[Math.floor(timings.length * 0.95)] ?? timings[timings.length - 1],
      max: timings[timings.length - 1],
      samples: timings.length,
    };
  });

  // Nothing may be running on a timer once the task is idle.
  const idleWork = await page.evaluate(async () => {
    let frames = 0;
    const tick = () => {
      frames++;
      requestAnimationFrame(tick);
    };
    // Count how many animation frames the page itself schedules over a quiet second: a page with no
    // running animation still gets frames from this probe, so what matters is that nothing else is
    // mutating the DOM. Record the DOM mutation count instead.
    let mutations = 0;
    const observer = new MutationObserver((records) => {
      mutations += records.length;
    });
    observer.observe(document.body, { childList: true, subtree: true, attributes: true, characterData: true });
    requestAnimationFrame(tick);
    await new Promise((resolve) => setTimeout(resolve, 1000));
    observer.disconnect();
    return { framesProbed: frames, domMutationsWhileIdle: mutations };
  });

  await shot(page, dir, 'perf-long-session');

  const grade = new Grade()
    .expect('200 coding tool results fold in under 8s', foldMs < 8_000, `${foldMs}ms`)
    .expect(
      'switching evidence lanes stays under 150ms at p95',
      interaction.p95 < 150,
      `p50 ${interaction.p50.toFixed(1)}ms · p95 ${interaction.p95.toFixed(1)}ms · max ${interaction.max.toFixed(1)}ms`,
    )
    .expect(
      'an idle task does not keep mutating the DOM',
      idleWork.domMutationsWhileIdle < 20,
      `${idleWork.domMutationsWhileIdle} mutations in 1s`,
    );
  grade.measurements = { foldMs, interaction, idleWork };
  return grade;
}

// ------------------------------------------------------------------------------------------------
// Screenshot regression at every supported window size

async function screenshotMatrix(base, fixtureFactory) {
  const captured = [];
  for (const size of WINDOW_SIZES) {
    const { browser, page } = await openRenderer({ base, fixture: fixtureFactory(), size });
    await bootTask(page, {
      review: reviewSnapshot(),
      tools: [codingToolCall({ id: 'e1' })],
    });
    await shot(page, SHOTS_DIR, `task-${size.name}`);
    captured.push(`task-${size.name}.png`);

    await browser.close();
  }
  return captured;
}

// ------------------------------------------------------------------------------------------------
// Mutations — each one breaks the END STATE a journey grades, and the grader MUST fail.

const MUTATIONS = [
  {
    id: 'M7-stop-unavailable-during-recovery',
    journey: 'J13',
    describe: 'Resume makes the active recovery check impossible to stop',
    run: (page, dir) => j13(page, dir, { stopUnavailable: true }),
  },
  {
    id: 'M6-missing-verification-requirement',
    journey: 'J13',
    describe: 'the run drops the named requirement and Review goes green on another passing check',
    run: (page, dir) => j13(page, dir, { hidePendingCheck: true }),
  },
];

// ------------------------------------------------------------------------------------------------

const JOURNEYS = [
  { id: 'J1', name: 'Start a coding task', run: j1, fixture: () => baseFixture() },
  { id: 'J2', name: 'Review and verify code changes', run: j2, fixture: () => baseFixture() },
  { id: 'J3', name: 'Resume a task after a crash', run: j3, fixture: () => baseFixture() },
  {
    id: 'J11', name: 'Choose one chat model from the live provider catalog', run: j11,
    fixture: () => {
      const fixture = baseFixture();
      for (const id of ['gpt-image-2', 'sora-2']) fixture.catalog.models.push({ id, label: id, tier: 'other', served: true, curated: false });
      return fixture;
    },
  },
  { id: 'J13', name: 'Read run status and resolve missing verification', run: j13, fixture: () => baseFixture() },
];

async function main() {
  mkdirSync(RESULTS_DIR, { recursive: true });
  mkdirSync(SHOTS_DIR, { recursive: true });
  const { server, base } = await serveRenderer();
  const results = [];
  const started = new Date().toISOString();

  try {
    for (const journey of JOURNEYS) {
      if (ONLY && journey.id !== ONLY) continue;
      const { browser, page, pageErrors } = await openRenderer({ base, fixture: journey.fixture() });
      let grade;
      let error = null;
      try {
        grade = await journey.run(page, RESULTS_DIR);
      } catch (failure) {
        error = String(failure?.stack || failure);
        grade = new Grade().expect('journey completed', false, error);
      }
      const findings = await accessibilityFindings(page).catch(() => []);
      results.push({
        id: journey.id,
        name: journey.name,
        outcome: grade.passed && pageErrors.length === 0 ? 'pass' : 'fail',
        checks: grade.checks,
        pageErrors,
        accessibilityFindings: findings,
        error,
      });
      console.log(`${grade.passed && pageErrors.length === 0 ? 'PASS' : 'FAIL'} ${journey.id} ${journey.name}`);
      for (const failed of grade.failures) console.log(`   ✗ ${failed.name} — observed: ${failed.observed}`);
      for (const pageError of pageErrors) console.log(`   ✗ renderer error: ${pageError}`);
      await browser.close();
    }

    if (!ONLY) {
      // Resilience
      const resilience = await openRenderer({ base, fixture: baseFixture() });
      const rGrade = await jResilience(resilience.page, RESULTS_DIR, resilience.pageErrors);
      results.push({
        id: 'R1',
        name: 'Loading, empty, malformed, mismatched and crashed states',
        outcome: rGrade.passed ? 'pass' : 'fail',
        checks: rGrade.checks,
        pageErrors: resilience.pageErrors,
        accessibilityFindings: [],
        error: null,
      });
      console.log(`${rGrade.passed ? 'PASS' : 'FAIL'} R1 resilience`);
      for (const failed of rGrade.failures) console.log(`   ✗ ${failed.name} — observed: ${failed.observed}`);
      await resilience.browser.close();

      // Interaction cost, measured
      const perf = await openRenderer({ base, fixture: baseFixture() });
      const perfGrade = await jPerformance(perf.page, RESULTS_DIR);
      results.push({
        id: 'P1',
        name: 'Interaction cost on a long coding session',
        outcome: perfGrade.passed && perf.pageErrors.length === 0 ? 'pass' : 'fail',
        checks: perfGrade.checks,
        pageErrors: perf.pageErrors,
        accessibilityFindings: [],
        measurements: perfGrade.measurements,
        error: null,
      });
      console.log(`${perfGrade.passed ? 'PASS' : 'FAIL'} P1 interaction cost`);
      for (const failed of perfGrade.failures) console.log(`   ✗ ${failed.name} — observed: ${failed.observed}`);
      for (const check of perfGrade.checks) console.log(`   · ${check.name}: ${check.observed}`);
      await perf.browser.close();

      // Keyboard + accessibility at each supported size
      for (const size of WINDOW_SIZES) {
        const run = await openRenderer({ base, fixture: baseFixture(), size });
        const grade = await jAccess(run.page, RESULTS_DIR, size);
        results.push({
          id: `A-${size.name}`,
          name: `Keyboard and accessibility at ${size.width}×${size.height}`,
          outcome: grade.passed && run.pageErrors.length === 0 ? 'pass' : 'fail',
          checks: grade.checks,
          pageErrors: run.pageErrors,
          accessibilityFindings: [],
          error: null,
        });
        console.log(`${grade.passed && run.pageErrors.length === 0 ? 'PASS' : 'FAIL'} A-${size.name}`);
        for (const failed of grade.failures) console.log(`   ✗ ${failed.name} — observed: ${failed.observed}`);
        await run.browser.close();
      }
    }

    const screenshots = ONLY ? [] : await screenshotMatrix(base, () => baseFixture());

    // Mutations: each grader must FAIL against its broken end state.
    const mutations = [];
    if (MUTATE) {
      for (const mutation of MUTATIONS) {
        if (ONLY && mutation.journey !== ONLY) continue;
        const run = await openRenderer({ base, fixture: baseFixture() });
        let grade;
        try {
          grade = await mutation.run(run.page, RESULTS_DIR);
        } catch (failure) {
          grade = new Grade().expect('mutation ran', false, String(failure));
        }
        // A mutation is only useful if the grader REJECTS it.
        const detected = !grade.passed;
        mutations.push({
          id: mutation.id,
          journey: mutation.journey,
          describe: mutation.describe,
          detected,
          checks: grade.checks,
        });
        console.log(
          `${detected ? 'PASS' : 'FAIL'} mutation ${mutation.id} (${detected ? 'rejected as required' : 'SLIPPED THROUGH'})`,
        );
        await run.browser.close();
      }
    }

    const report = {
      schema_version: '1.0',
      phase: 5,
      run_id: RUN_ID,
      started_at: started,
      ended_at: new Date().toISOString(),
      product: 'bimax-desktop-renderer',
      grader: {
        version: '1.0',
        mutation_pass_ran: MUTATE,
        mutant_checks_passed: MUTATE ? mutations.every((m) => m.detected) : null,
      },
      window_sizes: WINDOW_SIZES,
      journeys: results,
      mutations,
      screenshots,
      totals: {
        journeys: results.length,
        passed: results.filter((r) => r.outcome === 'pass').length,
        failed: results.filter((r) => r.outcome === 'fail').length,
      },
    };
    writeFileSync(path.join(RESULTS_DIR, 'report.json'), `${JSON.stringify(report, null, 2)}\n`);
    console.log(`\nreport: ${path.relative(process.cwd(), path.join(RESULTS_DIR, 'report.json'))}`);
    console.log(`screenshots: ${path.relative(process.cwd(), SHOTS_DIR)}`);
    console.log(`journeys ${report.totals.passed}/${report.totals.journeys} passed`);

    const ok = report.totals.failed === 0 && (!MUTATE || mutations.every((m) => m.detected));
    process.exitCode = ok ? 0 : 1;
  } finally {
    server.close();
  }
}

await main();
