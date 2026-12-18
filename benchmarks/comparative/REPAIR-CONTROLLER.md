# Repair Controller rollback · 15 December 2026

## Rollback candidate

The signed Mac arm64 candidate used the [32/33 build](STREAM-RECOVERY.md)
as its baseline. It restored ordinary tool selection after a failed check
and the earlier bounded output retries. It retained updated comparisons,
revision checks, repeated-diagnostic detection, and receipt preservation
when an edit is refused. Older unresolved repair records still block
completion on recovery.

CDHash `1b56f27d3fc9b01d46d996b16a05fb1415eca678`.
Engine SHA-256 `779019623b43baac7f0139b22fa97f1796c77cd69d917b20f92300ebf1d75fa4`.
Rebuilding from the checkout reproduced the packaged engine byte for byte.

### Live Step 5 Preview, interrupted batch

One original request per fresh project, with matching prompts and initial
trees. The test app closed before the three threads had finished. The
cause of that interruption is unknown. None of the saved checkpoints
qualified for safe resume. No corrective messages or replacement runs
were used. Times and token counts cover recorded spans only.

| Task | Earlier build | Controller | Rollback files | Independent npm test | Tools | Trace seconds | Input / output tokens | Saved state |
| --- | ---: | ---: | ---: | --- | ---: | ---: | --- | --- |
| Serializer | 8/8 | 8/8 | 8/8 | Pass | 20 | 419 | 324,193 / 4,706 | Interrupted |
| HTTP preferences | 16/16 | 10/16 | 16/16 | Pass | 14 | 464 | 281,449 / 9,274 | Stale running |
| Stream | 8/9 | 1/9 | 7/9 | Pass | 4 | 1,006 | 69,515 / 14,194 | Stale running |

**31/33 describes the files on disk. No task had a confirmed final
receipt.** Independent grading and project tests agreed twice. All six
edited files matched their recorded hashes. No tests or manifests changed
and there were no extra files. The serializer repeated diagnostics and
one write to a shared temporary path was declined. Serializer and stream
both lacked a passing project recheck after the last edit. Preferences
had a passing project check followed by failed supplemental assertions,
a remaining warning about related files and an interrupted approval.

With a limit of 3 and overflow skipping enabled, the stream emitted
`abcd` at EOF. It also lost the valid record `abc` when the first chunk
ended in `abc\r` and the second was `\nz`. Sending the same bytes together
emitted both `abc` and `z`. The split also dropped `é中z`.

### Controlled checks

The previous controller build failed the regression for ordinary tool
availability after a failing project check. The rollback passed that
test and 21 other signed worker replays. All 432 focused tests and type
checking passed. Focused lint reported 93 warnings and no errors. The
independent grader rejected seven incomplete or unchanged controls
and accepted three references. Scripted edits do not establish autonomous
task completion.

## Historical controller builds

**Decision — keep the installed version.** Only the serializer passed in
the final live batch. Both failures were saved as failures. Testing stopped
after this batch, with no further repair attempts or releases.

## Final signed candidate

Mac arm64 CDHash `f7b332744e919fcaec48a2993b3d10d0230ad4e9`.
Engine SHA-256 `228fcbb7c6722d900e871dc14e413362ac7b8ecd77b54d4c2879f47d4fc89a9d`.
The controller now carries relevant, revision-checked source across retries,
suppresses repeat reads of fully available source and narrows the next
decision to an exact edit or an evidence-backed block when sufficient
source is present.

Step 5 Preview ran once per original request in fresh, separate copies.
The starting trees and requests matched the earlier batch. There were
no corrective prompts. The sessions had no access to the independent
grader results. Times include approval waits and overlap between tasks.

| Task | Tools | Seconds | Input tokens | Output tokens | Repair rounds | Escalations | Independent | npm test | Saved state |
| --- | ---: | ---: | ---: | ---: | ---: | --- | ---: | --- | --- |
| Serializer | 7 | 239 | 74,289 | 5,268 | 2 | None | 8/8 | Pass | Completed, receipt matched |
| HTTP preferences | 14 | 603 | 124,487 | 17,177 | 11 | Fresh context | 10/16 | Fail | Failed, repair token budget |
| Stream | 4 | 570 | 41,968 | 16,571 | 7 | Fresh context, resampling | 1/9 | Fail | Failed, blocked |

