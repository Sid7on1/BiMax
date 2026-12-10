# Acceptance gates

## Computer Use retirement and default registry

- Reject the former native payload, menu, tool and preload IPC in the signed
  bundle. Run the gate against an older bundle with the retired payload and
  require that it fail.
- Start a disposable Desktop project with stale launch flags. Verify that its
  registry contains the previous built-ins except for Computer Use, and that
  a retired explicit request is refused before a provider request. On reopen,
  saved ordinary messages must remain usable and a retired queued message must
  leave a visible notice without being sent.
- Validate the schema and pre-execution cancellation of every built-in in the
  default Desktop registry. For live behavior, grade actual files, command
  exit state and stored Artifacts through the signed app. Report separately
  any provider, index or external service prerequisite.
- Record the local signing and whether the user's installed bundle was replaced.
  [Record 131](131_COMPUTER_USE_RETIREMENT_AND_TOOL_AUDIT.md).

## Interleaved agent commentary

- Drive one user submission through the Desktop engine and renderer with two model tool rounds.
  Observe model-written prose before the first tool result and between rounds. Hold the final
  model stream open long enough to observe growing text. Require one user message, three distinct
  assistant blocks and a final response that does not replace earlier commentary.
- Start two independent tools, settle them in reverse order and require stable card positions.
  Include a failed tool, an approval resolution, and a bounded foreground shell preview. Neither
  a live tool start nor a preview can earn a successful result or verification receipt.
- Retry a provider after partial text and require the discarded draft to disappear without removing
  prior commentary. Stop during a later model stream. On reopen, require exact completed prose
  and recorded tool results, with pending activity marked interrupted. Inspect secrets and private
  reasoning separately from the public timeline.
- After a cold restart, open a saved chat longer than the engine's replay window and start its
  engine without submitting a prompt. The host must preserve the full ordered record and import
  a newer confirmed receipt exactly once. Load the older page and inspect the first commentary.
- A fixture pass qualifies the source path. Verify equivalent ordering and scrolling on a signed
  Mac build with a live configured provider before claiming installed behavior.
- Verify the installed signature again after a cold engine start and its optional first-use
  native dependency provisioning. Runtime caches belong outside the signed bundle.

## Welcome screen

