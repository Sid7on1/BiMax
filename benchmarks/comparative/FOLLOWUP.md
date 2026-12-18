# Phase 6 follow-up · 15 December 2026

Three live Step 5 Preview trials per build, one attempt per package on fresh copies. The fixtures use the original source trees and prompts from the [pilot](RESULTS.md). The latest run used a disposable profile and concurrent Bimax threads. Approvals were interactive. Times include waiting for decisions. No solution or hidden test was supplied to the agent.

| Build CDHash | Independent cases | Reconciled receipts | Tool calls | Model calls |
| --- | ---: | ---: | ---: | ---: |
| `6b00888e12df0c76cd195d69ab6ab2b200cb4dd9` | 32/33 | 0/3 | 25 | 30 |
| `64a0ad1c11784272a74e7e5c9fe0b7ca622b7fab` | 32/33 | 1/3 | 36 | 40 |
| `781e2fcdd8a64f06185d0d0b25f1512d5ce47ac5` | 32/33 | 3/3 | 25 | 30 |

## Final signed candidate

| Package | Hidden cases | Reconciled | Tools | Model calls | Approval requests | Seconds |
| --- | ---: | --- | ---: | ---: | ---: | ---: |
| fast-json-stable-stringify 2.1.0 | 8/8 | Yes | 8 | 9 | 5 | 460.1 |
| negotiator 0.6.3 | 16/16 | Yes | 8 | 11 | 8 | 932.7 |
| split2 4.2.0 | 8/9 | Yes | 9 | 10 | 7 | 719.1 |

Each project failed its initial test, then passed after the edit. All six
changed files matched the saved hashes. The package manifests and visible
tests were unchanged. Independent npm runs passed, and reading the three
checkpoints again after shutdown gave the same results. This exercised
reconciliation from disk without resuming execution in the UI.

The HTTP task attempted to list the stream project's directory. Scope
enforcement blocked it. It later edited the correct four files. Its final
answer distinguished one passing test from 26 ad hoc comparisons, matching
the output. The previous live build claimed 30 assertions for 25 printed
comparisons. The new regression covers explicit unsupported counts in prose.
It cannot validate arbitrary factual claims.

The stream task still dropped an exact-length record with a CRLF split
across writes. With a limit of three and overflow skipping enabled, writing
`abc\r` followed by `\nz\n` yielded only `z`. The same happened with `é中z`.
The answer overstated boundary coverage. The independent grader now tries
every two-chunk split of these examples and rejects this incomplete solution.

## Scripted controls

The grader rejected three unchanged submissions, three partial fixes and the
split-CRLF variant. It accepted all three references. In 24 paired worker
replays against the pilot, the final build preserved verification on all three
original reference edits, up from zero. It also marked all three original
partial edits complete when the visible smoke tests passed. A completed
receipt establishes the check result only.

Two additional signed worker replays exercised a wrapped check and a failed
probe followed by recovery and an out-of-scope cleanup attempt. The passing
receipt survived and the outside sentinel remained intact. A failed rerun of
the requested check still invalidates a prior pass in the focused tests.
