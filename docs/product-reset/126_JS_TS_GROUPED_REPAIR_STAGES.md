# Reviewable JavaScript and TypeScript repair stages

## Implemented

For ordinary multi-issue repair requests, Bimax can pair tracked JavaScript and
TypeScript sources with a conventional `node:test` file. It reads the tracked test,
its relative source imports, and one level of local dependencies. Discovery runs
no project code. The model selects the files that need changes from that inventory.
The plan lists up to four files per stage, a short goal and one exact foreground test
command. The approved list stays visible in the run timeline after reopening.

The checkpoint allows each approved edit once, in any order inside a stage. The
check can start once all those edits have confirmed hashes. Advancing requires exit
code zero and at least one passing test in the Node TAP summary. Resume verifies
the saved hashes on disk, then admits only the pending work. An ambiguous effect
or a changed saved file goes to Review. Existing single-file checkpoints and
Python unittest plans use the same recovery rules.

## Measured in the signed Mac trial

The ordinary repair prompt described three behavior defects across two ordered
stages. It supplied no filenames or commands. The JavaScript suite failed two
tests on the starting checkout. The TypeScript suite failed one. The signed trial
showed both JavaScript paths and their single check before approval. The checkpoint
contained no tool steps at that point.

After the two JavaScript edits and their passing check were saved, the fixture
held the next model request locally and killed the app process with `SIGKILL`.
Resume kept the same chat, run ID, approved plan and ledger prefix. It read the
pending TypeScript source and test, edited the source once and ran its check once.
Both JavaScript files retained their saved hashes and modification times. The
README draft, untracked draft, test sources, Git index, HEAD and configuration kept
their starting hashes. The reopened timeline displayed three passing tests across
two checks, with two and one passing test on the individual receipts.

| Final signed run with Nemotron 3.5 Super | Provider calls | Total tokens | Elapsed |
|---|---:|---:|---:|
| Send through plan approval | 1 | 865 | 9.37 s |
| Approval through first verified stage | 6 | 45,098 | 16.90 s |
| Crash through Resume click | 0 | 0 | 0.79 s |
| Resume through completed run | 5 | 41,131 | 13.28 s |
| Send through completed run | 12 | 87,094 | 40.36 s |

The final run used Node v24.15.0. Reported tokens include 85,157 input tokens
and 1,937 output tokens. Cached input accounts for 39,024 of the input tokens.
The last model call was for a summary and invoked no tool. Usage excludes the
request deliberately held in the local bridge. That bridge exposed three tools
to the hosted model for the fixture. These timings are one run on this Mac and
include the scripted UI approvals, the crash and the relaunch.

The initial planner exhausted its original 1,024-token limit and returned no
approvable plan. Raising the existing limit to 2,048 let both subsequent live runs
complete. The first successful run exposed an undercount in the timeline headline.
The final run passed with per-command counts and a correct overall count. Across
all three live attempts, the provider reported 23 calls and 157,835 tokens.

Fifty-six focused Jest tests, engine and desktop typechecks, deep strict signature
verification, and the arm64 package gate passed. The grouped-stage regression
failed when the pending-file admission guard was removed. In a disposable copy,
restoring each original source file separately brought back one failing test.
Independent assertions on the repaired fixture also passed.
[Exact diff, checks, timings and usage receipts](evidence/2026-12-07-js-ts-staged-resume.json).

## Spend less on approved Node.js repairs

The smart-context path for approved native Node.js plans uses a shorter repair
prompt and exposes the read, edit and foreground check tools. The project guide
and folder rules still apply. Bimax reads small pending files and their test
through the normal tool path. A saved positive TAP result becomes a short message
for the model, while Review retains the full command output. The last check can
close the run from the checkpoint once all edits and checks are confirmed and
the recorded file hashes still match. It requires no model-written summary.

The before and after builds ran the same repair with Nemotron 3.5 Super on separate
copies of the same dirty tree and with isolated app profiles. Both made the same
three-file diff, passed three tests, and preserved the dirty files, test sources,
Git state and settings. The fixture killed each locally signed app after the first
verified stage. The new build resumed the same run, read only the pending source
and test, executed the TypeScript edit and check once, and stopped at the saved
test result. Both finished with one persisted user instruction.

| Phase | Before calls | After calls | Before tokens | After tokens | Before elapsed | After elapsed |
|---|---:|---:|---:|---:|---:|---:|
| Send through plan approval | 1 | 1 | 1,195 | 1,095 | 11.69 s | 11.05 s |
| Approval through first verified stage | 6 | 3 | 43,909 | 7,549 | 9.83 s | 14.70 s |
| Crash through Resume click | 0 | 0 | 0 | 0 | 0.72 s | 0.71 s |
| Resume through completion | 5 | 2 | 39,259 | 6,246 | 14.47 s | 8.65 s |
| Send through completion | 12 | 6 | 84,363 | 14,890 | 36.73 s | 35.14 s |

Total reported tokens fell 82.4%. Uncached input fell from 43,420 to 13,331
tokens. The baseline reported 39,024 cached input tokens and the new build
reported zero. This pair measures usage and elapsed time, including approvals
and relaunch. It establishes neither typical latency nor billed cost. The first
stage took longer in the new build despite using fewer requests.

Fifty-six focused tests, both typechecks, deep strict signature verification and
the signed package gate passed. The grouped-stage test caught a mutation that
issued a completion receipt even after a previously verified file changed on disk.
The [paired evidence](evidence/2026-12-07-js-ts-repair-economy.json) records the
two signed artifacts, exact diff, per-request usage, ledger and timeline.

## Remaining scope

Record 127 extends the scoped repair path to native Jest and Vitest CLIs.
[Package-runner repair record](127_JEST_VITEST_REPAIR_ECONOMY.md).

The discovery scope is direct Node invocation with native TypeScript support for
the tested syntax. Test-runner wrappers, aliases, transpiler configuration, larger
dependency graphs, and overlapping-stage edits remain **Target**. The signed
recovery case exercised a crash between stages on one Mac. Release and full C01/R01
qualification remain **Target**.

The implementation follows the [frontend plan](04_FRONTEND_PLAN.md),
[model-independent strategy](competitive/04_MODEL_INDEPENDENT_STRATEGY.md),
[evaluation contract](competitive/06_HEAD_TO_HEAD_EVALS.md),
[acceptance gates](08_ACCEPTANCE_GATES.md),
[dirty-repo journey](competitive/examples/C01_DIRTY_REPO_REPAIR.md),
and [recovery journey](competitive/examples/R01_CRASH_AND_PROVIDER_RECOVERY.md).
