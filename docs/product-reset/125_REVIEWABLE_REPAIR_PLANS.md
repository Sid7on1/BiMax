# Reviewable repair plans from ordinary requests

## Implemented

For an ordinary multi-issue Python repair, Bimax looks for tracked source modules
paired with conventional unittest modules. The selected model sees a bounded
inventory and proposes an order and a short goal for each pair. The planning request
has no execution tools. Bimax owns the file paths and test commands and rejects
unknown or duplicate selections. The model's proposal cannot add a shell command.

The Mac shows the ordered edits and exact commands in **Review repair plan** before
any repair tools start. Approving the plan binds it to the existing run checkpoint.
The usual edit and command approvals still apply. Cancel closes the request with
no edits or checks. When a proposal cannot be validated, the app offers the ordinary
repair workflow as a separate choice. An abandoned approval does not authorize Resume.

The approved plan stays visible in the run timeline. Resume uses the approved order
and recorded effects on disk. A generated Python stage requires a passing exit and
at least one observed passing test. An empty or all-skipped suite leaves the stage open.

## Measured in the signed app

The signed trial used an ordinary prompt describing two behavior regressions with
no file names, commands, or numbered stages. Two Python tests failed on the starting
checkout. Before approval the user saw the two proposed edits and their exact
commands, while the checkpoint contained no tool steps.

After stage one passed, the fixture killed the app. Resume opened the original
conversation and run and carried forward the approved plan and first-stage receipt.
Only the pending formatter edit and check executed after reopening. Both edits and
both tests ran once, and independent behavior checks passed. The unfinished README,
untracked draft, test sources, Git index, HEAD, and model configuration matched their
starting state.

The scripted controls cover rejection of an invalid model selection and cancellation
of a valid plan. Neither executed a repair tool. The approval-bypass source mutation
fails the admission test. The live Nemotron Super run proposed the correct order
and later attempted the formatter edit before the parser check. The engine refused
that attempt before it changed the file. After the crash, the first edit and check
were preserved and the formatter stage completed once.

The first live attempt was invalid because the grader compared a display label with
a repository-relative file name. The repeated run used the checkpoint's canonical
file identity. Fifty-four focused tests and both typechecks passed.

Conventional Python unittest pairs define the first auto-planning scope. Larger
inventories, other test layouts, cross-language planning, and interdependent stages
remain **Target**. The work follows the [frontend plan](04_FRONTEND_PLAN.md),
[acceptance gates](08_ACCEPTANCE_GATES.md), [dirty-repo journey](competitive/examples/C01_DIRTY_REPO_REPAIR.md),
and [recovery journey](competitive/examples/R01_CRASH_AND_PROVIDER_RECOVERY.md).
[Fixture receipts](evidence/2026-12-07-reviewed-repair-plan.json).

Record 126 extends the approved-plan contract to native Node.js checks and groups of
JavaScript and TypeScript source edits. [Grouped-stage record](126_JS_TS_GROUPED_REPAIR_STAGES.md).
