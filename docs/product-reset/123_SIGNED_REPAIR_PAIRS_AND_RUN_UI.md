# Signed multi-file repair pairs and run timeline

## Method

The baseline is the previously installed Mac app. The candidate uses the current engine
and renderer in a side-by-side, locally signed installation. Both executable bundles pass
deep, strict signature verification. The ordinary composer submitted each request to an
isolated Desktop profile. Every repair started with a fresh repository, a broken suite,
an edited README and a separate untracked draft.

The two new repairs use p-limit's pending-job count and Queue's dequeue accounting, and
SemVer's inclusive comparison and prefixed range checks. Each needs two source changes.
Every before-and-after pair uses the same fixture tree, prompt, requested NVIDIA model ID,
provider response model ID, four-tool allowlist, temperature and output cap. The bridge
counts repair completions and provider-reported tokens, including cached input. Time runs
from composer submission to the exit of the named foreground verification. It includes
the app, model, and approval path. Provider latency and prefix caching can vary between runs.

The grader independently checks the two affected behaviors, permitted diff, passing command
exit, runner coverage, tracked and untracked draft contents, Git index, HEAD and isolated
model configuration. An extra proposed shell command is retained as an incomplete run even
if the patch and the requested tests already pass. A local instrumentation failure is
recorded separately.

## Measured on two hosted NVIDIA tiers

| Same model on both builds | Repair | Passing tests | Repair calls before → after | Provider tokens before → after | Seconds to passing check before → after |
| --- | --- | ---: | ---: | ---: | ---: |
| Nemotron 3.5 Lightning 30B | p-limit | 2 → 2 | 4 → 4 | 26,499 → 27,362 | 58.45 → 24.08 |
| Nemotron 3.5 Lightning 30B | SemVer | 2 → 2 | 5 → 5 | 30,414 → 30,349 | 36.69 → 13.41 |
| Nemotron 3.5 Super VL 120B | p-limit | 2 → 2 | 4 → 4 | 26,282 → 26,149 | 9.10 → 11.59 |
| Nemotron 3.5 Super VL 120B | SemVer | 2 → 2 | 4 → 4 | 23,417 → 23,403 | 6.24 → 9.90 |

All eight patches passed independent checks and preserved protected work. Seven runs
completed the full interaction. The Lightning SemVer candidate passed the named check
once, then requested a supplementary command outside the fixed allowlist. A clean repeat
also passed the named check and reached the same blocker at five requests, 30,411 tokens,
and 23.49 seconds to verification. The table uses its first candidate attempt. One
Lightning p-limit attempt was invalid because the trial bridge ran out of local storage.
The table uses the fresh retry.

Two additional prompt variants were tested after the repeated scope exit. Both still
produced extra tool requests on Lightning, and one intermediate p-limit trial did not
produce an observable final reply in the driver. The installed trial uses the original
candidate with the timeline changes. All attempts and artifact hashes are retained in
the [measurement record](evidence/2026-12-07-signed-repair-pairs.json).

Call counts held steady. Token changes were small and elapsed time moved in both
directions. This sample qualifies the two specific hosted routes and fixtures. The
local-model tier, additional languages, and a general speed or cost claim stay open.

## Run timeline

The Mac timeline shows the current recorded action while a run is active and names the
command when durable verification launches. It distinguishes the wait for a person's
decision, folder ownership and storage. Completed receipts show edited file count,
runner-reported passing tests, and the actual command above the disclosure. The active
timeline refreshes the saved checkpoint while the app is visible, so a silent command
does not leave stale status on screen.

The production renderer journey exercises the verification state, Stop visibility,
the silent transition to a completed receipt, Review, and keyboard Resume at 720 × 480.
Removing the pending check field fails the Review and checkpoint assertions.
The signed candidate displayed both file edits, two passing tests and the actual
`node verify.cjs` command without horizontal overflow at the same viewport size.
Native installation used a separate app and disposable profiles. The primary installed
bundle remained at its original signature and the repository index remained byte-identical.

The work follows the [frontend plan](04_FRONTEND_PLAN.md),
[model-independent strategy](competitive/04_MODEL_INDEPENDENT_STRATEGY.md),
[acceptance gates](08_ACCEPTANCE_GATES.md),
[evaluation rules](competitive/06_HEAD_TO_HEAD_EVALS.md) and
[dirty-repository journey](competitive/examples/C01_DIRTY_REPO_REPAIR.md).

## Finish an explicitly bounded repair from its receipt

**Implemented** completion from the saved receipt when a focused repair names its
source files and ends with a single command and a request to report the result.
The current repair must have a single foreground verification, a passing runner
report that covers every named edit, and matching edit hashes on disk. The tool
round and its history settle before the engine publishes the normal evidence-based
reply. Open checklists, outcome contracts, configured completion checks, enabled
review passes, newer steering, and recovery keep their normal execution paths.

**Measured** in two new signed before-and-after pairs using the same SemVer
fixture, prompt, tool scope and model within each pair. Both versions patched
exactly the two expected files and passed the named check and the independent
behavior tests. The README draft, untracked draft, index, HEAD, and model config
matched their starting values.

| Same model on both builds | Coding calls | Provider tokens | Seconds to passing check | Turn outcome |
| --- | ---: | ---: | ---: | --- |
| Nemotron 3.5 Lightning 30B | 5 → 4 | 30,233 → 23,930 | 18.55 → 21.15 | Extra command blocked → completed at 21.21 s |
| Nemotron 3.5 Super VL 120B | 4 → 3 | 23,704 → 17,449 | 19.47 → 8.09 | Completed at 20.80 s → 8.15 s |

The Lightning baseline's fifth request proposed a separate shell check that the
trial refused. Neither candidate sent a model request after verification to finish
the repair. These counts cover coding requests. Auxiliary session labeling is
outside the table. Verification latency moved in both directions.

Both candidates rendered the completed receipt at 720 × 480. Seventy-two focused
tests passed, including the dirty-repository run with a real check and a case that
continues when coverage is absent. Removing the coverage gate in an isolated copy
failed the expected round-count assertion. Both signed builds passed comparison
with isolated profiles. The example is a narrow C01 result. Broader verification
commands, multi-stage continuation, local-model and clean-Mac release gates remain
**Target**. [Paired receipts](evidence/2026-12-07-verification-receipt-pairs.json).
