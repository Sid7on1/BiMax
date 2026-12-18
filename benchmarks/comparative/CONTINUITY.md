# Investigation, completion and interrupted streams · 15 December 2026

[Previous evaluation](VERIFICATION.md) · [Replays](README.md#investigation-and-interrupted-responses)

| Build | Local CDHash |
| --- | --- |
| Previous | `22ed9a8ee521ca235f6e8dc7cfe92786276a1995` |
| Tested | `050dcd5e7801ff5a365b0917f7f854ecf0e55b27` |

The candidate used the existing Mac shell and the rebuilt bundled engine
(`c7dc3eed31546c2e4f1b88ebe4f3e52a164d85c58bfcc121c094f6b2f7ce9910`).
Local signature verification and the package gate passed.

## Reproducible checks

The previous signed worker still offered 31 tools after repeating two file
ranges and failed a deliberately stalled response. The new worker requested
an explanation without tools on the repeated ranges and repeated diagnostic
commands. The pinned model got one retry after a mid-stream stall. The
loopback worker sent the same history, preserved the receipt, and did not
repeat the edits. These tests simulate the provider and supply scripted
answers. They test the engine’s decision, independently of model choices.

All 13 signed worker tests passed, including the six repair cases and the
wrapped-command and recovery tests. The grader rejected seven unchanged or
incomplete controls and accepted all three references. TypeScript and 407
focused tests passed. Focused lint had 56 warnings and no errors.

## Live Step 5 Preview

The original prompts and staged source trees matched the previous runs.
Each used a fresh disposable folder, interactive approvals and the same
signed candidate. The independent grader ran separately. Times include
waiting for approvals. One sample cannot establish typical speed.

| Task | Previous tools | New tools | Chat calls | Approvals | Independent cases | Outcome |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| Serializer | 8 | 8 | 8 | 5 | 8/8 | Completed in 338 s |
| Preferences | 32 | 11 | 12 | 10 | 16/16 | Completed in 591 s |
| Stream | 6 | 8 | 9 recorded | 5 | 8/9 | Disk full, extra file |

The parser’s two failing extra commands expected an array from a single-value
API. After correcting the diagnostic the model finished independently.
The live result alone does not prove the repeated-read guard caused the
improvement. The paired replays isolate that change.

The first stream attempt passed the visible test and retained the split
delimiter warning. It also created an unrequested diagnostic script, so
the strict grader would reject the tree. The 8/9 is a behavior-only score.
The disk filled before the script ran. Bimax displayed a checkpoint failure
and stopped. The last saved state still said running. Both recorded file
hashes matched. The visible check predates the extra file and cannot verify
the final state. The model trace is incomplete for that run.

### Separate stream retry

A fresh copy used the identical source tree and request. The first edit
passed 4/9 independent cases and failed the visible test. The model made
a second edit without seeing the grader. The project test then passed and
7/9 independent cases passed. Overflow at end of input and a UTF-8 boundary
case still failed. Bimax retained its own split-delimiter warning and did
not record completion.

I stopped the retry after 1,800 seconds, 9 tools, 15 chat calls and 5
approvals. Two generations exhausted their output budgets. The model spent
several minutes generating without dispatching tools. A repeated-operation
detector cannot resolve that kind of stall. The previous build's separate
retry also passed 7/9. Neither retry counts towards the three-task total.

### What the evidence covers

All four final trees passed their visible npm tests independently. After
closing the candidate, rerunning the checks produced identical results.
Saved file hashes matched. The serializer, preferences and retry check
revisions matched their final trees. The first stream run had a stale check
and an obsolete running status. All four saved episodes, sessions and
project manifests referenced only their own fixture among the four copies.

The detector compares bounded sequences of observations after a checked
edit. It revalidates the request and workspace revision before ending
repeated investigation. New output can keep the investigation open.
Existing approvals and unresolved check failures still apply. Live runs
did not reproduce a provider disconnect. The retry evidence comes from
controlled signed-worker tests. The full repository suite was not run.
