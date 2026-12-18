# Stream verification · 15 December 2026

[Previous evaluation](CONTINUITY.md) · [Reproduction](README.md)

The earlier check returned the first difference it found. In the saved
retry this hid a second, independent difference at end of input. The new
checker records one repeatable example per comparison, with generated
input, options, split offset, separator and row counts. It does not copy
project-supplied rows into the diagnostic. A difference is evidence for
review against the request, not a failing project test.

Replaying both previous stream implementations reproduced the split
discrepancy on both and the EOF discrepancy only on the second. A regression
using another separator and option checks all four combinations. It failed
before the fix and passed afterward.

## Candidate

- Local signature CDHash `82960969adec1d0fc55dc193b3dbe4e69ccf4dac`
- Engine SHA-256 `f369b17787d1366a06593415b48fa7f3e2ce9ec1ece2a9872b0c36c120b80a29`
- Strict signature and package checks passed. TypeScript and 408 focused
  tests passed. Focused lint had 56 warnings and no errors.
- 13 signed worker replays passed. The independent grader rejected all
  seven incomplete or unchanged controls and accepted three references.

## Live Step 5 Preview

The disposable signed candidate initially had no provider configured. That
attempt ended before a model call. The three live trials used the same
prompts and initial Git trees as the previous run, each in a fresh folder.
They overlapped in separate threads, so times are not directly comparable
with the previous sequential runs. Hidden grader results were never sent
to the model. Decisions were interactive, with no corrective user messages.

| Original live task | Tools | Approvals | Time | Independent grade | Checkpoint |
| --- | ---: | ---: | ---: | ---: | --- |
| Serializer | 14 | 10 | 614 s | 8/8 | Completed |
| Preferences | 13 | 8 | 710 s | 16/16 | Completed |
| Stream | 8 | 5 | 1,764 s | 8/9 | Needs review |

The serializer and parser recovered from errors in supplementary assertions
or API usage. The parser still displayed an auxiliary failure note. Both
used more tool calls than before. All three fresh copies went from a failing
to a passing project test. Rerunning npm test and the independent grader,
checking diffs and comparing file hashes and check revisions to the
checkpoints confirmed these results twice.

The stream implementation rejected oversize records at EOF. The candidate
also ran the local check and recorded one record instead of two when the
separator straddled writes. The independent UTF-8/boundary case failed.
Without another tool call, three generations exhausted 4,096, 8,192 and
16,384 output tokens. The run ended on its own before 30 minutes, with
the unresolved finding intact. The original trial has the same score as
the earlier stream attempt, now with a valid tree and saved checkpoint.

### Separate recovery

After archiving the original trials, I asked the same stream thread to
focus on the first divergent intermediate state in its own comparison,
make a minimal correction and recheck. No hidden case or reference was
supplied. It exhausted 4,096 and 8,192 tokens without any tool call. I
stopped the follow-up during the next escalation. The implementation was
byte-identical to the archived trial. After shutdown the independent
scores, hashes and check revisions still matched. This is a verification
improvement. Autonomous correction of the remaining case is unresolved.
