# Stabilization checkpoint · 13 December 2026

## Stabilization closed · UX polish started

The installed Bimax 1.1.0 at `/Applications/Bimax.app` has local CDHash
`b47492b4400fe2ba65ab6d2bc6cc2df090924f0b`. The installed engine passed
three scripted replays with identical diffs to the tested candidate, passing
independent graders and matching workspace receipts. Welcome and Settings
opened in the installed app. No live model ran on this package during handoff.

Earlier Step 5 Preview trials produced three passing final diffs. None of the
three original turns ended with a verified pass on its own. Ledger and migration
needed check-only follow-ups. Recovery hit output limits and a stream timeout.
It required explicit failure feedback to reject messages missing a role or content.
Count assisted outcomes separately from autonomous completions.

Run `node --test benchmarks/autonomy/regressions/false-positives.test.mjs`.
The recovery case checks an exit-zero wrapper with two failures, the captured
partial repair with three passing tests and four missed cases, and the final
correction. Output cutoffs and stale receipts are covered separately in
`agent.loop.output.escalation.test.ts` and `run.checkpoint.test.ts`.

## Earlier Nemotron pass · 13 December

The last live Nemotron run passed all three project checks and one independent
grader (recovery). The ledger accepted zero and miscalculated fractional
amounts. Session migration accepted incomplete records. The two failed
source diffs are preserved under `benchmarks/autonomy/regressions/`.
Run `node --test benchmarks/autonomy/regressions/false-positives.test.mjs`
to confirm each still passes the fixture tests and fails its independent grader.

The subsequent signed update shares the concurrency budget across grouped
reads and coalesces in-flight reads of the same file revision after permission
checks. Bimax 1.1.0 was installed with local CDHash
`cc6c4f90e636049ffc60daf352426a6c60b7f088`. The installed engine matched the
signed candidate on all three scripted loopback runs. All three passed the
project and independent checks with matching receipts. Grouping the scripted
ledger reads reduced tool calls from 12 to 8 with an identical source diff.
The script supplied the edits and grouping. Autonomous selection of groups
and correction of the two live failures remain unverified on this build.

## Local engine results · 13 December

Feature development remains frozen. The engine now retains the task and
corrections together, shares overlapping reads at the same revision, and
releases older tool output under run-budget pressure. Steering stops queued
actions. A failed requested check after an edit can use the existing correction
attempt. Earlier commentary cannot make an empty final answer count as success.

Live Nemotron 3 Ultra ran in disposable headless fixtures with a 250,000-token
limit. These are the latest attempts per task across this pass. Each source
diff was reconstructed, matched to its saved hashes and independently tested.

| Task | Model rounds | Input tokens | Independent result |
| --- | ---: | ---: | --- |
| Semver minor and patch | 7 | 11,989 | Both files corrected |
| Search scope | 14 | 31,600 | One Home suggestion, all drawer matches, reset on close, favorites preserved |
| Minimist aliases | 18 | 116,614 | Leading zeros preserved. Two shell lookups used the wrong directory. |
| Word wrap | 9 | 17,977 | Failed. Empty indentation worked, but null became literal text. |

Minimist initially stopped at the budget limit after 27 tools despite a
passing diff. Its final attempt completed with 17 tools in 94 seconds.
The word-wrap regression passed the visible test and the original grader.
The expanded grader checks the package's original fallback behavior.
All 38 scripted trajectories passed separately, including after enabling
the fixture boundary for direct file tools. The live trials preceded that
benchmark change. The shell sandbox still allows reads outside the fixture.

The final Jest run passed 4,853 tests with three skipped. Bun passed 134
tests in the main suite and 85 in the context suite. All 12 build-script
tests passed. TypeScript passed. ESLint reported 181 warnings and no errors
across the changed TypeScript files.

Across three matched 51-round simulations per version, estimated history
tokens fell from 1,802,041 to 1,119,297. Both edits survived. Median sampled
peak Node RSS fell from 270 to 264 MiB. The call count was fixed by the script.
These results leave long real-project runs, model consistency, self-correction
and desktop memory use open. This pass was not packaged or installed.

## Installed build · 12 December

Bimax 1.1.0 in `/Applications/Bimax.app` passed local signature verification.
Its CDHash was `8115359e726de97b08b65549b1fb6d9810933a87`. The bundled engine
matched the tested build. After Keychain approval, a Quick task with live
Nemotron 3 Ultra 550B A55B read a temporary file and returned the exact random
reference in 8 seconds. Both model requests succeeded. The file was unchanged.

## Earlier mobile trials · 12 December

| Phase | Status | Evidence |
| --- | --- | --- |
| Feature freeze | Active | Stabilization work only |
| Initial reliability fixes | Implemented | 1,208 focused Bimax tests passed across 106 suites |
| Context optimization | Partial | Search input rose from 1.81M to 1.82M tokens. Simple edit input fell from 78K to 63K. |
| Repeated investigation | Partial | First search write moved from call 27 to 16. Adjacent reads and runner retries persisted. |
| Verification and self-correction | Partial | The drawer resets worked and 36 matcher tests passed. Home search was missing and imports broke lint and typechecking. |
| Long-running reliability | Incomplete | Search stopped at the token ceiling after 48 tool calls, including 11 shell calls. |
| Instruction following | Incomplete | The simple edit gave three suggestions when asked for one. Bimax marked it complete. |
| Performance and memory | Partial | Peak sampled process-tree RSS rose from 818 to 996 MiB on search. Rate limits affected timing. |
| Signed local update | Complete | Verified the installed build and live read-only task. |

The coding results were single trials in separate Isolated mobile checkouts
at `87bcf74bf1c632d69a67e2792be95bc99caec1da`. Both passed 28 of 29
regression stages. The [linked renderer check](../app/scripts/verify-mobile-renderer.mjs)
timed out on the Copy selector. No mobile changes were applied to the source.

## Follow-up from the earlier trials

1. Check task completion against the original request. Use independent behavioral
   checks on fresh tasks to catch omissions even when an agent's own tests pass.
2. Investigate workspace dependency resolution and repeated attempts to run
   the same unavailable test runner. Reconcile request counts with saved receipts.
3. Measure tokens, calls, peak memory and completion across unfamiliar projects.
   Separate provider throttling from engine time. Avoid prompt-specific fixes.
