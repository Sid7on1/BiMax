# 119 — Bounded history admission and visible recovery

## Cold reopen of an interleaved timeline — 2026-12-11

**Implemented.** On automatic restart of the selected saved session, Desktop reconciles the
engine's bounded replay with its full saved transcript. Commentary, tool activity, approvals
and final replies retain their original positions. Only missing entries and newly confirmed
results are imported. If new receipts change the visible history, the host issues a fresh
paged selection. The capped replay still restores model context. Explicit selection of a
different saved engine session still opens that conversation.

**Measured locally.** The cold-start regression preserves 430 saved entries, imports a later final
response once, and confirms that reopening submits no user prompt. Removing the merge fails the
full-history assertion. The compiled renderer exercise renders the same tool and commentary rows
in order from a new history selection. Both typechecks and 82 focused tests passed. The arm64
bundle passed the package gate and strict local signature verification. Installation left the
280 checked existing history and account files byte-identical and retained a rollback. The
[frontend plan](04_FRONTEND_PLAN.md), [Mac architecture](05_TARGET_ARCHITECTURE.md),
[acceptance gates](08_ACCEPTANCE_GATES.md#interleaved-agent-commentary) and
[R01 history invariant](competitive/examples/R01_CRASH_AND_PROVIDER_RECOVERY.md) guide this check.

**Measured on the installed Mac app.** The first live Nemotron Ultra run finished all six tools
without emitting commentary alongside tool calls. The signed follow-up gives a tool-only round a
public `ReportProgress` entry. Its install preserved all 283 checked account and history files.
In the disposable library fixture, Nemotron produced three commentary blocks, six successful
tools, one approval and a 2,131-word final response over 203 seconds. The audit command passed
and the fixture source files stayed byte-identical. After a full app quit and launch, the selected
chat kept all 12 ordered items through a cold engine restore with zero new model deltas. The four
assistant blocks were visible in saved scrollback, and the before/after timeline hashes matched.
This qualifies the observed route and Mac. Wider provider and release qualification remain Target.

The first-run native graph download exposed a signature failure by creating a file inside the
installed bundle. The Desktop engine now uses a shared, versioned per-user cache for this dependency.
From a cold cache, the final installed engine verified the release archive and published its
executable outside the bundle. Strict signature verification passed before and after provisioning.
Installation preserved 284 checked account and history files and retained a signed rollback.
In the final installed bundle, the live chat again matched its pre-quit hash. All 12 items were
visible in order after scrolling the restored conversation and expanding its tool groups.

Date: 2026-10-31. **Implemented and locally verified**, addressing audit 117 A03. This closes the
successful-save/silent-reload-omission defect through compatible byte limits and explicit recovery.
It does not implement unlimited or paged in-app histories above the retained 32 MiB snapshot limit.

## Behavior

- Immediate, coalesced and final/archive writers share the reader's **32 MiB encoded UTF-8 byte**
  limit. Oversized state is refused before replacing a valid file. No transcript truncation,
  larger startup parsing limit or snapshot-format migration is introduced.
- An exact-limit snapshot reloads; one byte over refuses. An oversized final attempt does not
  tombstone later valid saves. Deferred failures retain pending work and expose the actual error.
- A persistent sidebar alert reports unsaved conversation changes independently of OS notification
  availability. It clears after failed changes have successfully saved. Input-admission warnings
  include the reason, so a size limit does not offer only generic disk-space advice.
- Existing oversized/unreadable saved files remain on disk and appear under **Conversations needing
  recovery**, with source identities kept separate for saved, archived and Bin backup copies.
  The original title may be unavailable, so entries identify the retained file's conversation id.
  Files beyond the existing 200-active-record limit are reported for recovery rather than silently
  dropped. The recovery UI initially shows five entries and offers additional pages.
- **Export recovery copy…** uses a native Save dialog and copies exact original bytes without parsing
  the oversized/corrupt body. The original remains intact. The action receives ids/location flags,
  not renderer-provided paths, and runs through existing trusted-main-window IPC admission.
- The export stages a private file outside conversation storage, streams using bounded buffers,
  rereads the staged bytes to verify SHA-256, rechecks source identity/change metadata and only then
  replaces the explicitly selected export destination. Cancellation, verification failure, source
  replacement and unsafe sources do not replace an earlier export. Only owned temporary files are
  cleaned up. Directory aliases cannot select an output inside conversation storage.

Startup and Bin reads hold a regular no-follow file descriptor, check size before allocating,
complete short reads and reject detected changes. Invalid UTF-8 is retained for recovery instead of
silently replacing damaged characters. Interactive archived listing/unarchive keep asynchronous
file I/O; JSON parsing remains bounded and runs in main. This is a per-file bound, not a new aggregate
startup RSS, latency or energy qualification.

## Bin recovery correction

The Bin undo envelope adds metadata around a conversation. Previously a snapshot at 32 MiB could
produce a larger backup rejected by its own reader; `records()` then deleted rejected backups.
The correction reserves the exact bounded wrapper overhead above the snapshot budget and checks
the contained snapshot independently. An exact-limit conversation survives move, reopened undo
discovery and restoration with identical content. Oversized/corrupt backup files are retained and
reported through the same recovery UI/export path rather than deleted during inspection/pruning.
The five-copy/expiry policy still applies to readable undo records. Unreadable retained evidence
is not claimed to have an automatic deletion/aggregate-disk-budget policy.

## Tests and falsification

Two new normal-CI suites add **18 tests**:

- `thread.history.storage.test.ts`: immediate/coalesced/final oversize refusal, last-good bytes,
  later valid publication, exact encoded Unicode boundary, metadata-only oversize discovery,
  bounded unarchive, unreadable-file preservation/no placeholder overwrite, invalid UTF-8,
  short reads and growth during reading.
- `thread.history.recovery.test.tsx`: production export action, saved/archive identity, independent
  original/export hashes and modes, unadmitted ids, cancellation, storage/alias destinations,
  symlink and replaced sources, exact-limit Bin wrapper/reopen/undo, preservation/export of corrupt
  and oversized backups, deliberate staged-byte corruption and actual recovery markup.

The original writer/boundary checks failed **four assertions** before repair. Two additional
pre-implementation checks encountered the then-missing recovery API; those are not counted as
assertion-qualified baseline failures. Their raw results remain in `baseline.json`.

The production `ThreadsList` and recovery component run in headless Chromium with the actual storage
catalog and production export action. Six browser end-state groups grade: exact saved/archive/Bin
exports including a 33,554,433-byte original; cancellation; visible refusal; pending/duplicate-control
state; five-row paging; and persistent coalesced-save failure followed by a successful clear.
Colliding ids from three storage locations export their correct distinct bytes. There are zero
browser errors. Native picker/IPC ports are inert: this does not qualify an installed Electron
window, actual native Save dialog, VoiceOver or physical device behavior.

The shared `scripts/prove-thread-persistence.py --history` runner applies nine controlled defects
only to disposable copies. Removing writer bounds, silencing discovery, tombstoning before size
admission, unbounding unarchive, removing Bin envelope room, deleting unreadable backups, ignoring
source replacement, ignoring byte verification and allowing placeholder overwrite all fail tests.
The six earlier persistence/dispatch mutants are rerun separately into this record's evidence,
leaving record 118's raw receipts unchanged. Compiler errors, missing tests and runtime setup
failures do not count as caught faults.

## Verification

Raw scripts, browser results, samples, mutation results and preservation checks are under
[`evidence/2026-10-31-history-recovery/`](evidence/2026-10-31-history-recovery/).
`verification.json` is the final machine-readable receipt.

| Check | Result |
|---|---|
| Final focused storage/export/Bin/persistence set | 37 tests pass, five suites |
| Full final-source Jest, Node 24, two workers | 4,665 pass; three existing skips; 483 suites pass |
| Declared Bun parity | 133 pass, zero failures |
| Declared script tests | Three pass |
| Engine and app TypeScript | Pass |
| Electron main/preload/renderer production bundle | Pass |
| Scoped recovery-module lint | Zero errors; 31 warnings retained |
| Main integration lint versus starting source | Two unchanged pre-existing errors and 12 warnings; no new errors |
| History counterfactual defects | Nine assertion-caught |
| Prior persistence counterfactual defects | Six assertion-caught |
| Actual shared sidebar/storage/export browser fixture | Six end-state groups pass; zero browser errors |

Before editing, **10,200 existing nonignored files** were hashed against the starting dirty checkout.
The previous owner's/source changes and record 118 repairs are part of that protected baseline.
Scoped source backups and final changed/missing-file lists are retained. No reset/stash, dependency
installation, model/config change, private-profile mutation or app reinstallation occurred.
Prior raw audit/repair receipts remain unchanged.

## Scope and remaining targets

New oversized snapshots fail explicitly; legacy oversized histories are discoverable/exportable,
not fully opened or resumed in-app. Exported raw recovery JSON may need an offline migration or
future segmented-history reader; a successful copy does not claim the conversation was repaired.
Full in-app paging, aggregate startup/retention budgets, sustained installed responsiveness,
power-loss/concurrent external-writer guarantees and installed C04/R01/I01 remain Target/unmeasured.
No Product-ready, stable-release or competitive Win claim follows from these local checks.

**A04 queued-message identity is next.** Memory evidence quality, portable dependencies and the
other audit 117 gaps retain their prior ordering. Mac-only capability/permission ownership and the
current worker monolith remain unchanged.

Guiding documents: current product-reset README; audit 117 and repair 118; 04 frontend plan's truthful
failure/navigation requirements; 05 architecture/data ownership; 08 acceptance gates; Mac Buddy
vision's responsiveness and safe mutation principles; competitive status/evaluation rules and the
R01/C04 recovery contract. No new competitor/platform evidence or performance claim was introduced.

## Long-chat performance follow-up — 2026-12-06

The Desktop app scans saved conversations off Electron main and publishes each available record.
The scan transfers one decoded conversation at a time. When a large chat is selected, collapsed
reasoning over 4,096 characters loads when the user opens its row. The full transcript remains in
main and on disk. Engine startup resolves the login-shell PATH in the background, then passes it
to the engine module before boot.

For append-only updates to a large transcript, the existing JSON file stays as the base. The
writer replaces a bounded companion file containing the current summary, input queue and transcript
suffix. The base hash fences stale companions after compaction. Immediate admission and dispatch
still require atomic publication before acknowledgement or execution. Archive and Bin finalization
materialize a standalone full snapshot. Recovery can export the base and companion separately
when both are retained. When a prefix changes or the companion exceeds its bound, saving compacts
to a full snapshot. The combined encoded history uses the existing 32 MiB limit.

This follow-up uses the architecture in [05](05_TARGET_ARCHITECTURE.md), the Mac performance
requirements in the [Mac Buddy vision](vision/BIMAX_MAC_BUDDY_PRODUCT_VISION.md), the
[acceptance gates](08_ACCEPTANCE_GATES.md) and the history-preservation part of the
[R01 contract](competitive/examples/R01_CRASH_AND_PROVIDER_RECOVERY.md). Full R01 crash and
provider recovery, sustained responsiveness across very large libraries, power-loss durability and
paging above 32 MiB remain Target or unmeasured.

The scoped installed macOS comparison used a 22.5 MiB legacy
snapshot with 439 entries and a deterministic loopback provider. The
locally signed build preserved the historical item hash, reopened with one accepted user message
and one reply, and recovered the exact content of a 107,640-byte collapsed
reasoning entry. The provider observed one task request.

| Installed fixture | Before | After |
|---|---:|---:|
| Composer click to accepted bubble | 196 ms | 15 ms |
| Engine-start acknowledgement with one-second shell fixture | 1,063 ms | 23 ms |
| Bytes published with the reply | 23,637,518 | 4,894 |
| Reply visible to saved | 180 ms | 185 ms |
| First window ready | 435 ms | 1,083 ms |
| First selected transcript visible after window ready | 282 ms | 333 ms |
| Reopened transcript visible after window ready | 286 ms | 281 ms |

**Measured** for this one fixture. Startup and chat-open latency did not improve in the
comparison. The reply-to-save wall time was similar while the committed bytes fell substantially.
Desktop typecheck, 54 focused tests, package and signing checks passed. The installed grader rejected
eight counterfactual observations covering the history hash, storage base, identity, duplicate or
missing messages and provider dispatch.

## Startup critical path follow-up — 2026-12-06

The Desktop entry previously imported the closed workbench and its CodeMirror and terminal
dependencies on every launch. The workbench, auxiliary windows and optional dialogs now load
on demand. Editor buffer ownership stays in a small shared module with type-only CodeMirror
imports. The renderer-ready event starts the history worker and shell PATH probe after the
main screen mounts. The history scan retains a timer fallback for tray and wake-up use if the
renderer fails to signal readiness.

**Measured** on this Mac. The published startup bundle fell from 3,365,029 bytes to 1,435,128 bytes
(57%). The installed renderer debugger showed only the entry module before the workbench action
and the separate workbench module on first use. Two alternating warm pairs measured 556 to 473 ms
and 480 to 423 ms from process spawn to the mounted main screen. Time from renderer navigation
to the mounted screen fell from 195 to 144 ms and 179 to 150 ms. The history catalog became
available 4–29 ms later overall in the warm pairs. The first launch immediately after signing
still took 2,347 ms versus 681 ms on the already-installed baseline. Most of that gap occurred
before renderer navigation and its cause was not isolated. This does not qualify cold-launch
latency, whole-library startup budgets or I01.

One before-and-after installed journey used the same 22.5 MiB, 439-entry legacy snapshot and
loopback provider. On the updated build the old entries matched the original hash, exactly one
new message and reply survived a full quit and restart, a 107,640-byte reasoning entry matched
its original text, and the provider saw one task request. The end-state grader rejected eight
mutated observations. The installer matched 928 regular-profile files across replacement.
Desktop typecheck, 87 focused assertions and package/signature checks passed. The broader UI
suite had one existing assertion that expects a fixed Markdown width declaration. The current
stylesheet already uses a responsive width and was unchanged by this patch.

The [acceptance gates](08_ACCEPTANCE_GATES.md), [frontend plan](04_FRONTEND_PLAN.md), Mac Buddy
vision, [architecture](05_TARGET_ARCHITECTURE.md) and [R01](competitive/examples/R01_CRASH_AND_PROVIDER_RECOVERY.md)
guided the scope. Cold-launch diagnosis and full crash or provider recovery remain Target.

## First launch after a signed local update — 2026-12-06

The prior slow launch spent about 1.85 s before renderer navigation. During that interval,
macOS logged integrity checks for Electron's framework and its dylibs. Comparing two signed
builds showed that the 191 MB Electron Mach-O was byte-identical up to its signature. Signing
its four bundled dylibs again changed their resource seals and the outer framework CodeDirectory
hash. This was avoidable signing churn when Bimax alone changed.

The local signing path caches the signed Frameworks directory. It binds reuse to the exact
unsigned tree, including modes and symlinks, and to the local certificate fingerprint.
The cached bytes are checked before use. Other app code is still signed, and the whole bundle
still passes strict, deep verification. Changed runtime inputs take the ordinary full signing
path. Bimax also defers task-link registration and skips the write if it already owns the scheme.
The release signing path is independent of the local cache.

**Measured** in one controlled signed replacement pair at the same installed path. Both
candidates had the same application payload. The full-sign control had a different framework
CodeDirectory hash, and the reuse candidate's framework matched the previously launched
runtime byte for byte. The host signature changed for both. Time to the mounted window was
1,107 ms on the full-sign control and 799 ms on the reuse candidate. Time before renderer
navigation fell from 880 to 609 ms. One reopened launch reached the screen in 465 ms. The
runtime was already exercised in the reuse condition by design. A new runtime or a clean Mac
still needs its first assessment.

The installed message journey verified all 439 entries in the 22.5 MiB legacy transcript.
The new message and reply each persisted once across quit and relaunch. The loopback provider
observed one task request. The older expandable reasoning matched all 107,640 bytes. The
independent grader rejected eight counterfactuals. Package, action and deep signature checks
passed, and the installer preserved all 928 checked profile files. Desktop typecheck and
62 focused assertions passed. Cache controls covered the exact hit, cold miss, certificate
change, executable mode, content, symlink and corrupted cached bytes.

The change follows the [Mac architecture](05_TARGET_ARCHITECTURE.md), [migration roadmap](07_MIGRATION_ROADMAP.md),
[acceptance gates](08_ACCEPTANCE_GATES.md), and the [I01 install journey](competitive/examples/I01_FRESH_MAC.md).
The reopen check covers the history invariants from [R01](competitive/examples/R01_CRASH_AND_PROVIDER_RECOVERY.md).
Clean-Mac Developer ID and notarization, first boot of a changed Electron runtime, and full R01
remain Target.

## Paged Desktop scrollback — 2026-12-07

The Desktop project window opens with the newest 48 transcript entries at most. The bridge also
uses a byte budget. An individual entry larger than the budget travels on its own with its full
content. Long collapsed reasoning still loads on demand. The latest text is readable while the
virtual list measures and positions the scrollback.

Reaching the top loads the previous page and keeps the current viewport anchored. An explicit
Load older messages control supports keyboard use and retry. Cursors belong to the specific
selection, so replies from a cleared or previously selected chat cannot reappear. Pages are a
view of the saved transcript. The main process still owns the full history, and the existing
snapshot, delta, queue, approval, Review and recovery paths preserve their data. The 32 MiB
saved-history limit and raw export for larger retained histories still apply.

[V03 performance philosophy](12_ALL_VISION_SECTIONS_RESEARCH_PLAYBOOK.md#v03--performance-philosophy),
[frontend plan](04_FRONTEND_PLAN.md), [architecture](05_TARGET_ARCHITECTURE.md),
[acceptance gates](08_ACCEPTANCE_GATES.md) and [R01](competitive/examples/R01_CRASH_AND_PROVIDER_RECOVERY.md)
guide this slice. The previous app virtualized screen rows after sending the entire transcript.
Paging the transport bounds the initial copy. The early text paint avoids waiting for the virtual
list's first measurement. Adoption requires real scrollback to the oldest entry and exact
ordered history before and after a new exchange and full app relaunch.

**Measured in one before-and-after installed macOS arm64 comparison.** A 21 MiB fixture held
960 saved entries, including large tool output and deferred reasoning. The deterministic loopback
provider served one new exchange on the `qwen2.5-coder:7b` fixture route. No model request was
needed to open or scroll the history.

| Selection metric | Previous signed app | Updated signed app |
| --- | ---: | ---: |
| Time to readable newest text | 304 ms | 46 ms |
| Initial transcript entries | 960 | 48 |
| Initial encoded transcript payload | 21,870,157 bytes | 6,650 bytes |

Reopening reached readable text in 43 ms. The harness scrolled to the oldest visible message before
and after relaunch and checked all 47 older pages against the original order and content. The
renderer compensated for each prepend. The reopened snapshot matched the pre-reopen hash and
contained 963 distinct entries. The original 960 entries were byte-identical. The new user
message, reply, and one capability notice each appeared once. The old long reasoning entry
matched its original bytes when requested.

Both typechecks, 81 focused tests, scoped lint, production builds, package checks and deep signing
verification passed. A source mutation that returned the same older page failed the cursor
progress assertion. The independent grader rejected 13 altered observations. The installer
preserved 928 checked profile files. One earlier harness attempt was discarded because it counted
an independent capability notice as part of the expected user/reply pair. A development build with
paging but without the early paint measured 312 ms to the newest text. Neither attempt is used
for the final comparison. The raw receipts are in `history-paging.bAd3az`. The installed ASAR hash
is `0eb6ca93722e1b9ab383f22df53dcf5af37f19a28fbb9d8795b5907655b4411a`. The engine hash is
`03fa08a10ce91fdcc9d7b1c38ef6e3efeb6754cc85eda991e6523949e140a693`.

First-readable-text timing is scoped to this fixture. Time to an interactive scrollback, aggregate
history-library loading, paging above the saved-history cap, and full R01 remain unmeasured or Target.
## Signed Desktop performance with concurrent projects — 2026-12-08

The Mac app keeps Electron and its current project memory budget. A background
engine becomes eligible for release after 30 seconds of inactivity. The periodic
sweep runs every 15 seconds. Selecting a conversation renews its grace period.
The existing protections for working engines, selected conversations, queued
inputs and approvals still apply. When a released engine confirms it resumed
the same session, the host keeps the complete saved transcript and accepted
input. The engine's bounded replay can otherwise replace older messages.

The Desktop transcript updates Markdown at most once per 80 ms once a reply
reaches 8,192 characters. Presentation updates yield to input, short replies
retain their usual update cadence and the final saved reply keeps every byte.
The sidebar now imports its Settings button anchor without importing the dialog.

The [signed performance receipt](evidence/2026-12-08-signed-chat-performance.json)
compares production bundles with disposable profiles. A loopback provider held
three real project engines in work concurrently. The selected project streamed
tables, ordered lists and code while the actual Electron composer received the
same keystrokes. Timing from input to a second animation frame estimates screen
responsiveness. Process-tree RSS includes shared resident pages and helper
processes.

**Measured** on an 8 GiB M3 MacBook Air running macOS 27.2.1.

| Measurement | Previous signed build | Updated signed build |
|---|---:|---:|
| Average of the last two warm Home launches | 486 ms | 483 ms |
| Home idle process-tree RSS, same warm samples | 462 MiB | 462 MiB |
| Project engines still resident about 51 seconds after all three settled | 3 | 1 |
| Process-tree RSS at that idle sample | 864 MiB | 733 MiB |
| Median renderer time sampled in the Markdown lexer per 2.7 s typing window | 180 ms | 72 ms |
| Median of the three active typing p95 samples | 30.3 ms | 32.4 ms |
| Packaged main renderer entry | 1,476,563 bytes | 1,373,740 bytes |

The first launch of the newly signed package reached Home in 1.28 s. A
matched first-launch baseline was unavailable. No renderer long task over 50 ms
was observed during the measured typing windows. The typing comparison shows no
speedup. RSS varied with helper and OS activity, while the engine counts confirmed
the background releases.

All three active chats completed. The restored background conversation sent one
follow-up with its prior reply in context and made one auxiliary title request.
The reopened chat retained 115 tables, ordered lists and code blocks. The numeric
reply `56.` appeared once before and after reopening. Opening Outputs at 720 px and
1,040 px left the chat within its panel. A wide code block scrolled within its own
container at 720 px. The Settings module loaded when the dialog was opened.
Desktop typecheck, 1,231 tests, motion tokens, package and deep signature verification
passed. The receipt's end-state grader rejected ten altered observations.

The renderer review found that a stream delta can publish a thread list and
refresh the active run timeline even when its checkpoint has no new evidence.
The workspace facade also carries raw cost counters used for a rounded composer
display. The composer reads saved history on each render even though it retains
the result in a ref. Very large individual Markdown messages still require a
full parse and a full message layout. At minimum width with both sidebars open,
dense tables wrap ordinary labels into fragments. One long-chat follow-up
required scrolling to the newest reply before it was visible.

The [frontend plan](04_FRONTEND_PLAN.md), [target architecture](05_TARGET_ARCHITECTURE.md),
[Mac vision](vision/BIMAX_MAC_BUDDY_PRODUCT_VISION.md#3-performance-philosophy),
[acceptance gates](08_ACCEPTANCE_GATES.md), and [X01](competitive/examples/X01_BUILD_RUN_PROVE.md)
guided the scope. The local comparison measures UI work on one Mac. Full coding
build loads, a clean-Mac launch, physical reboot and public release remain Target.

## Desktop chat following and timeline updates — 2026-12-08

The Desktop transcript follows the bottom when its live footer grows and when
the final reply replaces it. Moving upward pauses following. Jump to latest and
scrolling back to the bottom resume it. Shared Markdown tables keep a readable
column width and scroll horizontally inside the message in a narrow chat.

The thread manager keeps streaming text and reasoning available to live chat
views. A settled message still goes through normal saving. The run timeline
reads the current checkpoint after a durable checkpoint write, a relevant
selected-run status change, or a local run action. The checkpoint remains the
source of the displayed command, state and receipt.

**Measured** in both locally signed arm64 bundles with disposable project
profiles. The fixture began at the bottom of a 25,460-character chat reply.
Seventy streamed chunks left the old viewport 3,043 px behind the tail. In the
update the newest line was visible at the bottom. Scrolling upward held the
same scroll position as more text arrived. Jump to latest followed live text
again. A new reply of `56.` remained visible after reopening the conversation.

With Outputs open at 720 px, the table heading occupied one line and the table
scrolled 29 px inside the chat pane. The pane and the window had no horizontal
overflow. During the measured 70-chunk interval the sidebar received zero
list updates and the timeline made zero checkpoint reads, down from 18 and
22 on the baseline. The updated fixture included a health heartbeat. The
timeline still showed `npm test` in progress and then showed its saved passing
receipt. The fixture executed the command once with exit code zero.

Desktop and focused engine tests passed 1,269 checks. The J13 renderer journey
passed and rejected two altered recovery states. The signed package and app
action gates passed. Eleven altered observations failed the local evidence
grader. Physical phone rendering and wider release qualification remain Target.
[Signed before-and-after evidence](evidence/2026-12-08-signed-chat-follow.json).

## Chat delivery and saved Outputs in the signed Mac app

A follow-up held during streaming remains an editable draft until Send now.
The app separately shows how many messages the backend accepted into its
queue. A rejected send keeps the text and input identity for Retry. The
composer toolbar and transcript share a bounded reading width.

The signed arm64 fixture streamed 24,024 characters and 24 tables beside
an open output. At 1180 × 800 and 720 × 480, the window, transcript,
composer toolbar, and Outputs panel had zero horizontal overflow. The
reader could scroll up and wait at that position as more content arrived.
The original retry test left a 107 px gap after acceptance. The updated
build followed the successful retry to the end while preserving the upward
scroll behavior.

The first admission attempt for the held draft was rejected in the disposable
test process. Retry used the same ID, called the normal handler, and produced
one saved request and reply. A separately seeded backend queue dispatched its
one accepted message once. After relaunch the app reopened the exact saved
output, saved an edit as a new version, and compared the new and original
bytes in the panel. The older browser probe stopped at its Markdown footnote
assertion before reaching its Outputs checks.
[Signed evidence](evidence/2026-12-08-chat-composer-and-outputs.json).

### Installed update and existing conversation

The verified arm64 bundle replaced the previous app under the same signing
requirement. All 995 audited entries matched across the swap. Desktop and
engine settings matched on relaunch. The Keychain prompt required the user to
complete normal startup before the live chat could be opened.

An existing conversation with a 9,693-character reply and three code blocks
was opened in the live window with a saved output in Preview. An isolated
copy of the same conversation and saved output files in the installed app
had zero horizontal overflow at 1180 × 800 and 720 × 480. Wide code scrolled
inside its blocks. The live check preserved all 169 original conversation
snapshots and saved outputs. The app wrote its Desktop settings file during
subsequent live use. The previous bundle is retained for rollback.
[Installed layout evidence](evidence/2026-12-08-installed-chat-and-outputs.json).

The [frontend plan](04_FRONTEND_PLAN.md), [acceptance gates](08_ACCEPTANCE_GATES.md),
[Mac vision](vision/BIMAX_MAC_BUDDY_PRODUCT_VISION.md#3-performance-philosophy),
and [X01](competitive/examples/X01_BUILD_RUN_PROVE.md) guided the work.

## Installed live reply cadence — 2026-12-10

**Measured** one real reply in `/Applications/Bimax.app` with the saved NVIDIA
NIM connection and `nvidia/nemotron-3-ultra-550b-a55b`. The request went
through the ordinary composer in a separate empty project. The engine used
the selected heavy route and emitted zero tool calls. The 4,376-character
reply reached its requested end marker, with byte-identical engine stream,
final reply and saved conversation content. The model returned 585 words
against a requested 900–1,100.

| Measurement | Observed |
| --- | ---: |
| Probe start to first visible answer | 34.48 s |
| First visible answer to last live update | 59.64 s |
| Incoming text batches / visible updates | 250 / 388 |
| Median / p95 gap between visible updates | 33.1 ms / 549.6 ms |
| Gaps over 500 ms / longest visible gap | 22 / 2.80 s |

The third quarter had only nine visible updates. Across the eight longest
pauses, the next text batch arrived 35–46 ms before the paint. The sampled
animation-frame intervals stayed below 35 ms and the renderer recorded no main
thread task longer than 50 ms during the visible interval. At sampled paints,
the bottom gap reached 78 px, with a 43 px p95. The exercise did not time
scroll settling or capture separate provider, network and engine clocks.
The sustained tail interruptions begin upstream of painting in this run.
Live Markdown above the 8,192-character cadence threshold, repeatability
and other model routes remain **Target** for qualification.

[Live receipt](evidence/2026-12-10-installed-live-stream.json) ·
[Repeatable projects and extension controls](04_FRONTEND_PLAN.md#mini-projects-and-integrations).

### Longer live reply from the streaming mini project

The installed app used the same saved NVIDIA Nemotron 3 Ultra selection and a
4,096-token setting. The answer reached **8,800 characters and 1,154 words**,
crossing the 8,192-character rendering threshold. It ended with the requested
closing words, omitting the period expected by the original checker. The raw
stream, final message and stored reply matched by SHA-256. The answer fell short
of the requested 1,800 words.

First visible text took 27.10 s. The reply had 588 incoming batches and 785
visible updates across 101.98 s. The median paint gap was 33.4 ms, the p95 was
550 ms, and the longest pause was 2.28 s. Forty-eight pauses exceeded 500 ms.
During the longest pause the next batch waited 2.24 s to reach the renderer
and appeared 46 ms later. The renderer recorded no long task over 50 ms during
the live interval. The fixed loopback server separately emitted 9,658 characters
across 128 chunks with both programmed pauses and the exact end marker.

[Long live run receipt](evidence/2026-12-10-mini-project-live-stream.json).
