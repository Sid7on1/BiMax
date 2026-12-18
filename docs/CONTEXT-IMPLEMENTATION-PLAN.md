# Bimax context and reliability implementation plan

Planning record for the local Mac checkout, 18 December 2026. The offline Phase 0 comparison is complete. Phase 1 has been tested locally and with MiniMax. Phases 2–5 have passed signed offline checks for memory, retrieval, interrupted workers, verification and outbound screening. Phase 6 completed the local history checks and frozen comparison. Open-ended quality remains unproven. Preserve current approval modes, the user's project boundaries and the installed rollback.

## Phase 0 — Establish the baseline

**Implemented locally.** Join each dispatched chat request to its context preparation steps and provider usage. Pair the first meaningful payload with the matching stream, even if another stream finishes first. The bounded performance history contains labels, counts, timings and request identifiers. Keep prompts, file contents and credentials out of it. The context inspector describes the latest matching receipt.

- Missing cache counters remain unknown. Count input minus cache reads only when the provider reports cache reads inside the prompt total. Track creation separately. Never infer a discount, price or time saved from these counts.
- [ReplayProvider](../src/mind/episode.recorder.ts) can return the next recorded reply on a hash mismatch. Use replay to detect divergence, lost evidence and changes in request shape. A replayed answer cannot establish the quality of a changed prompt.
**Local baseline.** The [comparison record](../benchmarks/context/results/phase0-phase1-2026-12-18.json) identifies both working trees by content hash, including uncommitted source. The baseline was frozen before changing the request. Phase 0 used no live model. See Phase 1 for the separate MiniMax trials.

| Independent check | Baseline | Phase 1 |
| --- | ---: | ---: |
| Scripted package repairs with external behavior checks | 30/30 | 30/30 |
| Context assertions | 43/43 | 43/43 |
| Lexical retrieval at ranks 1 / 3 / 5, first and repeat | 23 / 38 / 43 of 50 | 23 / 38 / 43 of 50 |
| Histories with both version answers and every message recoverable | 30/30 | 30/30 |

The repair harness supplies edits. The hidden checks use locked package behavior and reject unchanged, incomplete and unrelated changes. Both arms made 104 tool calls, with one exact repeat each. File hashes, episode chains and check receipts matched. Three additional context cases only measure size. Retrieval used the same frozen source and 50 labels on both arms, excluding the retired desktop runtime. Seven top-five misses remain.

**Reproduction.** With the checkout's existing dependencies, Node and Bun, run `bash benchmarks/context/compare-local.sh BASELINE_ROOT CANDIDATE_ROOT NEW_DIRECTORY` from the checkout. Use snapshots with the same dependencies and a new absolute output directory outside either source tree. The runner writes per-arm records and a checked summary. Keep failed attempts. The [paired history grader](../benchmarks/context/paired-history.cjs) alternates order, checks an unchanged control, and rejects wrong or empty answers, missing messages, stale and dangling references. The package and retrieval runs are serial correctness controls. Their timings are unsuitable for a speed comparison.

## Phase 1 — Reduce context without damaging reuse

**First change.** In Smart mode at Instant and Medium depth, identical single-file observations in completed turns can refer to the first visible copy with the same arguments and text. The current task, steering, verification receipts and saved history stay intact. The projection runs after fitting and only applies when the request shrinks. High, xHigh, full context, correction, reporting, replay and overflow recovery bypass this change.

Across 30 constructed histories of 12 reads and two requests each, estimated serialized input fell from 428,517 to 314,175 tokens (26.7%). Ten histories per group gave 0% savings with unique observations, 19.3% with occasional repeats and 59.2% with frequent repeats. The unique requests were byte-identical. The second requests added the same 3,330 bytes in total beyond the shared prefixes. Local timing showed no clear change. This workload measures evidence retention and request size with a deterministic reader. The savings depend on repetition.

**Long turns.** In Smart mode, Instant and Medium now shorten older eligible reads in batches and keep recent results intact. Where the request budget permits, a successfully archived read can leave a small, query-ranked historical excerpt in its original request. It cannot authorize an edit. Replay, corrections and overflow recovery skip this restoration. For routes with explicit cache markers, the user message retains its breakpoint while the tool tail changes. MiniMax uses implicit caching. The marker path has local test coverage only.

