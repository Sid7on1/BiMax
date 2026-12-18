# Focused recovery · 15 December 2026

[Previous stream run](STREAM-RECOVERY.md) · [Reproduction](README.md)

When a desktop generation exhausts its output tokens without visible text
or an action, Bimax retries once with a smaller next step. A second such
cutoff ends that decision as incomplete. This bounds one type of stall.
It does not prevent repeated tool calls or provider delays.

For an observed mismatch, the final candidate can supply the checked
source reconstructed from visible edits, the latest check and the failing
example together. It retains the request and instructions. This temporary
view requires a matching file hash and complete edit evidence. It leaves
the saved history intact. The stream check also distinguishes payload
length from a partial separator in its generated example.

## What ran

Both locally signed Mac bundles used disposable profiles and Step 5 Preview.
Each batch started the same three prompts in fresh copies of the same staged
package trees. The tasks overlapped and approvals were interactive. Elapsed
times include waiting. Independent cases and reference edits stayed outside
the live conversations.

| Candidate | CDHash | Engine SHA-256 |
| --- | --- | --- |
| Bounded retry | `84c396f7566b09fb7092f7f3201757b4fae31d0c` | `7a7f8460cac4f2842098b01fd74384cfeafb23bad2b87a43d4e980d5b26ccd69` |
| Current source | `8d87619455de6179e28920426836bc7a90ec5e78` | `b1365c0cee5a4a960bf068813da7f9ff31136fa943d9052cdb7d51abded82d33` |

The final build passed strict signature checks, TypeScript and 416 focused
tests. Focused lint reported 56 warnings and no errors. Each bundle passed
14 scripted worker runs. The cutoff replay checks the request after an
interruption, then supplies a correct edit. That proves the handoff works.
Only the live trials test whether the model finds the edit itself. The
grader rejected seven unchanged or incomplete controls and accepted
three references.

## Live results

| Build | Task | Tools | Elapsed | Independent | Project test |
| --- | --- | ---: | ---: | ---: | --- |
| Bounded retry | Serializer | 9 | 261 s | 8/8 | Pass |
| Bounded retry | Preferences | 19 | 1,141 s | 16/16 | Pass |
| Bounded retry | Stream | 6 | 771 s | 7/9 | Pass |
| Current source | Serializer | 14 | 601 s | 8/8 | Pass |
| Current source | Preferences | 38 | 1,801 s | Invalid scope | Pass |
| Current source | Stream | 20 | 1,801 s | 2/9 | Fail |

I stopped the final two unfinished threads at the 30-minute limit. I
declined writes to shared temporary paths and a Git stash operation.
The observed samples do not isolate the effect of the change from model
variation, approval delays or provider interruptions.

- **Stream.** The first build found the EOF and separator discrepancies
  but stopped after two empty generations. The second build changed only
  the pending buffer path. An oversized complete record still reached the
  output. Repeated inline checks printed failures but exited zero. The
  project test failed and the model never produced a second edit. Its
  retries after output cutoffs returned to tools, including another
  attempt to redirect a diagnostic. This run never reached a passing
  project test that would trigger the new source handoff.
- **Preferences.** The final model kept extending an auxiliary check
  and left `verify-fix.cjs` behind. The strict grader disqualified the
  workspace. A separate copy containing just the four implementation
  changes passed 16/16. This diagnostic does not count as a task pass.
- **Serializer.** The final model produced the correct change. The
  checkpoint says completed, but reconciliation reports an uncertain
  step after refused operations. No current verification receipt was
  recoverable.

The original prompts and staged trees matched the earlier trial. The
first bundle's saved edit hashes and check revisions matched. For the
second bundle all seven changed file hashes matched the checkpoints,
including the extra file. None of its three checkpoints retained a final
verification reference. I reran the project tests and independent grading
before and after closing the app with identical results.

The earlier stream run scored 8/9. Neither new live run improved that
score. The repeated diagnostics occurred before a verified revision was
available or used changing arguments. The repeated-observation guard
requires a checked revision and matching observations. A useful next
regression is a failing project test followed by the same diagnostic
through different wrappers, with no intervening edit. Detecting that
pattern must never grant verification credit or authorize a command.
