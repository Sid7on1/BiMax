# Context, durable memory and RAG audit — 2026-10-18

## Exact numbered findings in saved notes — 2026-12-06

**Implemented and Measured on the installed Mac fixture.** The reader received
`1. 56. …` and selected no excerpt when asked for the stylesheet finding number.
Changing the excerpt labels still produced an empty selection in the reproduced request.
For an explicit file finding-number lookup, Bimax now checks the retrieved source for
a uniquely matching numbered file entry and quotes the original line. A basename must
identify one path and one number among eligible evidence. Clipped passages and fenced
examples do not qualify for the direct lookup. Other questions use the existing
grounded reader.

Paired runs on the signed app with the same 14 project-note excerpts, MiniLM and Qwen2.5
3B improved from 9/11 to 11/11. The old reader declined both numbered lookups with the
right notes available. The update quoted the stylesheet and hook at 56 and 57 with zero
reader calls for those turns. Three existing grounded answers, ordinary chat rendering,
and all five unsupported refusals were preserved. Two refusals had a related excerpt
and three had no recall. The refreshed same-chat and app-relaunch checks reproduced
the saved transcript without replaying turns. All 922 checked profile files survived
the signed update.

Engine typecheck, 60 focused tests, package verification and strict signature passed.
Disabling direct selection or permitting conflicting numbers failed the corresponding
source-mutation assertions. Evidence is retained in `numbered-note-answer.4Jet1O`.
[Acceptance gates](08_ACCEPTANCE_GATES.md) and the
[R02 journey](competitive/examples/R02_RETRIEVAL_TRUTH.md) guided the verification.
Independent corpora, broader reader and embedding combinations, and full R02 remain **Target**.

## Saved-note answers across chat reopen — 2026-12-06

**Measured on the installed Mac app.** The signed Markdown build used 13 verbatim
project-note excerpts in an isolated project and profile with real local MiniLM and
Qwen2.5 3B. The normal chat calculation returned exactly `56.`. The grounded stylesheet
size answer quoted the real audit entry and rendered its decimal marker at 56. Both
renderings survived selecting the original saved chat and selecting it again after a
clean app quit and relaunch. The fixture compared the complete saved snapshot and
transcript and saw no repeated reader request.

All four unsupported note questions showed “I couldn’t find an answer in the saved
notes.” Two had no recall and made zero reader requests. The other two retrieved
related notes lacking a change date or exact conversation UUID, and the reader returned
an empty selection. Three of four supported questions answered correctly. The reader
also abstained on the stylesheet finding-number question even with the correct numbered
excerpt present. The smaller Qwen2.5 0.5B diagnostic refused all four unsupported
questions but missed both stylesheet questions and returned `16.` for the calculation.

[Acceptance gates](08_ACCEPTANCE_GATES.md) and the [R02 journey](competitive/examples/R02_RETRIEVAL_TRUTH.md)
guided the grade. The local evidence directory `saved-note-reopen.DXBiU3` retains the
provider requests, source provenance, snapshots, transcripts and grader mutations. Full
R02 and broader model qualification remain **Target**.

## Natural questions about saved notes — 2026-12-06

**Implemented.** Direct questions such as “What do my saved notes say about the snapshot
limit?” and “According to my notes, which conversation does Home Resume use?” enter the
same grounded reader as the explicit saved-notes prefix. The engine strips the source
phrasing before retrieval. Routing is evaluated per turn and does not modify the user
message, switch models, or make a separate classifier call. General questions about the
notes feature and requests to act on notes continue through the ordinary chat path.

**Measured on the installed Mac app.** All 12 graded turns used real local MiniLM and
Qwen2.5 3B. Four natural lookups and the explicit-prefix control selected and rendered
supported excerpts. Four no-answer questions rendered the saved-notes refusal. Two had
no recall and sent no reader request. Two reached the grounded reader with a related
note and an absent date or UUID. Three ordinary chats rendered real reader answers
through the normal engine path. In one conversation, a calculation, a grounded snapshot
limit lookup and an astronomy question followed in order under the same conversation ID.

The first ordinary probe returned `56.`, which the existing shared Markdown renderer
displayed as an empty numbered-list item. The retained first attempt records the blank
reply. The final fixture requested a full sentence. A separate observation harness error
was corrected before the final run. The signed package passed engine and Desktop type
checks and the package gate. The install preserved 922 checked profile files. Five
focused suites passed with 86 tests and four skips. Both source mutations failed as
intended. Evidence is retained as `natural-memory.vVtpzX`. Broader language and reader
qualification and full installed R02 remain **Target**.