**Signed worker comparison.** The [initial trials](../benchmarks/context/results/phase1-2026-12-18.json) include six rate-limited attempts. The [final comparison](../benchmarks/context/results/phase1-final-2026-12-18.json) uses the same frozen baseline, input hashes and independent grading. Both engines ran under local macOS signatures with disposable profiles. This covers engine workers only.

The old run estimate kept charging a full token per input byte after an unpriced, successful stream supplied no usage. Admission still uses that upper bound. After a normal text or tool finish on an unpriced route, only the default run estimate can substitute local tokenization with 25% headroom and 64 extra tokens. It keeps the full output reservation. Explicit run ceilings, provider spend records and token ledgers keep their original rules. Archived reads now share a bounded space and switch to shorter excerpts together.

| Scripted reads | Baseline values returned | Candidate values returned |
| --- | ---: | ---: |
| 24 single files | 9/24 | 24/24 |
| 48 single files | 9/48 | 48/48 |
| 48 files in paired ranges | 12/48 | 48/48 |
| 18 files in paired previews | 12/18 | 16/18 |

Run `node benchmarks/context/signed-long.mjs /path/to/Bimax.app 48` and repeat with `--pairs --ranges`. The [grader](../benchmarks/context/signed-long.mjs) requires complete ordered answers and unchanged files. Two values were outside the 18-file previews. Explicit ranges recovered all 18 on the candidate. On the 48-file single-read test, bytes beyond the preceding request's identical prefix fell 20.4% across the first 23 matched requests.

**Live MiniMax M3.1 Flash.** For each task, both arms used the same files, a fresh thread, five available keys, a two-request-per-minute setting and a 63-second delay before asking for two values again. Both returned every value and follow-up exactly.

| Task | Build | Model requests | Reported input | Reported cached input |
| --- | --- | ---: | ---: | ---: |
| 8 files | Baseline | 4 | 66,365 | 14,848 |
| 8 files | Candidate | 5 | 79,073 | 32,501 |
| 10 files | Baseline | 4 | 79,265 | 18,944 |
| 10 files | Candidate | 4 | 79,273 | 18,944 |

The key picker gives a cold prefix a chance to warm on the same healthy route. A large new observation is compared against the prior prompt size. The preference expires and yields to cooldowns, key removal and latency. The ratio of reported cached input to total input rose from 23.2% to 32.5% overall. The eight-file task accounted for the gain and used one more model request. Total input increased 8.7%. The matched ten-file task had identical cache counts. Provider cache placement is outside the engine. These totals cannot establish uncached billing, a speed gain or broad answer quality.

**Memory and behavior.** TypeScript now loads on demand from the signed bundle. Two 41-round trials in opposite orders with two concurrent threads each measured peak RSS of 702 and 703 MiB for the baseline versus 522 and 570 MiB for the candidate. Ending RSS was higher on the candidate. Each trial included a cancellation and recovered from injected 429 and 503 responses. Both builds passed 33/33 independent checks for scripted corrections and flagged three deliberately incomplete repairs.

## Phase 2 — Give project memory a lifetime

**Implemented locally.** [Project notes](../src/memory/project.memory.ts) record the canonical folder hash, source (manual, agent or worker), revision and predecessor ID. Only the active revision is searchable. Replacement discards the old text and embeddings. Deletion removes the active note. Neither operation rewrites past conversations. Legacy notes remain available in the original project-local store. Unscoped legacy notes in redirected stores are retained on disk and excluded from recall.

Use `/remember <fact>` to save a note, `/remember --replace ID <fact>` to correct it and `/remember --forget ID` to remove it. Use the current ID from the save result or memory search. An agent can explicitly replace an agent or worker note by ID. Manual and legacy notes require user correction. Similar wording alone never replaces another fact. A stale ID cannot overwrite a newer note. Workers save before sharing.