- **Serializer** recovered after one cutoff and moved arrays inside the
  cycle tracker. Its saved check matched the final workspace revision.
- **HTTP preferences** changed all four parsers. Three still retained
  whitespace before the equals sign in the parameter name. For
  `de; Q = 0.2, en;q=0.8`, the project returned `de` instead of `en`.
  Six padding and exclusion cases failed. The controller counted 74,395
  repair tokens and stopped before sending the next request because
  its packet and output reservation would exceed the 96,000 budget.
  The table includes all recorded model usage for the task.
- **Stream** inserted a second `flush` declaration before the existing
  one and left complete-record handling unchanged. With a limit of 3
  and overflow skipping, `longline\nok\n` returned `["longline","ok"]`
  instead of `["ok"]`. Six consecutive repair cutoffs after the edit
  yielded no usable action. Only the unlimited-length case passed.

The independent grader and project checks agreed before and after app
shutdown. All six edited files matched the recorded hashes. The package
and test files were unchanged and no extra files appeared. Only the
serializer had a passing verification receipt.

### Scripted results for the final candidate

441 focused tests across 17 suites passed. Type checking, the package
gate and signature verification passed. Focused lint had 93 warnings
and no errors. Grader controls rejected seven invalid outcomes and
accepted all three references. All eight signed scripted trials met
their expected outcomes, including a deliberate block. The earlier
build failed the new repeated-read regression. The new `controller-loaded`
replays passed on serializer and stream. These use scripted actions and
do not establish live repair reliability.

## Earlier candidate

The earlier live batch produced no edits.
The prior [live results](DIAGNOSTIC-RECOVERY.md) were better on all three
tasks. A single batch cannot isolate the effect of the controller from
model variation. The stream result also includes a storage failure.

Local Mac arm64 signature `3346e450c6af111c3597e6ddc4676ff26ba87a85`.
Engine SHA-256 `ed328ea2ed3f05ab06816658be0b2cbb5d3b0233aecbd40557bc31ad7f907aa7`.

### Earlier live batch

Step 5 Preview ran the original requests on fresh indexed copies matching
the earlier trees. Each thread received one approval for the project check.
There was no steering. Independent graders ran outside the sessions. Git
diffs were empty, no extra files appeared and all three independent
`npm test` runs failed. Grading before and after app shutdown agreed.

| Task | Completed tools | Trace seconds | Input tokens | Output tokens | Independent | Saved status | Repair decisions |
| --- | ---: | ---: | ---: | ---: | ---: | --- | ---: |
| Serializer | 6 | 105 | 33,756 | 2,448 | 4/8 | Failed, blocked | 6 |
| Preferences | 10 | 233 | 88,491 | 6,308 | 7/16 | Failed, blocked | 6 |
| Stream | 3 | 391 | 36,545 | 10,948 | 1/9 | Stale running, interrupted | 2 traced, 1 saved |

Serializer and preferences both escalated to fresh context and then
resampling. Every repair action requested another read. The serializer
source was present in the first packet. The fresh context reset the read
set, which allowed the same read again. Neither run reached an edit.

The stream had one 4,096-token cutoff before its first check, with no
answer text or native tool call and no complete standalone function
envelope. The retry ran the check. Two repair decisions followed with no
escalation. The OS refused a checkpoint write with ENOSPC. The window
was idle afterward. The elapsed figure and decision count are from the
available traces. No passing receipt was saved. For example, with a
three-character limit and overflow skipping, the project check got
`["longline","ok"]` where it expected `["ok"]`. Independent checks
also failed for overflow at EOF and chunk boundaries.

### Earlier scripted evidence

The previous build failed the new single-action contract at the first
post-failure request in three replays. The denied-write protection and
repeated-diagnostic detection already existed. The new candidate passed
437 focused tests across 17 suites, type checking, package and signature
checks. Focused lint had 93 warnings and no errors. Seven invalid grader
controls were rejected and three reference controls passed.

Six signed worker trials used scripted decisions. The controller runs
passed 8/8, 16/16 and 9/9. The stream rollback trial restored and rechecked
the better revision before reaching 9/9. Six empty responses stopped
blocked. A denied serializer write preserved the earlier receipt.
These results establish dispatch and recovery behavior only.

The controller-specific replay modes were retired with the controller.
See the [current replay instructions](README.md) for the active checks.