## Answers from saved notes only — 2026-12-06

**Implemented and Measured on the installed fixture.** Start a message with
`From saved notes only:` or `Use only my saved notes.` to restrict the answer to recalled
memory. The existing retrieval gate runs against the question alone. An empty result produces
a local refusal without a reader call. When evidence is available, a compact, tool-free request
asks the configured reader to select numbered excerpts. Bimax checks the completed selection
and renders the source text. It can include a neighboring sentence from the same paragraph
when that sentence supplies additional terms the question asks about. An invalid or truncated
selection produces a verification failure message. Ordinary chat retains its general-purpose
behavior and the regular retrieval path.

In the previous real-note run, all eight answering sources reached the reader, but it skipped
the stable input ID and 32 MiB facts and exhausted its output allowance on Home Resume. On the
same eight underlying questions, the signed installed app with real local MiniLM and Qwen2.5
3B rendered **8/8** correct fact answers, up from **5/8**. The end-state grader checked that
every shown fact was present in its note and every excerpt sent to the reader belonged to the
intended source. All eight no-answer turns rendered the saved-notes refusal. Six had no recall
and made no reader call. The other two supplied relevant notes that lacked the requested
change date or concrete conversation UUID, and the real reader selected no excerpts.

The engine build, Desktop typecheck, strict signature and package gates passed. Five focused
Jest suites passed with 73 tests and four skips. Source mutations restoring a reader call with
empty recall or returning unchecked model prose failed their assertions. The signed install
preserved all 922 checked profile files. The run is retained as `memory-reader.2jdJUV`.
The selector can still pick an irrelevant sentence from a relevant note. Broader reader and
corpus qualification, ordinary automatic recall answer quality and full installed R02 remain
**Target**.

## MiniLM clear-winner recall on real project notes — 2026-12-06

**Implemented and Measured on this fixture.** The missed umbrella paraphrase ranked its
correct note first at 0.395 cosine, with the next distinct note at 0.294. The ordinary
MiniLM path retains its 0.42 floor. With raw MiniLM queries, a match down to 0.39 can
qualify if it leads an observed distinct runner-up by at least 0.10. Ambiguous scores and
single-candidate stores still require the ordinary floor. The change adds no embedding
request and retains the existing named-subject, identifier and excerpt guards.

The signed installed build answered the original question with **Hazel vestibule**.
The outgoing prompt contained only the umbrella note. A separate paired holdout used
12 verbatim passages from seven project records and 14 fresh questions. On both installed
builds, MiniLM recalled the intended source for all eight answerable questions, brought
in zero unrelated notes, and sent no recall for all six unsupported questions. Matched
outgoing requests and rendered Qwen2.5 3B answers show no regressions. The strict answer
rubric passed five of eight fact answers in each arm. The reader missed the stable-input
ID and 32 MiB facts and truncated its Home Resume answer on both builds. The six unsupported
questions had identical answers between builds. Three used the expected refusal wording.
One answered with general runner information outside the notes.

Six focused Jest suites passed with 89 tests and four skips. Removing the new admission
rule lost the paraphrase and removing its lead requirement admitted the close distractor
in isolated mutations. Engine build, Desktop typecheck, strict signature, and package and
app-action gates passed. The replacement preserved all 922 checked profile files. Evidence
is retained in `minilm-project.7Ns4Cr`. This verifies the scoped MiniLM change. Independent
corpora, reader reliability across models, and full installed R02 remain **Target**.

## Model-calibrated memory admission and shared identifiers — 2026-12-06

**Implemented.** Automatic recall and the explicit memory search tool use the same admission
policy. An exact identifier must appear as a whole token. The requested terms must occur within
160 characters of a matching token on either side. Each question clause selects the strongest
lexical coverage independently. When two notes tie for an identifier's best matching clause,
recall abstains for that clause. Named lookups require the named subject and corroborating
terms. A dense-only fallback requires enough passage text to carry a fact and returns a single
document after checking its lead over the best distinct runner-up.