**[Signed comparison](../benchmarks/context/results/phase2-2026-12-18.json).** Run `node benchmarks/context/signed-memory.mjs /path/to/Bimax.app` on macOS. The test restarts the packaged engine per turn and deliberately shares one disposable state directory across two folders. The Phase 1 control sent the first folder's note to the second. Phase 2 passed all six automatic recalls and six explicit searches, including correction, restart and deletion. Both 48-file checks returned all values. The offline repair, retrieval, context and history scores matched the earlier gates. No live provider or installed app was tested in this pass.

## Phase 3 — Retrieve relevant, current evidence

**Implemented locally.** The [partial index](../src/memory/code.index.ts) reserves room for recent sources, then considers filename matches and direct dependencies. The [local ranking pass](../src/memory/code.rank.ts) uses term evidence across declarations and support from importing files. It runs on eligible unscoped natural-language searches using the SQLite word index. No external reranking service is required.

**[Signed comparison](../benchmarks/context/results/phase3-2026-12-18.json).** On the frozen source tree the Phase 2 and Phase 3 engines returned the following results through CodeSearchTool. Each excerpt was checked against the original lines.

| Out of 50 questions | Phase 2 | Phase 3 |
| --- | ---: | ---: |
| First result | 23 | 23 |
| First three | 38 | 42 |
| First five | 43 | 50 |
| Duplicate files in the first five | 0 | 0 |

Six recovered files ranked fourth or fifth. On the updated tree the same questions scored 24, 42 and 50. These questions informed development. Results on unfamiliar repositories remain unknown. Across 200 local searches per engine in alternating order, median search time grew from 9.67 to 17.20 ms. One signed run timed out during the second batch. A traced retry and an ordinary retry agreed on every ranking. Both 48-file exercises, memory isolation and seven package exchanges passed with disposable profiles and loopback. The separate offline comparison preserved repair diffs, context outcomes and paired history grades.

**Historical checks.** [Solution receipts](../src/mind/solution.receipt.ts) retain the project fingerprint, commit when available, verified revision, edit and input hashes, check identity, exit and test count. Only completed edits covered by a supported, statically traceable passing check qualify. Recall re-resolves the inputs and treats all results as historical. No previous pass satisfies a current check. [Regression tests](../src/__tests__/solution.receipt.test.ts) cover unrelated commits, uncommitted edits, test changes, missing files, links, shared state and non-Git folders. The signed recall exercise seeded a receipt from the source runner and checked the outgoing context after a restart, in another project and after an edit.

**Reproduction.** Append `--improve-retrieval` to the Phase 0 comparison command to require all 50 top-five hits, strictly better recall, stable rankings, no duplicate files and no loss in aggregate first-place or top-three hits. The default comparison still requires identical rankings. Run `node benchmarks/context/signed-retrieval.mjs /path/to/Bimax.app BASELINE_ROOT NEW_DIRECTORY/base-retrieval.json` on macOS for the signed check.

## Phase 4 — Coordinate workers and recover interruptions

**Implemented locally.** Bimax checks for duplicate assignments within a team and shares bounded, untrusted notices about dependencies, export changes and blockers. Requested worktree isolation must succeed before a worker can start. [Integration](../src/core/worktree.manager.ts) rechecks checkout identity, branch, revision, index and file contents. It stops on drift or overlapping changes in the parent.

[File claims](../src/core/file.claims.ts) coordinate participating Bimax writers. A conflicting lease, unreadable registry or failed persistence blocks the write. External editors do not take these leases. [Worker recovery](../src/core/worker.recovery.ts) records intent before mutation and keeps separate checkpoints under the profile. Uncertain writes, changed worktrees and stopped drafts require inspection. Eligible retries reserve the assignment before dispatch.

**[Signed checks](../benchmarks/context/results/phase4-2026-12-18.json).** Run `node benchmarks/context/signed-workers.mjs /path/to/Bimax.app` with and without `--interrupt`. A disposable Git fixture exercises delegation, a scoped approval and an isolated edit. Interrupting after that edit preserves the matching file digest. A fresh engine refuses to replay the write. Both paths check the parent file, index and HEAD. Source tests separately cover watchdog timeout, contention, storage failure and drift. These runs use loopback responses and do not measure live model decisions.

## Phase 5 — Verification, privacy and small user-facing improvements

