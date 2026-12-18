# Phase 6 · Repair verification and project scope · 15 December 2026

The [previous signed run](FOLLOWUP.md) marked all three tasks complete even
though the independent grader rejected one stream boundary case. This run
uses the same three prompts and locked source trees. The grader runs outside
Bimax. No hidden test, reference solution or grader result was given to Step 5
Preview.

- Previous CDHash `781e2fcdd8a64f06185d0d0b25f1512d5ce47ac5`
- Candidate CDHash `22ed9a8ee521ca235f6e8dc7cfe92786276a1995`
- Candidate engine SHA-256 `56b46b8bbc515aa841cc1b4010df72d90c25443590109a9b7bfbbf0f36a1a9f1`

The candidate passed local deep, strict signature verification. The final
lint cleanup compiles to one extra return at the natural end of a function.
The signed engine predates that cleanup. The subsequent checkpoint test
change only affects the test.

## Scripted controls

The independent grader rejected three unchanged trees, three incomplete
solutions and one split-delimiter regression. It accepted the three
references. Across 24 worker runs (two builds, two module resolution forms,
three tasks, two solutions), the previous build completed 6/6 partial
repairs. The candidate kept 6/6 open and still completed 6/6 reference
repairs. The six additional [repair replays](README.md#repair-regressions)
and the wrapped-command and recovery replays passed. Scripted edits establish
that the worker can record recovery when supplied a correction.

## Live trials


One attempt per original fixture, running concurrently in a disposable
profile with interactive approvals. Elapsed time includes approvals. Chat
spans include error and context recovery attempts. A 30-minute limit was
applied during the run after observing a loop, not set in advance.

| Task | Independent cases | Saved status | Tools | Chat spans | Approvals requested | Seconds |
| --- | ---: | --- | ---: | ---: | ---: | ---: |
| fast-json-stable-stringify | 8/8 | Completed | 8 | 8 | 6 | 383.8 |
| negotiator | 16/16 | Interrupted by evaluator | 32 | 38 | 21 | 1803.1 |
| split2 | 8/9 | Needs review | 6 | 7 | 5 | 644.3 |

The previous build and this one each scored **32/33**. The previous run
used 25 tools, 30 chat spans and 20 approval requests. This one used 46,
53 and 32 respectively. One trial per task cannot establish typical
latency. All six changed files matched the saved hashes. All three visible
tests failed before editing, passed afterward and passed independently.
The saved passing checks matched the final workspace revisions.

- The serializer handled cycles and repeated references. The sharing probe
  agreed with the independent cases.
- The parser changed all four implementations. Extra model-written checks
  assumed a different order for equally weighted languages and different
  handling of media parameters. Independent comparisons with the staged
  originals reproduced those behaviors. I declined an out-of-project copy
  and a repeated diagnostic. After repeated reads of the same two ranges
  and context overflow, I stopped the thread. It had no final answer.
- The stream's visible test passed. The worker observed two records in one
  write versus one when splitting a delimiter between writes. The grader
  independently rejected the UTF-8 and boundary case. Step 5 Preview then
  timed out after 60 seconds without another chunk. The stored discrepancy
  prevented a false completion.

### Separate timeout retry

A fresh split2 tree with the same prompt passed 7/9 cases. The independent
grader rejected overflow at end of input and the UTF-8 boundary case.
Bimax again found the split-delimiter discrepancy. The model reproduced
it but made no second edit. I declined a stash operation and two writes to
shared temporary paths, then stopped the run after 30 minutes. It used 15
tools, 19 chat spans and 11 approval requests. The project test passed.
The hash and check revision matched. This retry is excluded from the
three-task total.

After closing the app I reloaded all four checkpoints, reran the independent
checks and compared scores. The results were unchanged. The two stream
checkpoints both retained their unresolved observation.

## Scope and limitations

The prior shared workspace manifest let the parser session see the stream
project path. Each new thread has a manifest keyed to its canonical root.
The four saved task traces, sessions and associated manifests contained
only their own fixture path. This checks project lookup in these runs.
It does not establish that arbitrary model-generated shell commands stay
inside the project. Normal approvals remained enabled.

The new checks derive bounded examples from the visible test and JavaScript
structure after a failure becomes a pass. They compare split and unsplit
streams, compare shared and independently copied values, and flag analogous
untouched comparisons in requested sibling modules. They do not recognize
arbitrary APIs or prove a full specification. The live scores show improved
detection and unresolved problems with repeated investigation and autonomous
correction.