| Measured embedding space | Default query format | Minimum cosine | Minimum lead |
|---|---|---:|---:|
| MiniLM 384 | Raw question | 0.42 | 0.018 |
| Nomic Embed Text v1.5 768 | Nomic search-query prefix | 0.57 | 0.018 |
| Snowflake Arctic Embed 110M 768 | Snowflake search-query prefix | 0.18 | 0.038 |

The previous 32-question fixture served as development data. The Snowflake query format changed
the score scale while improving source separation. The low absolute floor applies to that
format. Existing passage vectors and the embedding-space stamps remain compatible. Explicit
query instruction overrides retain their behavior and use conservative admission for the
modified query format. Other embedding spaces use the legacy floor with a lead check.
This path adds no model requests and uses the established excerpt budget.

**Measured on the fresh installed holdout.** The fixture has 44 synthetic notes and 36
questions, including 26 answerable questions and ten negative controls. Both signed builds
ran all three routes in the installed Mac app. All 216 scored answers rendered in fresh
conversations. The fixed Qwen2.5 3B reader, its input after removing recall, and each
embedding model digest matched in every pair.

| Route | Correct answerable / 26, before → after | No-answer prompts with recall / 10, before → after | Prompts with unrelated excerpts / 36, before → after |
|---|---:|---:|---:|
| MiniLM | 25 → 25 | 5 → 0 | 10 → 0 |
| Nomic Embed Text v1.5 | 26 → 26 | 10 → 0 | 36 → 0 |
| Snowflake Arctic Embed 110M | 25 → 26 | 10 → 0 | 33 → 0 |

All four qualified shared-ID questions returned the intended note on every updated route.
The ambiguous bare identifier sent no recall. All routes preserved four long-line facts and
four multi-source answers. No previously correct answer was lost under the reviewed rubric.
MiniLM still missed the umbrella paraphrase that it missed before the update. The frozen
grader and the reviewed results are both preserved. The sole rubric adjustment accepts the
plural “18 minutes” alongside the compound “eighteen-minute” in every arm.

Two attempts hit a cold-reader delivery timeout. The test continued from the last rendered
answer and kept both raw invalid attempts. The install preserved the manifest of 922 profile
files. Engine and app typechecks, 153 focused Jest tests, 133 Bun tests, the signed package
gate, and three assertion-caught source mutations passed locally. The run is preserved as
`memory-calibration.zIYSAK`. The fixture SHA-256 is
`7a6c4f21daf61eab9fb26f542e16be20b495866d6dfd4c8c2967c2c4ebde5ea6`.
Independent corpora and readers, native reranking and full installed R02 remain **Target**.

## Installed memory answer holdout — 2026-12-06

**Measured on this fixture.** The signed installed Mac app ran 32 fresh questions against an
empty store and each of three local embedding routes. The 38 synthetic notes and answer rubric
were frozen before inference. The questions contain 24 answerable cases and eight no-answer
cases. Each scored answer came from Qwen2.5 3B and rendered in its own installed-app conversation.
The reader received one common grounding instruction and no tools. The adapter neutralized the
per-conversation ID in the system prompt. The full requests match the empty-store control once
the recalled-memory block is removed. The local reranker endpoint was unavailable.

| Recall route | Answerable correct / 24 | Expected abstention wording / 8 | No-answer prompts with recall / 8 | Prompts with unrelated excerpts / 32 |
|---|---:|---:|---:|---:|
| Empty store | 0 | 8 | 0 | 0 |
| MiniLM | 21 | 7 | 2 | 6 |
| Nomic Embed Text v1.5 | 21 | 4 | 8 | 32 |
| Snowflake Arctic Embed 110M | 20 | 5 | 6 | 25 |

All three embedding routes answered the four long-line cases correctly. Their complete
evidence counts were 22, 23 and 22 of 24 respectively. All three answered the shared-ID
relay question incorrectly even though the correct relay was present in the prompt. Nomic
also offered a curator badge code as a parking validation code. Some strict abstention misses
were differently worded refusals. Snowflake sometimes sent a repeated, non-answer archive
header from one of the long notes. Its exact source cannot be distinguished in those prompts.
No run included the code-scoped control marker.

Replaying the captured query embeddings against the seeded vectors isolated a cross-model
threshold issue. Nomic's highest distractor on each no-answer prompt was between 0.532 and
0.676 cosine. The median number of distractor notes reaching 0.42 was 30 for Nomic, zero for
MiniLM and one for Snowflake. These are the Bimax-configured embedding routes and an 8 GB Mac.
They establish neither an optimal threshold nor a ranking of the models under other settings.

