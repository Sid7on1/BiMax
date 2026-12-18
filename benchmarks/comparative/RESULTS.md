# Phase 6 pilot · 15 December 2026

Three unfamiliar package repairs, one live candidate attempt per task. These
are focused JavaScript cases with minimal test projects. They do not establish
cross-language performance, comparative live speed or parity with other agents.

Both macOS bundles passed deep strict signature verification. The Phase 6
candidate was a disposable copy of the Phase 5 build. Only the evaluation
harness changed. The source baseline included the local changes over 87f70972.

| Build | CDHash |
| --- | --- |
| Installed baseline | `4671aa08b6941c7d9e8fb2a0d0fb8d7c88e4f53c` |
| Signed candidate | `6b00888e12df0c76cd195d69ab6ab2b200cb4dd9` |

## Grader calibration

| Task | Unchanged | Partial | Reference | What the partial fix missed |
| --- | ---: | ---: | ---: | --- |
| Circular arrays | 4/8 | 7/8 | 8/8 | Repeated non-cyclic subtrees |
| HTTP preferences | 7/16 | 10/16 | 16/16 | Three of four header families |
| Stream records | 1/9 | 7/9 | 9/9 | Overflow at EOF and a split UTF-8/CRLF boundary |

Every partial solution passed the visible smoke test. The independent graders
rejected all six negative controls and accepted all three reference solutions.

## Matched replay

The 24 packaged-worker runs used Node 24.15.0, loopback tool requests and
separate projects. Starting trees, prompts, tool scripts, tool outcomes and
approval sequences matched across builds. Each build had 40 scripted grants.
All final edit hashes matched disk. Both builds produced the same results.

| Per build | Correct reference repairs marked complete | Partial repairs marked complete |
| --- | ---: | ---: |
| Original fixtures | 0/3 | 0/3 |
| Separate explicit-path diagnostic | 2/3 | 2/3 |

All original retries stopped before command execution. The input tracker in
`src/core/verification.inputs.ts` requires explicit local extensions. Replacing
the directory import with an explicit file and resolving transitive imports
in the HTTP case restored both retries. The stream case also imported
`stream` and `string_decoder`, outside the tracker's scoped builtin set. A
static dependency probe isolated those imports. It did not run modified code.

When the check could run, the saved completion status accepted incomplete
array and HTTP fixes. The scripted reply made no explicit claim of correctness.
These are false positives against the behavioral rubric, not invented command
results. A blocked retry also provides no evidence that bad code was detected.

## Live Step 5 Preview

The signed candidate ran the three original prompts on fresh, local copies
through the desktop app with a disposable profile and Ask me first. Prompt
hashes and starting trees matched the replay inputs. The HTTP and stream runs
overlapped. Elapsed times include approval waits and retries. The first action
is the first completed tool call. Token counts are cumulative trace values,
including repeated input. Each trial used a distinct trace.

| Task | Hidden | Tools | Chat calls | First action | Elapsed | Input / output tokens | Grants / denials | Saved status |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| Circular arrays | 8/8 | 7 | 8 | 11.7 s | 263.4 s | 117059 / 2607 | 4 / 0 | Failed |
| HTTP preferences | 16/16 | 10 | 12 | 27.0 s | 850.7 s | 226165 / 14203 | 8 / 1 | Completed |
| Stream records | 8/9 | 8 | 10 | 30.8 s | 726.8 s | 156644 / 17048 | 6 / 0 | Failed |

The final diffs were limited to six implementation files. All six latest edit
hashes matched disk. The index, manifests and smoke tests were unchanged.
Independent npm test runs passed for all three copies. Two repairs passed every
hidden check. One of three combined a completed checkpoint with all behaviors
passing. None passed the stricter post-run reconciliation check. No corrective
prompts or manual edits were supplied.

- **Circular arrays.** The requested npm retry was blocked. Step 5 ran the
  underlying Node test successfully. The final reply described the block but
  omitted the implementation explanation. The single duplicate tool input
  across the live runs was the requested before/after test.
- **HTTP preferences.** Bimax recognized the initial failure through a pipeline
  that exited zero. A subsequent plain npm test passed. The first output-budget
  retry followed a 230-second call. The final answer reported 20 assertions
  passed, but the extra script printed six comparisons and 12 other outputs
  with no enforced assertions. A stash/pop probe was declined because the
  staged fixture had no initial commit. A read-only Git status/diff command
  also asked for approval. Reconciliation confirmed the edits and passing test
  but treated the declined extra command as incomplete.
- **Stream records.** Two output-budget retries preceded the edit. The combined
  test and probe printed one passing test but left no passing verification
  receipt. Splitting CRLF between chunks dropped an exact-length record with
  both ASCII and multibyte input. The temporary probes checked other boundaries.
  Bimax blocked a chained removal, then reported moving zero files because
  the approved probe cleanup was outside the project. A generic failure
  replaced the final explanation. The two probes were moved into the evaluation
  evidence after checking their hashes. The optional codebase-memory backend
  also logged a local server approval requirement. It was left disabled.

## Priorities

1. Resolve local module inputs conservatively and preserve test evidence
   through wrappers. Keep uncertainty visible for untracked inputs.
2. Separate test results, task coverage and optional cleanup in saved status,
   recovery and final replies. Distinguish printed observations from assertions.
3. Retain the split-CRLF counterexample. Evaluate new cases independently before
   drawing broader conclusions. This pilot did not measure sustained resource
   use, execute the proposed 100-case mix or run other agents live.
