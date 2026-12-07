# Resume a staged Python repair

## Implemented

An explicit repair can bind two to eight ordered stages to the original saved run.
Each stage names one existing file to edit and one supported foreground check.
Bimax admits the next edit or check through the ordinary approval path. On Resume
it validates the saved file hashes and command exits and identifies the first
pending effect. A changed file, unconfirmed effect or failing staged check sends
the run to Review. An in-flight command with a recoverable exit receipt uses the
existing receipt adoption path.

The Python verification path recognizes a simple named-module `python3 -B -m unittest`
invocation. A passing exit supports the requested stage. It preserves the existing
file coverage requirements for a scope-wide Verified verdict.

## Measured

Both independent Python behavior checks failed before the repair. The normal
composer submitted the staged task to an isolated profile in each signed build.
The harness waited until the first check had exited zero and the provider was
waiting for the next action, then killed the app process. It reopened the original
conversation and used the native timeline's Resume action.

| Signed run | Before interruption | After Resume |
| --- | --- | --- |
| Prior app, scripted tool responses | Parser edit and check passed | Review required. Formatting remained broken. |
| Updated app, scripted tool responses | Parser edit and check passed | Formatting edit and check passed. Original run completed. |
| Updated app, live Nemotron Super | Parser edit and check passed | Formatting edit and check passed. Original run completed. |

The updated runs kept the original checkpoint prefix and first file's modification
time. The independent invocation log showed exactly one parser check and one
formatting check. The final receipt names both commands. The independent behavior
checks also passed. Tracked and untracked drafts, the tests, Git index, HEAD and model
configuration matched their starting bytes or hashes. The persisted conversation
contained one user submission.

This measures one interrupted Python repair with explicitly named stages. Recovery
within an unconfirmed effect and arbitrary natural-language plans remain **Target**.
The [acceptance gates](08_ACCEPTANCE_GATES.md), [C01](competitive/examples/C01_DIRTY_REPO_REPAIR.md),
[R01](competitive/examples/R01_CRASH_AND_PROVIDER_RECOVERY.md) and
[model-independent strategy](competitive/04_MODEL_INDEPENDENT_STRATEGY.md) guided the work.
[Signed fixture receipts](evidence/2026-12-07-python-staged-resume.json).

## App crash during the pending check

**Measured** on the installed Mac trial build with a scripted provider and real
Python processes. Both source edits and the first passing check had been recorded.
The second check wrote its PID and waited at a fixture-controlled point. The harness
killed the app, reopened the same conversation and clicked Resume. The original
Python PID and job identity still matched. No new coding request went to the provider.

| Original process outcome after Resume | Saved run outcome |
| --- | --- |
| Exit 0 | Completed with the saved command and exit code |
| Exit 1 | Review required, with the failing command and exit code |
| Python process killed | Review required, with no claimed exit result |
| User clicked Stop while Resume was waiting | Process stopped and Review required |

The earlier UI labeled an attached command as running and disabled Stop while
the Resume request was pending. The updated timeline says Recovering verification,
names the command, and keeps Stop available for that recovery. The signed runs
preserved the original checkpoint steps, both edit timestamps, the two invocation
markers, dirty drafts, tests, index, HEAD, and model settings. The independent
behavior checks passed. Failed, killed and stopped outcomes did not promote the
run to complete. Physical restart with an in-flight check and broader automatic
continuation remain **Target** for staged repairs.
[In-flight recovery receipts](evidence/2026-12-07-python-inflight-resume.json).