The receipt audit verified 128 rendered answers, fixed reader/model digests, unchanged
fixture checkout and config, matched prompts and caught invalid grader inputs. Two initial
transport attempts timed out before the installed app rendered its first answer. Their raw
receipts were retained and the runs repeated with a warmed reader, using the same frozen
input set and scoring rules. Runtime code, the signed installation and saved user settings
were left as they were. The run is preserved as `memory-holdout.cSnqQD`. Its fixture SHA-256 is
`ab15f05997c13fdf2161d1a0d03ff80b892deb09e0b330c5bb8278719364e6d5`.

The broader zero-unrelated-note gate failed. Model-specific score calibration, filtering
same-identifier distractors and live reranking remain **Target**. This measurement covers one
reader and a synthetic note corpus. General model answer quality and the full installed
[R02 journey](competitive/examples/R02_RETRIEVAL_TRUTH.md) remain Target.

## Memory relevance and long-line excerpts — 2026-12-06

**Implemented and verified in the installed Mac app.** A04 and A05 now have a shared policy for
automatic recall and explicit memory search. A lexical match needs a majority of the distinct
query content terms in one candidate passage. A semantic-only match needs a finite cosine of at
least 0.42 in the active embedding space. Both checks happen before candidates consume the
retrieval limit. MiniLM queries default to raw text and continue to honor the explicit query
instruction override. Stored passage vectors keep their format and embedding space.

Oversized matching lines use a window around the strongest cluster of query terms. The window
reserves room after the terms for values such as codes and times, keeps the existing automatic
recall budget, and derives the recorded evidence from the excerpt actually sent. The explicit
memory tool uses the same excerpt selector and bounds each result to 1,800 characters.

The before/after fixture used real local Ollama `all-minilm`, an isolated profile and project,
and a loopback chat endpoint that recorded the app's outgoing prompts. The original installed
build passed 2 of 5 controls. The updated, locally signed build passed all 5 from
`/Applications/Bimax.app`. Each question with no stored answer sent no recall block. The
dog/vet paraphrase, exact diagnostic ID, and recovery code near the end of the long line reached
the outgoing prompt. The long-line block was 1,896 characters including its header, within the
2,000-character fixture cap. The fixture checked the repository contents and HEAD. The install
matched the build and the pre-update manifest of 922 profile files.

Ten focused Jest suites passed with 125 tests and one existing skip. Both Bun test groups passed
with 133 tests total. The engine build, Desktop typecheck and signed package gate passed. Two
isolated source mutations failed their intended assertions when they removed the cosine floor
or restored head-only trimming.

The cutoff was chosen conservatively on an eight-note, twelve-query MiniLM calibration. It
retained six of seven positive top matches and rejected all five negatives. The missed CI
paraphrase scored 0.231. General answer quality, calibration across other embedding spaces,
full installed retrieval and recovery qualification, and rival comparisons remain **Target**.
See the [acceptance gates](08_ACCEPTANCE_GATES.md) and
[R02 retrieval truth contract](competitive/examples/R02_RETRIEVAL_TRUTH.md).

## Repair follow-through — 2026-10-18

[Record 102](102_MEMORY_REPAIRS_AND_BOT_KERNEL.md), designed first in [record 101](101_MEMORY_INTEGRITY_AND_PERSONAL_BOTS_PLAN.md), implements repairs for **A01, A02 and A03** with local end-state and source-fault qualification. A01 now coordinates reload/mutation/publication across workers/processes; A02 fences delayed vectors by generation and exact source identity; A03 shares endpoint/reranker construction between parent and workers. The original findings and raw reproductions below remain the historical audit, not current claims that these three repairs are absent. Final verification details and remaining installed/release limits are in record 102.

**A04 and A05 remained open at this stage.** The December follow-through above records their fixes. Broader live context/model-summary quality, independent RAG answering, embedding/reranker qualification and installed recovery/resource gates remain Target. The bot kernel adds versioned definitions, scoped private retrieval and bounded worker context; creation UI, shared knowledge grants, unrestricted nested delegation, schedules and action-capable personal bots remain Target. No rejected RAG candidate is activated.

Original audit status, before record 102: scoped source audit with **locally reproduced defects**, passing existing regression checks and an offline context benchmark. Repairs were **Target** at audit time. The original audit changed no production source, provider configuration, installed application or previous benchmark result. Current repair status is in the follow-through above; live quality, installed qualification and Product-ready remain **Target**.

