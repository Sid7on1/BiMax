# Reviewable monorepo repairs and model usage by phase

## Implemented

Bimax reads the tracked root `package.json` and recognizes workspace paths that
use literal segments or a single-directory wildcard. The nearest tracked
package manifest owns each source and test. Only declared workspaces become
eligible package stages. Relative imports can nominate files in the same
package. Edit authority stays with the package that owns the stage.

The approval card and run timeline show the package, precise files and actual
check command. The supported checks use Node’s built-in test runner or an
installed Jest or Vitest CLI, including a runner hoisted into the repository’s
`node_modules`. The working directory is bound to the approved package through
the existing foreground verification path. Bimax revalidates the package and
test paths before launching the command. Jest and Vitest JSON must identify the
approved suite. All supported runners must report passing tests for the stage to
advance.

## Model usage by phase

The existing token ledger attributes model requests to **Planning**, **Repair**,
or **Resume** using the saved run ID. The timeline reads those persisted rows
after reopening the chat. It shows reported token counts separately from
estimates and reservations, including a reservation that outlives an interrupted
process. Local tests and retrieval requests are outside these model call counts.
Existing usage history and spending limits keep their original accounting.

## Measured in the signed Mac trial

A new dirty workspace had two failing assertions in `packages/catalog` and one
in `packages/shipping`. A normal pricing-repair request produced an approved
two-package plan. The catalog check used Jest and the shipping check used Vitest.
Both tests asserted their actual process working directory.

After the two catalog edits and their passing check were saved, the driver held
the next model request locally and killed the app with `SIGKILL`. On relaunch,
Resume kept the original chat, run, confirmed catalog hashes and modification
times. Bimax read the pending shipping source and test, edited the source once
and ran only its pending check. The README draft, untracked shipping note, tests,
package manifests, Git index, HEAD and runtime configuration kept their starting
state. The final timeline showed three passing tests across two checks.

| Phase | Calls in timeline | Reported tokens | Elapsed |
|---|---:|---:|---:|
| Planning through approval | 1 | 1,849 | 24.61 s |
| Repair through catalog verification | 4 | 8,412 | 8.25 s |
| Resume through completion | 2 | 7,399 | 5.13 s |

The Repair row includes the single interrupted request held by the fixture.
It had a 15,470-token reservation and returned no provider usage. Six hosted
Nemotron 3.5 Super responses reported 17,660 tokens. The timeline matched those
provider receipts and retained the pre-crash counts upon reopening. End-to-end
time was 38.98 seconds including the crash and relaunch.

Sixty-four focused tests, both typechecks, deep strict signature verification and
the arm64 package gate passed. The scope regression caught a mutant that accepted
a sibling package edit, and restoring each of the three original files in an
isolated copy reproduced its associated test failure.
[Exact diff, usage receipts and timeline](evidence/2026-12-08-monorepo-repair-and-phase-usage.json).

This run measured npm-style root workspace declarations, same-package relative
imports and hoisted Jest and Vitest. Aliases, arbitrary workspace glob patterns,
integration across repositories and clean-Mac release qualification remain **Target**.

The implementation follows the [frontend plan](04_FRONTEND_PLAN.md),
[model-independent strategy](competitive/04_MODEL_INDEPENDENT_STRATEGY.md),
[evaluation contract](competitive/06_HEAD_TO_HEAD_EVALS.md),
[acceptance gates](08_ACCEPTANCE_GATES.md), [dirty-repo journey](competitive/examples/C01_DIRTY_REPO_REPAIR.md),
and [recovery journey](competitive/examples/R01_CRASH_AND_PROVIDER_RECOVERY.md).
