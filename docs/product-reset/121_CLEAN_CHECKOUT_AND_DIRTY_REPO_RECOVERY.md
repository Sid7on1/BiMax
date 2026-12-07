# 121 — Clean checkout and dirty-repository recovery

## Recorded completion and responsive chat — 2026-12-06

**Implemented and Measured on the installed Mac.** An explicit repository repair
or verification request needs observed work to earn a completed outcome. Empty
model replies and context-budget stops produce failure events. For these repository
tasks, the final reply uses this turn's recorded edits and verification results.
Completion checks reuse a matching foreground result from the same folder when
it is fresh. A later edit invalidates it. A runner-reported pass preserves its
existing Review scope, and the coordinator avoids asking the model to schedule that
same check again.

The signed app repeated the staged Qwen2.5 3B repair in a dirty Bimax checkout.
After the check passed, the fixture disconnected the provider, then returned 503.
The restored provider used the same request. The original chat finished with one
edit, one test command, three passing tests, and zero replayed calls. The final
reply named `node verify.cjs` and the runner-reported file. A separate turn in
the same fixture deliberately returned a false success claim with no tool calls.
Bimax reported that no tools ran and stored a failed outcome.

The same Mac window fixture checked chat widths of 720, 940 and 1180 CSS pixels.
User and assistant text reflowed inside the chat pane. Long fenced lines scrolled
inside their code blocks. The inspector was open at the two narrower widths.
The inspector minimum now shrinks with the window so the three panes fit at the
native minimum width.

The engine typecheck, 42 focused tests, package gates and strict signature passed.
All 923 checked profile files matched across replacement. Recorded evidence is
retained in `verified-turn.Hveaep`. [Acceptance gates](08_ACCEPTANCE_GATES.md),
[C01](competitive/examples/C01_DIRTY_REPO_REPAIR.md),
[R01](competitive/examples/R01_CRASH_AND_PROVIDER_RECOVERY.md) and the
[frontend plan](04_FRONTEND_PLAN.md) guided the run.
Cross-model recovery, physical phone rendering and full R01 remain **Target**.

## Live-model dirty-repository provider interruption — 2026-12-06

**Measured for a staged 3B local recovery case.** The installed signed app opened a
sparse clone of Bimax at `e99f099`. The fixture seeded a one-line
`countOccurrences` defect and a separate unfinished README edit. The baseline
failed one of three tests. Real Qwen2.5 3B output chose the edit and the test command.
The fixture exposed the installed app's read, edit and shell tools in stages. The
app ran them and collected the real exit status and coverage. The provider bridge
disconnected the first request after successful verification, returned 503 on the
next, then forwarded the same request to the restored provider. It supplied the
observed test summary from the full tool output and exposed all three tools again.

The original conversation and engine session completed, with one edit and one
verification command, all three tests passing, and no repeated tool call after the
interruption. The exact source bytes, dirty README, test bytes, Git HEAD and isolated
model configuration matched their respective expected states. Review retained the
three-pass runner report and `src/tools/path.util.ts` as the reported coverage path.
The final reply mixed a passing result with a promise to rerun verification.
Neither the command log nor the saved tool history showed a second execution.

Qwen2.5 0.5B returned no tool call before the outage boundary and the UI recorded
the turn as completed. An unrestricted 3B diagnostic also ended with an off-task
reply before editing. The configured NVIDIA balanced and frontier routes returned
HTTP 403 at preflight. No repository content was sent to either route. The
qualification covers transient automatic recovery after verification, with
unrestricted repair, completion wording, hosted tiers and full R01 still **Target**.

Record `dirt-live.Swq6aV` retains the raw provider and tool events, saved Review,
the exact diff, preflight, earlier invalid fixtures and eight rejected grader
mutations. [C01](competitive/examples/C01_DIRTY_REPO_REPAIR.md),
[R01](competitive/examples/R01_CRASH_AND_PROVIDER_RECOVERY.md),
[model tiers](competitive/04_MODEL_INDEPENDENT_STRATEGY.md), and
[acceptance gates](08_ACCEPTANCE_GATES.md) guided the run.

December 6, 2026. The clean checkout now provisions the pinned public mobile repository under
`.deps/bimax-mobile`. Desktop dependencies resolve through package-relative links. Linux can
omit the macOS-only Liquid Glass dependency, and the Desktop job builds on macOS. The engine job
prepares the linked responder before running its cross-platform tests. The Computer Use route test
uses a checked-in operation schema, and the packaged Mac gate compares it to the native executable's
schema. This removes the need for a macOS native artifact to run the routing unit tests.