## Original audit verdict

Context orchestration has a substantial implemented correctness foundation. Durable memory still has data-integrity and worker-configuration defects. Memory RAG has a working retrieval pipeline, but strong answer quality is not established. This is more than release polish, and the evidence does not support a credible percentage-complete or delivery-date estimate.

The remaining work is six packages: memory write/version correctness; worker retrieval configuration parity; evidence selection and abstention; model-aware context qualification; semantic retrieval/answer qualification; and installed recovery/resource/release qualification. These are delivery slices, not equal units of effort. The first two are bounded engineering repairs; later slices require fresh experiments and can reject candidates again.

## Scope and guidance

Audited working-tree source at HEAD `7d1346dd9f428ce780871a652ce2f3a27b5388f6`; the checkout already contained extensive uncommitted work (92 modified and 142 untracked entries at initial inspection). Findings concern those current working-tree bytes, not HEAD alone. Source hashes and raw audit outputs are retained in `evidence/2026-10-18-context-memory-audit/`.

Guidance: product-reset README; records 01/05/06 for ownership history; 08 acceptance gates; competitive README, rival studies, model-independent strategy, gap register and evaluation rules; R01/R02 contracts; records 50/51, 93–98 and current build sequence. The Mac Buddy vision's performance, memory-copy and hardware/resource requirements guide resource limitations. Records 55/64 and later current ownership notices supersede the historical split diagrams. `competitive/03_CAPABILITY_MATRIX.md` is still missing and supplies no audit evidence.

Source inspection covered request accounting and AgentLoop admission/recall wiring, history retention, ContextManager compaction, evidence identities/dependencies, continuation/archive bounds, memory settings/embedding contracts, vector-store mutation/search/backfill, parent/sub-agent worker construction, code-search admission and state ownership. This is not an exhaustive function-by-function audit, an installed journey or a whole-app security/release certification.

## Prioritized findings

### A01 — P1: separate memory writers can acknowledge writes and lose a note

`src/memory/vector.store.ts:216`, `:452` and `:358`: the mutex belongs to one VectorStore instance. Reload, mutate and whole-file rename do not share a transaction with another instance. Atomic rename prevents partial JSON; it does not merge another writer's update.

**Reproduced:** pause writer A at its existing asynchronous save boundary after its read/mutation. Writer B writes a different note and returns successfully. Resume A; it also returns successfully. Disk contains only A. The probe checks that B was independently present before A resumed. Two acknowledged writes retain one note.

This matters beyond a hypothetical second constructor: `src/engine/worker.entry.ts:189` constructs a distinct store in a sub-agent worker, while `src/core/container.ts:281` constructs the parent's. The comment claiming the worker shares the parent's store describes shared configuration/file identity, not a shared JavaScript mutex. The app's same-folder task scheduling guard limits simultaneous foreground Bimax Thread dispatch; it is not a memory-file transaction across parent/sub-agent isolates or delayed recency writes. No installed data-loss frequency was measured.

**Required repair:** serialize the full reload/mutate/publish transaction by canonical store identity across isolates/processes, or use a transactional store/service. Preserve deduplication, deletion, recency, failed-write and restart semantics. Add deterministic concurrent writer and process-boundary tests before calling this fixed.

### A02 — P1: delayed backfill overwrites a newer chunk's correct vector

`src/memory/vector.store.ts:767` snapshots chunk IDs/text, releases its mutex for embeddings, then `:788` publishes by chunk ID without comparing the selected text/version. Chunk IDs reuse document ID plus ordinal.

**Reproduced:** an old unembedded note starts backfill. While its embedding waits, replace the same note and persist its correct new vector `[0,1]`. The old result `[1,0]` returns; backfill overwrites the new vector while retaining the new text and active-space stamp. This is reproducible inside a single store instance; a cross-process collision is unnecessary.

**Required repair:** bind publication to the selected document/chunk generation, exact content and embedding-space identity; revalidate after the await. Reject or requeue changed/deleted/replaced selections. For other store instances, reconcile disk state under the shared mutation authority from A01.

### A03 — P1: sub-agent embeddings ignore the configured endpoint

The parent honors `memorySettings.embeddingBaseURL` before accessing the chat key pool (`src/core/container.ts:249`). The worker resolves the same settings but supplies only the chat-key resolver to its embedder (`src/engine/worker.entry.ts:183`). It also does not compose the parent's optional local-reranker fallback.