The Tool calls panel lists current checks in expandable details. A retry replaces only the matching command. Test totals are separate from evidence that the check covered the edited files. Explicit runner paths take precedence over the scope suggested by a command name. No additional check is required.

Bimax screens model-supplied web, shell and MCP arguments for recognized credentials before dispatch. This is pattern-based and does not guarantee detection of arbitrary secrets. Approval and sandbox checks still apply. A suggested rule is saved only from a matching folder and thread preview after an explicit save. It grants no permissions.

Welcome prioritizes pending approvals, resumable tasks and reviewable work. With a Git change focused, the arrow keys move between visible changes. Enter opens the diff and Escape on the Back button restores focus.

**[Phase 5 results](../benchmarks/context/results/phase5-2026-12-18.json).** The locally signed engine used disposable projects and a loopback provider. A real npm test receipt matched an independent Node run. Synthetic web and shell arguments were blocked without echoing credentials into tool events or later provider requests. MCP used a local stub in source tests. Keyboard checks used packaged renderer assets with a simulated desktop bridge. No live provider, external MCP service or installed app was tested in this pass.

## Phase 6 — History and final comparison

Browse chats searches user and assistant messages and titles in the open project, including archived project threads. The separate Threads list searches quick tasks and their folders. Legacy sessions without a saved thread still use title and date. Archive search reads snapshots in a local worker and keeps no separate transcript index. Moving a chat to the Bin removes it from search. Undo restores it. Opening a chat leaves Recents unchanged until the user sends a message.

**[Final comparison](../benchmarks/context/results/phase6-2026-12-18.json).** Both signed engines used deterministic loopback replies in disposable profiles. The candidate engine matched Phase 5 byte for byte. The gains below are cumulative across the phases.

| Check | Frozen baseline | Candidate |
| --- | ---: | ---: |
| Repairs matching independent checks and test receipts | 30/30 | 30/30 |
| Unchanged fixtures incorrectly accepted | 0/30 | 0/30 |
| Expected source in first / first three / first five results | 23 / 38 / 43 | 23 / 42 / 50 |
| Values returned from 48 single-file reads | 10/48 | 48/48 |
| Values returned with grouped ranges | 12/48 | 48/48 |
| Project memory isolation | Cross-project recall | Passed |

The source comparison accepted all 30 synthetic history pairs on both sides. Estimated input fell from 428,517 to 314,175 tokens. The timing comparison found no measurable improvement. These are development fixtures. They do not measure live provider performance or success on unfamiliar tasks.

Run `node benchmarks/context/signed-history.mjs /path/to/Bimax.app` on macOS to exercise the packaged storage worker. The trial searched 103 snapshots, rejected a symlink, and checked removal, restoration and reload. The renderer check used packaged assets with a simulated bridge. Source tests exercised the Bin and Undo actions.

## Cross-phase validation, 18 December 2026

The [comparison record](../benchmarks/context/results/phase-final-2026-12-18.json) identifies the frozen, live and final signed builds by hash. The installed app was left alone.

Grouped Smart reads reserve room for exact identifiers from the request. BiMax records each visible span separately for edits. When older results are archived, the historical preview divides space by file, even if a file contributed several spans. On the 48-file test without explicit ranges the baseline returned 14 values, the first correction returned 38 and the final build returned all 48. To repeat this check, run `node benchmarks/context/signed-long.mjs /path/to/Bimax.app 48 --pairs`. Add `--ranges` to test explicit ranges.

The spend ledger uses a SQLite write reservation while publishing the JSON balance. A terminated worker no longer leaves its own lock file behind. A regular lock file from a previous version still blocks a competing writer. The crash regression interrupts publication and verifies the previous balance and cap.

The final signed build passed 30 scripted repairs, including seven multi-file cases, and 33 behavioral checks in each of two variants. All six deliberately incomplete repairs required review. Both builds used predefined edits here. Search found 50 of 50 expected files in the first five results, with 23 first-place hits. Median search time was 14.32 ms across 200 searches, down from 17.25 ms before this pass and above the frozen 9.75 ms. Two concurrent threads completed 41 rounds on both builds. Peak process memory was 707 MiB on the baseline and 481 MiB on the candidate in one paired trial.

