# Approved Jest and Vitest repair plans

## Implemented

Bimax can discover conventional Jest and Vitest tests from tracked files and
literal local imports. It checks the tracked root manifest for a declared runner
and uses the installed CLI inside the checkout. Explicit test imports identify
the runner in a mixed project. Jest globals can identify a test when Jest is the
only declared runner. Discovery never runs package scripts or downloads a runner.

The person reviews the approved edit paths and one foreground command per stage.
The saved checkpoint requires a successful exit and a complete JSON report for
the selected suite with at least one observed passing assertion. Reports naming
multiple suites, a different file, or an inconsistent passing count do not advance
the stage. The smart-context repair path loads small pending files, sends a shorter
prompt and finishes from the confirmed checks and file hashes. The timeline shows
each observed count. It does not infer source coverage from an import list.

The supported scope uses one root package with a conventional CLI installation.
Workspace aliases, custom runner wrappers, ambiguous filters and broader package
layouts remain **Target**. The two runners still honor their own project test
configuration when the approved command executes.

## Signed before and after

The baseline and optimized bundles share the same runner discovery, approval UI,
ledger and command verification. The baseline keeps the full agent prompt, model
reads and final summary. The optimized build supplies the pending small files,
uses the shorter prompt and closes from the saved results. Comparisons use the
same model, starting tree, user request and test commands within each pair.

Both fresh fixtures started with three failing assertions in two stages. The
driver held the next request after the first check, killed the actual app process
and relaunched the same isolated profile. Bimax continued the original run. Each
edit and each named check ran once. Both builds preserved the README draft,
untracked draft, test inputs, Git index and settings. The three original failures
also returned individually when their respective original sources were restored
in separate copies of the repaired fixtures.

| Fixture and NVIDIA model | Calls before → after | Reported tokens before → after | Elapsed before → after | Resume before → after |
|---|---:|---:|---:|---:|
| Jest 30.2.0 · Nemotron 3.5 Lightning | 11 → 5 | 88,214 → 15,396 | 51.75 → 27.27 s | 23.17 → 9.09 s |
| Jest 30.2.0 · Nemotron 3.5 Super | 15 → 6 | 110,466 → 15,427 | 53.71 → 29.28 s | 16.74 → 12.58 s |
| Vitest 4.0.18 · Nemotron 3.5 Super | 15 → 6 | 110,796 → 15,575 | 44.29 → 22.35 s | 20.63 → 6.86 s |

Both Super pairs used live planning and live repair calls. A live optimized
Lightning run also completed with a live plan. Its first baseline attempt stopped
at the fixture's request limit, and later planning attempts hit the token ceiling
or timeout. The paired Lightning trial replayed the same previously observed
valid plan in both builds, so its rows measure live repair calls with planning
held fixed. The optimized runs ended on the last test command. Vitest/Super and
Jest/Lightning produced exact matching diffs. Jest/Super used equivalent edits
that passed the same tests and independent assertions.

Token savings ranged from 82.5% to 86.0% on the three pairs, using reported totals
that include cached input. The evidence records cached and uncached counts and
the usage of incomplete attempts. The timings include scripted approvals and a
relaunch and describe these runs on one Mac.
[Before and after evidence](evidence/2026-12-08-jest-vitest-repair-economy.json).

Fifty-nine focused tests and both typechecks passed. Removing the suite path
check caused both runner regressions to fail. Deep strict signature and the
arm64 desktop package gate passed in the installed trial app.

The slice follows the [model-independent strategy](competitive/04_MODEL_INDEPENDENT_STRATEGY.md),
[acceptance gates](08_ACCEPTANCE_GATES.md), [evaluation contract](competitive/06_HEAD_TO_HEAD_EVALS.md),
[dirty-repo journey](competitive/examples/C01_DIRTY_REPO_REPAIR.md), and
[recovery journey](competitive/examples/R01_CRASH_AND_PROVIDER_RECOVERY.md).