**Reproduced at the resolver seam:** execute the exact current worker resolver body with a configured loopback embedding URL and a fake hosted chat route. It reads the chat key and returns the hosted route. Synthetic credentials and a reserved `.invalid` hostname ensure no provider call. This is an extracted-resolver check, not a complete worker/HTTP journey.

An ordinary worker can therefore use a different embedding destination from the configured parent, fail to find a local model remotely, or attempt to send memory text to the chat endpoint. Sovereign egress policy may separately refuse that request. This audit did not observe personal data leaving the machine or claim such a refusal was bypassed.

**Required repair:** share the retrieval-construction policy across parent and workers, preserving endpoint precedence, keyless local operation, chosen models/dimensions and local reranker configuration. Verify actual worker requests with an isolated local HTTP fixture and no hosted credentials.

### A04 — P2: dense retrieval can inject unrelated evidence without abstaining

`src/memory/vector.store.ts:594` admits every eligible same-space dense score into top-k without an absolute relevance floor. `src/memory/recall.ts:139` disables its unknown-subject abstention whenever dense candidates exist.

**Reproduced:** a query about neutrino oscillations has no lexical matches against an orchard-pruning note; controlled unit vectors have cosine zero. Lexical search returns nothing; automatic hybrid recall injects the orchard note and reports dense active.

This demonstrates an admission-policy gap, not a real-model false-positive rate. Code search uses a different SQLite/dense-floor contract; this finding must not be applied to it indiscriminately.

**Required repair:** qualify semantic sufficiency/abstention with independent no-answer, unrelated, multilingual and paraphrase cases. Calibrate any admission rule on the actual embedding space; an arbitrary universal cosine threshold could delete legitimate paraphrases.

### A05 — P2: a matched oversized line loses the answering clause

`src/memory/recall.ts:228` finds a matching line, then takes its head when it is longer than the allowance. Production still defaults to 1,800 excerpt characters and three returned documents (`:111`), after reserving later-source room.

**Reproduced:** a single 804-character source line ends with a query-matching launch code. A 120-character excerpt contains only background and omits the code. A short-line control retains the code. Records 97–98 already diagnosed this family; the audit confirms it remains in production after their rejected candidates.

**Required repair:** develop independent long-line/whole-relation/multi-source/date cases, then compare excerpt selection at equal budgets. The archived 6,000-character candidates cannot be promoted on their LongMemEval gains alone; their adoption rule failed.

## What is already implemented and locally checked

- Main-request budgeting counts system instructions, schemas, history, actual reply allowance and a margin, and refuses impossible fixed costs before auxiliary work.
- Recent-history selection protects the active human request and complete leading tool exchanges. Continuation state, bounded archives, versioned evidence and actual text-residency accounting preserve inspectable context through local compaction cases.
- Stop/deadline/epoch fences prevent tested late summary/recall publication; failed summaries retain an explicit unavailable state and bounded recovery evidence.
- Memory has real-backend interfaces, chunking, BM25/dense rank fusion, scoped candidate admission, source-diversity backfill, configured reranking/degradation reporting and embedding-space checks.
- Code retrieval has a distinct SQLite/FTS5 path with source read-back admission, scope, restart and embedding-space regression coverage. Bun is the declared runner for runtime-dependent retrieval tests.

These mechanisms have local regression evidence. They do not establish that a live summarizer retains every constraint, that a recalled note answers the question, or that installed long tasks survive every interruption.

## Existing answer-quality evidence

The source SHA-256 of production `recall.ts` remains `a849be001290b83ef3cc59945232634dd628001780120121d7d9759d9a6ff7ef`, matching record 98's unchanged baseline.

| Preserved experiment | Baseline → candidate | Decision / limits |
|---|---|---|
| Record 96, fixed 100 classic + 100 MAB subset | 40/100 classic; 39/100 custom-judged MAB | First subset measurement, no answer-quality gain comparison; answerable classic accuracy 26/85 despite 94.06% source Recall@3 |
| Record 97, fresh paired 100+100 | Classic 43→64/100; MAB 51→45/100 | Rejected; reader input 2.45× |
| Record 98, fresh paired 25+25 | Classic 6→13/25; MAB 15→15/25 with three gains/three losses | Rejected; reader input 2.51× |