Live MiniMax answered the eight-file task and follow-up correctly on the frozen build and the candidate immediately before the final compaction change. Total reported input fell from 67,857 to 61,033 tokens. The cached fraction fell from 21.9% to 19.4%. The final build replayed the three recorded reads and retained all eight values. This small trial does not establish general coding quality or typical provider latency.

## Signed validation follow-up, 18 December 2026

The [validation record](../benchmarks/context/results/phase-validation-2026-12-18.json) compares the frozen build, the previous candidate and the new signed candidate. A repeat build produced the same engine bytes.

| Offline engine search | Frozen | Previous | Candidate |
| --- | ---: | ---: | ---: |
| Expected file first | 23/50 | 23/50 | 24/50 |
| Expected file in first five | 43/50 | 50/50 | 50/50 |
| Median over 200 searches | 9.64 ms | 14.68 ms | 7.27 ms |
| 95th percentile | 11.89 ms | 21.88 ms | 11.90 ms |

The extra desktop set scored 12/16 in the first five on both the previous and current engines. The misses cover chat search, isolated project creation, file browsing and extension icons. Expanding to 20 results recovered all except chat search. Run `node benchmarks/context/retrieval.cjs . app /tmp/bimax-desktop-results.json --desktop` with a fresh output path.

The signed worker trials passed all 30 scripted repairs. The graders rejected all six incomplete variants. These trials supplied the edits. Single-file reads recovered 48/48 values but used about twice the estimated input of the frozen build, which recovered 10/48. Paired previews recovered 48/48 with 6.8% less estimated input than the frozen build.

When a verification helper exits, the engine checks once more for its receipt. In a forced startup failure with a three-second deadline, reporting missing evidence took 103 ms instead of 3,043 ms. The command never ran in either case. This does not establish why a receipt was missing in an earlier trial.

The first MiniMax candidate attempt ended with a connection error after three successful reads. During the retry the launcher exited between builds. I restarted only the candidate leg with the same engine, fixture and prompts. Both builds returned all eight values and the two follow-up values in order, leaving the inputs unchanged.

| Live MiniMax M3.1 Flash | Frozen | Candidate |
| --- | ---: | ---: |
| First answer | 93.88 s | 64.50 s |
| Follow-up | 3.51 s | 2.64 s |
| Tool calls | 4 | 4 |
| Provider rounds | 5 | 4 |
| Reported input | 72,537 | 66,417 |
| Cached input | 29,848 | 18,910 |
| Input minus cached input | 42,689 | 47,507 |

The comparison covers one completed pair and excludes the pause between turns. The candidate used more uncached input. The live task tested reading and recall. It did not test autonomous coding or automatic recovery from a dropped provider connection.

The unchanged scan test passed after stale framework caches were removed. The Neural Engine compiler had reported insufficient space. Low disk space can still force lower-confidence OCR.

## Cache and interruption follow-up, 18 December 2026

[Signed comparison and controls](../benchmarks/context/results/phase-resilience-2026-12-18.json)

The engine keeps a healthy route when measured prefix reuse offsets a small latency difference. Older reads are released in batches during long discovery. A pinned model can retry a transient failure on the same model before tool dispatch. The desktop search now considers small implementation modules supported by both filename and passage evidence.

- Signed search returned the expected file in the first five results for 16/16 desktop queries, up from 12/16. The engine set stayed at 50/50. Desktop top-one remained 7/16. Both source snapshots scored 10/16 on additional phrasings recorded after the change.
- Two scripted 48-file runs estimated 333,814 and 332,245 uncached tokens previously, then 280,867 and 280,869. All returned 48/48. The simulation uses a separate prefix cache per key.
- The preceding candidate stopped on an injected socket loss after two reads. The new candidate recovered from socket loss and throttling, retried identical messages and tools, and completed eight reads once each. All 30 scripted repair diffs matched the earlier run and passed independent checks and receipt checks.
- The frozen live run stopped at a rate limit. MiniMax M3.1 Flash completed the candidate read and recall tasks in 68.2 and 1.75 seconds with a five-key pool. It reported 18,910 cached tokens out of 66,417, identical to the preceding successful candidate trial. This run provides no evidence of improved live cache reuse or recovery from a real provider interruption.
