# Model-discovered repair plans

## Implemented

The Jest, Vitest, Node and Python discovery paths remain available. When those
paths cannot produce an approvable plan, the selected model receives a bounded
inventory of tracked paths and two read-only tools. It can find project files,
read the sources and verification documentation, and propose the edits, working
directory and exact argument list. This path uses the repository’s evidence to
choose a command. It adds no runner or project-layout recognizer.

The plan approval shows the edited files, check command, evidence file and the
check’s success requirement. Approval freezes those details. General checks run
as foreground argument vectors in a validated directory through the existing
permission and verification path. The ledger requires a successful exit and,
when the plan specifies one, the exact documented output line. The app reports
that observed evidence as a passed check. Known test runners still report the
test counts from their existing receipts.

Approved general repairs use the compact repair prompt and read, edit and check
tools. Small pending files can be preloaded. The model gets a short successful
check receipt, while the full result stays in the tool transcript. The run ends
from the saved results and verified file hashes. Resume reuses the approved
plan and admits only pending effects.

## Measured in the signed Mac trial

Two fresh copies of the invoice and delivery fixture started with the same
three faulty source files and the same `#rates` shortcut import. One copy used
conventional Node tests. The other exposed a project-owned workflow checker
under `quality/flow.cjs`. The user prompt described the bugs and stage order.
The general planner read the workflow checker and the affected source, then
proposed `node quality/flow.cjs billing` and `node quality/flow.cjs transit` with
the corresponding output lines. Each copy produced the same final diff.

The driver killed the app after the billing check was saved. Resume kept the
original run and chat, and executed only the delivery edit and pending check.
The first stage’s file hashes and modification times matched before and after
Resume. The dirty README, untracked delivery note, verification sources, Git
index and configuration were preserved. Both layouts ended on the test command,
with no later model request for a summary.

| Same signed app and Nemotron 3.5 Super | Node fast path | General fallback |
|---|---:|---:|
| Hosted calls | 6 | 7 |
| Reported tokens | 15,979 | 17,447 |
| Send through completion | 22.95 s | 37.66 s |
| Planning calls | 1 | 2 |
| Planning tokens | 1,496 | 4,304 |
| Approval through completion, including relaunch | 11.45 s | 14.47 s |

The general path spent one additional hosted call on planning. Two earlier
attempts reached the read-batch or reasoning-output limit before a plan was
approved. Bounded partial reads and a single plan-only retry address those
failures. The evidence includes the unsuccessful attempts. The phase counts
exclude the test driver’s locally held request from hosted calls. The app
retains its separate reservation in the run timeline.

Sixty-six focused tests, both typechecks, deep strict signature verification and
the arm64 package gate passed. A mutation that accepted a misleading substring
as the approved success line failed the checkpoint test. Restoring each of the
three original source files in a separate copy reproduced its failing assertion.
The original general run’s ledger and displayed check receipts were audited
after a fixture assertion expected the Node-only test summary text.
[Exact comparison, diff and run receipts](evidence/2026-12-08-model-discovered-repair-plans.json).

## Limits

The fallback’s plan depends on the available tracked text and the selected model’s
interpretation. Large repositories, generated files or verification steps that
exist only in external infrastructure can exhaust its bounded discovery. Its
command format supports one foreground invocation per stage with simple argument
tokens. Shell pipelines, expansion and compound scripts need a project-owned
entry point. Output lines and exit codes are evidence from the chosen command.
They provide weaker proof than a known runner’s structured assertion counts and
suite identity. The approval view exposes that difference.

The work follows the [frontend plan](04_FRONTEND_PLAN.md),
[model-independent strategy](competitive/04_MODEL_INDEPENDENT_STRATEGY.md),
[evaluation contract](competitive/06_HEAD_TO_HEAD_EVALS.md),
[acceptance gates](08_ACCEPTANCE_GATES.md),
[dirty-repo journey](competitive/examples/C01_DIRTY_REPO_REPAIR.md), and
[recovery journey](competitive/examples/R01_CRASH_AND_PROVIDER_RECOVERY.md).