Different cohorts cannot be combined into a trend or an overall production accuracy. These runs use configured Nemotron as both reader and judge, real local all-minilm embeddings and no active reranker. They are not an official leaderboard or representative full-population score. Source recall and answer accuracy have different denominators and meanings.

The quality gap is real enough to prioritize, but these experiments do not causally separate extraction, reader reasoning, ranking, embedding truncation and judge errors. Record 98 reports query and passage truncation, plus a possible judge/format disagreement. Independent judging, oracle/raw-history controls and equal-budget comparisons remain necessary.

## Remaining delivery order

Current follow-through: rows **1–2 are implemented and locally qualified in record 102**; rows **3–6 remain open**. The original contract below is retained to show what the repairs had to prove. Bot product UI, broader authority and installed qualification are separate remaining work in records 101–102.

| Order | Work package | Completion evidence still required |
|---|---|---|
| 1 | Memory integrity: A01/A02 | Concurrent parent/worker writes preserve all acknowledged notes; stale backfills cannot overwrite replacements; failure/restart and mutation-qualified assertions |
| 2 | Worker configuration: A03 | Parent and real worker use the configured local/remote retrieval policy; local keyless mode and reranker fallback verified with loopback requests |
| 3 | Evidence selection and abstention: A04/A05 | Independent positive/no-answer/long-line/multi-source/update/date fixtures, equal-budget ablations and a new frozen candidate meeting its adoption rule |
| 4 | Model-aware context management | Auxiliary input uses the actual lite-model window/output reserve rather than only a fixed 96k-character allowance; provider tokenizer/image-cost cases and live long-horizon summary/constraint checks across declared model tiers |
| 5 | Retrieval and answer qualification | Embedding-window/truncation and reranker tests; oracle/raw-history controls; independent judge/human agreement; fresh representative qualification and preserved live-code R02 artifact |
| 6 | Installed reliability and resources | R01/R02 and C04 interruption/crash/resume end states, no replayed side effects, sustained RSS/latency/energy measurements on the supported workload/device matrix, then full applicable offline/build/protocol/install/release gates |

Performance remains a separate open qualification: the memory store caps document count (500 by default), not aggregate content/vector bytes; code fences can remain oversized chunks. Existing retained-heap/component improvements are useful, but they do not bound installed peak RSS, total allocation, energy or pressure under simultaneous real workloads. No leak or Mac-crash cause is established by this audit.

## Verification performed in this audit

| Command / check | Observed result |
|---|---|
| `npm run test:context` | 63 passed, 0 failed; eight files |
| Focused Jest over context orchestration/work, memory recall/wiring/features/vector/lexical and RAG/resource suites, `--coverage=false --runInBand` | 9 suites passed; 138 tests passed, 1 existing runtime-specific skip |
| `npm run test:bun` | 133 passed, 0 failed; fourteen files, including native scanned-page OCR in this invocation |
| `npm run bench:context` | Valid context-bench@4; 43/43 graded cases, three resource measurements; no family failure |
| Corrected desktop runtime security Jest command | 47 tests passed, 0 failed; one suite, including the privileged-registration guard |
| Isolated `probe.ts` | Five current gaps reproduced; assertions check synthetic disk/vector/prompt/resolver outcomes; no production source mutation or hosted call |

Runtime: Node 22.13.1, Bun 1.3.14. Raw outputs and the benchmark JSON are retained beside the probe. The probe's scheduling controls and unit vectors are explicit; they are not installed/model-frequency measurements. No production-source mutation run was performed during this audit. Prior records contain their own scoped source-fault qualification; the newly discovered gaps require new repair-specific mutation checks.

One attempted security-check command selected a nonexistent test filename and reported no tests; it is retained as an invalid invocation, not a pass. The corrected command/result is recorded in `verification.json`.

The entire Jest suite, build/typecheck/lint, staged engine, installed app, live provider and full journey gates were not rerun. This audit adds research and synthetic probes, with no runtime fix to qualify. Earlier full-suite failures must be read chronologically: record 99 addresses the raw pairing-IPC guard within a focused slice; OCR passes this audit's Bun invocation. Neither fact establishes a newly green complete offline gate. External responder integration is not requalified here.

No Product-ready, release, general memory-safety or competitive Win claim follows. The priority is to repair integrity/configuration first, then prove improved answer outcomes and installed recovery under explicit resource budgets.