The [checkout instructions](../CLOUD_CHECKOUT.md) record the pinned revision and commands.
A disposable macOS checkout with no preinstalled dependency trees completed all three `npm ci`
steps, built the Desktop renderer and linked responder, passed Desktop typecheck, and passed design
preview and motion checks. Engine typecheck and protocol fixture comparisons passed. Engine lint
reported zero errors and 1,871 warnings. A second clean app dependency install requested Linux x64
with lifecycle scripts disabled and omitted the macOS dependency. This checks Linux lockfile
resolution. The clean checkout branch is published for hosted verification in
[draft PR #11](https://github.com/Sid7on1/BiMax/pull/11).

The first hosted macOS build passed. Linux reached Jest and exposed missing Poppler tooling,
a read-only helper stdin race, and Organize test history leaking between fixtures. The workflow
now installs Poppler, the helper only pipes input for writes, and the Organize test starts with
fresh history. Two best-effort write tests use a regular file as their blocked parent directory.
This preserves the error path while avoiding recursive directory creation under Linux `/proc`.
The cross-process spend check locates CI's Bun on `PATH`. Jest, Bun parity and script tests are
separately timed and reported in Actions.

The next Linux run finished Jest with 4,657 passing tests and one failing memory integrity
assertion. Equal metadata could conceal changed legacy note bytes from a delayed backfill.
The mutation path now reloads the stored bytes while holding the write reservation. The
deterministic equal-metadata regression failed against the prior source and the four focused
memory suites passed afterward. [Memory integrity record](102_MEMORY_REPAIRS_AND_BOT_KERNEL.md).

[Hosted Actions run 47651865525](https://github.com/Sid7on1/BiMax/actions/runs/47651865525)
passed both jobs on `0bff49f9`. Linux passed build, lint, protocol, 4,658 Jest tests, 130 Bun
tests, and all three script tests. macOS passed the Desktop build, typecheck, design preview
and motion checks. The branch remains a draft pull request.

## Dirty-repository and crash case

The installed arm64 app ran with a disposable profile, a disposable Git repository and a
deterministic loopback model endpoint. The failing addition tests were reproduced before the fix.
The original run used the actual renderer, preload, worker, edit and shell tools. The exact diff
changed subtraction into addition. The user's dirty README and the tests remained byte-identical.
After all three tests passed, the verification command appended one line to a durable fixture log.
The provider held the following reply so that the test could stop the app process after the
verification effect and before turn completion. The test sent SIGKILL only to the process started
with the disposable profile.

The first restart showed the old engine transcript under a fresh Desktop conversation when using
the existing Recents route. The original durable conversation still held the interrupted input.
Its successful effects were present, and the verification count stayed one. This demonstrated
that an engine transcript restore through Recents is insufficient to qualify same-conversation
recovery. The resumed session inspected the existing diff and verification log. Independent
after-state checks found one verification marker, the expected one-line patch, three passing
tests, the original Git HEAD and identical README, test and fixture config hashes.

Home now lists interrupted project conversations and issues Resume for the original conversation ID.
Opening a recent folder remains a separate action. The recovery gate checks that the original
conversation, its tool evidence and the durable verification marker coexist after Resume. The
production renderer fixture selected the exact interrupted conversation ID through the start
bridge and issued zero fresh-project opens. A separate probe fed the captured snapshot into the
actual ThreadManager. It kept one conversation, selected the original ID and sent one engine
resume frame with zero input or steering dispatches. The signed updated app was installed, and
922 real profile files matched byte-for-byte across replacement. The native Home Resume click
selected the original conversation ID and engine session. A new read-only inspection completed in that conversation, with no second edit,
verification command or side effect. Independent hashes and Git checks passed again. The Review
pane displayed the exact one-line change but marked it Needs verification. The scripted successful
verification ran through a wrapper command, while Review registered only the earlier direct test
command. The test verifies recovery and no replay for this fixture. Independent live model
judgment, wrapper verification attribution and the provider-outage and orphan-worker portions of
R01 remain **Target**.

## Other checks

The initial broad clean-checkout Jest run passed 4,453 tests and reported two assertion failures
or timeouts plus one suite setup failure. The setup failure was the missing generated operation
schema. The spreadsheet extraction case and one capped filename search failed in the broad run
and passed in isolated reruns. The final focused rerun passed 146 tests. The script suite passed three tests.
The initial broad Jest result was red and prevented the chained Bun and script stages.
A second broad run with the new fixture and two workers passed 4,500 tests and had one
bot-worker timeout. The bot suite then passed all 16 tests in isolation. The linked responder passed all 14 integration cases, and its Desktop adapter
recorded two real engine replies in the integration fixture.

## Guides and gates

[Product reset](README.md), [architecture](05_TARGET_ARCHITECTURE.md),
[frontend plan](04_FRONTEND_PLAN.md), [acceptance gates](08_ACCEPTANCE_GATES.md),
[C01](competitive/examples/C01_DIRTY_REPO_REPAIR.md) and
[R01](competitive/examples/R01_CRASH_AND_PROVIDER_RECOVERY.md).

## Wrapper test results in Review

Review previously classified the fixture's earlier direct test command, then ignored the
successful `node verify.cjs` wrapper. It now recognizes a complete positive Node test summary in
stdout after a successful foreground script exit. Review and the run summary display
**Passing tests reported**. The record carries a pass count and unknown file coverage. It cannot
settle a claim, grant a checkpoint, or supersede a failed verification. Editing the code again
invalidates the headline's freshness. File-level verification still requires scoped runner
evidence, such as executed LCOV paths from a recognized check.

The regression runs a real Node test through a wrapper and the production BashTool and Review
observer. Controls cover nonzero exit, background execution, zero tests, stale evidence and
attempted promotion to a green verdict. Engine and Desktop typechecks, the Desktop build and 101
focused tests passed. Removing report publication in a disposable copy triggered the missing
Review entry assertion. The broader local Node 24.15.0 run passed 4,504 Jest tests. Bun 1.3.14
passed 133 parity tests and Node passed three script tests.

A locally signed arm64 package passed the Desktop package gate and ran the dirty-repository
fixture in a separate Mac profile with the loopback provider. Review showed **Passing tests
reported** and **3 passed · coverage unknown** after the real wrapper finished. Independent disk
checks found the expected one-line addition fix, unchanged Git HEAD and dirty README, and exactly
one verification marker. This fixture preceded replacement of the installed app. It measured
the new Review result and the earlier installed restart measured same-conversation recovery.

Killing the first updated fixture just after Review appeared exposed a second defect. The
debounced writer had not persisted the result, so the restored conversation showed **Needs
verification** even though the marker was still present. Completed results now save before the
Review update, and atomic replacement preserves the prior file if publication is interrupted.
The immediate-load regression failed against the old manager and passed with the fix. The
rebuilt signed bundle passed the package gate and the same forced-exit fixture. Home Resume
reopened the original conversation and Review session with the three-pass report. The provider
recorded one edit and exactly the two original shell calls. Git HEAD, the dirty README and the
single verification marker survived the restart.

The signed Review build was installed under the existing application identity. Its signature,
packaged engine and 76 build files matched the candidate. All 922 profile files matched across
the closed replacement, and the installed process reopened normally.

## Wrapper coverage and installed failure recovery

Review lists the project-relative files the nested Node runner reported executing when a wrapper
writes a complete passing test summary and LCOV to stdout. The LCOV parser accepts only complete
records with positive line hits. Paths must resolve to an existing file inside the project. A
count-only wrapper retains the coverage-unknown label. These reported files carry no claim or
checkpoint authority. A wrapper named after a test runner still follows the wrapper path.

For Node's test runner, the verified fixture invoked this child command inside `verify.cjs`:

```sh
node --test --experimental-test-coverage \
  --test-reporter=spec --test-reporter-destination=stdout \
  --test-reporter=lcov --test-reporter-destination=stdout \
  --test-coverage-exclude='*.test.cjs' sum.test.cjs
```

The previous installed app surfaced the injected 503 in the conversation and incorrectly marked
the turn completed. The engine now emits a terminal failure event after provider retries and
fallback are exhausted. The host records the turn as failed and leaves the explicit next input
as a separate turn. A temporary provider failure that clears during retry still completes normally.

The recovery fixture uses a loopback provider, a temporary app profile and a dirty Git repository.
It counts the actual tool requests and compares Git HEAD, the README, model configuration and the
verification marker. The delegated-worker case stalls the worker's provider request, uses a
nine-second test timeout, checks that the connection closes, and checks that the unchanged Git
worktree is removed. It then submits a read-only follow-up in the original conversation.
An early control without ignore rules retained the checkout because it contained newly written
app metadata. The clean-worktree fixture commits ignore rules for its own Bimax state folders.

The final locally signed app was installed and reopened at `/Applications/Bimax.app`. The engine
and 76 packaged files matched, and all 922 profile files matched across replacement. The four
installed cases ran with disposable profiles:

| Case | Observed result |
|---|---|
| Wrapper coverage | Review displayed `3 passed · 1 reported file` and `sum.cjs`. The saved Review receipt contained the same path. |
| Temporary provider outage | Two 503 responses arrived after the verification. Automatic retry finished the turn in the same session. |
| Sustained provider outage | Three 503 responses exhausted the retries. The turn was marked failed. A read-only follow-up finished in the same session after the provider returned. |
| Stalled delegated worker | The worker timed out, its connection closed, and its unchanged checkout was removed. A read-only follow-up finished in the same session. |

Each case preserved the dirty README and the selected model configuration. The original edit,
verification command and marker each occurred once. Engine and Desktop typechecks and 92
focused tests passed. Removing wrapper classification or the Desktop's failure-event handling
broke the corresponding assertion. Installed recovery with a live provider and orphaned workers
with pending source changes remains Target. [C01](competitive/examples/C01_DIRTY_REPO_REPAIR.md),
[R01](competitive/examples/R01_CRASH_AND_PROVIDER_RECOVERY.md) and [acceptance gates](08_ACCEPTANCE_GATES.md).

## Durable run checkpoints and timeline — 2026-12-06

Bimax for Mac keeps the latest supported repository repair or verification run in a private
checkpoint per project conversation. The engine writes a step before invoking a tool and
records its settled result afterward. Checkpoints retain bounded labels, file hashes for
supported edits, shell exit codes and runner evidence. They omit complete tool arguments and
raw output. A later effect invalidates the earlier verification record. A command without a
confirmed exit, including a background launch, cannot qualify recovery. The existing Terminal
tool and execution ledger behavior is independent of the Desktop checkpoint.

The Desktop timeline binds actions to the current conversation and run, shows step kinds,
recorded exits and unknown outcomes, and connects to the existing Review pane. Stop requests
cancellation through the selected engine. Resume reloads the checkpoint, checks that recorded
edits are still on disk, and can close an interrupted run whose required effects and verification
are already recorded. It reconciles without dispatching a model request, calling a tool or
rerunning a check. If the checkpoint is incomplete or uncertain, the result asks for Review
and a fresh instruction about what remains. Automatic continuation of unfinished work,
multi-file transaction rollback, arbitrary external side effects and full R01 remain Target.

The installed acceptance scope follows the [architecture](05_TARGET_ARCHITECTURE.md),
[frontend plan](04_FRONTEND_PLAN.md), [Mac Buddy vision](vision/BIMAX_MAC_BUDDY_PRODUCT_VISION.md),
[acceptance gates](08_ACCEPTANCE_GATES.md), [C01](competitive/examples/C01_DIRTY_REPO_REPAIR.md)
and [R01](competitive/examples/R01_CRASH_AND_PROVIDER_RECOVERY.md).

**Measured in one final signed-app dirty-repo journey.** An isolated sparse checkout started
with a one-line occurrence-count regression and an unrelated dirty README. A deterministic
loopback model drove one read, one edit and one real wrapper command. The wrapper proved three
passing tests and reported coverage for `src/tools/path.util.ts`. The fixture held the provider's
next response. Stop interrupted the turn while preserving its checkpoint. After quitting and
reopening the app, Resume on the original conversation checked the edited bytes and produced
one recovery receipt. Review retained the exact diff and wrapper result. The protective README,
test and configuration hashes and Git HEAD matched. The shell fixture recorded one start and
one successful exit, and the provider received zero task requests on Resume.

The independent grader rejected eleven corrupted observations. Engine and Desktop typechecks,
43 focused tests, production build and package checks, and strict signature verification passed.
The app replacement preserved 928 checked profile files. The raw installed receipt, checkpoint,
provider requests, verification output and grader are retained in `durable-runs.UHRN1P`.
This fixture covers Stop and relaunch after verification. A process kill during a tool, provider
failover with work remaining, and cross-model recovery still require their own qualification.

## Resume unfinished verification after an app crash — 2026-12-07

For an explicitly requested verification, a supported foreground command keeps its existing
tool approvals, sandbox, project directory and environment. After approval, Bimax durably
binds that command to a one-use verification receipt. A small separate process owns its lifecycle
and publishes a bounded result even if the Desktop process exits. Stop signals the original job
through its private receipt, and the job has a deadline. Resume waits for that job's exit and
reconciles it with the same conversation and completed edit hashes. It never treats a missing
receipt as permission to run the command again. The verification output is transient, private
and removed after a settled receipt is imported.

When the recorded edit is intact and no shell command was attempted, Resume can send the original
instruction back to the engine with the saved facts. The continuation guard refuses further edits
after a confirmed edit, refuses repeated shell work, and allows the first supported pending check
through normal approval. Unknown effects, changed files, untracked shell operations and opaque
tool calls require Review. Existing wrapper output stays runner-reported evidence and does not
earn a broader Review verdict.

The [architecture](05_TARGET_ARCHITECTURE.md), [Mac Buddy vision](vision/BIMAX_MAC_BUDDY_PRODUCT_VISION.md),
[frontend plan](04_FRONTEND_PLAN.md), [acceptance gates](08_ACCEPTANCE_GATES.md),
[C01](competitive/examples/C01_DIRTY_REPO_REPAIR.md) and
[R01](competitive/examples/R01_CRASH_AND_PROVIDER_RECOVERY.md) guide this slice.

**Measured in one final signed-app crash journey.** A loopback provider drove a clean read,
one shell inspection of the existing dirty README, one one-line repair, and a real Node test
wrapper. The fixture killed the Desktop process with SIGKILL while a test was still running.
On relaunch, Resume displayed recovery while the original test PID was still alive. Releasing
the test let that same process finish with three passing tests and one runner-reported file
in Review. Independent markers showed one completed inspection, one verification start and
exit, and no provider request after the crash. The exact repair, dirty README, tests and Git HEAD
matched the expected bytes. The original conversation held one recovery receipt.

The end-state grader rejected 15 corrupted observations. Both typechecks, 57 focused tests,
package checks and deep signature verification passed. The installation preserved 928 checked
profile files. The raw signed-app receipt and grader are in `continue-run.elxGOm`. That journey
tested loss of the Desktop process while a supported verification runs.

## Resume a killed verification process — 2026-12-07

The verification supervisor records an interruption after it observes the command die by signal
and confirms the original process group is gone. The run stops at that step. Resume checks the
recorded edit hashes and submits the exact saved foreground command and timeout through the
normal shell approval and sandbox. The engine checks the edit hashes again after approval.
The retry runs without a model request and gets its own timeline entry linked to the interrupted
attempt. Completed edits and commands stay in the timeline and out of the retry.

A command with a previously recorded exit, a stopped or timed-out command, and an unconfirmed
exit never gain this retry authorization. Lost supervisor receipts, surviving or separately
detached commands, arbitrary tool recovery and full R01 remain Target. Wrapper output in
Review remains runner-reported evidence with its reported file scope.

The [V18 research card](12_ALL_VISION_SECTIONS_RESEARCH_PLAYBOOK.md#v18--safe-file-mutation-pipeline),
[target architecture](05_TARGET_ARCHITECTURE.md), [acceptance gates](08_ACCEPTANCE_GATES.md),
[C01](competitive/examples/C01_DIRTY_REPO_REPAIR.md) and
[R01](competitive/examples/R01_CRASH_AND_PROVIDER_RECOVERY.md) guide this slice. The baseline
treated an observed process death as an unknown exit. The retry requires an exact attempt identity,
an unchanged repair, no previously completed copy of the command and the normal permission gate.
Removing the exact-command guard caused the targeted test to admit the earlier inspection command
and fail. The independent end-state grader rejected 20 altered observations.

**Measured in one final signed macOS arm64 Desktop journey.** A deterministic loopback provider
issued four tool requests for the read, inspection, one-line repair and first Node verification.
The fixture killed the verification process group with `SIGKILL` while the Desktop process and
conversation stayed alive. Resume presented the usual approval for `node verify.cjs`. After
approval, exactly one fresh attempt exited zero and reported three passing tests and one covered
file in Review. The shell markers recorded a single inspection and two verification starts with
one completion. The edit timestamp, dirty README, test files, Git HEAD and provider configuration
matched the expected state. The retry made zero provider requests. The conversation retained one
user message and the timeline showed both attempts. One harness attempt was discarded because it
read the timeline before the renderer had refreshed. One equivalent pre-lint package passed the
same end-state checks during development.

Both typechecks, 87 focused tests including protocol contracts, production bundles, package checks
and deep signature verification passed. Scoped lint reported zero errors and 60 warnings on the
existing code. The installation preserved 928 checked profile files and reused the installed
signed Electron frameworks and native resources. The installed ASAR hash was
`1d077a15cbb6de2cf8846e5a898113bfbf8e1d66ac8175576cce3500434e9f06` and the engine hash was
`0798d4fc6fdaf73bb351804e8264ed79b55db19670b5dcd3b6cc9d717af0a605`. The fixture, raw timelines,
receipts, grader and package checks are in `verification-retry.H1TOPP`.

## Recover verification across a Mac restart — 2026-12-07

The verification checkpoint records the kernel boot session and whether launch was authorized.
Bimax syncs the checkpoint and its directory before allowing the supervisor to start the command.
The supervisor handles shutdown signals by stopping the command group and recording an interruption
when it can prove the group exited. The result and directory are synced. The retry goes through the
ordinary approval and sandbox, with the saved edit hashes checked again after approval.

After a boot change, Resume imports a durable exit, retries a confirmed interruption, or retries
a prepared check that never reached the launch gate. A command past the launch gate with no
trustworthy receipt goes to Review immediately. That includes a check that may have finished just
before shutdown. Reboot alone proves that the old process is gone. The launch phase and receipt
establish what work is safe to do. Older checkpoints without a boot ID retain their existing
receipt recovery path. [Platform source ledger](competitive/08_SOURCE_LEDGER.md).

**Measured with a simulated boot transition in the signed macOS arm64 app.** Three fresh copies of
the same dirty-repo fixture started with a real failing test, one shell inspection and one repair.
The harness terminated the fixture app, changed only the saved boot UUID in its isolated profile,
and opened the same Bimax Thread in the installed app. It independently verified the original edit,
the dirty README, test files, Git HEAD, conversation identity and provider configuration in each run.
A deterministic loopback provider on the fixture's `qwen2.5:3b` route received four initial
requests per run and zero after Resume. All three signed-app attempts were valid.

| Prior verification evidence | Signed-app outcome | Independent verification markers |
| --- | --- | --- |
| The supervisor confirmed termination | After shell approval, Resume retried once. Review reported three passing tests and one file. | Two starts, one successful exit |
| The supervisor died before leaving a receipt | Resume showed Needs review before the old deadline. | One start, zero recorded exits, zero retries |
| The supervisor recorded exit zero | Resume imported three passing tests and one file. | One start, one successful exit, zero retries |

Each case kept one completed inspection and one edit. Both typechecks, 93 focused tests including
protocol contracts, production bundles, local package checks and deep signing verification passed.
Widening the launch gate caused the test to incorrectly retry an unconfirmed command and fail.
The end-state grader rejected 39 altered observations. Scoped lint reported zero errors and six
existing warnings. The install preserved 928 checked profile files. Evidence is in
`reboot-resume.QR13VC`. The app ASAR hash is
`ce88c519580c64e224e3e727aea77d72061891e313fcb6c504ab688890ced0ac` and the engine hash is
`03fa08a10ce91fdcc9d7b1c38ef6e3efeb6754cc85eda991e6523949e140a693`.

[V18](12_ALL_VISION_SECTIONS_RESEARCH_PLAYBOOK.md#v18--safe-file-mutation-pipeline),
[target architecture](05_TARGET_ARCHITECTURE.md), [acceptance gates](08_ACCEPTANCE_GATES.md),
[C01](competitive/examples/C01_DIRTY_REPO_REPAIR.md) and
[R01](competitive/examples/R01_CRASH_AND_PROVIDER_RECOVERY.md) guided the change. The baseline
waited for the old job deadline. The chosen launch gate keeps ambiguous commands out of replay.
Physical restart, sudden power loss, arbitrary shell effect recovery and the full R01 journey
remain Target.

## Concurrent projects under an engine memory budget — 2026-12-07

Bimax saves a submitted project message before requesting an engine. At capacity, the accepted
message retains its input ID and shows that it is waiting for memory. It becomes eligible
automatically when a slot clears or more headroom becomes available. Bimax holds a releasing slot
until its engine exit is confirmed, warms blank project windows only when the queue allows it,
and leaves working engines and open approvals alone. Newly queued starts carry their intent in the
saved chat. A relaunch can dispatch that queue. Messages already marked sent keep the existing
interruption and checkpoint recovery behavior. Restored archives wait for an explicit resume.

The memory admission policy reserves 384 MiB per engine with a four-engine ceiling and targets
512 MiB of system headroom when adding engines. Booting engines reserve space until their
allocations are reflected in the memory reading. One engine remains available as the interactive
floor. These are admission estimates. The OS, engine heap and tool children can give a different
resident footprint. Combined sub-agent workloads and local inference capacity remain Target.

**Measured on this 8 GiB Mac in the signed arm64 app.** A deterministic loopback provider on the
`qwen2.5:3b` fixture route drove six independent dirty repositories. The previous installed build
held three projects in verification and rejected the other three submissions. The final build
held four in verification and saved the other two. Its peak sampled resident memory was 877,808
KiB for the app's main process and 1,941,152 KiB for its process tree, including tool children.
Summed process RSS can count shared pages more than once.

Releasing the first verifier promoted exactly one queued project. The remaining queued project
started automatically after the fixture app was killed and relaunched. Four earlier projects were
interrupted while verifying. Their existing verification processes finished and Resume imported
each receipt with zero further task-model requests. All six repositories finished with one shell
inspection, one edit, and one verification execution each. Each wrapper ran three passing tests.
The dirty READMEs, test files, Git HEADs, provider configuration and original user message IDs matched.

[V01](12_ALL_VISION_SECTIONS_RESEARCH_PLAYBOOK.md#v01--silicon-aware-architecture),
[V03](12_ALL_VISION_SECTIONS_RESEARCH_PLAYBOOK.md#v03--performance-philosophy),
[target architecture](05_TARGET_ARCHITECTURE.md), [acceptance gates](08_ACCEPTANCE_GATES.md),
[C01](competitive/examples/C01_DIRTY_REPO_REPAIR.md) and
[R01](competitive/examples/R01_CRASH_AND_PROVIDER_RECOVERY.md) guide this slice. Both typechecks,
99 focused tests, the production build, package checks and deep signing verification passed.
Scoped lint reported zero errors and ten existing warnings. Removing the drain fence failed the
capacity assertion. The end-state grader rejected 18 altered observations. The installer
preserved 928 checked profile files. The comparison uses one valid baseline and one final signed
journey. An initial baseline was discarded because the fixture context window could not hold the
tool schema. An earlier signed version of the update passed before archive restoration was hardened.
Raw evidence is in `project-capacity.istpZV`.

The installed ASAR hash is `99fb576c6b21e726ef0ba290b2e72c7e98541d095c44a2691ac50e7e365cf792`.
The engine hash is `03fa08a10ce91fdcc9d7b1c38ef6e3efeb6754cc85eda991e6523949e140a693`.
This measures one host and workload. OS memory pressure across diverse workloads, sustained
memory bounds, physical reboot recovery, full R01 and public release remain Target.

## Real-model routing trials on fresh accessor repairs — 2026-12-07

**Measured** on the locally signed installed build with app.asar SHA-256
`99fb576c6b21e726ef0ba290b2e72c7e98541d095c44a2691ac50e7e365cf792`.
Each attempt started with a new Git repository, isolated Mac profile and model configuration,
a failing baseline and a dirty README. The one-file task repaired a first-element accessor.
The two-file task repaired first- and last-element accessors. Both received the same three tools
from the outset, at temperature zero and with a 700-token response cap. The local bridge checked
tool scope. Approval was automated for fixture files and the named verification command.
The model chose tool ordering, file contents and arguments. Each cell has one observation.

| Local route | One-file repair | Two-file repair |
|---|---|---|
| Qwen2.5 0.5B | Failed in 12 s, no tool requests | Failed in 13 s, no tool requests |
| Qwen2.5 3B | Failed in 53 s, two failing test executions | Harness stopped at 224 s, one failing test execution |

Times include isolated app startup. Both 3B first responses batched edits with the initial
reads and proposed replacements for text absent from the files. The two-file run generated
repeated length-limited responses while the files still contained their original defects.
No repair landed. All four retained the expected HEAD, test files and dirty README bytes.
The independent grader executes additional variable-length cases outside the app and checks
targeted changes, protected bytes and the wrapper's on-disk process records. A positive control
passed, and six mutations covering missing/repeated tests, lost protections and broken accessors
were rejected. With zero verified independent repairs, time and cost per verified repair are
undefined. Hosted balanced and frontier credential preflights both returned HTTP 403 on a
generic prompt. Neither received fixture data. The two related fixtures do not establish a
general success rate.

**Routing decision.** Keep autonomous repair routing unqualified on these results. Trial a
read-before-edit rule. Reject an edit based on unseen contents, provide the
actual read result, and suppress an identical failing verification until an input changes.
Evaluate that policy on independent repairs, then compare an accessible stronger route before
selecting defaults. Preserve ambiguity for Review. This is a proposed policy. Raw harnesses,
events, on-disk fixtures and graders are retained locally in `route-trial.UI0Jcx`.

Separately, the matched 3B staged recovery control repaired the original occurrence-counter
fixture. After verification, the bridge dropped the connection and returned HTTP 503 on retry.
Bimax resumed with the same request, one edit and one verification invocation in total,
three tests passed, protected files matched, and the saved Review and reply agreed. The legacy
grader initially rejected an Electron adapter abort logged after the final saved-state observation.
Regrading kept the raw event and allowed only that exact post-final cancellation. All nine
fault injections were rejected, including the same abort during the task. This recovery result
covers staged tool exposure and a scoped prompt on one model.

## Read-before-edit and failed verification reuse — 2026-12-07

**Implemented** in the model tool loop. EditFileTool requires the target path and replacement
anchor from a successful ReadFileTool response available from an earlier model round of the
same run. The loop returns the deferred call to the model before opening an approval or
starting a checkpoint step. The foreground verification path and automatic completion checks
share earlier nonzero exits for identical simple verification commands in the same run when a
bounded Git working-tree observation matches. It samples names, inodes, sizes and change times
of tracked and non-ignored untracked regular files, excluding untracked Bimax runtime data.
Missing Git metadata, unsupported file types or more than 4,096 entries leave retries available.
Ignored inputs and external service or environment changes are outside that observation. A new
user run can retry. The cache stores failures only.

**Measured** on the signed installed build with engine SHA-256
`791f378b29968b5aca9e0f2a52422ff49c974ea6dd33c19e169bfcfa8b6aa794`.
A controlled app journey requested a correct edit in the same response as the first read.
The app deferred it. Three requests for the verification command produced two process exits,
one failure before the edit and one pass after it. The independent grader checked those process
identities, the final source and protected bytes, and rejected four false-pass mutations.

Real Qwen2.5 3B used fresh disposable repositories with the same three tools available together.
On the matched one-file numeric repair, the prior installed build executed the failing command
three times (72 s). The updated build executed it once (51 s) and deferred four edits with
invented anchors. Both left the bug in place. An earlier baseline attempt requested an
out-of-scope background process and was excluded from that comparison. On the two-file task,
the updated build made both correct edits and passed two runner tests and independent numeric
cases in 68 s. It also ran verification once before editing. The strict journey required one
execution after editing, so that case missed its command budget. All dirty READMEs, test files
and Git HEADs matched the initial protected states. These observations qualify the two guards,
while the choice of a default model remains **Target**.

The engine typecheck, 76 focused tests, package checks and deep strict signature verification
passed. Local evidence is in `read-gate.TcuW7F`. The app icon catalog build skipped the Xcode
tool because of the pending Xcode license. The packaged icon file matches the prior install.

## NVIDIA hosted repair routes and held-out paging — 2026-12-07

**Measured** in the same signed installation as the read-before-edit trial. The engine SHA-256
was `791f378b29968b5aca9e0f2a52422ff49c974ea6dd33c19e169bfcfa8b6aa794`. The harness
submitted prompts through the composer in disposable dirty repositories. All models could
request the same read, edit and foreground shell tools. A local bridge authenticated actual
inference at NVIDIA's free development endpoints. Standard comparisons used Bimax's
OpenAI-compatible local preset. A separate Super paging run used its NVIDIA preset through the
same bridge. No personal project was used as the repair fixture.

| Independently graded result | Local Qwen2.5 3B | Nemotron 3.5 Lightning 30B | Nemotron 3.5 Super VL 120B |
|---|---|---|---|
| One-file numeric correction | Unrepaired (prior run) | Tests passed, extra public export | Tests passed, extra public export |
| Two-file numeric correction | Repaired, extra verification (prior run) | Passed (28 s) | Passed (47 s) |
| Held-out one-based paging | Timed out (223 s), command exited 1 | Requested unoffered GlobTool (19 s), stopped | Passed (9 s), repeated on NVIDIA preset (41 s) |

Timings include fixture app launch and approvals and are single observations. The two numeric
fixtures and all protected inputs matched the prior installed test design. The fresh paging
grader independently checked empty lists, partial pages, page sizes 1, 2 and 5, out-of-range
pages and the exported API. Across the trials the protected dirty draft, tests and HEAD
survived. For a pass the grader required the requested edits, preserved API, independently
correct behavior, one successful verification process after editing and saved passing Review
evidence. A Lightning two-file attempt was excluded because the harness rejected a read request
for the fixture root before the tool could respond. Its replacement allowed that read to reach
the real tool. The first Lightning single-file approval was matched manually to the displayed
fixture path after the automation missed its absolute spelling.

In an additional two-file Super run, the bridge dropped the provider connection after the
first edit and returned HTTP 503 on retry. Bimax retried the same request hash, applied only the
remaining edit, ran verification once and saved both passing tests. Total time was 34 s.
A positive copy and six independently mutated copies checked the grader's sensitivity to
added exports, draft changes, duplicate commands, wrong behavior, mismatched recovery hashes
and incorrect saved test counts. Kimi timed out during authenticated preflight and did not
receive a repair score. Billing and representative production latency were unmeasured.

**Routing decision.** Super is the first candidate for a user-selected hosted repair pilot.
Automatic routing remains **Target**. Both hosted routes added the same unnecessary public export
on the single-file task while its tests passed. Qualify preservation of scope on representative
existing projects before promoting the route. Raw redacted results and hash manifest are retained
in `nim-routing.Ld73eR`. The credential gateway exited after testing.

## Module export changes in Review — 2026-12-07

**Implemented** for Bimax's Edit, Write, MultiEdit and SymbolEdit tools in JavaScript and
TypeScript. The engine compares explicit module export names using the pre-write and proposed
source. Existing diff approval summarizes the names before applying the change. Successful
edits publish per-file additions and removals to Review, where they open the file diff
alongside the runner's separate verification result. Reversing a tracked export edit cancels
the corresponding change in Review. The check covers directly declared ECMAScript exports and
common top-level CommonJS assignments in source up to 512 Ki characters. API signature
compatibility, computed exports, wildcard re-exports and mutations outside these tools remain
outside the measured scope.

**Measured** in the locally signed installed app with engine SHA-256
`c8bfdc756f7c90589c42ecad0e616a5a0f204f0a19c900a1cc69ac2c94016eb6`. The controlled provider
replayed the hosted trial's unwanted CommonJS export. Approval displayed `+half` while the
original bytes were still on disk. After approval, the command ran once and passed. Review
showed the added export and passing test together, opened the correct diff, and restored both
facts after the renderer reloaded. The dirty README, tests and Git HEAD matched their original
values. The grader rejected three mutations that removed the recorded export, the saved
verification, or the visible export warning. Both typechecks, 69 focused tests, package checks
and deep strict signature verification passed. Local evidence is in `export-review.wzDohg`.
[C01](competitive/examples/C01_DIRTY_REPO_REPAIR.md), the
[frontend plan](04_FRONTEND_PLAN.md), and the [acceptance gates](08_ACCEPTANCE_GATES.md)
guided the check. Representative hosted pilot coverage remains **Target**.

## Hosted pilot on public packages — 2026-12-07

**Measured** with real Nemotron 3.5 Super VL 120B through the signed app's NVIDIA preset
and an isolated credential bridge. The pilot copied the locally available published
p-limit 3.1.0 and semver 7.8.4 packages, seeded regressions, and preserved a dirty README
in each disposable repository. Approvals applied only to the fixture files and commands.
The model chose the actual edits and verification. Neither project is a production customer
workload.

| Fixture | Repair result | Wall time | Provider-reported tokens |
|---|---|---:|---:|
| p-limit concurrency limit | Restored the exact upstream change. Two wrapper tests passed after one edit and one verification. Independent checks covered FIFO, three concurrency levels and rejection recovery. | 56.7 s | 54,595 |
| semver prerelease compatibility | Fixed both target files and passed three wrapper tests plus independent compatibility checks. Review omitted one changed file that the runner reported covering. | 175.3 s | 162,722 |

After the first semver edit, the bridge injected a disconnect and HTTP 503. The next real
provider response followed the same request hash. Bimax completed the remaining edit and
ran verification once. Protected README, tests, other package files, Git index and HEAD
matched the fixture baselines. An earlier p-limit attempt failed before editing under a
1,100-token reply cap and 32,768-token context configuration. Successful repairs used a
4,096-token bridge reply cap and 65,536-token app context setting. The first semver fixture
seed was corrected after it failed validation before model inference. A subsequent attempt
was stopped by the harness on a read-only shell command outside its original allowlist.
The final semver attempt exposed constrained search and read-only exploration. Times are
individual end-to-end observations. Token counts are provider totals including prompt
tokens. Billing was unmeasured.

The first build's coverage parser scanned only the first 20,000 characters, even though the
foreground shell had retained 33,815 characters of semver runner output. Both changed files
had positive hit counts in the retained LCOV. **Implemented** a shared 50,000-character
foreground shell capture budget for the wrapper coverage scan. The generic diagnostic scan
keeps its separate 20,000-character budget. Wrapper output explicitly marked truncated still
provides no report. Path and file-count limits still apply.

The locally signed replacement passed the semver replay in the installed app. The fixture
replayed the real edit arguments through the app with a fresh dirty repository, injected the
same two provider failures and ran the real Node test process. The previous build showed 12
files and omitted `functions/inc.js`. The replacement rendered 46 reported files, including
both changed paths, with one successful command and no repeated edit. The engine typecheck,
55 focused tests, package checks and deep strict signature verification passed. The replay
grader passed its positive control and rejected six mutations for modified user work, duplicate
verification, dropped evidence, unexpected API changes, a bad repair and incorrect retry
identity. Evidence is retained in `hosted-pilot.dWy1qz`.
[C01](competitive/examples/C01_DIRTY_REPO_REPAIR.md),
[R01](competitive/examples/R01_CRASH_AND_PROVIDER_RECOVERY.md) and the
[acceptance gates](08_ACCEPTANCE_GATES.md) guided the grading.

**Pilot decision:** User-selected Super is viable on these two seeded public package
repairs. Automatic routing and wider distribution remain **Target**. The cost and latency
difference between the tasks makes larger-workload and production budget qualification
necessary before selecting a hosted default.

## Model catalog and focused multi-file repairs — 2026-12-07

**Implemented** a search-first model catalog with persistent role navigation and separate
views for recommendations, models reported by the provider, and unconfirmed availability.
The role rail shows the selected model and applying or read-back status. Exact IDs, model
capabilities, reasoning controls and provider setup remain available. The signed app
exercise opened the catalog, switched to the active provider's model list, checked search
and its empty state, and selected the Vision role. The static browser fixture passed all
six catalog assertions and recorded an overall failure because its CSP blocked a bundled
data URL font.

**Implemented** a focused repair path for smart-context requests that name project source
files and ask for verification. Bimax loads up to four small explicitly named files through
the normal read tool before the first model request, keeps project instructions and the
read-before-edit check, and uses a shorter repair prompt. A successful Node wrapper with
parsed passing tests and LCOV can send a shorter receipt to the model. Review and the run
transcript retain the runner evidence. Unsuccessful or unparsed checks keep their diagnostics.

The paired trials used fresh disposable copies of SemVer 7.8.4 and p-limit 3.1.0 with two
seeded source regressions and an unrelated dirty README in each. The same real hosted
Nemotron 3.5 Super VL 120B, temperature, reply cap, context budget and four-tool allowlist
were used on both builds. The model chose the edits and the requested wrapper invocation.
Independent checks graded the actual fixes and public behavior, protected file hashes, Git
scope and HEAD, edit order and count, wrapper start and exit, and the two changed paths in
Review. The grader rejected missing coverage, loss of the dirty draft, duplicate verification,
and a wrong repair. [C01](competitive/examples/C01_DIRTY_REPO_REPAIR.md), the
[frontend plan](04_FRONTEND_PLAN.md), and the [acceptance gates](08_ACCEPTANCE_GATES.md)
guided the work.

| Fixture and arm | Qualified trials | Repair calls | Provider-reported tokens | Seconds to the single passing check |
|---|---:|---:|---:|---:|
| p-limit, previous installed app | 2/2 | 8, 8 | 70,008, 70,338 | 12.2, 16.3 |
| p-limit, updated installed app | 2/2 | 9, 7 | 60,244, 43,960 | 13.6, 11.0 |
| SemVer, previous installed app | 2/2 | 11, 12 | 136,063, 165,073 | 35.4, 46.0 |
| SemVer, updated installed app | 1/2 | 7 on the qualified run | 75,288 on the qualified run | 32.2 on the qualified run |

The other updated SemVer trial used 12 calls and 199,772 tokens. Its first wrapper run
failed and its second passed after an additional edit. The final code passed independent
assertions, but the run failed the fixture's one-verification requirement. Every final-build
trial preserved unrelated work. An intermediate prefetch candidate passed SemVer at seven
calls and 76,262 tokens, with 59.3 seconds to the passing check. Keep the latency variance
and the failed first SemVer trial in the comparison. A test bridge capped early requests
and returned HTTP 403 before they reached the model. Those runs and the bridge setup errors
are invalid for scoring and remain in the raw record. One catalog exercise produced a
separate auxiliary HTTP 400 after the repair completed. The table counts requests and
provider tokens for the repair itself, with time measured from fixture setup to the saved
verification exit. No provider billing was measured.

The updated builds passed the engine and desktop typechecks, 64 focused Jest tests,
the bundled engine handshake, package checks and macOS deep strict signature validation.
The final bundle was launched from `/Applications/Bimax.app` and signed with Bimax Local
Code Signing. The prior bundle and local evaluation artifacts are in `coding-loop.NMKovC`.
The strongest passing results show reduced model work on these two fixtures. Consistent
latency and first-pass quality across a representative repair suite, as well as clean-Mac
release qualification, remain **Target**.

## Single Mac model picker — 2026-12-07

**Implemented** one searchable chat model picker in the Mac composer. It requests a fresh
inventory from the active provider when opened and when refreshed. The picker shows the
current choice and confirms a change against the model loaded by the engine. It omits
unlisted entries and recognized media generators or other specialized non-chat models.
The Mac engine uses one selection for chat, short replies, image understanding when the
model supports it, auxiliary calls, and delegated work. The provider pool cannot borrow
credentials from another provider. Terminal keeps its own model routing controls.

The optional image and video generation fields live in Settings under Providers & models.
Both start at None. A selection records a model ID and provider in Mac settings for future
generation support. Generic model inventories do not carry a uniform output-modality
field, so the media options use recognized generator ID families from the live inventory.
Executing image or video generation remains **Target**. The
[frontend plan](04_FRONTEND_PLAN.md), [Mac vision](vision/BIMAX_MAC_BUDDY_PRODUCT_VISION.md),
and [acceptance gates](08_ACCEPTANCE_GATES.md) guided the change.

**Measured** on the locally signed installed Mac build. Opening the picker during engine
startup waits for readiness and then reads the current provider inventory. The credentialed
NVIDIA request returned 32 distinct IDs, of which 21 appeared in the chat picker. The signed
loopback fixture made five inventory requests, exposed a new ID on refresh, confirmed that a
greeting used the newly selected model, and saved, reopened, and cleared generation
preferences through Settings. The renderer journey passed, as did both typechecks, 76
focused tests, and the package and strict signature gates. Evidence is retained in
`single-model.NkIM4E`.

## Verification assertions before focused repairs — 2026-12-07

The first SemVer patch restored the comparison but dropped the argument that carried
prerelease numbering in the shorthand call. The run read the Node test launcher before
editing. The test file's shorthand assertions became visible only after the first check
failed. A later source edit restored forwarding and a second verification passed.

**Implemented** read-only prefetch of the named Node check and its literal test inputs.
Focused repairs put these reads into the same tool batch as the named source files and ask
the model to trace the affected inputs before editing. Discovery accepts a bounded,
project-local wrapper with literal `--test` arguments passed to Node, or a directly named
Node test file. It executes no wrapper code and leaves dynamic test discovery to normal
tool navigation. The normal command approval, verification receipts and Review remain
the source of truth for execution. The Mac and Terminal share the repair implementation.
[C01](competitive/examples/C01_DIRTY_REPO_REPAIR.md), the
[model-independent strategy](competitive/04_MODEL_INDEPENDENT_STRATEGY.md), and the
[acceptance gates](08_ACCEPTANCE_GATES.md) guided the check.

**Measured** with the same hosted Nemotron 3.5 Super VL 120B on both signed installed
builds. The fresh SemVer fixture used the shorthand dispatch and inclusive comparison.
The fresh p-limit fixture used active-job reporting and queue reset. Every run used a
disposable copy with a dirty README. The table measures submission through the end of
the single foreground verification.

| Repair | Seconds to pass | Provider calls | Provider-reported tokens |
|---|---:|---:|---:|
| Fresh SemVer shorthand dispatch and inclusive comparison | 111.6 → 51.2 | 13 → 6 | 163,494 → 52,996 |
| Fresh p-limit counts and queue reset | 21.8 → 18.3 | 5 → 4 | 32,709 → 27,267 |
| Original SemVer numbering and strict comparison | 35.3 → 27.8 | 7 → 5 | 75,668 → 42,887 |

All three updated requests already held the test source before the first model call. Each
changed only the two required files, passed the wrapper on its first invocation, passed
independent behavior checks, and preserved the dirty README, other files, index and HEAD.
Review reported both changed files and the observed passing test counts. The grader
rejected a modified draft, a duplicate check, missing coverage and a wrong repair.
The source check, 65 focused Jest tests, bundled engine exchanges, package verification
and deep strict signature passed. Local evidence is in `verification-loop.h6R3UT`.
These paired observations do not qualify general hosted timing or dynamic test discovery.

## Mac token accounting and limits — 2026-12-07

**Implemented** removal of standing capability banners from the chat. Current capability
details are available under Support. Keyword search still works during a retrieval outage.

Settings → Usage & limits tracks provider-reported input and output, cached input and
reasoning subsets, estimated usage, and open reservations. It attributes the totals to
models, chats, recent runs, and activity. Chat and tool rounds, supporting completions,
delegated model calls, remote embeddings and remote reranking all use the shared Mac
profile ledger. It stores counts and routing identifiers. Tracking begins with this build.

The optional UTC daily cap and per-run cap reserve estimated request tokens inside one
SQLite transaction before dispatch. All project workers share the balance. A resumed
checkpoint keeps its run identity. Confirmed provider rejections release the reservation.
An ambiguous interruption without a receipt keeps a conservative amount for admission.
An eventual usage receipt replaces the reservation exactly once. Estimates and actual
usage remain distinct. The frontend plan, model-independent task budget contract, and
[acceptance gates](08_ACCEPTANCE_GATES.md) guided this work.

**Measured** with a signed app and a loopback provider. Two projects used the same ledger,
which matched 193 input and 40 output tokens reported by the provider. Daily and per-run
controls rejected three requests before the provider saw them. Limits and usage survived
app restart. A separate eight-worker reservation race admitted one 60-token request under
a 100-token cap and rejected the other seven. The Support-only warning passed in the
signed app and at two static viewport sizes. That failure and recovery probe retained
the diagnostic detail in Support. Both typechecks, 100 focused tests, bundle and package
checks, and strict local signature verification passed. Two existing conditional cases
were skipped. Evidence is in `token-controls.0JzI4j`.

Public subscription quotas, provider billing reconciliation and cross-device account
enforcement remain **Target**. The Mac ledger is a local budget and reporting control.