At the minimum Desktop window size, Welcome keeps its primary action visible
and within the window width. Verify keyboard entry, folder picker cancellation,
Artifacts access through Workspace, a recent folder that disappears before
selection, and an exact recent project opening. Confirm the promoted project
appears once and the full activity list remains in Workspace.
Use first-launch and returning profiles in the same signed build.
On a clean profile, pick a folder from Welcome and verify the composer is
empty and contains no folder path row.
For Open Project and Resume Mission, observe the left sidebar begin revealing
before the chat canvas slides in from the left. At rest, verify the chosen
folder or exact saved conversation and a usable composer. Picker cancellation
keeps Welcome in place. With macOS or Bimax Reduce Motion, the destination
appears immediately. Switching chats inside an open project skips the entrance.
[Welcome screen validation](122_MODEL_INDEPENDENT_CODING_WORKSPACE.md#welcome-screen--2026-12-08).

Require one visually primary action at each welcome state. Verify the sample,
counters, and draft composer are absent from the entry screen.
Use a live scripted request to grade the transition from running to waiting
for approval. [First verified task plan](130_WELCOME_FIRST_VERIFIED_TASK.md).

Historical chat failures alone must leave Home on Continue Project or Open
Project. An interrupted project run can earn Resume only with a matching
checkpoint containing saved work or an exact pending check. Test that stale
checkpoint IDs, empty failures, and missing folders do not earn the action.
For a selected provider returning HTTP 403, require one model request, a
failed turn, and a working Providers link. Reopen the conversation and
confirm the notice and the original request remain available.

## Cross-project Workspace and Review

- At 720 × 480, open Workspace with the keyboard and reach its heading and
  actions without horizontal overflow. Open an approval and Review in two
  separate project conversations. The selected evidence must belong to the
  conversation named in the row.
- Open a slow file diff, switch files, then release the old result. The current
  file and diff must agree. Keep both the verification evidence and the file
  list reachable at the minimum window size.
- After a signed app crash, choose Resume from Workspace and independently
  grade the remaining edit and check. Refuse a stale run identity before
  dispatch. Preserve completed effects and unrelated changed files.
- In a signed dirty-repository repair, open an approval in Review, confirm it
  there, crash after one recorded check, then Resume from Review. Compare the
  actual command results and diff with the visible Review receipts. Verify
  that selecting source code and chat text saves exact artifact bytes and
  leaves the source file intact. At 720 × 480, verify labeled pane controls
  and that the Review panel has no horizontal overflow.
- Before an approved repair, check the tool's Git status against Git on disk.
  Count tracked working-tree edits separately from untracked files. Include a
  staged rename, an unstaged deletion and filenames containing spaces in the
  source regression. Compare the approved edit, command exit and Review with
  the independent test run and preserve the unrelated dirty file.
- At 720 × 480, open and close the right pane with one close control, including
  in its enlarged layout. Drag from Files across two page dots to Artifacts.
  Confirm the current page changes before release, both extreme positions select
  their nearest end page, and traversing Terminal does not start a shell. Repeat
  on the left pane. Check click, keyboard activation, direction and reduced motion.
  With the sidebar unpinned, verify an edge peek leaves chat width fixed.
- At 720 × 480, confirm the rail remains visible with either pane closed or
  with the workbench enlarged. Hover on the pin button and confirm the sidebar
  stays closed. Open from the left edge and observe an intermediate position in
  each direction. Verify that the closing sidebar remains visible until the
  slide completes, that re-entering the edge reverses it, and that Reduced
  Motion skips the slide. Confirm Home and the bottom Profile button remain
  available. Compare the rail to the sidebar when docked and during a peek,
  and to chat when closed. In both appearances, the 1 px rail divider stays
  visible while the sidebar is closed, docked, or peeking.
- Start at the projectless welcome with no rail and confirm Settings opens.
  Open a disposable project, then click the pin to close and reopen the
  sidebar three times. Each close must remove the docked column. Repeated
  resize callbacks must not postpone the close deadline. Confirm both the
  dock and overlay open in 200 ms and close in 180 ms, with a separate 120 ms
  pointer grace period for the overlay. Check that the left and right toggles
  share size, color and vertical position. Verify both dot strips align and the side panes
  curve into chat at the top and bottom. Inspect the straight divider and
  its joins on both curved ends. Enter native fullscreen using the
  green window control and verify equal 12 px insets for the two toggles.
  Exit fullscreen and check that the left toggle returns beside the traffic lights.
  Compare the same chat, sidebar, and workbench tints and visible seams
  windowed, zoomed, and in native fullscreen. Verify that the rail and sidebar
  retain the same translucent tint and that Reduce Transparency makes the
  panes opaque in every mode. Check secondary labels against representative
  light and dark backdrops.
- Open both panels at 720, 1180, and 1680 px. Check that the right workbench opens
  wider and both reopen at their defaults. Drag the sidebar to 136 px and check
  that navigation stays usable, then test its 260 px cap where it fits. Drag the
  workbench down to 180 px and wider than its default with both panels open.
  Check that chat retains at least 34% of the available space. Sample both
  pane widths and fixed toggle hit targets through open and
  close. Verify the Artifacts shortcut moves into the opening pane, hides
  on the Artifacts page, and returns on Files and when the workbench closes.
  Use New with Files open. Use Continue Project with an existing chat and
  verify it starts a separate conversation. Resume Mission keeps the saved run.
- With four open files, switch from a visible tab to an off-screen file through
  the picker and with the keyboard. Retain an unsaved editor buffer across a page
  switch. With chat visible, run a command in the actual terminal and check that
  changing text size refits the PTY. Switch away and back and check that output
  remains visible. Keep both panels inside the window width.
- Open a second terminal from the toolbar. Compare each shell's environment and
  original output. Close one and verify the other still works. Switch projects
  and require a fresh shell in the selected folder.

## Settings access and saved limits

Visit all 15 Settings sections at 720 × 480 and 1180 × 800. Use the
section navigation and search to reach the same controls. Open a search
match inside the appropriate advanced disclosure. Confirm light and dark
appearance, visible focus and no content overflow. Open Support in Settings,
read local health values, and expand the engine log on demand. Confirm that
visiting Phone connection makes no enable request and that enabling it
through the named action opens pairing. Verify Voice preview uses the saved
voice and speed. Account shows the signed-in profile and its sign-out action.

At 720 × 480 open Providers, Chat model and Usage & limits from the first
three Settings entries. Open the provider manager and return to Settings.
Select a chat model from a controlled catalog that also contains media
models. Verify one active chat selection and read it back in Settings.
Save both token limits and reopen Settings to verify the persisted values.
From the rail, independently compare tokens used, active reservations, and
remaining daily budget with the ledger. Cover absent and exhausted caps,
Escape focus recovery, the two destinations, and the 720 × 480 layout.
Open Profile by pointer and keyboard. Verify Settings opens, the selected
appearance is announced, a choice applies immediately, and it survives
relaunch.
Check that Google and GitHub photos, including non-square originals, crop to
a 20 CSS px circle centered in the Profile button and the rail. Verify the
fallback icon. Verify the Profile menu places the email above the actions
and Sign out last. Reject a sign-out attempt and retry directly from the menu.
Check that Settings still offers email and Sign out on its Account page.
Verify an older
encrypted session can load its photo, and a reply that arrives after sign-out
cannot restore that profile. Check the disabled Help item and the API keys
and Usage destinations at the minimum window size.

### Extensions and repeatable project fixtures

Open a fresh integration project from `app/benchmarks/mini-projects`. Preview
its project skill, disable it, and confirm it is absent on the next turn in the
same worker. Re-enable it and confirm the original document is unchanged.
Import a previewed `SKILL.md` into an explicit scope. Reject a duplicate or a
preview from a different project.

Check that the Skills list response omits instruction bodies and that opening
one skill fetches only its preview. Use a fixture key and verify it is masked.
Without an open project, confirm personal import has no destination selector.

Add the local inventory server. Confirm that saving does not start it and that
testing discovers the tool without publishing it. Approve the resulting list,
read the expected inventory, and disable the server. Confirm that the tool is
gone. Introduce a new tool in the server catalog and require a fresh approval
before publishing the new name. Remove the server and confirm that the fixture
script and unrelated configuration still exist. Verify malformed configuration
and stale previews fail without overwriting the project file.

Use an MCP configuration with a private command path, tenant URL, and header
value. Check that the Settings inventory and test prompt omit those values and
that the approval flow still discovers tools. Scan the packaged app-owned
assets for account session files, source maps, credential patterns and absolute
paths from the build machine.

For the Extensions marketplace, require a live Registry page and returned
cursor, followed by a version-specific recheck before saving. Test an older
server, a v2 server and OAuth code exchange and refresh. Verify approval
before the agent can call a tool, revocation after disconnect and the read,
write and credential boundaries of a local sandbox. Test the public GitHub
archive fallback when discovery hits a rate limit. An update and a restored
version must begin disabled. Hosted-provider and signed-install qualification
use an owner-approved provider account and the exact release bundle.

Check that the discovery cards fit at 720 × 480 and show multiple columns
when space allows. Verify keyboard disclosure and visible action states.
Exercise a valid publisher image, unavailable artwork and the local glyph.
Reject oversized or active content and keep untrusted artwork URLs out of
the renderer. Verify the Installed list still shows scope and status.

Run the streaming fixture and require the long answer, both intentional gaps and
the exact closing words. In a live run, distinguish renderer timing, incoming
text timing and reply completion. Run the repair fixture before and after the
targeted change and compare the dirty README bytes. Grade interruption and
Resume independently using the same saved run.

### Desktop accounts and included usage — Target

In a signed Desktop build, verify both fresh and existing signed-out profiles
show sign-in as the whole window's content and return there after sign-out.
Verify that Escape, a click away from the form and opening a project leave the
gate in place. Check that Desktop workspace IPC withholds saved work until
sign-in and that existing chats and settings are available afterward. Verify exactly six OTP digits,
wrong-code refusal with no saved session, a successful login, encrypted relaunch
with the same account ID, and device-only sign-out. Exercise explicit browser
cancellation and check that it closes the one-use callback listener before
exchange. Verify an external provider failure identifies the provider without
exposing the upstream diagnostic or saving a session. Verify the gateway request receives the Supabase access token in main,
and that local chats, drafts and provider keys survive sign-out.

In a signed clean install, exercise email delivery, code verification, expired
codes, relaunch, and sign-out against the intended account service. Verify
account switching with existing local chats, drafts, and provider keys.
Confirm that subscription access and reset times come from server entitlements
and metering. Cover activation, expiry, concurrent admission, rejected
requests, and recovery from an unavailable account service. For a user-owned
provider pool, confirm provider-specific routing and local-limit enforcement.
Verify that a phone pairing credential grants no model allowance.
Search for token limits and verify the result opens Usage & limits.
Search for theme, open General, change Appearance, and verify the selection
after reopening the app.

## Chat delivery and Outputs layout

- In Custom rules, choose Research only and confirm Read-only is selected.
  Cancel and verify the active approval mode is unchanged. Apply the rule and
  verify a write is blocked. Switch to Ask before changes and check that a
  routine write waits for a diff decision. Switch to Approve for me and check
  that a routine write and an exact one-line edit of an existing project file
  succeed without a prompt. Larger changes still require approval.
- Reopen a chat with consecutive shell commands and mixed tool activity. Verify the groups start
  collapsed, show failed and running counts, and expand from the keyboard to reveal each call and
  its original output. During a live run, confirm an open group stays expanded while new adjacent
  calls arrive and their states change. Verify warnings and actionable tool results remain visible.
- In a signed app with a project open, ask to show a code example in chat.
  Require the selected model, one response request, zero offered tools, no new
  project file, and one saved fenced reply. Count any conversation-title
  request separately. A failed direct reply must stay on the no-tool path.
  Follow with a project repair and verify that edits and checks still use
  the regular tool and approval path.
- Switch between chats in the same folder while an old stream is arriving.
  Verify the new-chat screen, opening state and transcript occupy the same
  exclusive viewport, late text stays out, and each chat keeps its draft.
  Reopen a history whose latest page only contains hidden notices.
- At minimum and normal window sizes, check that typing, a pending send, and a
  rejected send leave the empty composer centered. Retry the same input once
  and confirm the same composer moves down as the accepted prompt appears.
  Reduce Motion docks it immediately.
- Verify Recents and Workspace are in the left sidebar. The chat header
  shows the folder without opening another navigation menu.
- Open Browse chats from Recents. Verify both use saved titles for the
  current project, and selecting a result opens the matching chat and draft.
  Search older, unlinked sessions. Verify missing titles retain dates and
  counts and linked sessions do not appear twice. Verify Recents has no ages.
  Cancel a delete, then move the selected chat to the Bin. Check its absence
  in both lists, the untouched project files, and restoration through Undo.
- Press New and ⌘N repeatedly from a blank chat. Verify one current chat
  and one saved snapshot. From a populated chat, verify New selects a blank
  chat and preserves the old history. Keep drafted and artifact-bearing
  conversations available in Browse chats.
- Click Plus once and check that macOS opens the file chooser. Cancel and
  verify the draft remains. Select a file and check its read status before
  sending. Open the model selector from the composer and check that the
  circular Send and model controls fit with Artifacts open.
- In the signed app, switch between two chats while the provider is still
  streaming. Keep the Artifacts library open and confirm
  its previous preview clears. Reopen the app and compare the complete reply,
  both draft texts, and the saved artifact exactly. Count response requests
  separately from the conversation-title call.
- Open legacy provider access and timeout messages. Verify the actions and
  expandable diagnostics. Scroll away during a reply, then return to the
  latest message. Verify Jump to latest is hit-testable above the transcript
  and leaves the scroll viewport at the same height. Following must survive
  the swap from live text to the saved reply.
- With Outputs open, stream a long reply containing wide tables and code
  at 720 × 480 and at a normal working window size. The chat, composer and
  Outputs pane must fit horizontally. Verify that long inline code wraps
  with the prose and that fenced code scrolls beneath a separate toolbar.
  Save a code artifact and read back the original bytes after relaunch.
- In two consecutive replies on the same model, inject separate reasoning and
  split the visible answer while keeping the provider stream open. Require both
  answer prefixes on screen before completion, followed by one exact final
  reply. Keep reasoning out of the visible answer. An opener-less route still
  waits for its inline reasoning boundary.
- Replay the same large text burst before and after the presentation change.
  Observe at least three growing prefixes with motion enabled, then the full
  text while the stream is open. Verify the exact saved reply, a long rich
  reply and final table, bottom following, and Reduce Motion. Replay an
  upward scroll during streaming to confirm that manual reading still wins.
- Expand a saved reasoning disclosure and check that its text is inline.
  Select text in both directions in chat and verify that Save as artifact
  follows the selection end, sits outside the highlight when space allows,
  and stays opaque on hover.
  Save a chat selection and a Files selection and read back the exact bytes.
- Type a follow-up during streaming and hold it. Require no model request
  until Send now. Simulate one rejected send, verify the draft stays present,
  then retry with the same input ID and require one accepted message and reply.
- Open a saved conversation with a queued input. The queue count and reason
  must appear before retry. Reopen the long conversation and the selected
  output version. Check the exact saved text and output bytes.
- Stall the selected Desktop model after its first reasoning payload. Check
  that the stream closes after one attempt and the saved outcome is Failed.
  Send a greeting in the same chat and verify the failed exchange is closed
  in its context, only the selected model is called, and reasoning from the
  failed request is absent from the new reply.

## Model-discovered repair evidence and Resume

- In an ordinary folder and a new Git project with an empty index, read an
  existing file and send a contextual follow-up to edit it. The ordinary
  file approval must precede the write. Require the exact changed file and
  preserved unrelated bytes. If the user did not ask for a check and the
  turn has no completion contract, require one final reply without an extra
  check solicitation. A question about the completed edit must not mutate
  the filesystem or start repair planning.
- A symptom phrased without a repair keyword must reach plan review when the
  model asks to repair or attempts to edit in a project with tracked planning
  evidence. A normal answer must use one model request and create no repair
  checkpoint. If tracked discovery fails, show the failure in the chat.
- On an unfamiliar tracked layout, find the project-owned command in a file
  whose opening excerpt lacks it. Keep excluded and untracked paths out of
  search results. Approve the exact edit scope and check before any effect.
- In an Expo project, run basic compound shell inspection and verify there
  is no approval card. File redirections, inline interpreters and mutations
  still require approval. If model discovery fails with an exact tracked
  route such as `app/chat/[id].tsx`, offer a declared root lint or typecheck
  script for plan review. Verify that the route changes only after approval,
  the approved command runs, and unrelated edits retain their original bytes.
  A different explicitly requested check must never be substituted.
- Open an approved checkpoint with a bracketed Expo path in the installed
  Review timeline. The packaged main process and engine must both accept the
  path and reject traversal. After a source edit, run repository-wide lint
  with both legacy and new undo copies present. Confirm lint still checks the
  actual source and that the saved copies remain available to Undo.
- In an approved multi-file stage, reject an invalid replacement before it
  writes. Verify the file fingerprint is unchanged, retry the same pending
  edit with corrected text, and check that the approved command passes after
  every edit. Repeat after reopening the checkpoint. Change the file during
  or after rejection and verify that retry stops for review.
- Use a mobile source screen that loads a large tracked generated renderer.
  From a vague UI change request, verify that inspecting the artifact returns
  tracked caller paths through the wrapper without sending bundle bytes to the
  model. Repeat with a shell inspection. Require an approved source diff and
  verify the generated renderer bytes are identical. Explicit bundle inspection
  must still use the regular tool path.
- Crash after the first recorded check. Require exact remaining effects, a
  passing independently rerun check, and identical dirty-file and verified-stage
  hashes. Count calls, reported tokens and wall time separately by route.
- Include an approved stage that revisits a file and repeats a command. Reject
  changed on-disk hashes and bind each command result to its own stage.

[Repair evidence and limits](129_MODEL_DISCOVERED_REPAIR_PLANS.md).

## Code index heap benchmark

Keep the RAM ledger's 75% heap bound and metadata check. Measure each populated
store after reopening in its own process, with the same corpus and query.
Confirm the full embedded corpus and matching top hit on Node and Bun.
[Retrieval fixture](competitive/examples/R02_RETRIEVAL_TRUTH.md#current-status).

## Memory relevance and excerpt gate — 2026-12-06

- With embeddings enabled, questions with no stored answer must omit the recalled-memory block.
  Include a same-topic distractor and a genuine paraphrase as controls.
- A long-line positive must send the exact late fact within the existing recall budget. Its
  evidence span must match the excerpt. Keep an exact-identifier positive and a lexical-only
  fallback control.
- Compare the outgoing request from the installed app to the expected result. Deliberately
  removing the dense relevance floor or restoring head-only truncation must fail the
  corresponding focused regression.

The installed Mac fixture and both mutation controls passed for this slice.
Full installed R02, model answer quality across providers and resource qualification remain
Target. [Audit 100 follow-through](100_CONTEXT_MEMORY_RAG_AUDIT.md#memory-relevance-and-long-line-excerpts--2026-12-06).

The 32-question installed holdout improved fact answers on all three tested embedding routes.
Each route admitted distractors, so the broader no-unrelated-note criterion failed.
[Installed memory answer holdout](100_CONTEXT_MEMORY_RAG_AUDIT.md#installed-memory-answer-holdout--2026-12-06).

For the model-calibrated path, compare both installed builds on a frozen set that differs from
the calibration set. Use a fixed reader, compare the full requests after removing only the
recalled block, and count unrelated excerpts independently of answer correctness. A qualified
shared identifier must select the answering note. An ambiguous bare identifier must abstain.
The corpus must retain paraphrases, long late facts and multi-source answers. Verify that
disabling the calibrated floor, removing the lead, or allowing distant qualifiers breaks a
focused assertion.

The 36-question paired installed run passed the relevance gate on all three measured
embedding routes. It preserved previously correct fact answers and removed unrelated excerpts
on this fixture. [Calibration and held-out verification](100_CONTEXT_MEMORY_RAG_AUDIT.md#model-calibrated-memory-admission-and-shared-identifiers--2026-12-06).

For the narrow MiniLM follow-through, verify the original missed paraphrase with a single
answering excerpt. The same below-floor score with a close rival or no observed rival must
abstain. Grade the real project-note source and rendered answer independently of one another.
The fresh 14-question installed relevance gate passed. [MiniLM real-note verification](100_CONTEXT_MEMORY_RAG_AUDIT.md#minilm-clear-winner-recall-on-real-project-notes--2026-12-06).

For a saved-notes-only question, grade the assistant response separately from retrieval.
Require the rendered answer to match supported source text. Check both empty recall and a
related note missing the requested detail. Empty recall must issue no reader request.
Invalid IDs, free-form model text and truncated output must not reach the answer.
The installed fixture passed all 16 observations. [Saved-notes answer verification](100_CONTEXT_MEMORY_RAG_AUDIT.md#answers-from-saved-notes-only--2026-12-06).

Natural questions about saved notes must enter the same grounded path without the explicit
prefix. Probe an ordinary → grounded → ordinary sequence in the same installed conversation,
a generic question that mentions saved notes, the explicit prefix, and both no-answer paths.
Removing automatic routing or routing on a bare keyword must fail a focused assertion.
[Natural saved-notes routing](100_CONTEXT_MEMORY_RAG_AUDIT.md#natural-questions-about-saved-notes--2026-12-06).

For the Markdown and memory path together, verify a literal numeric reply and a real
quoted note with a nondefault list marker against the saved transcript. Select the same
conversation after switching away and after a process relaunch. Require visible text,
the correct list start, zero reader replays, and explicit abstention for both empty
recall and a related note missing the requested fact.
[Saved-note reopen evidence](100_CONTEXT_MEMORY_RAG_AUDIT.md#saved-note-answers-across-chat-reopen--2026-12-06).

An exact file finding-number lookup must quote the unique numbered source entry without
a reader call. Conflicting numbers or same-basename paths must abstain. Grade the real
list start, a new file finding, unsupported questions and the saved transcript after
relaunch under the same before-and-after provider route.
[Numbered finding evidence](100_CONTEXT_MEMORY_RAG_AUDIT.md#exact-numbered-findings-in-saved-notes--2026-12-06).

## Clean checkout and interrupted project recovery — record 121, 2026-12-06

Verify the locked engine, app and pinned mobile installs from a fresh workspace. Grade Linux
dependency resolution and the macOS Desktop build on their own platforms. In an installed fixture,
grade the actual dirty-file hashes, target diff, test result and one persisted side effect across
process death. Home Resume must reopen the original interrupted conversation ID. A restored engine
transcript in a new conversation does not satisfy that requirement.
A successful Node wrapper with a complete pass summary shows its reported count in Review.
When the runner also writes LCOV to stdout, show the exact project-relative paths from complete
records with line hits. Reject missing, escaping, zero-hit, and unfinished records. Keep wrapper
reports separate from claim settlement and checkpoint eligibility.
Require actual scope evidence for a Verified verdict and checkpoint. Verify that the report cannot
erase a failed check or survive a newer edit as the current result.
Interrupt the app as soon as Review shows the result. After Resume, the original conversation must
still show the report and the wrapper must have exactly one recorded effect.
After a recorded edit and check, inject recoverable and sustained provider 503s and a stalled
delegated worker. Check the final conversation outcome, worker termination, and the original
session and side effects when the task continues. Independently compare the dirty-file and model
configuration bytes. An exhausted provider turn must be marked failed.
[Record 121](121_CLEAN_CHECKOUT_AND_DIRTY_REPO_RECOVERY.md).

For model-tier interruption tests on a dirty checkout, require a real failed
baseline, the exact patch, the completed test effect and a resolved retry on the
original conversation. Count post-outage edits and shell calls independently from
the final prose. Preserve provider preflight denials and model turns that never
reach the interruption boundary. Record any tool or prompt constraints.
[Live-model measurement](121_CLEAN_CHECKOUT_AND_DIRTY_REPO_RECOVERY.md#live-model-dirty-repository-provider-interruption--2026-12-06).

An explicit repo task whose model only claims success must fail when the task has
no required tool evidence. Require the final report to name the actual verification
command and runner-reported result. In the same installed checkout, interrupt and
restore the provider after verification and grade one edit and one command total.
At the native minimum width with the inspector open, measure text fragments against
the chat pane and keep fenced code scrolling inside its own bounds.
Keep table headings readable within their own horizontal scroll region. Verify
that new text and the final message follow the bottom, that reading earlier
messages holds the viewport, and that Jump to latest brings the full final line
into view at minimum and normal window sizes. A small scroll near the bottom
keeps following active. Measure the reply and composer widths and both reply
gutters with the inspector closed. Count
sidebar broadcasts and timeline reads during an interval of pure stream deltas.
Require the timeline to show a real command start and its saved receipt.
[Recorded completion and responsive chat](121_CLEAN_CHECKOUT_AND_DIRTY_REPO_RECOVERY.md#recorded-completion-and-responsive-chat--2026-12-06).
[Signed chat follow-up](119_HISTORY_LIMIT_AND_RECOVERY.md#desktop-chat-following-and-timeline-updates--2026-12-08).


## God’s Land retirement — record 120, 2026-12-06

Reject the old notch helper directory or retired menu integration in a packaged app. Qualify the
current arm64 bundle and normal launch through the existing local signing path. Exercise Finder
file handoff, the ⌘2 bar, voice-related conversation behavior, queue ownership and the Outputs
panel as separate entry points. Preserve existing profile files across replacement, including
the retired feature’s records. The fresh-Mac and wider distribution gates still apply.
[Architecture map and verification](120_DESKTOP_ARCHITECTURE_AND_CODE_AUDIT.md).

## Queued input identity — 2026-12-06, audit 117 A04

Submit first, second, first before dispatch. Each accepted input must have a distinct durable ID.
Grade the exact ordered IDs and words after resume and after every engine echo, including duplicate
delivery, a disk save/reopen and the responder's phone history read. Check older snapshots with
unkeyed optimistic entries and preserve unused steering's original identity across requeue.
The normal Jest cases live in `thread.queue.test.ts`, `thread.steer.test.ts`,
`steering.test.ts` and `headless.session.test.ts`. Disabling the reducer's identity match
in a disposable copy failed the ordered Desktop assertion. Installed C04/R01 recovery, physical
iPhone reconnect and release qualification remain Target.

## History admission and recovery local gate — record 119, 2026-10-31

- Every snapshot writer respects the reader's encoded byte bound before replacing last-good bytes.
  Exact-limit Unicode data reloads, one byte over refuses and a refused final save cannot tombstone
  later valid updates. Background failure is persistently visible in the app.
- Existing oversized/unreadable saved/archive/Bin records remain retained and discoverable without
  loading oversized bodies. Failed/unsafe/growing/invalid-UTF-8 reads never silently repair bytes.
- Export resolves only catalogued ids, preserves source/location identity, stages outside storage,
  streams bounded buffers, verifies copied bytes and refuses changed/unsafe sources before commit.
  Cancellation/failure leaves prior exports and originals unchanged; only owned temp files are removed.
- Exact-limit Bin envelopes reopen/undo correctly; unreadable backups are not deleted on inspection.
- Grade production storage/actions and actual recovery controls, including source-colliding ids,
  pending/error/cancel behavior, bounded initial list and save-failure recovery. Fixture native ports
  remain distinct from installed/native accessibility and full C04/R01 qualification.
- Require assertion-caught source faults and preserve the starting dirty tree/prior raw evidence.

[Record 119](119_HISTORY_LIMIT_AND_RECOVERY.md) scopes local closure of A03. Above-limit in-app
paging, aggregate resources, installed recovery and release remain Target; no Product-ready claim.

## Persistence and dispatch local gate — record 118, 2026-10-31

- For Desktop project sends, delay acceptance, refuse a queued or steering write, and send to a
  stale conversation. The draft survives, and the recipient transcript gains no user row until
  the owning backend saves the input. After explicit retry, grade one durable input ID and one
  model turn. A second request with that ID must acknowledge the original acceptance.
- Old coalesced publication cannot replace a newer independently reloaded accepted input, including
  when its async commit would have been in flight after the generation check.
- Failed queued/sent/steering persistence dispatches zero new input. Retain unsent text, expose the
  failure and prevent idle events or background saving from executing a held queue.
- Explicit retry after storage repair sends retained inputs once, in order. Previously recorded
  sent inputs cannot automatically replay after process restart.
- Use real process exit/storage and independently read effects; distinguish its synthetic engine
  port from a packaged engine/model and complete installed C04/R01.
- Test optional first remote instructions through the real adapter/manager, submitting once.
- Keep regressions in normal CI; require assertion-caught faults in disposable copies and preserve
  the starting dirty tree plus invalid qualification attempts.

[Record 118](118_PERSISTENCE_AND_DISPATCH_REPAIR.md) scopes local implementation. A03/A04, power-loss
durability, installed responsiveness/recovery and release remain Target; no Product-ready claim.

## Classic renderer and phone streaming continuity — record 116

For Desktop resource changes, compare locally signed builds on the same hardware
and stream workload. Report spawn-to-Home, process-tree RSS, resident engine count
after idle, key-to-frame timings and renderer CPU separately. Require the actual
composer to retain every character, and compare persisted replies and reopened
rendering. Background reclamation must protect selected, working and queued
conversations and retain saved history beyond the engine's replay window.
[Signed concurrent-project record](119_HISTORY_LIMIT_AND_RECOVERY.md#signed-desktop-performance-with-concurrent-projects--2026-12-08).

[Numeric reply verification](116_CLASSIC_RENDERER_AND_STREAM_RECOVERY.md#standalone-numeric-replies-and-ordered-list-starts--2026-12-06)
requires literal standalone numbers, decimal ordered lists at 1, 56 and zero, and stable
empty-item and fenced-code behavior. Grade the visible streaming marker and its transition
to a populated list. The paired installed Mac fixture passed.

[Record 116](116_CLASSIC_RENDERER_AND_STREAM_RECOVERY.md) requires the original responsive Desktop geometry, one classic renderer source for both hosts, host-specific accessible phone scale, exact Copy/Outputs bytes and literal HTML/unsafe link/network barriers. Grade completed block identity, appended reference definitions, bounded mounted history with retained canonical data, same-peer metadata without reread/reset, real disconnect visibility and generation-fenced bounded WebView-only recovery without model resend. The actual Mac-chat hook must make zero phone HTTP/model calls; account changes while awaiting storage must invalidate the send. Source faults must break these end states. Native process-crash causality, sustained physical iPhone resource/gesture/accessibility/cellular/background and release stay Target despite green component/package checks.


## Folder/new-chat and shared-canvas gate — record 114

[Record 114](114_WORKSPACE_CHATS_RETRIEVAL_AND_CANVAS.md): require Home-with-known-folder creation, no-folder guidance, exact saved root, no engine/selection before first send, one idempotent create, foreign-folder/peer/Stop/input-mutation refusal and no old active-chat fallback. Grade actual route/renderer/draft replacement, saved text size, native copy/Outputs security and identical live/completed Desktop layout. Valid local vectors are distinct from semantic quality; package/physical/roaming/resource/release status stays explicit.

## Phone preference and connection gate — record 112

[Record 112](112_PHONE_PREFERENCES_AND_CONNECTION_SETTINGS.md): require persisted switch end states, exact latest streaming delivery, true preference-only patches, logout/unmount cancellation, exclusive drawer histories and Your Mac connection routing. Source mutations and rendered checks qualify these locally. Native iPhone/VoiceOver/large-text/keyboard, cellular/background/sleep and sustained resource gates remain Target after two unavailable Mirroring attempts; a served bundle is not physical acceptance.

## Phone drawer and message-presentation gate — record 111

[Record 111](111_SHARED_MESSAGES_AND_PHONE_DRAWER.md): compare actual shared user-bubble structure/styles and expanded reasoning alongside Markdown parity; grade source-colliding chat IDs, selected state, drawer search/switching and Refresh. Assert the Mac list has no instruction dashboard, the Phone/Mac toggle never mixes sources and Settings stays reachable. Grade actual Desktop generation-word rotation, reasoning show/hide/loop suppression, streamed-answer transition and Reduce Motion on the phone. Keep native gestures/VoiceOver/resources and broader roaming separate from rendered fixtures and the owner-confirmed physical reply.

## Trusted phone and live-state gate — record 110, 2026-10-25

[Record 110](110_TRUSTED_PHONE_LIVE_CONNECTION.md) replaces the ordinary native-consent expectation: after initial human verification, twenty ordinary actions must need no Mac modal/overlay. Grade exact peer, revoked/Stop grants, phone-signed tool decisions and OS-auth failure. Require Mac-origin pushed revisions, exact baseline/gap recovery, no history polling, paced large transfers, old-session/view-exit cancellation and tiny bridge deltas. Grade account-owned key-derived rooms, relay-only signed renewal/revocation and real cloud delivery after removing LAN. Keep synthetic public-cloud transport separate from the owner’s physical account/mobile-data journey, native performance, sleep/wake and release.

## Selected phone conversations and renderer parity — 2026-10-24, record 109

- A row tap must open the exact selected Mac conversation; reading starts/selects no engine, and replies never fall back to the active conversation.
- Grade native consent refusal, late approval after Stop, foreign/old secure-session cursors, malformed/duplicate chunks, UTF-8 pagination, size limits and account/disconnect cancellation.
- Compile the actual Desktop Markdown/styles/plugins for both phone chat paths and reject stale artifacts. Grade rich content, native Copy bytes, streaming identity, literal HTML and refused network/script/navigation.
- Actual component/browser fixtures and physical iPhone opening/replying are different evidence. Owner pairing/listing do not qualify new history, native rendering, performance or public release.

[Record 109](109_PHONE_CONVERSATIONS_AND_SHARED_RENDERER.md) records the bounded implementation and remaining Targets.

## Native LAN socket parity — 2026-10-24, record 108

- Native iOS/Android socket defaults must be exercised, not inferred from Node `ws` success. Grade default native Origin rejection and native adaptation against the actual LAN listener; browser origins, wrong room and wrong token must still fail.
- Native-only constructor options must never alter browser constructors or cloud TLS behavior. Keep exact scanned URL/admission and human verification; a transport fix creates no trust.
- Connecting or awaiting a handshake is not evidence of a pending desktop approval. Preserve bounded timeout/recovery, then verify the actual two-sided code/trust transition on a phone.
- Component/packaged fixtures do not close an outer App navigation gate. Record the current `hasProject` Settings guard as unresolved until independently repaired/graded.

[Record 108](108_NATIVE_PHONE_PAIRING_ADMISSION.md) scopes local qualification and the pending physical retry.


## Phone stream/default-theme gate — 2026-10-24, record 107

- Exercise the actual native default fetch binding, not only injected browser/Node streams. Expo Go chat uses Expo streaming fetch; account admission and the fixed gateway route remain intact.
- Bound session lookup, dispatch and reads; grade Stop before dispatch and during a stuck read, partial output, trailing completion before EOF, truncation/provider errors and empty reasoning-only replies. Retry must not create another user prompt or send a failed placeholder as context.
- Check real rendered controls, runtime text-node errors, dark backgrounds, no UI emoji and phone-width overflow. RN Web fixtures are not physical native UI or live account tests.
- Keep deployment state separate from checked-in source. A current provider answer or local hardened gateway test does not qualify an older live Worker; do not invent billing admission/prices or silently substitute models.
- Rebuild/verify before replacing the installed app, preserve its profile and stable local signature, and inspect the installed window. Retain earlier failed checks and source-fault evidence.

[Record 107](107_PHONE_CHAT_RECOVERY_AND_DARK_UI.md) records the owner's successful iPhone reply, scoped local checks and reinstallation. Full physical pairing/recovery, sustained providers and release remain Target.


## Phone connection and supported Desktop runner — 2026-10-24, record 105

- Merely opening Settings must not enable network access. Main validates the selected current private interface and fails before listening when OS encryption is unavailable/insecure. Persist only encrypted LAN admission/configuration and retained private identity through existing OS-backed storage.
- An app-owned relay must preserve shared signed-hello, sender binding, replay and bounded outbox rules; reject wrong/missing admission, foreign room/browser Origin and excess resources. Retire partial listeners on startup failure/disable/Stop.
- Grade real phone-protocol traffic and actual renderer controls: QR decoding from rendered data and screenshot, production clipboard/preload, candidate code binding, exact confirmation, trusted-online vs paired-offline, restart, revocation and Stop before enable completes. A test client is not a physical handset.
- Stop is always reachable and latches remote access off until restart. Neither UI re-mount nor queued startup can silently re-enable it. Existing Mac native request consent remains mandatory.
- Include local-network usage purpose in Mac/iOS native manifests and verify the packaged Mac value. Do not programmatically reset or bypass OS network permissions; Expo Go uses its own native manifest. Native permission behavior remains a physical-device gate.
- Run real renderer dependency code in tests; keep one React runtime and existing CSS/DOM checks. Node 24 runs actual FTS5 retrieval and bounded old/young worker heaps. Do not widen heap assertions or hide failing suites.
- Test packaged controller/responder/production preload and actual source UI; exclude fixtures and QR-decoder binaries from distribution. Preserve source-mutation failures and all early failed attempts.

[Record 105](105_PHONE_PAIRING_AND_DESKTOP_TESTS.md) scopes local results. Expo Go Face ID decisions, physical-iPhone execution/permissions, cloud account UI, public release, sustained resources and full C04/R01/I01/X01 remain Target.

## Seven security boundaries and mobile link gate — 2026-10-24, record 104

- Privileged IPC/navigation admit only exact app renderer documents and top frames; a foreign file with the same WebContents/preload receives no authority. Check actual Electron behavior as well as pure policy.
- Project file content I/O uses a directory descriptor held at selection and no-follow opens for every component. Symlinks, replaced root paths, special files and observed hardlinks cannot redirect reads/writes to an outside sentinel. Retire only after active work drains; enforce byte/time/process budgets. Ship and verify the helper for each target architecture; no lexical/realpath fallback.
- Bind fallback remembered grants to concrete tools. Legacy category-wide allows cannot authorize a different tool. Deny takes precedence. Current Thread policy remains separately scoped.
- Bind every mobile decision to a unique immutable Thread/request capability and signed payload. Grade two engines issuing request 1, cross-session tampering, replay, duplicate overwrite, expiry and Stop before dispatch. Use actual phone signing code and real ThreadManager reply validation.
- WebFetch checks normalized addresses, every DNS answer and each redirect; connect only the validated address with original TLS hostname. Denied destination/consent, Stop, excessive redirects, compression and oversized streamed bodies produce no forbidden connection or unbounded decode.
- NETWORK_ACCESS cannot inherit the non-destructive shortcut. First-host grants require interactive authority; unattended cannot create them. Existing bypass/sovereign/session rules remain explicit.
- Resolve Desktop protocol/responder from the same installed mobile checkout; build both before app use, run all fourteen responder cases and validate a structured result. Keep Node/native-ABI requirements explicit.
- Run one assertion-caught source fault per finding in disposable copies. Preserve unrelated dirty bytes and historical receipts. Local fixtures cannot close physical-phone, installed/package/crash, clean-machine, coordinated deployment, sustained resources or release gates.

[Record 104](104_SECURITY_BOUNDARIES_AND_MOBILE_LINK.md) preserves final scoped results and the non-green broad-suite attempt. Full C01/C04/R01/X01/I01 and Product-ready/release remain Target.

## Memory integrity and bot foundation gate — 2026-10-18, records 101–102

- Every cooperating memory writer, including deletion, recency and embedding publication, must share reload/mutation/publication authority across instances, workers and processes. Preserve acknowledged notes and fail closed on unavailable coordination. Kill fixtures before/after acknowledgement; keep hardware power-loss and uncooperative/older writers outside the claim.
- Bind delayed embeddings to selected document generation, chunk/document identity and bytes, and observed active space. Replacement, ABA, deletion and legacy source changes must reject stale publication without erasing current state.
- Parent and real worker requests must honor the same configured embedding endpoint, keyless local behavior, model/dimensions and separately resolved reranking policy. No implicit local-model enablement or provider-default mutation.
- A bot definition creates no worker, schedule, connector or permission. Validate versioned profiles and revision conflicts; freeze each run's identity, task, constraints and granted tools before dispatch.
- Narrow actual executable tools, not only advertised schemas. Private bot memory, supplied evidence provenance, bounded context, shared CPU/spend budgets and cancellation must survive assertion-based fixtures. Definition text and web/retrieved data cannot widen authority.
- Do not expose nested/writable teams, shared knowledge, scheduling, payments/sends or Mac actions until their inherited authority, independent end states, recovery and existing product-owner gates are qualified. Bot kernel tests do not close installed B01/R01/R02 or release.

[Design 101](101_MEMORY_INTEGRITY_AND_PERSONAL_BOTS_PLAN.md), [record 102](102_MEMORY_REPAIRS_AND_BOT_KERNEL.md) and [B01](competitive/examples/B01_PERSONAL_BOT_RUN.md) define exact scope.

### Parallel coding assignments

- Admit ordinary coding sub-agent workers under the existing capacity, power,
  model, provider and spend policies. With two usable keys on the selected
  provider, hold both sibling requests open and observe distinct credentials
  at the test endpoint. Return a rate limit and verify rotation within the pool.
- Use one user request and disjoint scopes. Save a project memory note from one
  worker. Check that its sibling sees the note and the completed report on a
  later model request, and independently retrieves the persisted note from an
  isolated worktree. Verify the parent receives the result and the source files
  remain byte-identical. Reject observations from other tasks and scrub
  credentials before publishing peer updates.

## Bounded messaging gate — 2026-10-11, record 84

- Require a distinct exact recipient, literal draft and previously observed outgoing row
  name/role. Select the conversation before the message workflow; clarify ambiguous contacts.
- A message workflow contains only its optional exact draft edit and one SEND_MESSAGE.
  Plain semantic Send clicks and raw input in recognized messaging apps refuse.
- Show recipient/text on each input approval. Independently reobserve after approval,
  verify recipient/draft/baseline, and rebind the exact input control to that new snapshot.
- Verify unchanged intended recipient, empty draft and exactly one added matching outgoing
  row; retire only the consumed draft. Existing identical text cannot count as a new send.
- Permit only read-only verification after submission. Unknown/no-op/duplicate/wrong-target
  evidence stops; no input replay or generic human status correction can establish success.
- Pause before dispatch revokes approval; Resume rereads/asks. After submitted Send,
  Pause/Resume can only continue verification. Preserve existing Stop/window/build guards.
- Independently grade all stored messages and bystanders, fresh AX, build/route identity;
  reject deliberate wrong/stale/duplicate/empty/provider-error records and source faults.
- Scope claims to actual evidence. Observed-outgoing is not delivered/read. No stable
  outgoing-row evidence, incomplete/virtualized conversations, first-message conversations,
  arbitrary-app bypasses, cross-turn/network idempotency and real contact identity are
  unqualified. Twenty deterministic host cases do not satisfy twenty clean native runs.

[Record 84](84_MESSAGING_RELIABILITY.md) and
[M01](competitive/examples/M01_SAFE_MESSAGING.md) define current scope.


## Direct @CU gate — 2026-10-11, record 83

This supersedes records 81–82’s required manual target selection. They remain
historical receipts; all other native authority/interruption gates remain.

- `@CU <task>` must send without an app/window picker in project and floating
  composers. Typing/completing the token starts no native discovery or read.
- Main issues a single-use admission scoped to the Bimax Thread at accepted Send;
  expire after ten minutes, reject foreign/reused/restored/renderer-forged tickets.
- Automatic runs choose only actual discovered app IDs and windows. Ask before
  app reads; recheck bundle/executable identity. Input requires a fresh exact-window
  snapshot, observed action and separate approval. Refuse foreign native results.
- Do is the default. Guide/Teach/saved instructions are optional and survive held
  message review without silently carrying into ordinary turns. Saved reuse
  rediscovers current targets and needs fresh consent.
- Keep Pause/Stop reachable, raw action details in a disclosure, honest host status,
  failed-send drafts and conversation ownership. Grade installed effects separately
  from component bridges. No single fixture qualifies broad app/model reliability.

[Record 83](83_DIRECT_AT_CU_EXPERIENCE.md) records current scope and evidence.

## CU modes and interruption gate — 2026-10-11, record 82

- Preserve the explicit per-message mode through host-owned target routing and queues.
- Guide must dispatch zero native inputs, including guessed direct operations.
- Pause/takeover must cancel pending approval and invalidate all observation/grant
  authority; resume refreshes and asks again. Never replay an in-flight/unknown input.
- Approvals remain reachable beside pause controls and bind the current conversation
  and revision. Reject stale Allow, Resume, Check and correction requests.
- Exact postconditions remain strict. Human correction checks only a changed unique
  status against fresh app state; no input is repeated. Label assisted verification.
- Save Teach instructions only after verified completion; no saved snapshot, process
  authority or automatic replay. Reuse needs a fresh selected window and approvals.
- Grade partial/no-op/stale/duplicate effects, cancellation, concurrent tool bypass,
  actual component end states and source mutations. Keep native/provider/release
  evidence separate; deterministic repetitions are not live model-tier measurements.

[Record 82](82_CU_MODES_AND_VERIFICATION_RECOVERY.md) records the implementation and scope.

## @CU per-message route gate — 2026-10-10, record 81

- Activate only an exact leading @CU token. Expose the same chip, target selection
  and failed-send preservation in the project composer and floating bar.
- Opening/completing the token performs no native read. Separate picker window
  consent, task read consent and every input approval.
- Bind main-owned receipts to sender/selection and exact process/executable/window;
  consume once at queue dispatch. Expired, foreign and restarted receipts refuse
  without provider calls or silent coding fallback. CU follow-ups queue as turns.
- Enforce the tool allowlist at execution, including guessed registered tools.
  Ordinary turns hide and refuse scope-only CU; absent required host fails early.
- Native selected-window enforcement must independently reject wrong PID/window,
  changed executables and app-wide commands before read/input. Honor actual
  read-only/unattended snapshot settings. Stop/end revoke authority.
- Check actual component end states and assertion-caught faults, then separately
  qualify the installed native/provider path against independent fixture state.
  Fixture bridges and one live pass do not qualify full M02/X01 or release.

[Record 81](81_AT_CU_MESSAGE_ROUTING.md) records the implementation and receipts.

## Full Arc source and built-in feature gate — 2026-10-07, record 80

- Own all 100 pinned upstream files under Bimax CU; verify exact file set, bytes and
  executable modes in source and the packaged app. Preserve MIT attribution.
- Freeze all 34 package modules, including the upstream CLI/MCP adapter as retained
  code. Execute `--components` and compare against the complete source inventory.
- The actual app helper refuses `mcp`, `run` and unknown arguments. JSON-RPC initialize
  fails through its private protocol; no upstream MCP server/discovery is started.
- Computer Use opens from File into the app's normal task flow. App grants and each
  input remain contextual; no install/connect/disconnect path supplies this authority.
- Main and floating transcript rows use product activity names. Raw arguments belong
  in an explicit diagnostic disclosure; no output label claims unverified completion.
- Retain record 79's channel, cancellation, input, workflow, native and release gates.
- Advertised flat native arguments must reach the exact validated target. Mixed flat/
  nested targets refuse. Pure read-argument errors may be corrected with zero native
  effect; consent, input and partial-workflow failures retain the terminal barrier.
- Test the standalone native entry's exact-window import, not just its status path.
  Grade a live model workflow against independently persisted text and exactly one
  save, plus fresh AX status and two verified native effects. Mutants must reject
  duplicate saves, wrong text, unfinished tasks and missing workflow/status evidence.
  Record 80's one fixture pass does not qualify the full M02/X01 journey or release.

[Record 80](80_FULL_ARC_SOURCE_AND_BUILT_IN_CU_FEATURE.md) scopes the receipts.


## Internal Bimax CU Mac integration gate — 2026-10-07, record 79

- Execute the packaged standalone arc driver, validate its pinned identity, run its
  real status and match its tool schemas. Do not accept identity output alone as native proof.
- Preserve all 100 upstream source identities and MIT provenance; include dependency notices.
  Frozen Python/PyObjC are app resources; no system Python, JEV account or legacy driver is required.
- Connect interactive project and quick Bimax Threads through the birth-transferred internal MessagePort.
  No environment descriptor, MCP proxy, socket CU route or user-managed connector may supply this authority.
  The main process serializes native work. Discovery must not boot native helpers or prompt TCC.
- Report the Mac host and helper permission separately; require both. Status must never prompt TCC.
- Scope app grants to one turn; ask before reading an app and before each input. Refuse protected
  apps/forms, unobserved elements/commands, foreign/expired snapshots and mismatched PID/window.
  Raw input requires an observation. Stop, cancellation, engine end and completed turns revoke
  native sessions. An input committed before Stop cannot be undone by cancellation.
- Never reconnect and replay a native input. Post-action settling supplies fresh observations;
  independently grade persistent fixture state and rejected input, not driver acknowledgements.
- Bound private screenshot files, connect them to the existing vision pipeline and delete them
  with the turn. A text-only model still cannot see pixels; no visual capability is inferred.
- Qualify local signing, installed bytes and launch. Keep legacy retirement checks. Developer ID,
  notarization, clean-Mac permissions, Intel, broad apps, M02 bystander typing/reopen and X01 remain
  separate release gates. Private SkyLight/virtual-display use is not distribution qualification.

The old code-only gate below is historical; its **legacy** refusal, IPC and coding checks remain.
[Record 79](79_INTERNAL_BIMAX_CU_AND_WORKFLOW_RELIABILITY.md) records current qualification.
Record 78 retains the preceding MCP installation's historical receipts.

Additional workflow gate: validate every step before permissions; require a unique
observed control, fixed PID/window and unchanged observed executable; approve each
input; prove exact SET_VALUE read-back before later CLICK. CLICK requires a changed
explicit postcondition and fresh independent observation. False done, ambiguous
selectors, denied approval, Stop, executable replacement, repeated submitted plans
and stale engine cleanup must fail actual end-state assertions. Clarification
answers live in one user run only; they grant no action permission. Native terminal
failure removes further tool schemas rather than letting the model replay inputs.
Known direct native driver invocations through the coding shell must be refused
before approval/execution; this narrow guard does not qualify arbitrary-script isolation.


## CU source-import qualification — 2026-10-07, record 77

- The full tracked arc-cua tree matches its pinned Git revision byte-for-byte, with
  original license, modes and fixtures; no nested Git database or local artifacts.
- All 55 archived Bimax manifest source files match their recorded hashes; source
  snapshots do not overwrite active integration files or prior sprint edits.
- Saved chats/settings/runtime state and compiled native artifacts stay external.
- Imported source is trackable but outside active compilation, test discovery and
  packaging; active CU refusal and registry checks retain the current boundary.

[Record 77](77_CU_SOURCE_IMPORT_RECORD.md) and its receipt qualify the copy only.
Native M02/X01, installed behavior, permission/distribution and performance are
unmeasured. Record 78 above now governs runtime activation; this receipt still qualifies only the copy.

## Chat lifecycle and rendering local gate — 2026-10-06, record 75

- Config/catalogue/attachment results settle once and release resolver/deadline resources.
  A synchronous bridge answer/failure uses the same armed deadline. Original timeout behavior
  remains; project/Thread change, terminal engine state and renderer close settle all pending reads.
- Attachments add no per-file engine-message listener. Owner identity is checked before resolving
  responses; an old conversation cannot answer a request made after selection changes.
- A late approval acknowledgement closes only the same Bimax Thread, request ID and token.
  Failed inventory reads preserve the current card for retry.
- Floating-bar initial context/history reads cannot overwrite a newer corresponding broadcast,
  including New/null; valid initial history still loads. Disposal unsubscribes and retires reads/errors.
- A real production-browser fixture independently checks DOM text/HTML, exact Copy bridge bytes,
  changed content/language, live link context, selected chat/card and bounded listener/request behavior.
  Identical saved content does not reparse/rehighlight on unrelated parent or Copy state updates.
- Executable mutants must fail end-state assertions, then exact restored-source baselines pass.
  Compiler/runtime failures and timeouts do not count. Record 75 retains invalid exploratory receipts.

Evidence: [record 75](75_CHAT_EXPERIENCE_AND_RENDERING_SPRINT.md). Fixture operation counts qualify
only redundant work removed. Cold-start/installed latency, energy, native clipboard, same-Thread
startup stream/history revision ordering and full C01/R01 remain unmeasured/Target. Missing P01 and
capability-matrix references cannot qualify a journey. No Product-ready/Win or new Computer Use path.

## PDF local gate — 2026-10-06, record 74

- Actual completed files retain intended page count and sequential page numbers, with no footer-only
  page accidentally entering OCR. Text extraction preserves a final page without a form feed.
- Empty/invalid page counts refuse; missing executables, permissions, real malformed-file errors,
  aborts, deadlines and captured-output overflow remain distinct. Metadata interruption/overflow
  never triggers another reader as a fallback.
- PDF children have an internal per-child deadline and shared stdout/stderr byte cap; split UTF-8
  survives. Stop terminates inherited process groups on this Mac and closes caller pipes. These
  controls do not qualify escaped groups, Windows descendants or recognizer cancellation.
- Fresh owned render directories exclude caller-owned stale images. Nonregular/empty images,
  duplicate/out-of-range page identities and incomplete unreadable-page coverage refuse. Mixed
  documents render only the unreadable-page envelope and preserve exact embedded text.
- Failed/cancelled jobs clean their own directories. Successful jobs remain available through OCR,
  then extraction/tool consumers dispose them in finally; a Stop during OCR cannot return success.
- Real children/files, rendered pages and executable behavioral mutations qualify local results;
  exact restoration and unrelated dirty identities are checked. Fifty focused tests and
  twenty-six executable faults qualify these checks. Existing assertions/timeouts stay.

Evidence: [record 74](74_PDF_RELIABILITY_SPRINT.md). This repairs the reproduced unnecessary-OCR
cause of earlier PDF-layout timeouts. General native OCR, whole-document resource budgets,
large-document memory/disk, installed/provider/full R01 and clean-Mac tooling remain Target;
no Product-ready/Win/performance claim. Record 66 still governs Computer Use retirement.

## Bimax Thread undo local gate — 2026-10-06, record 73

- Every remaining backup is checked before file mutation. Missing, nonregular, oversized,
  symlinked or detectably changing saved copies refuse; unprotected engine overwrites remain
  explicit in the journal and history reports partial coverage.
- Canonical project/state/backup/Bin containment detects escaped parents and missing-path
  ancestors. Undo cannot move its own journal/backups. Leaf rename links remain supported;
  replacement/Bin targets and saved-copy/journal leaf links refuse.
- Canonical state aliases share one in-process undo lock; undo-back-to retains it for the
  whole batch. Errors release it. Existing app idle-engine checks remain.
- Replacement files are staged and checked before current versions go to the Bin. Final bytes,
  size and mode are independently reread. Creation and move postconditions reflect actual disk
  state; observable Bin files also verify type/bytes/mode/source absence. Observable directories
  verify type/source absence, without claiming recursive content verification.
- Verified indexed step receipts precede the final undo marker. Retry skips completed steps and
  preserves later human edits; history exposes progress. False-success callbacks leave entries
  pending. Malformed operations/step indices and duplicate IDs refuse.
- Sixty-seven focused tests and nineteen executable assertion-caught mutants pass, with exact
  mutation restoration hashes. Initial compiler failure is invalid, not a kill.

Evidence: [record 73](73_THREAD_UNDO_RELIABILITY_SPRINT.md). Native Finder/iCloud/permission,
crash/fsync, cross-process path swaps, historical backup integrity and full R01 remain Target;
no atomic multi-file guarantee. EACCES/EPERM Bin sources have destination-presence-only checking.
Known PDF-layout timeouts remain unresolved and retained. Record 66 still governs retirement.

## Transaction local gate — 2026-10-06, record 72

- Simultaneous tracking of one path takes one baseline, retains every declared intent and restores
  one record. Pending tracking cannot cross commit/rollback into another transaction. Busy operations
  report refusal; automatic rollback never claims an operation completed when it could not start.
- Begin/tracking/recovery cannot overlap restoration. Recovery cannot run inside an open transaction.
  A later rollback keeps earlier unresolved records; status shows every retained transaction.
- Bytes matching the baseline do not certify permissions. External modes are kept as conflicts;
  forced restoration and ordinary restoration independently reread bytes and mode. Failed writes,
  read-back mismatches and symlink chmod failures retain their original baselines.
- Baseline reservations, including unresolved recovery buffers, respect the aggregate byte budget
  under simultaneous reads. Release after refusal/commit/restoration is observable. Short reads
  fill completely; detected growth/path replacement and dangling symlinks remain unprotected.
- `/tx status` reports actual protected/unprotected/pending coverage and held/reserved bytes.
  Refused command operations are errors. Forty-four focused tests and twenty-one executable
  assertion-caught mutants qualify these local paths; mutation restoration hashes match.

Evidence: [record 72](72_TRANSACTION_RELIABILITY_SPRINT.md). Full installed R01, durable crash
recovery, external-writer atomicity and process-wide performance remain Target/unmeasured. Initial
broad and isolated PDF timeouts are retained and unresolved; no assertions are weakened. Record 66
continues to govern Computer Use retirement.

## Background shell local gate — 2026-10-06, record 71

- A BashTool background ID is discoverable and inspectable by TasksTool; list/get/wait expose
  real state, bounded captured output and observed exit/failure, never positive verification by
  invocation alone. Returned output retains untrusted shell provenance and taint.
- Targeted wait ignores unrelated completion, wakes from lifecycle changes and aborts on Stop.
  Completion/timeout/abort dispose both subscriptions and the single deadline. Shell pause/resume/
  stop remain exact-ID controls through existing handles and cannot overlap sibling calls.
- Paused close races reach their real terminal state. Cancellation wakes a paused cooperative
  process; an ignored termination escalates to the inherited process group. Terminal status
  follows pipe close, and no closed task retains a signalling timer. Escaped groups are out of scope.
- Split UTF-8 characters and logical lines remain intact; stdout/stderr fragments do not combine
  into false diagnostic paths. Retention and per-line clipping remain bounded. Explicit short
  background timeouts apply; a synchronous failed start never returns OK/exit 0.
- Real fixtures observe cooperative handler output and absence of a resistant parent/descendant;
  thirteen executable mutants fail assertions. Root/app builds, offline suites, protocol fixtures,
  staged worker exchanges and unrelated dirty-file identity checks pass. Installed/full C04/R01,
  provider quality, performance/energy and distribution remain Target/unmeasured.

Evidence: [record 71](71_BACKGROUND_TASK_RELIABILITY_SPRINT.md). Record 66's Computer Use retirement
remains the product boundary.

## Fresh-chat local gate — 2026-10-05, record 69

- Explicit repository opening creates an empty Bimax Thread; old history appears only after selection.
- **New** creates another empty conversation in the current folder. Credential renewal keeps the
  selected conversation and queued inputs even when another conversation was updated more recently.
- Real recorded replay publishes no old tool calls into live ProtocolHost, appStore, SessionRecorder,
  saved Thread files or the desktop renderer. Concurrent live events still arrive. Replay does not
  consume live steering, settle checks, close metrics or mutate capability/taint state.
- An unchanged file-tool recording replays identically without double provenance fencing.
- Mutations must fail behavioral end-state assertions. Inspect both staged and installed code bytes,
  package inventory, signature and worker exchanges. A disposable packaged-window journey is a bounded
  local qualification; installed live-provider greeting, crash/reaper/R01 and clean-Mac release remain
  unmeasured. Evidence: [record 69](69_FRESH_CHAT_AND_REPLAY_ISOLATION.md).


## Historical code-only gate — 2026-10-04, record 66

- No look, press, type, scroll, native app automation service, Computer Use preview menu or Accessibility/Screen
  Recording request path ships. The retired driver (`@trycua`/`@ubjs`) is absent inside and outside ASAR.
- Neither saved preview settings nor inherited or explicitly supplied CU environment flags register tools or alter
  prompts. Both quick and project engines retain their coding tools. The real container is checked with stale flags on.
- Old `host_call` protocol frames refuse immediately without native execution or approval cards; `host_result`
  remains an ignored compatibility frame. The governor refuses COMPUTER_CONTROL before Bimax Thread scope, rules,
  bypass or any other shortcut. Reserved native-control MCP names remain blocked by the existing MCP boundary.
- Known direct GUI shell commands refuse without advertising retired tools. Ordinary coding commands, browser
  research and local-build opening by path remain. This narrow pattern guard is not a sandbox for arbitrary scripts.
- Finder folder selection and explicit on-device dictation retain their AppleEvents/Microphone usage descriptions.
  They confer no general app-control authority. No broad ban on those unrelated permissions is reinstated.
- Thread IPC ownership guards from the 2026-10-04 fix remain enforced. Same-Thread restore remains supported;
  installed race/reaper/crash journey qualification remains unresolved; fresh-open is locally qualified by record 69.
- Grade the staged AND installed app: no CU payload/menu/tool, real engine worker exchanges, App Intents embedding,
  signature, installed artifact hashes and successful launch. Mutations must break the retirement/ownership checks.
  A local self-signed install is not Developer ID, notarization, clean-Mac distribution or a competitive Win.

Enforcement: `src/__tests__/computer.retirement.test.ts`, `app/src/__tests__/computer.retirement.test.ts`,
`src/__tests__/gui.automation.guard.test.ts`, real registry/prompt/port tests and
`scripts/verify-desktop-package.mjs`. Evidence: [retirement](evidence/2026-10-04-cu-retirement/README.md) and
[Thread ownership](evidence/2026-10-04-thread-ipc-isolation/README.md). Feature-specific positive CU tests were
hash-verified into the external archive; stronger refusal tests replace their active admission boundary.


## Historical Computer Use admission gate (2026-10-02 — retired by record 66)

It replaces the code-only gate of 2026-09-02 below, in the same change that let Computer Use back in, look only; stage
3 widened it by exactly one press, in the same change that added the press; stage 6 (§6h, the owner's choice on
2026-10-02) widened it to using any app the person allows — press and type — in the same change that built it.
Enforced by `src/__tests__/computer.admission.boundary.test.ts` and `scripts/verify-desktop-package.mjs`.

- The coding surfaces are unchanged: create/read/edit/multi-edit/delete/mkdir, shell, tests, git, search, LSP, review,
  plans, checkpoints, subagents, browser research and ordinary MCP integrations; `files`, `git` and `security` in the
  app reach for no Accessibility, Screen Recording or Computer Use code.
- No window exposes Control Mac, Live Target, takeover, Computer Use model readiness or a Trust Center journey. The
  entry points are the menu bar items "Let Tasks Look at Other Apps (Preview)" and, usable only while that is ticked,
  "Let Tasks Use Other Apps (Preview)" (a new setting: stage 3's test-app switch is not carried over) — **each off
  until the person ticks it**.
- With it on, a new ⌘2 task's engine gets `LookAtAppTool` (list apps, look at one app's front window) and nothing
  else; project windows do not. Only the app's own decision for that engine sets `BIMAX_COMPUTER_LOOK`; an inherited
  value is dropped.
- The first look at each app in a task raises a card the **app** raises and answers ("Let this task look at …?",
  Allow / Not now; with using on, "Let this task use …?", Allow using / Only look / Not now; an app allowed for looking
  before using was on is asked again before its first step); the answer is remembered for the task; stopping it —
  closing it or any Stop of its turn — ends every grant. Bimax itself, the password and keychain apps and System
  Settings (by bundle id) and password managers, wallets and banking apps (by name) are never looked at or used.
- **Using other apps (stage 6, §6h; replaces stage 3's test-app press).** With both items ticked, a new ⌘2 task also
  gets `PressInAppTool`, `TypeInAppTool` and `ScrollInAppTool`: one AX press of one named, enabled control whose own
  action is a press (not a menu, pop-up or text box), or one item of a pop-up chosen without opening its menu; one line
  set as one text box's whole value (never a password field, never a line break, at most 2,000 characters), then, only
  if asked, that box's own Return (its AX confirm); or a background wheel scroll over one named control, 1–5 pages — in
  an app the person let the task use. Each step is bound to a read of that
  window under two minutes old — a look, or the re-read of the step before — and each read allows one step. Every step
  meets the governor's computer-control floors first (sensitive targets and "not while unattended", **before** the
  Bimax Thread branch — record 46's trap — and plan mode); in a Thread the engine then raises no card of its own and
  **the app decides**: an ordinary step runs; a press whose name holds a commit word (send, pay, buy, delete, confirm,
  OK, allow, … in seven languages), a press inside a sheet or dialog, a name with no Latin letters, and the first press
  after Bimax typed into a box that is not for searching all stop on the app's card, which shows the window, what Bimax
  last opened there and the typed text as the box reads it — never the model's words; a pop-up item is judged the same
  way (and by the pop-up's own name); Return in a box that is not a search box (its role, its name, or a child control
  named Search) asks, showing the box's text; typing over text Bimax did not put there asks, except in a search box;
  every 40 unasked steps the app asks "Keep going?". Names match with invisible marks ignored, and a name over 120
  characters may be given by its start, if exactly one control starts that way. No card can be granted for the task. A Stop,
  either item unticked, or the window changing (the driver re-reads it and must find the control exactly once) cancels
  a step that has not been sent. A step is sent once, by element token, in the background, and never retried; the
  window is read again; "nothing changed" is a failure, and typing counts only if the box reads back exactly the text.
  A use session's manifest allows `click`, `set_value`, `scroll`, `type_text` and `press_key` and still denies every
  other input tool by name — shortcuts, dragging, coordinates, launching or keeping an app in front. Window reads get
  4 s, and a read still cut short is reported as partial.
- **One step with the app brought forward (ability 4, the owner's choice: asked every time).** A press or a typing may
  carry `front`: the app asks first — on the step's own commit, overwrite or Return card, which then says so, or on its
  own card ("Bring … forward for a moment?", naming the step and the app it will put back) — never for the task, never
  for a scroll or a pick. The driver then fronts the window for that one step and puts the previous front app back: a
  press by element token; typing as keystrokes into one box emptied first (read back empty) and read back exactly;
  Return as the one key ever sent (`press_key` with `key: 'return'`, only in front, only into a box). Afterwards the app
  reads which app is in front and says whether the person's app came back; it never moves apps around to fix it.
- **Missing-name recovery (§6h).** A `not_found` control reply may suggest at most five names and roles from the
  granted app's still-fresh observed window, filtered for the requested action and excluding password fields. Names
  are quoted as data; long names supply a bounded copyable prefix under the existing unique-prefix rule. Ranking is
  a hint only: the missing request performs zero input, creates no action approval, renews no observation, and logs
  no screen text. Copying a suggestion still meets every exact-target, freshness, build, grant and approval check.
- **Tool recovery contract (§6h).** Omitted look action may default only to read-only looking at an explicit app;
  missing app or explicit invalid actions refuse. Missing-app names are not proof that an app is closed; suggestions
  use only eligible observed running apps, never auto-authorize an alias. A single literal foreground shell launch
  may return copyable background-launch advice for the same app, without executing it or skipping shell approval/sandbox.
  No constructed retry copies compound shell syntax, arguments or substitutions; driver launch remains denied.
  Copyable target/search retry hints use actual re-read controls and
  leave foreground and commit cards intact. Never suggest replay of an unchanged Return in a non-search box or of
  uncertain input; never execute a suggested retry automatically. Live model compliance requires independent grading.
- **Native session lifecycle (§6h).** Waiting on a card must not reuse an expired native use context: each approved
  step starts a fresh bounded, app-scoped context before re-reading its exact target. Native labels are unique;
  retired contexts, manifests and observer mappings are removed. Read-only renewal happens once, only for a native
  lease/end error, and stays inside the existing Bimax Thread grant and generation. Never replay an input dispatch.
  A pinned explicit unready-window/AX timeout may retry its read once after a brief settle, still generation-bound.
  Generic permission/lease/Accessibility-word errors do not prove missing macOS Accessibility. An admitted failed look
  may query the app's own native trust without prompting; granted trust forbids missing-permission coaching. Hosts
  without that query need explicit denial text. Use the permission's current OS name, and retain only a fixed failure
  enum/optional boolean in the audit. Controlled expiry/denial/revocation and input-count checks catch broken recovery.
- **Which build is running (stage 5).** A look names the running executable and its SHA-256, read by the app from the
  process; a step is refused if that executable changed since the read (a rebuild or relaunch), and its receipt
  records the hash of the build it acted on.
- Turning the preview off closes granted sessions. A stop or off/on cycle invalidates in-flight discovery, grant
  answers and observations: no late approval may recreate a grant and no revoked observation reaches the model.
- The driver runs in-process, `bounded`: a runtime manifest that may list apps only, and per grant a version-2
  manifest naming one app, allowing `list_apps`, `list_windows`, `get_window_state`, `get_screen_size` and denying every
  input tool by name. The menu bar is cut out of every observation and password fields lose their value; the text
  reaches the model fenced as untrusted and taints the session.
- The engine still rejects `bimax-mac` and skips MCP tools named `mac_control`, `computer_control` or `computer`; Desktop
  still strips the old CU environment variables and emits no host capability for them.
- The bundle contains no XPC service, CU bridge/helper/preview or Mac capability provider. The one Computer Use part is
  `@trycua/cua-driver` **0.31.0**, outside the archive, with no driver command-line binary and no perception extension.
  Declared usage descriptions stay exactly AppleEvents and Microphone (voice).
- Launching and completing a code task requests no TCC permission. The driver loads only for an admitted look-capability
  request; app discovery may start the list-only runtime before the per-app card, but window reads require its Allow.
  Widening any of this — another tool, another operation, an input permission, another entry point — must make a test
  fail.

### Code-only product gate (2026-09-02 — replaced by the admission gate above)

- Terminal and Desktop expose create/read/edit/multi-edit/delete/mkdir, shell, tests, git, search,
  LSP, review, plans, checkpoints, subagents, browser research, and ordinary MCP integrations.
- Neither frontend exposes Control Mac, Live Target, takeover, Computer Use model readiness, or a
  permissions/Trust Center journey.
- The engine rejects `bimax-mac` and skips MCP tools named `mac_control`, `computer_control`, or
  `computer`, regardless of the advertising server name.
- Desktop strips inherited CU environment variables and never emits a Mac host capability.
- The app bundle contains no XPC service, CU bridge/helper/preview, Mac capability provider, or
  Accessibility/Screen Recording/Microphone usage description.
- Launching and completing a code task requests no TCC permission. Reintroducing a provider,
  payload, or UI entry must make the boundary test fail.

The target is not a cosmetic `n/n`. A test counts only if it fails when the feature is deliberately
broken and grades the real end state. Provider outages, missing observations, stale fixtures, and
model changes are invalid runs, not product failures or passes.

## Gates for every product change

- work implementing an owner-vision capability names its V-ID and research card from
  `12_ALL_VISION_SECTIONS_RESEARCH_PLAYBOOK.md`, including baseline, candidates, hard constraints,
  metrics, mutants and adoption rule;
- unit/contract tests fail against a deliberately neutered implementation;
- typecheck, lint/build, offline tests, and protocol fixtures pass with zero unexpected failures;
- no test is deleted, skipped, loosened, or changed from end-state evidence to “something happened”
  merely to reach green;
- runtime artifacts do not mutate user model/config or leak across fixtures;
- claims name product, backend, model, build, run count, discarded count, and raw artifact.

## Bimax Terminal release gate

- coding smoke matrix passes: inspect, edit, multi-file change, failing-test repair, review-only,
  interrupt, resume, and dirty-worktree preservation;
- TUI build/vet/test and protocol golden fixtures pass on supported macOS architectures;
- warm start and interaction latency meet recorded budgets;
- archive contains engine/TUI/licenses only—no CU driver/service/helper/PiP;
- no Accessibility or Screen Recording prompt appears on a clean Mac;
- non-interactive JSON/NDJSON output is schema-valid.

## Bimax Desktop coding gate

- Electron is on a currently supported major/minor line and the chosen minimum macOS is enforced by
  app packaging and native targets;
- pinned engine digest matches lock file and release manifest;
- current and previous supported protocol versions pass golden fixtures;
- engine crash, hang, malformed frame, upgrade mismatch, resume and diagnostics are visibly handled;
- project file, PTY and git IPC reject traversal/malformed payloads;
- code task works with zero CU permissions.

## Retired Bimax Desktop computer-use gate (historical; must not ship)

- packaged app, not a dev shell, owns the permission and focus experience;
- a Control Mac task cannot reach the engine until the active provider credential, a currently
  served curated Work row for the configured model id, and a currently served screenshot-capable
  route are confirmed; one unique catalogue row may carry several slot recommendations, and
  `avoidAutoSelect` never vetoes a model the user intentionally selected; a served
  Vision/unknown model with no Work row and provider timeout/error are visible blocked states,
  never implicit fallbacks;
- once admitted, an explicit Control Mac turn is narrowed to the app-owned `mac_control` capability
  as its only acting authority; the engine may expose only its bounded read-only memory/code RAG
  tools beside it, never shell, file mutation or a third-party Computer Use provider, and the turn
  cannot terminate on model narration alone; if the route fails to invoke the tool after the
  bounded activation retries, the task ends with a concrete model-route blocker and an idle UI;
- the authenticated task plan is bound from the explicit user instruction before model execution
  and does not depend on whether the Desktop provider registered before or during that turn; a
  missing/invalid plan fails closed, and the UI labels that result blocked rather than completed;
- provider secrets are stored through macOS Keychain-backed main-process storage and never appear
  in renderer persistence, NDJSON, diagnostics or logs;
- app bundle/XPC/bridge/helper signatures and locations pass structural verification, and the exact
  signed packaged app executable proves Electron → bridge → intact app-bundled XPC service through
  a no-window handshake (a direct service self-test does not satisfy this gate);
- the exact native service permissions, not merely the Electron host permissions, gate readiness;
- add-by-drag permission guidance exposes a real native bundle drag source, keeps System Settings in
  front and names the bundle that must land in the list;
- native semantic, native physical, visual recovery, and stop paths each have a test that forces that
  level and proves the postcondition;
- stale frame/element handles and identical failed-call loops are rejected;
- pause/takeover prevents all agent input until explicit resume;
- action receipts bind target app/window, fresh observation, executor, and postcondition;
- background/foreground classification is measured per action and shown truthfully;
- Messages demo uses a safe test contact/account until the user explicitly approves a real send;
- native arbitrary-task evaluation is reported separately from the narrow exact-state benchmark;
- compatibility/legacy backends cannot silently activate in a production build.

## Contextual macOS intelligence gate — owner section 28

- Code remains fully usable with all optional intelligence/CU permissions denied or revoked;
- every finding binds task intent, observed identity, causal evidence, violated expectation, rule or
  model version, freshness/completeness, confidence and disposition;
- an evidence gap, dropped event or unavailable sensor cannot produce an unqualified safe verdict;
- deterministic hard floors, learned anomaly ranking and model explanation are separate in receipts;
- no model/remote call/UI prompt appears in an Endpoint Security authorization deadline;
- correction proves before state, authority, preview, approval, fresh precondition, exact mutation,
  independent postcondition and rollback;
- dirty project/environment state survives correction except for the approved mutation;
- permission grant, denial, revoke, update, extension crash, event loss and queue overload pass on
  the fresh-Mac matrix;
- benign multi-project corpora meet declared false-positive, notification-volume, CPU, memory,
  energy-proxy and latency budgets;
- a deliberately stale/forged observation or false repair causes the evaluator to fail.

No Endpoint Security or Network Extension gate applies until Apple grants the relevant entitlement
and the feature is actually shipped. Lack of that entitlement cannot block the nonprivileged
contextual-receipt product.

## Modular ecosystem and environment gate — owner section 29

- read-only inventory does not execute project scripts, source untrusted shell profiles, expose
  secrets or mutate the environment;
- every executable capability has immutable digest, signed/fresh metadata, publisher/provenance,
  platform/architecture constraints, declared authority, health state and rollback target;
- expired, downgraded, revoked, dependency-confused, traversal, decompression-bomb, identity-drift
  and overprivileged fixtures fail before activation;
- extensions run outside the renderer and cannot bypass nested approvals, path/network/process
  capability handles, resource limits, cancellation or output limits;
- a skill's instructions and MCP tool metadata are untrusted and cannot self-grant capabilities;
- environment changes show exact project/global, download/disk, script, license/provenance and
  rollback impact, then re-inventory and run a project-relevant postcondition;
- iOS runtimes remain Xcode-managed and Android components use official tooling;
- optional Computer Use remains app-owned and Terminal release inventory stays CU-free;
- extension/package crash, compromised metadata, failed activation and failed upgrade restore the
  exact prior graph without harming dirty work;
- ML optimization compares task quality, behavior, latency, memory, artifact size, device/fallback,
  provenance and reproducibility; a smaller but unacceptable model must lose;
- adaptive runtime/rendering policies publish named signals, thresholds, hysteresis, bounds,
  accessibility rules, override and measured device/workload result;
- Reduce Motion and interaction responsiveness are hard constraints regardless of available GPU.

The complete S28/S29 journey tables and claim ladder live in
`11_SECTIONS_28_29_RESEARCH_AND_DELIVERY_PLAN.md` and are part of this gate by reference.

## Fresh-Mac install matrix

At minimum test the oldest supported macOS and current macOS, arm64 and x64 where shipped:

- first download/install/launch from a quarantined browser download;
- manual Open Anyway alpha flow, if applicable;
- Screen Recording request, restart, Accessibility grant, revoke, re-grant;
- app update with grants already present;
- engine/native-service update compatibility and rollback;
- uninstall leaves user projects untouched and documents retained app data.

## Distribution channels

### Manual-install alpha

- prominent unsigned/unnotarized label;
- SHA-256 manifest over the exact DMG/app and visible verification instructions;
- exact in-app build/service hashes;
- explicit warning that macOS may request permissions again after updates;
- no claim of automatic trusted updates or no-warning install.

### Stable public release

- Developer ID signing of app and every nested executable with consistent identity;
- hardened runtime and minimal entitlements;
- Apple notarization accepted and ticket stapled;
- Gatekeeper passes on a clean quarantined download;
- permission persistence across a real update;
- signed update mechanism with rollback.

Electron documents that macOS update delivery expects signed builds, while Apple requires Developer ID
for notarization. If the owner chooses not to sign, the product can remain a serious alpha, but it
cannot honestly pass the stable distribution gate.

Sources:

- [Electron: Updating applications](https://www.electronjs.org/docs/latest/tutorial/updates)
- [Electron: Code signing](https://www.electronjs.org/docs/latest/tutorial/code-signing)
- [Apple: Notarizing macOS software](https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution)

## Mobile account recovery gate — 2026-10-24, record 106

- Grade the actual configured Auth endpoint with the existing public key, rather than Expo CLI
  login, gateway DNS or a generated provider URL. Record inactive/restoring/ready independently.
- Restore only the identified existing project; do not replace projects, create users, weaken
  auth/RLS/biometrics or change keys to bypass an unavailable account service.
- Unsupported Expo Go social OAuth must not generate a PKCE request or open Safari. Installed
  OAuth needs the configured verified callback, first-party authorization origin/path, one valid
  code, successful exchange and a real SDK session. Cancellation performs no exchange.
- Bound service health requests and show honest outage/retry state. Real endpoint readiness does
  not prove email-code delivery; provider/template and physical account/pairing remain separate.
- Preserve actual unavailable-startup receipts, assertion-caught guard faults and dirty bytes.
