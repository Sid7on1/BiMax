# Bimax gap register

## Interleaved agent commentary

**Implemented** on the Desktop agent path. The existing model rounds classify visible prose
at the tool-dispatch boundary and preserve it alongside the final reply. The same event stream
carries tool activity, redacted foreground shell previews, and approval decisions. Recovery keeps
settled rows in their original positions and marks unknown results as interrupted. Tool-only
rounds can include `ReportProgress` in their normal call batch. The installed engine's loopback
provider emitted two updates through this path and preserved the repair's passing receipt.

**Measured** in one signed Desktop run with live Nemotron Ultra. Three public commentary blocks,
six successful tools, one approval and a 2,131-word reply survived app quit and cold engine restore
with the same ordered transcript. Wider provider, native phone and release qualification remain
**Target**. Durable verification jobs retain their saved-result output path, and background commands
show continuing output in the existing task view.
[Acceptance gate](../08_ACCEPTANCE_GATES.md#interleaved-agent-commentary).
[Cold reopen evidence](../119_HISTORY_LIMIT_AND_RECOVERY.md#cold-reopen-of-an-interleaved-timeline--2026-12-11).

## Parallel coding assignments with a shared key pool

**Implemented and Measured** in the Desktop engine with a loopback provider.
Sibling coding workers prefer distinct usable keys from the selected provider.
The shared ledger still gates cooldown and requests per minute. Each worker
receives a bounded user request, peer notes and peer reports from its current
task. Isolated worktrees read and write the original project's memory store.
The parent verifies delegated work under the existing approval and worktree
rules.

A fixture held two actual worker requests open and observed different keys.
The reader in a worktree received the writer's note and completion report,
looked the note up in project memory, and reported back to the parent. The
fixture's source stayed byte-identical. The same fixture passed on the locally
signed candidate and the installed engine. Strict package verification and
78 focused tests passed. Full nested parallel feature integration and live
multi-key provider behavior remain **Target**.
[Parallel assignment gate](../08_ACCEPTANCE_GATES.md#parallel-coding-assignments).

## Desktop release readiness — 2026-12-10

The installed arm64 1.1.0 build passed the packaged-runtime gate and strict
signature verification. Gatekeeper rejected it and staple validation found no
ticket. The release preflight found no Developer ID Application certificate
or configured notarization credentials. The standalone stable release
script still expects the retired executable engine path. The package gate
checks the current JavaScript worker and its WebAssembly assets.

The current working tree passed both type checks, 91 focused Jest tests, the
seven Bun registry contract tests for 54 built-ins, and three release script
tests. The scanned-PDF test returned empty text. npm's production dependency
audits flagged one critical dependency entry in each lockfile and six engine
and three Desktop high-severity entries. Packaged reachability was not assessed.
The last hosted green build covers the committed revision. The local
Extensions changes still need same-revision release CI. Desktop distribution,
full tool action coverage and comparative wins remain **Target**.
[Distribution gates](../08_ACCEPTANCE_GATES.md#distribution-channels) ·
[Tool verification](../131_COMPUTER_USE_RETIREMENT_AND_TOOL_AUDIT.md) ·
[Source review](08_SOURCE_LEDGER.md#2026-12-10--desktop-release-readiness-review).

## Desktop sign-in shared with mobile

**Implemented and Measured** in locally signed Desktop builds. Fresh and
existing signed-out profiles open the dedicated sign-in page. Welcome and
Desktop workspace requests stay locked until authentication. The signed fixture verified that an
incorrect code leaves Welcome hidden, a valid code unlocks it, a relaunch
restores the same account, and sign-out restores the gate while retaining the
saved project, chat content and settings. The fixture also
exercised encrypted session storage, loopback cancellation and a gateway JWT
held in main. The production Supabase project rejected an incorrect code in the
initial login check. The dedicated page's production check observed both Google
and GitHub enabled and selectable. Hosted email verification with a real user,
completed social-provider logins and broader release qualification remain
**Target**. [Desktop account receipt](../evidence/2026-12-09-desktop-account.json).

## One-line automatic edits and deleting chats

**Implemented and Measured** in the installed, locally signed Mac app. A live
NVIDIA NIM Nemotron Ultra run held an existing-file edit through both approval
steps in Ask before changes. Approve for me applied the next exact one-line edit
to the same file with zero prompts. Focused engine tests retained approval for
multiline and Replace All changes. Native gallery checks verified Cancel, moving
saved and legacy chats to the Bin, Undo for a saved chat, and Recents without ages.
Both swaps preserved all 200 saved chats. Broader provider and full X01 coverage
remain **Target**. [Live and native evidence](../evidence/2026-12-09-inline-edit-and-chat-bin.json).

## Desktop terminal sessions and custom approval rules

**Implemented and Measured** in the installed, locally signed Mac build. With two real
PTYs open, the first shell kept its environment and output when switching tabs,
and the second started with a clean environment in the same folder. In a
disposable project with a loopback model, Read-only blocked a proposed write,
Ask held the file until approval, and Approve for me wrote a routine file without
a prompt. An engine fixture also verified that automatic work still asks before
replacing an existing project file. The regular profile matched byte for byte
across the upgrade and isolated test. Normal relaunch preserved all 200 saved
chats and settings. A live NVIDIA NIM Nemotron Ultra run on the installed build
also held an existing file through the permission prompt and diff in Ask mode.
Automatic mode created a new file without approval and still requested permission
before changing an existing file. Declining preserved the file. The initial new
file lacked its requested final newline. The retest graded the requested Python
statement. Wider provider coverage and full X01 remain **Target**.
[Live approval evidence](../evidence/2026-12-09-live-nemotron-approvals.json).
[Frontend plan](../04_FRONTEND_PLAN.md#composer) · [Chat acceptance checks](../08_ACCEPTANCE_GATES.md#chat-delivery-and-outputs-layout).

## Collapsed Desktop tool activity

**Implemented and Measured** in the packaged renderer with a simulated desktop bridge.
The same saved fixture showed 11 individual commands in the previous build and one collapsed
row with two failures in the signed candidate. At both window sizes, keyboard disclosure
revealed the original output, live updates kept the group open, and the Output action stayed
available. An installed native relaunch and a live provider run remain **Target** for this change.
[Frontend plan](../04_FRONTEND_PLAN.md#visual-direction) · [Chat acceptance checks](../08_ACCEPTANCE_GATES.md#chat-delivery-and-outputs-layout).

## Existing-file edits in ordinary folders

**Implemented and Measured** in a signed Mac candidate. A live Nemotron Ultra
follow-up changed the existing file after approval in a non-Git folder and
answered the next status question with zero tools. The tracked-repository
repair fixture still completed with recorded verification.
[Implementation and evidence](../129_MODEL_DISCOVERED_REPAIR_PLANS.md#edits-in-folders-without-tracked-files--2026-12-09).

## Code requested in chat

**Implemented and Measured** in a signed Mac fixture. The exact Python
snippet request produced one reply with zero tools and zero file changes.
A following project repair still used approval and verified the edited
file. One live NVIDIA NIM Nemotron Ultra turn on the installed bundle also
returned one code reply with zero tool calls and no project changes.
Broader provider and clean-Mac qualification remain **Target**.
[Implementation and verification](../122_MODEL_INDEPENDENT_CODING_WORKSPACE.md#inline-code-replies-inside-a-project--2026-12-09).

## Default Desktop tools and retired Computer Use

**Implemented and Measured** in a locally signed Mac candidate. It registers
54 built-ins and rejects stale Computer Use before provider dispatch. The
registered schemas and cancellation guard passed across all 54. Eight tools
ran in a disposable live app fixture, with a protected dirty file, a real test
and exact saved artifact content graded independently. The scanned-PDF OCR
fixture still returns no text. Full live coverage of all operations and
deployment through the installed app remain **Target**.
[Record 131](../131_COMPUTER_USE_RETIREMENT_AND_TOOL_AUDIT.md).

## Desktop provider stall and next reply

**Implemented and Measured** in the signed installed Mac app with one
selected model. A loopback response that emitted reasoning and then stalled
used three requests in the previous build and one in the updated build.
The connection closed and the app saved a failed outcome. A greeting in the
same chat used the same model with zero tools, received an explicit boundary
for the failed exchange and displayed its own reply. This qualifies the
single-machine failure path. Provider responsiveness across accounts and
sustained outages remains **Target**.
[Chat acceptance](../08_ACCEPTANCE_GATES.md#chat-delivery-and-outputs-layout) ·
[Installed provider-stall evidence](../evidence/2026-12-09-installed-provider-stall.json).

## Desktop reply width and scroll position

The desktop reply and composer return to the earlier 720-pixel centered width
at the owner's request. Inline reasoning, the floating scroll control and the
selection action carry forward.
[Chat layout](../04_FRONTEND_PLAN.md#chat-rendering-during-concurrent-project-work).

**Implemented and Measured** the follow-up on the signed Mac build. With the
panels closed at 1180 × 800, the reply and composer use a 960-pixel centered
column. Expanded reasoning uses inline text. Jump to latest floats above the
transcript without resizing it, and the live-to-saved reply swap preserves
follow state. The hovered Save as artifact button is opaque and follows the
end of forward and reverse selection. Chat and Files selections saved their
exact bytes. A renderer mutation that put Jump back in the document flow
failed the viewport check.
[Chat delivery and Artifacts acceptance](../08_ACCEPTANCE_GATES.md#chat-delivery-and-outputs-layout) ·
[Signed chat controls evidence](../evidence/2026-12-09-installed-chat-controls.json).

**Implemented and Measured** in a locally signed Mac fixture. At 1180 × 800,
the reply and composer both measured 720 CSS pixels wide. The previous build
measured 459 pixels of prose beside a 780-pixel composer. At 720 × 480 and
1180 × 800, scrolling up exposed Jump to latest below the transcript. Clicking
it brought the entire last line into view. Minor scrolls near the end kept
following active. The streamed reply and both drafts reopened exactly.
[Chat and scroll acceptance](../08_ACCEPTANCE_GATES.md#clean-checkout-and-interrupted-project-recovery--record-121-2026-12-06) ·
[Signed reply layout evidence](../evidence/2026-12-09-installed-reply-viewport.json).

## New-project composer and chat code

**Implemented** empty new-project drafts, one-time carryover for text
entered on Welcome, and removal of the composer's folder path row. Fenced
code has a toolbar above its local scroller, and prose links are underlined.
**Measured** in a locally signed fixture at 720 × 480 and 1180 × 800.
The composer starts empty, code actions stay outside the scrolling snippet,
and a saved code artifact reads back byte-for-byte after relaunch. A
renderer fixture checks folder-pick cancellation, explicit draft carryover,
and exact Copy text.
[Welcome and chat acceptance](../08_ACCEPTANCE_GATES.md#welcome-screen).

**Implemented and Measured** empty project chat reuse in the locally signed,
installed Mac app. New and ⌘N refocused the same blank composer and left one
saved snapshot. Browse chats hid an unused record while preserving saved chats
and their drafts. A streamed reply and both drafts reopened byte-for-byte. All
200 existing chat snapshots and the settings matched across the bundle swap.
[Welcome and chat acceptance](../08_ACCEPTANCE_GATES.md#welcome-screen) ·
[Installed empty-chat and NVIDIA evidence](../evidence/2026-12-09-installed-empty-chats-nim.json).

**Implemented** a layered Welcome entrance for Open Project, Continue Project,
and Resume Mission. The locally signed update opened a normal window after
installation with the same signing identity and all 205 saved chats intact. The
previous bundle is retained for rollback. A local Electron fixture using the
installed renderer bytes checks sidebar-first motion, the exact destination,
picker cancellation, in-project chat switching, and both Reduce Motion preferences
at supported window sizes. The full clean-Mac first-task journey remains **Target**.
[Welcome acceptance](../08_ACCEPTANCE_GATES.md#welcome-screen) ·
[Renderer check](../../../app/scripts/ui/welcome-transition.mjs).

**Implemented** a centered composer for an empty project chat. Local renderer
checks at 720 × 480 and 1180 × 800 verify that a pending or rejected send
keeps the draft centered, and that the accepted retry docks the same composer.
The grader rejects a build with the empty composer forced to the bottom.
The installed signed bundle opened on retry after the first startup timed out.
All 205 saved chats and Desktop settings matched after launch.
[Chat acceptance](../08_ACCEPTANCE_GATES.md#chat-delivery-and-outputs-layout) ·
[Renderer check](../../../app/scripts/ui/chat-composer-profile.mjs).

**Measured** a live NVIDIA NIM reply rendered and saved with the Keychain
credential on the selected Nemotron Ultra, plus Nemotron Bolt and MiniMax
Flash, in the same installed binary. The GLM route timed out in the app and
in a minimal direct request. NVIDIA returned HTTP 410 for GPT-OSS 20B. These
observations cover one key and short test replies.
[Installed empty-chat and NVIDIA evidence](../evidence/2026-12-09-installed-empty-chats-nim.json).

## Desktop account and usage

**Implemented** the desktop rail's local usage panel, direct links to usage
limits and provider pools, and provider access from welcome. The workspace
shares one translucent palette and keeps system vibrancy across windowed,
zoomed, and fullscreen modes. **Measured** on a locally signed Mac fixture:
the native green button retained identical pane tints and dividers after
entering and leaving fullscreen. The usage panel's remaining tokens matched
the local ledger after a limit change. The renderer checked both appearances
and the Reduce Transparency fallback.
**Implemented** provider photos and a Profile menu with the signed-in email at
the top, Settings, Themes, Help, API keys, Usage, and Sign out at the bottom.
Help is a placeholder. Local account fixtures
verify the GitHub OAuth response and the Google photo lookup for an older
encrypted session. Renderer checks exercise both photo sources, the fallback
icon, and the menu destinations. Live provider sign-in, a subscription-backed
model route, and server-side usage and plan management remain **Target**.
[Desktop account design](../04_FRONTEND_PLAN.md#desktop-accounts-and-usage) ·
[Account acceptance](../08_ACCEPTANCE_GATES.md#desktop-accounts-and-included-usage--target).

The Profile menu signs out directly and shows a failed attempt in place for
retry. The email and sign-out controls also appear on the Account page in
Settings. Renderer checks exercised menu order, successful sign-out, failure
and retry at 720 × 480 and 1180 × 800, and retained the centered 20 CSS px
photo crop. An earlier oversized-photo control failed the geometry check.
The signed update reopened at 1180 × 800 with all 205 saved chats and its
saved sign-in preserved. The package gate passed against the installed bundle.

**Implemented** incremental visible replies on consecutive turns when a
provider sends reasoning in a separate SSE field. **Measured** with the
packaged engine and chat renderer against a loopback provider that kept the
connection open until each visible prefix appeared. The previous engine
stalled on turn two. The updated engine rendered two prefixes per turn, with
exact final answers and no private reasoning in the transcript. Reader tests
also covered providers that combine inline and separate reasoning. Live
provider cadence remains unmeasured for this change.

## Mac Workspace activity

**Implemented** cross-project activity, with a direct path to the owning
approval, Review and saved Resume. A production-renderer fixture grades the
minimum window, cross-project routing and out-of-order diff results. A locally
signed Mac trial resumes a disposable dirty-repo fixture through Workspace.
VoiceOver, native appearance breadth and public release remain **Target**.
[Workspace validation](../122_MODEL_INDEPENDENT_CODING_WORKSPACE.md#workspace-activity-and-review).

**Implemented** Home recovery admission uses the latest durable run checkpoint.
Ordinary chat failures remain in the conversation and Workspace history. A
provider access rejection offers the Desktop Providers panel from the failed
turn. This records the provider response and leaves access decisions with the
provider. [Welcome and provider acceptance](../08_ACCEPTANCE_GATES.md#welcome-screen).

**Implemented and Measured** on a signed Mac fixture: labeled composer actions,
approval before dispatching a held follow-up, one-ID retry, and readable
streaming with the Outputs pane open at 720 × 480. Saved Outputs use separate
library and detail views. The exact version reopen and comparison passed in
the fixture. The wider O01 recovery and export matrix remains **Target**.
[Chat and Outputs evidence](../119_HISTORY_LIMIT_AND_RECOVERY.md#chat-delivery-and-saved-outputs-in-the-signed-mac-app).

**Implemented and Measured** on a signed Desktop dirty-repository fixture:
inline approvals, a crash after the first confirmed check, and Resume from
Review. The fixture completes two scoped checks in order with no repeated
first-stage effects. Review displays those results separately from current
working-tree coverage. Exact selections from chat and a source file saved as
artifacts, and the labeled pane controls fit at 720 × 480.
[Review and Artifacts evidence](../evidence/2026-12-08-review-artifacts.json).

The same signed bundle was installed over the previous app and 999 profile
entries matched across the swap, including 170 saved chat snapshots. The live
window opened and switched between Home and Threads and between Review,
Artifacts and Files. A disposable profile in the installed bundle verified
all four right-pane dots, pointer activation of Save as artifact for exact
chat and source selections, and zero horizontal overflow at 720 × 480.
[Installed update evidence](../evidence/2026-12-08-installed-review-artifacts.json).

**Implemented and Measured** on the installed signed arm64 app: a single
close control in normal and expanded view, drag-to-select on both panes,
full Settings directly from its button, and a left-edge sidebar peek
without resizing the chat. The gesture checks ran at 720 × 480 in a
disposable profile. The existing profile opened with one visible close
control after the bundle swap.
[Pane interaction evidence](../evidence/2026-12-08-panel-controls.json).

**Implemented and Measured** in a separate locally signed arm64 instance at
720 × 480. Both pane strips switch while dragging and select their end pages
beyond the dots. The renderer slides in both directions and respects reduced
motion. The picker reaches off-screen editor tabs and preserves an unsaved
buffer. A real PTY fit 34 columns alongside chat, refit to 31 at the larger
text size, and retained its output across page switches. The current installed
app was left running with its open terminal session.
[Files, Terminal and pane evidence](../evidence/2026-12-08-files-terminal-live-panes.json).

**Implemented and Measured** on a locally signed Mac fixture at 720 × 480:
the navigation rail stayed available while the sidebar was closed and the
workbench enlarged. The left edge started a 360 ms entrance and a 320 ms
exit, with a visible intermediate position in each direction. Pin-button
hover left the sidebar closed, re-entry reversed the exit, Reduced Motion
skipped translation, and the pane corners measured 7 px.
[Sidebar rail and peek evidence](../evidence/2026-12-08-sidebar-rail-and-peek.json).

The signed rail, Files and Terminal update was installed locally. All 999
profile entries matched across replacement, and 170 chat snapshots, settings
and saved artifacts matched after launch. The live rail appeared. A
disposable profile in the installed bundle verified both edge transitions,
re-entry, Reduced Motion, and live drag selection past both ends of each dot
strip at 720 × 480.
[Installed rail and gesture evidence](../evidence/2026-12-09-installed-rail-files-terminal.json).

**Implemented and Measured** in the locally signed Home-only rail build.
The rail and both sidebar states use the reference charcoal in Moonlight.
At 720 × 480, Home returned from Workspace, Settings opened from the wider
sidebar, and both edge transitions and dot gestures passed.
[Home rail evidence](../evidence/2026-12-09-home-only-rail.json).

The Home-only build was installed over the previous signed app. All 1,000
profile entries matched at the swap. All 171 saved chats, settings and
artifacts matched after launch. The live navigation rail exposed only
Home. In a disposable profile, the installed app rendered the Moonlight
rail and sidebar at the reference charcoal value.
[Installed Home rail evidence](../evidence/2026-12-09-installed-home-only-rail.json).

**Implemented and Measured** in a locally signed 720 × 480 fixture: the
welcome screen keeps its full width and opens Settings without a project.
The pin removed and reopened the docked sidebar three times. Providers,
Chat model and Usage & limits occupy the first three Settings entries.
The provider manager returns to Settings, the chosen chat model is read
back from the engine, and both token limits persist after reopening
Settings. The fixture used a loopback provider catalog.
[Sidebar and Settings evidence](../evidence/2026-12-09-settings-sidebar.json).

The signed Settings update was installed over the previous build. All 1,000
profile entries matched at replacement. After launch, 171 saved chats,
settings, saved artifacts, and the token ledger matched. The installed
bundle passed the welcome rail check, three sidebar close/reopen cycles,
and saving and rereading both token limits in a disposable profile.
[Installed Settings verification](../evidence/2026-12-09-installed-settings-sidebar.json).

**Implemented** the 13-page Settings redesign. Settings groups related controls,
keeps Support available while the section list scrolls, and routes search
results to their owning page and disclosure. Support reads diagnostics in the
same Settings surface. **Measured** on the production renderer at 720 × 480
and 1180 × 800 with a controlled preload. All 13 pages fit without horizontal
overflow. The fixture also verified theme changes, provider manager return,
saved token limits, explicit phone enablement, voice preview selection, and
loading the engine log on demand.
[Settings plan](../04_FRONTEND_PLAN.md#settings-navigation) ·
[Settings acceptance](../08_ACCEPTANCE_GATES.md#settings-access-and-saved-limits).
This covers the Settings and provider navigation slice of
[I01](examples/I01_FRESH_MAC.md). Fresh-Mac setup remains **Target**.
The signed update passed the package gate at `/Applications/Bimax.app` and
reopened at 1180 × 800. All 205 saved chats and the saved sign-in survived
the update. The previous signed bundle is retained for rollback.

**Measured** the Desktop reply presentation with the same 107-character
burst. The previous renderer showed the whole burst in one update. The new
renderer showed seven increasing prefixes and kept the exact final message.
A long Markdown reply retained its final table and bottom following, and
Reduce Motion exposed the available burst directly. The Desktop chat journey
also verified that scrolling away pauses following while the reply grows.
A later **Measured** live reply through the installed app on NVIDIA Nemotron
3 Ultra showed 388 visible updates across 250 incoming batches. First text
took 34.48 s, and the longest visible gap was 2.80 s. The next text reached
the renderer 35–46 ms before paint during the eight longest pauses. The
585-word answer appeared through its final marker and matched the saved
reply exactly. Repeated runs, separate provider/network/engine attribution,
longer live Markdown, native VoiceOver and resource sampling remain **Target**.
[Installed live cadence](../119_HISTORY_LIMIT_AND_RECOVERY.md#installed-live-reply-cadence--2026-12-10).

**Implemented** resettable streaming, repair and integration projects and
Skills and MCP Servers in Desktop Settings. The 15-page renderer journey
checked project skill preview, disable and enable, a personal import request,
and MCP save, preview, connect and disable at both window sizes. The packaged
worker connected to the real fixture over stdio after catalog approval.
A catalog expansion test withheld the extra tool. The repair fixture has two
reproduced baseline failures and three passing checks after the scoped fix.
The dirty README matched byte-for-byte. Native repair interruption and Resume,
hosted connector sign-in, and physical VoiceOver remain **Target**.

**Implemented and Measured** the extension privacy and control changes in the
signed installed app. The Skills list withheld bodies until disclosure. The
native MCP review approved one fixture tool and disabling removed it. The
server list and confirmation withheld fixture command paths. Bundle relocation
removed the build home path and kept the bundled WebAssembly assets resolvable.
The Account page showed email and sign-out with no account ID or usage error.
The package scan covered 101 app-owned text assets and found two example URLs
with placeholder passwords. Hosted connectors, clean-Mac release, and the full
X01 journey remain **Target**.
[Installed extension privacy receipt](../evidence/2026-12-10-installed-extension-privacy.json).

**Implemented** the four-page Extensions marketplace in Desktop
Settings. **Measured** two live Registry pages and pinned version lookup,
Vercel skill discovery and a commit-pinned archive installation, the
renderer Settings journey, and a sandboxed MCP fixture through the compiled
engine. **Measured** HTTPS browser consent, issuer validation, token exchange
and approval-gated discovery with the public Arcvane Labs demo before
installing the same locally signed build. Native checks covered all four
Extensions pages. OAuth token refresh uses a fixture. Production-provider
accounts, live token refresh and distribution remain **Target**.
[Extensions behavior and verification](../132_EXTENSIONS_MARKETPLACE.md).

**Implemented and Measured** responsive discovery cards and extension icons
in the locally signed build. The first Registry page supplied five rendered
raster images of 30 entries. Automated Settings checks covered fallback
glyphs, keyboard disclosure and both window sizes. The native review opened
all four Extensions pages.

**Measured** the live streaming mini project in the installed app with the
same model. The 8,800-character answer crossed the long Markdown threshold
and matched the saved reply. Forty-eight gaps exceeded 500 ms. The longest
was 2.28 s, of which 2.24 s elapsed before the next batch reached the renderer.
The model returned 1,154 words against a requested minimum of 1,800. Separate
provider and network timing and repeatability across model routes remain
unmeasured. The deterministic fixture emitted 9,658 characters and both
programmed pauses. [Mini project receipt](../evidence/2026-12-10-mini-project-live-stream.json).

**Implemented and Measured** in a locally signed arm64 workspace at 720 × 480.
The rail matched the docked sidebar and edge peek, and matched chat while
closed in both appearances. The sidebar animations finished within one frame
of each other in each direction. The panel toggles shared dimensions and
vertical position, including beside the native traffic lights. Both dot
strips and the Settings rail button aligned at the bottom. General saved
Appearance across a full relaunch. This fixture covers the local interface
and the preference persistence subcase of M03. Clean-Mac qualification and
full M03 remain **Target**.
[Workspace chrome evidence](../evidence/2026-12-09-panel-finish.json).

The signed panel update was installed at `/Applications/Bimax.app` with the
previous bundle retained for rollback. All 1,015 profile entries matched at
replacement. The regular window reopened and all 179 saved chats, settings,
artifacts and the token ledger matched. The installed bundle passed rail color,
edge animation, and live dot alignment and dragging at 720 × 480 in a
disposable profile. Clean-Mac update qualification remains **Target**.
[Installed panel verification](../evidence/2026-12-09-installed-panel-finish.json).

**Implemented and Measured** in the installed arm64 app. The rail divider
stays visible through both sidebar transitions. Screenshots confirmed the
closed divider in both appearances. The edge and button paths both opened in
200 ms and closed in 183 ms in the 720 × 480 fixture. The edge retained its
pointer grace period and left chat width fixed. All 1,015 profile entries
matched at replacement. All 179 saved chats, settings, artifacts, and the
token ledger matched after the user reopened Bimax.
[Installed divider and motion evidence](../evidence/2026-12-09-installed-fast-sidebar.json).

**Implemented and Measured** in the built chat renderer with a controlled
preload fixture at 720 × 480 and 1180 × 800. New chat and the transcript
use one viewport. The fixture rejects late frames from a previous chat,
restores drafts, opens an older page after hidden notices, and checks that
Jump to latest stays outside the transcript. A wide table fits within its
own scroller while the workbench is open. The fixture holds a follow-up
until the explicit send action becomes available and verifies one accepted
message after a rejected send. Live provider recovery and VoiceOver remain
**Target**.
[Chat workspace evidence](../evidence/2026-12-09-chat-workspace-redesign.json).

**Implemented and Measured** in the installed arm64 app. The header
switcher selected a second chat before a 54-chunk reply finished. Artifacts
stayed open and returned from the previous preview to the library. After a
full process relaunch, both drafts, one 4,711-byte reply, and the saved
artifact matched exactly. The real engine made one reply request and one
separate title request against the loopback provider. All 1,020 profile
entries matched across the signed bundle swap, with the previous bundle
retained for rollback.
[Installed chat redesign evidence](../evidence/2026-12-09-installed-chat-redesign.json).

The next signed update removed the duplicate chat menu. At 1180 × 800 the
installed app showed a non-interactive folder label and kept Recents and
Workspace in the sidebar. The real-engine fixture reopened the saved chat
through Workspace and verified the reply, both drafts, and Artifacts through
the same-folder switch. [Installed chat header evidence](../evidence/2026-12-09-installed-chat-header.json).

**Implemented and Measured** in the installed arm64 app. Both side panes
reopen at their minimum widths. The sidebar drag reaches its 260 px cap
where space permits. At 720 and 1180 px, both toggle hit targets stayed fixed
through closing, and the Artifacts shortcut followed the visible pane page.
All 1,024 audited entries, including 185 saved chat snapshots, matched
across replacement. Clean-Mac update qualification remains **Target**.
[Installed compact-panel evidence](../evidence/2026-12-09-installed-compact-panels.json).

## Reviewable plans for ordinary repair requests

**Implemented** for model-led Desktop project turns. The model requests repair
planning from the normal conversation, and project evidence drives the approved
scope and checks. The fixed layout recognizers and numbered prompt parser have
been retired from new repair planning. Stage-scoped receipts support intentionally
revisiting files and checks. Live-model reliability and cost remain **Target**.
[Current repair contract](../129_MODEL_DISCOVERED_REPAIR_PLANS.md#model-led-desktop-repairs).

### Historical layout-based comparisons

**Implemented and Measured** for conventional Python unittest pairs and bounded
JavaScript and TypeScript `node:test` groups. The engine derives eligible files and
commands, the model proposes individual edits and their stage order, and the Mac
requires approval before repair tools run. Resume reads the stored plan and
confirmed effects. Discovery for an installed Jest or Vitest CLI in a conventional
root package is also **Implemented and Measured**. Declared root-package
workspaces have package-bound stages and durable phase usage, **Implemented and
Measured** on a signed two-package crash and Resume journey.
[Python record](../125_REVIEWABLE_REPAIR_PLANS.md) ·
[Grouped-stage record](../126_JS_TS_GROUPED_REPAIR_STAGES.md).

**Implemented and Measured** for the optimized, approved native Node.js repair
path. It sends a shorter prompt, preloads the pending stage's small files, and
ends from confirmed test results. One signed, same-model pair preserved the exact
diff and duplicate-free Resume while using half the model calls. Broader runner,
task and model-tier qualification remains **Target**.
[Paired usage and recovery](../126_JS_TS_GROUPED_REPAIR_STAGES.md#spend-less-on-approved-nodejs-repairs).
[Jest and Vitest pairs](../127_JEST_VITEST_REPAIR_ECONOMY.md).
[Monorepo plans and phase usage](../128_MONOREPO_REPAIR_AND_PHASE_USAGE.md).

The model-discovered fallback is **Implemented and Measured** on a custom-command
and shortcut-import fixture. The model chooses files and checks from read-only
project evidence, while the saved approved plan governs execution and Resume.
Content search and focused excerpts are **Implemented**, including long tracked
documents that describe their checks past the opening excerpt. A signed scripted
Desktop trial passed approval and crash recovery. Live-model cost, broader
repository layouts and proof from opaque or external checks remain **Target**.
[Model-discovered plans](../129_MODEL_DISCOVERED_REPAIR_PLANS.md).

## Resume between explicit repair stages

**Implemented and Measured** for explicit ordered file edits paired with unique
foreground checks. A signed Python repair resumed between stages and also attached
to the original check after an app crash. Stop worked while recovery waited.
Unbounded ad hoc plans, automatic continuation without an authenticated receipt
and clean-Mac qualification remain **Target**.
[Python recovery record](../124_PYTHON_STAGED_RESUME.md).

## Focused repair completion from a saved receipt

**Implemented and Measured** on signed live NVIDIA SemVer runs. An explicitly
named and fully covered check closes a bounded repair without a model wrap-up
request. General command coverage, the local tier, multi-stage repair recovery
and clean-Mac qualification remain **Target**.
[Signed comparison](../123_SIGNED_REPAIR_PAIRS_AND_RUN_UI.md#finish-an-explicitly-bounded-repair-from-its-receipt).

## Model token accounting and Mac limits — 2026-12-07

**Implemented and Measured** shared Mac token accounting and configurable daily and
per-run admission with a two-project signed-app fixture and a concurrent reservation
test. Standing retrieval warnings are available in Support. Subscription entitlements
and cross-device quota enforcement remain **Target**.
[Token accounting record](../121_CLEAN_CHECKOUT_AND_DIRTY_REPO_RECOVERY.md#mac-token-accounting-and-limits--2026-12-07).

## Verification assertions before focused repairs — 2026-12-07

**Implemented** bounded read-only discovery of a named Node verification command's
literal test sources before the first model request on focused repairs. **Measured**
faster first-pass verification on two fresh signed-app repairs with the same hosted model.
Broader test discovery and representative first-pass latency remain **Target**.
[Verification record](../121_CLEAN_CHECKOUT_AND_DIRTY_REPO_RECOVERY.md#verification-assertions-before-focused-repairs--2026-12-07).

## Single Mac model picker — 2026-12-07

**Implemented** one live provider-backed picker for the Mac chat model. Image and video
model preferences live in Settings and default to None. Generation support and provider-wide
modality metadata coverage remain **Target**.
[Single picker record](../121_CLEAN_CHECKOUT_AND_DIRTY_REPO_RECOVERY.md#single-mac-model-picker--2026-12-07).

## Model catalog and focused code repairs — 2026-12-07

**Implemented** the searchable, role-based Mac model catalog and a focused smart-context
repair path for explicitly named source files. **Measured** the paired two-file repairs
with the same hosted model. Broader coding latency, billed cost, and automatic model
routing remain **Target**. [Signed app and paired repair evidence](../121_CLEAN_CHECKOUT_AND_DIRTY_REPO_RECOVERY.md#model-catalog-and-focused-multi-file-repairs--2026-12-07).

## Recorded task completion and Mac chat wrapping — 2026-12-06

**Implemented and Measured in one installed journey.** The repository turn
uses fresh tool evidence for its final reply, fails the no-tool false-success control
and preserves the one-edit, one-command outage recovery. Chat text reflows with
the right inspector open at the native minimum width. Wider intent coverage,
hosted tiers and full R01 remain **Target**.
[Completion and layout record](../121_CLEAN_CHECKOUT_AND_DIRTY_REPO_RECOVERY.md#recorded-completion-and-responsive-chat--2026-12-06).

## Real-model dirty-repo provider retry — 2026-12-06

**Measured for the staged local 3B case.** The installed app repaired a tracked
source file, passed its tests, then recovered from a disconnect and HTTP 503 with
one edit and one command total. Completion text still suggested a repeat. The
0.5B run made no repair and the hosted routes were denied before inference.
Unrestricted repair, cross-tier recovery, and full R01 remain **Target**.
[Recovery record](../121_CLEAN_CHECKOUT_AND_DIRTY_REPO_RECOVERY.md#live-model-dirty-repository-provider-interruption--2026-12-06).

## Exact numbered findings from saved notes — 2026-12-06

**Implemented and Measured on the installed Mac fixture.** Stored finding numbers 56
and 57 now survive both selection and rendering. Both exact file lookups skip the
model reader once the source entry is unique. All five unsupported controls still
abstain. Broader answer quality across corpora and models and full R02 remain **Target**.
[Numbered finding evidence](../100_CONTEXT_MEMORY_RAG_AUDIT.md#exact-numbered-findings-in-saved-notes--2026-12-06).

## Standalone numeric replies and ordered lists — 2026-12-06

**Implemented and Measured** on seven installed Mac renderer cases. A standalone
number with list punctuation is visible, including while it streams. Populated ordered
lists preserve their own numbering and item structure. Physical phone and release
qualification remain **Target**.
[Numeric reply verification](../116_CLASSIC_RENDERER_AND_STREAM_RECOVERY.md#standalone-numeric-replies-and-ordered-list-starts--2026-12-06).

## Natural questions about saved notes — 2026-12-06

**Implemented and Measured** on 12 installed turns with a real local reader. Four natural
lookups and one explicit control returned supported excerpts. Four unsupported lookups
refused to guess. Three ordinary chats retained the general chat path, including a turn
immediately after a grounded lookup in the same conversation. Broader linguistic
coverage and full installed R02 remain **Target**.
[Natural saved-notes routing](../100_CONTEXT_MEMORY_RAG_AUDIT.md#natural-questions-about-saved-notes--2026-12-06).

## Answers from saved notes only — 2026-12-06

**Implemented and Measured** for the installed, explicitly scoped answer path. The local
reader answered all eight of the earlier fact questions correctly and declined all eight
unsupported cases, including two with related notes. Bimax renders validated source excerpts
and skips the reader when memory returns no evidence. Broader reader and corpus qualification,
ordinary auto-recall answer quality, and full installed R02 remain **Target**.
[Saved-notes answer verification](../100_CONTEXT_MEMORY_RAG_AUDIT.md#answers-from-saved-notes-only--2026-12-06).

## MiniLM paraphrase follow-through — 2026-12-06

**Implemented and Measured** on the original umbrella control and a paired 14-question
installed run using real Bimax project notes. MiniLM recalled the intended eight sources
with zero unrelated excerpts or no-answer recall. The reader produced the same five
correct fact answers on both builds. General reader quality and full installed R02 remain
**Target**. [MiniLM real-note verification](../100_CONTEXT_MEMORY_RAG_AUDIT.md#minilm-clear-winner-recall-on-real-project-notes--2026-12-06).

## Model-calibrated memory and shared identifiers — 2026-12-06

**Implemented and Measured** on a paired 36-question installed Mac holdout. MiniLM and Nomic
preserved all previously correct fact answers. Snowflake recovered an additional paraphrase.
All three sent zero unrelated excerpts on the fixture. The four qualified shared-ID cases
selected the intended source and the ambiguous bare ID abstained. Broader corpora and readers,
live reranking, and full installed R02 remain **Target**.
[Calibration and holdout](../100_CONTEXT_MEMORY_RAG_AUDIT.md#model-calibrated-memory-admission-and-shared-identifiers--2026-12-06).

## Installed memory answer holdout — 2026-12-06

**Measured** on 32 fresh synthetic questions in the signed installed Mac app. Qwen2.5 3B
answered none of the 24 memory-dependent questions with an empty store. MiniLM, Nomic and
Snowflake answered 21, 21 and 20 respectively. All three sent notes on no-answer prompts.
The global cosine floor admitted a median of 30 Nomic distractor notes on the eight
negative controls. All three reader runs answered the same shared-ID question incorrectly.
Per-model calibration, same-identifier distractor filtering and full R02 remain **Target**.
[Holdout method and results](../100_CONTEXT_MEMORY_RAG_AUDIT.md#installed-memory-answer-holdout--2026-12-06).

## Memory relevance and late facts — 2026-12-06

Audit 100 A04/A05 are **Implemented**. The signed installed Mac app passed five outgoing-prompt
checks with a real local MiniLM embedding backend. The checks cover two no-answer prompts, a
paraphrase, an exact identifier and a fact near the end of a long line within the recall budget.
The wider quality and latency corpus, live model answer qualification and the full installed
R02 journey remain **Target**. [Audit 100 follow-through](../100_CONTEXT_MEMORY_RAG_AUDIT.md#memory-relevance-and-long-line-excerpts--2026-12-06).

## Desktop composer acceptance and retry — 2026-12-06

The project composer waits for durable acceptance in its own conversation. Refused sends keep
the draft and surface Retry. Reusing an accepted message ID acknowledges the existing row.
The packaged storage-failure fixture and the ordinary send regression are scoped in
[record 118](../118_PERSISTENCE_AND_DISPATCH_REPAIR.md). The floating bar and full R01 remain Target
for this acceptance case.

## Clean checkout and recovery — record 121, 2026-12-06

The pinned relative mobile dependencies and platform-aware CI workflow passed hosted Linux and
macOS jobs. Review shows the files reported by a Node wrapper's LCOV runner. Count-only wrappers
retain unknown coverage. The installed Mac fixture measures automatic retry after transient 503s,
read-only continuation after sustained 503s, and termination and cleanup of a stalled delegated
worker with an unchanged checkout. Each recovery keeps the original conversation, edit and
verification effect. Live-provider failover and recovery of an orphaned worker with pending
source changes remain Target.
[Record 121](../121_CLEAN_CHECKOUT_AND_DIRTY_REPO_RECOVERY.md).

## Desktop scope and audit refresh — record 120, 2026-12-06

God’s Land is retired from the shipping app. [Record 120](../120_DESKTOP_ARCHITECTURE_AND_CODE_AUDIT.md)
maps the active app and records fresh reproductions of dense recall abstention, excerpt loss and
the latent approval cleanup defect. The local Desktop update and preserved profile are scoped
separately from hosted CI, installed crash recovery and competitive task results.

## A04 queued message identity — 2026-12-06

**Implemented with local verification.** The composer, main process and engine share the accepted
input ID. Repeated words retain separate positions through queued dispatch, duplicate echoes,
saved conversation reload and phone history projection. Older queued bubbles reconcile by display
text in submission order. See the [acceptance gate](../08_ACCEPTANCE_GATES.md). Hosted CI,
portable mobile dependency resolution, memory evidence quality and installed recovery remain open.

## A03 history admission and recovery — record 119, 2026-10-31

[Record 119](../119_HISTORY_LIMIT_AND_RECOVERY.md): **Implemented with bounded local verification**.
All writers share the reader's 32 MiB encoded snapshot limit and preserve last-good files on refusal.
Legacy oversized/unreadable saved/archive/Bin files stay discoverable with exact-byte recovery export;
background saving failure stays visible. Bin wrapper limits are compatible and failed backup reads
no longer delete retained evidence. Eighteen new CI tests, actual sidebar/export end states, nine
history faults and six prior persistence faults qualify this slice. Full above-limit in-app paging,
aggregate/installed resources, native recovery/distribution and Product-ready/release remain Target.
A04 queued-message identity is next; the memory/build/performance backlog remains open.

## Persistence and dispatch follow-through — record 118, 2026-10-31

[Record 118](../118_PERSISTENCE_AND_DISPATCH_REPAIR.md): audit 117 A01/A02 and latent A06 are
**Implemented with bounded local verification**. Final snapshot replacement cannot race urgent
publication; failed immediate saves hold queued/steering inputs before execution, expose saving
failure and require explicit retry. Optional remote creation submits once. Six CI regressions,
a real process-exit/storage fixture and six assertion-caught source faults qualify this slice.
No installed full C04/R01 is claimed. A03 oversized-history loading is next; A04 echoes, memory
quality, portable builds, installed resources/recovery, power-loss durability and release remain open.

## Product depth, persistence and UX audit — record 117, 2026-10-31

[Audit 117](../117_PRODUCT_DEPTH_AND_UX_AUDIT.md): **reproduced active-source defects; repairs Target**.
An older asynchronous snapshot rename can overwrite a newer acknowledged input; failed sent-state
publication still permits dispatch and subsequent replay; >32 MiB successfully saved histories are
silently omitted on reload; queued user echoes can duplicate/reorder bubbles. Audit 100's dense
abstention and long-line answer-loss gaps are reconfirmed. Two additional red contracts concern
uncalled legacy approval machinery and an optional default-workspace branch absent from normal
responder startup; they are latent, not proven current UI failures. Full existing Jest passes
4,641 tests (three existing skips), Bun 133, both typechecks and three script checks; eight audit
contracts fail with five green controls. Source-owned runtime size is 126,721 physical lines,
excluding tests/vendors/dependencies/evidence. Whole-history synchronous saves and repeated full
Markdown lexing have bounded component measurements; installed lag causality remains unmeasured.
Absolute mobile links still prevent a portable declared build graph. Prioritize persistence/dispatch
correctness, history/identity, reproducible builds and installed C04/R01/R02/I01/performance gates.
No runtime fix, installed qualification, Product-ready, release or competitive Win follows.

## Classic renderer restored; native streaming qualification open — record 116

[Record 116](../116_CLASSIC_RENDERER_AND_STREAM_RECOVERY.md) supersedes record 114's canvas styling while preserving workspace/new-chat/retrieval fixes. Classic shared rendering, stable same-chat reconnect, 80-tree DOM paging, bounded WebView-only recovery and Mac-only model routing for Mac-tab sends are Implemented with scoped end states and seven caught source faults. Final signed build is installed, 921 saved-profile files unchanged, native opening observed; current Expo bundle is served. Native iPhone crash causality, sustained generation/RSS/battery, visual/accessibility/roaming and release remain Target; no zero-crash or exhaustive security claim.


## Workspace-aware remote chats and canvas — record 114

[Record 114](../114_WORKSPACE_CHATS_RETRIEVAL_AND_CANVAS.md): explicit known-folder Mac creation, folder labels, exact new-chat lifecycle and shared live/final/readable canvas are Implemented with scoped measurements. The configured local embedder is responding through the actual backend. The signed build is installed, 918 saved-data files preserved, and Mac opening owner-confirmed; native owner visual acceptance, auto-login service startup, roaming/background/accessibility/resources and release remain Target.

## Phone preference/connection follow-through — record 112

[Record 112](../112_PHONE_PREFERENCES_AND_CONNECTION_SETTINGS.md): saved phone controls, actual active route display, connection settings under Your Mac, restrained drawer transitions and coalesced streaming are Implemented with scoped storage/rendered/integration measurements. Owner-confirmed phone/Mac reply delivery remains preserved. Native current UI/cellular/background/resources, broader Desktop settings/Outputs parity and public distribution remain Target.

## Phone message/drawer follow-through — record 111

[Record 111](../111_SHARED_MESSAGES_AND_PHONE_DRAWER.md): owner-confirmed physical selected chat/reply; shared message presentation, source-aware searchable Phone/Mac drawer, permanent Settings, actual Desktop thinking indicator and chat-only Mac list are Implemented with rendered checks. New native UI/gesture/resource breadth and broader background/mobile-data/sleep/release remain Target. Transport is unchanged.

## Trusted phone live access — record 110, 2026-10-25

[Record 110](../110_TRUSTED_PHONE_LIVE_CONNECTION.md): paired access without Mac request prompts, selected live synchronization, incremental shared rendering, projectless Settings and phone tool-decision navigation are **Implemented with scoped measurements**. A separate relay is deployed and an isolated Noise session survives LAN removal over public TLS. The owner’s latest physical result is still the prior consent/sync failure; automatic real-account registration, current iPhone/native OS decisions/mobile-data recovery, sleep/wake, sustained resources and release remain **Target**. The existing model gateway is unchanged and is not qualified as hardened.

## Phone history and renderer slice — record 109, 2026-10-24

[Record 109](../109_PHONE_CONVERSATIONS_AND_SHARED_RENDERER.md): selected history/replies and Desktop-source phone Markdown are Implemented. The owner confirms iPhone pairing/listing; browser/component measurements grade navigation, rich content and authority barriers. Physical new history/reply/rendering, sustained resources and broad native/cloud/release gates remain Target. Tool summaries are not complete interactive Desktop Outputs parity.

## Native LAN pairing mismatch — 2026-10-24, record 108

[Record 108](../108_NATIVE_PHONE_PAIRING_ADMISSION.md): phone-native Origin adaptation and honest pre-handshake progress are **Implemented with local qualification**. The actual LAN server rejects the prior native-header behavior and accepts the adapted right-token/room request while retaining browser/wrong-token/room denial. Five regressions, two assertion-caught faults, full mobile checks and iOS export pass. Physical retry/code confirmation remains **Target**. Separately, the outer App still guards Settings by `hasProject`, contradicting record 105's projectless access claim; the component fixture did not qualify that navigation gate. No trust/permission/backend bypass or Mac reinstall.


## iPhone model response and dark UI — 2026-10-24, record 107

[Record 107](../107_PHONE_CHAT_RECOVERY_AND_DARK_UI.md): native Expo streaming, bounded cancellation/error handling, duplicate-free Retry and dark emoji-free phone surfaces are **Implemented with local qualification**; the owner confirms GPT OSS answers after reload. Current-source Mac rebuild/reinstallation and installed welcome-window observation preserve all 900 profile files. Thirteen stream tests, three assertion-caught faults, actual RN Web controls, full mobile checks/iOS export and linked packaged integration pass. The live 14 October Worker predates hardened admission and lacks required new configuration: coordinated cloud rollout remains **Target**, alongside physical pairing/biometrics, sustained model reliability, clean-machine/recovery and release. No competitive Win claim.


## Local phone pairing delivered; Desktop runner recovered — 2026-10-24, record 105

[Record 105](../105_PHONE_PAIRING_AND_DESKTOP_TESTS.md): **Implemented and locally Measured** Settings-driven LAN relay/pairing, QR/manual data, exact verification, connection state, encrypted restoration, Forget and interrupting Stop. Complete runnable Desktop set passes (4,634 tests/478 suites; prior conditional skips unchanged); Node-24 FTS5/heap/ESM/protocol boundaries are repaired. Full mobile checks, iOS Expo export, eleven assertion-caught faults and actual source/packaged-runtime Settings/phone-protocol fixtures pass. This closes record 104's local pairing/settings UI gap, not cloud account UI, physical-device permissions/biometrics, deployment, clean-machine/recovery or release. iPhone Expo Go Face ID remains unsupported; no biometric bypass. Existing unrelated edits/deletions are preserved. No performance/competitive Win claim.

## Seven security repairs and mobile source integration — 2026-10-24, record 104

[Record 104](../104_SECURITY_BOUNDARIES_AND_MOBILE_LINK.md): seven audit defects **Implemented with local qualification**. Exact renderer identity, descriptor-bound project files, tool-specific fallback grants, unique cancellation-fenced mobile approvals, pinned public-only fetching, byte limits and first-host consent pass 131 focused tests plus seven assertion-caught faults. Actual Electron probes/previews and mobile signing through responder/adapter/ThreadManager grade independent outcomes. Both local repos build together; fourteen responder cases and full mobile checks pass. Physical-device pairing/reconnect/biometrics, complete pairing/settings/account UI, portable CI, new installed/helper/package/recovery qualification and release remain **Target**. Broad Jest is not green; retained unrelated renderer resolution, worker heap, module-boundary and FTS5 migration failures prevent a complete-suite claim. Existing dirty bytes outside scoped paths are preserved. No competitive Win or general performance claim.

## Memory repairs and personal bot kernel — 2026-10-18, records 101–102

[Record 102](../102_MEMORY_REPAIRS_AND_BOT_KERNEL.md), following [design 101](../101_MEMORY_INTEGRITY_AND_PERSONAL_BOTS_PLAN.md), marks audit A01–A03 **Implemented with local qualification**: cross-isolate/process write coordination, exact generation-bound embedding publication and shared retrieval configuration. A04/A05 remain open. The bot development kernel implements concurrent-safe versioned definitions, frozen run context/grants, private bot memory through ordinary recall/context evidence, actual tool-registry narrowing and inherited CPU/spend budgets. Real offline worker fixtures and assertion-caught faults scope those claims; they do not qualify a live model, product UI or unattended bot. Creation UI, shared knowledge authorization, nested/write-capable teams, scheduled execution, full B01/R01/R02 and installed/release qualification remain **Target**. Preserve all prior audit and rejected-candidate evidence.

## Context/memory/RAG current-source audit — 2026-10-18, record 100

[Record 100](../100_CONTEXT_MEMORY_RAG_AUDIT.md): **locally reproduced defects**, repairs **Target**. Separate memory writers lose an acknowledged update; delayed embedding backfill overwrites a replaced chunk's correct vector; the extracted worker resolver ignores the configured embedding endpoint. Controlled orthogonal vectors also bypass memory abstention, and oversized matched lines still lose answering clauses. Four probes exercise current classes/functions; the fifth executes the current resolver body with synthetic credentials, not a complete worker/HTTP journey. Existing tests pass (63 context, 138 focused Jest, 133 Bun), and context-bench@4 remains 43/43; this exposes missing contracts rather than establishing product readiness. No production/configuration/installed change or hosted evaluation. Prioritize transactional write/version integrity and worker configuration parity, then evidence/abstention, model-aware budgets, independent semantic/answer qualification and installed recovery/resources. Historical offline failures are not automatically current: record 99 addresses pairing IPC within its focused gate, and OCR passes this audit's Bun invocation; full offline/installed/release status remains unqualified. The capability matrix is still absent.

## Mobile remote host — 2026-10-16, record 99

[Record 99](../99_MOBILE_HOST_CONTROLS.md): **Implemented** native consent/banner/local Stop, trusted-sender pairing IPC, encrypted identity contract and engine event forwarding. **Measured** one bounded native Electron fixture with a synthetic stop callback; 60 focused tests and three source faults pass. Full phone-to-real-engine, desktop account UI, OAuth, coordinated deployment and Product-ready/release remain **Target**. This corrects the prior raw pairing-IPC security failure within the focused gate; full offline qualification is not claimed.

## Complete-passage pilot — 2026-10-14, record 98

[Record 98](../98_RAG_COMPLETE_PASSAGES.md): **Measured rejected prototype**. Fresh paired classic LongMemEval judged answers improve 6→13/25, but MemoryAgentBench custom judged answers tie 15→15/25 with three gains/three losses and two declining EventQA families. The fixed positive-gain-in-both rule fails; production and generated staging runtime remain unchanged. Reader input costs 2.51×. All 100 arms, frozen sources/raw requests/model/verdict/usage and 722 shown spans pass audit; five altered observations are assertion-caught. One possible judge/format disagreement remains explicit. Fourteen candidate fixtures, eleven source faults, streaming/cache controls and 32 existing production tests pass; the first 256-MiB test-heap abort is retained, followed by one passing 512-MiB-cap retry. Public scores are small-subset same-model judgments, not population/reference leaderboard or installed qualification. Independent judging, oracle/equal-budget/embedding-window/reranker work, larger fresh qualification, crash-cause diagnosis, installed/full R02/release/Win remain **Target**. No CU/UI/configuration change.

## RAG answering evidence — 2026-10-14, record 97

[Record 97](../97_RAG_ANSWERING_EVIDENCE.md): **Measured rejected prototype**: fresh paired classic LongMemEval 43→64/100 (23 gains/two losses), answerable 29→49/85; MemoryAgentBench custom judge 51→45/100 (nine gains/15 losses). All three EventQA family scores decline. The fixed positive-net-gain-in-both-datasets adoption rule fails; production recall is restored exactly, with no global default change retained. The archived prototype preserves all tests/source/results. Reader prompt tokens rise 2.45×; CPU and all 1195 attempts remain evidence. All 400 answer/source audits pass; five auditor faults, five checkpoint end-state checks and a direct-overwrite fault qualify benchmark tooling only.32 restored recall/resource/RAG tests pass. Independent judging, oracle/equal-budget/fresh revised qualification, installed/full R02/release/Win remain **Target**; three older offline failures remain open.

## RAG resource costs and public subset — 2026-10-14, record 96

[Record 96](../96_RAG_RESOURCE_AND_PUBLIC_QUALIFICATION.md): **Implemented and Measured locally**: skip unnecessary document backfill, reuse dense champions, cache comparison recency, and retain positional chunk addresses. The former dense/heap costs are removed on qualified fixtures: 19.36% less dense-control time versus record 95, 18.68% less versus pre-95, and 0.3896 MiB / 10.47% less retained heap growth. Small timing regressions remain explicit. **Measured bounded public retrieval and answers**: fixed 100 classic LongMemEval_S + 100 MemoryAgentBench Accurate_Retrieval questions, real configured all-minilm vectors, 200/200 equal baseline/current prompts/provenance and valid completions. Owner-authorized configured Nemotron 3.5 Lightning replaces timed-out gpt-oss-20b: 40/100 classic judged answers, 39/100 MemoryAgentBench custom judged answers. Classic answerable source Recall@3 is 94.06%, but answerable accuracy is only 26/85; temporal, multi-session, preferences and updates remain substantial quality gaps. No accuracy gain or official leaderboard result follows. The small embedding window requires declared truncation; full context text remains lexical/prompt evidence. Raw pilots, controls, usage, latency and failures are preserved. Installed full R02, full suites, independent judging, Product-ready/release/Win remain **Target**. Three unchanged offline failures keep the complete gate open. This supersedes record 95's resource-cost and wholly-unmeasured public-quality status only within the stated fixtures/subset.

## Memory RAG source coverage and warm work — 2026-10-14, record 95

[Record 95](../95_RAG_EVIDENCE_AND_RETRIEVAL_WORK.md): **Implemented** bounded document backfill, prompt source reservation, direct chunk lookup, query-sized warm vocabulary probes and deferred unchanged-file recency copies. **Measured locally**: generated crowding Recall@3 33.3% → 100%, prompt fact coverage 66.7% → 100%; ordinary controls stay 100%. Two warm ABBA runs measure 21.8× complete recall and 39.6× negative vocabulary checks at 500 documents. Small dense search costs 4.7% more; a 10k-chunk retained-heap fixture costs 0.384 MiB more. Fourteen tests, twelve assertion-caught source faults and ten rejected bad grader observations qualify this slice. These are generated pipeline fixtures, not independent heldout/provider answer-quality evidence. Installed/RSS/energy, public benchmarks, full R02, Product-ready, release and Win remain **Target/unmeasured**. CU/UI remain outside scope; a pre-existing desktop pairing-IPC security-test failure keeps the complete offline gate open.

## Context work and copying — 2026-10-13

[Record 94](../94_LESS_CONTEXT_WORK.md): **Implemented** proven-unselectable JSON-copy avoidance, lazy continuation archive payloads and incremental retained-character accounting. **Measured locally**, exact-output paired fixtures: 100-KiB summary preparation 33.5×, complete fixture compaction with a one-MiB read 24.4×, bounded continuation rendering 5.2×. Larger stress ratios are component-specific; tiny summaries cost about 0.1 µs more. Twelve new source faults and twenty-six prior context faults scope qualification; initial surviving fault tests and all raw samples remain. Installed latency/RSS/energy, live model quality, full R01/R02, Product-ready, release and Win remain **Target/unmeasured**. No CU/UI implementation change.

## Context orchestration boundaries — 2026-10-13

[Record 93](../93_CONTEXT_ORCHESTRATION.md): **Implemented** actual reply reservation and early fixed-cost refusal, mutable token-cache validation, active-request/atomic-exchange retention, transactional compaction publication, bounded/cancellable auxiliary work, clean retry/failure archives and text-based evidence residency. **Measured locally**: paired serialization/cache fixtures and an offline context-benchmark version-4 comparison with no family decline. The baseline import-connection failure is repaired without changing its assertions. Learned eviction, provider-exact image/token accounting, model-specific lite windows, full long-task answer quality, installed R01/R02 latency/RSS/energy, Product-ready, release and Win remain **Target/unmeasured**. Details, tradeoffs and initial failures remain in the record; no CU/UI implementation change.

## Measured indexing work and source-text retention — 2026-10-13

[Record 92](../92_LESS_INDEXING_WORK.md): **Implemented** ordered discovery with Set membership, first-segment-only signatures and bounded UTF-16 copies of large declaration signatures. **Measured** offline discovery 573.06 → 6.53 ms for 10k paths; padded eight-MiB source retention 8.089 → 0.086 MiB. Exact results, twenty-one new tests, ten new faults and eight prior lifetime faults scope local qualification. Small signature CPU costs, initial candidates and invalid exploratory proof attempts remain recorded. OCR source/confidence are unchanged; general native OCR, large publication, installed C01/C04/R02 latency/RSS/energy, Product-ready, release and Win remain **Target/unmeasured**. Final local checks pass: 4,291 Jest, 133 Bun, three script tests, builds/typechecks, zero lint errors and seven staged-engine exchanges. Earlier native OCR failures remain evidence; this later pass does not qualify general reliability.

## Compiler state lifetime — 2026-10-13

[Record 91](../91_COMPILER_STATE_LIFETIME.md): **Implemented** call-scoped compiler ownership with the same semantic checker and shared refresh snapshot. **Measured** 200-file generated full-index post-GC heap growth: 65.40 → 11.24 MiB (about 83% less); no extraction-speed claim. Ten exact-result/collection/retry tests and eight assertion-caught source faults qualify local behavior. Installed application RSS/energy, startup/task latency, concurrent refresh, large multi-file publication, full C01/C04/R02, Product-ready, release and Win remain **Target/unmeasured**. No CU/UI implementation change.

The first full-suite MCP timeout failure is retained; four deterministic settlement tests and three further source faults qualify a deadline-clock correction. Final Jest passes 4,270 tests; Bun remains 132/133 due to a repeated native OCR confidence failure, so the complete offline/release gate stays open.

## Measured graph operation cost — 2026-10-13

[Record 90](../90_GRAPH_PERFORMANCE.md): **Implemented** bulk graph removal and compacting FIFO impact traversal. **Measured** paired offline operations: 21.80× on the 50k wide traversal and 345.53× on 4k-node/1k-symbol removal, with one adjacency rebuild. Exact outcomes, bounded queue slots, six tests and eight source faults scope the evidence; narrow/small cases and initial regressions remain recorded. The heap candidate is **rejected**; production top-k is unchanged. Installed C01/C04/R02 latency, full indexing traces, startup, peak application RSS/energy, hosted CI and competitive Win remain **Target/unmeasured**. No CU/UI implementation change.

## Graph freshness and engineering gates — 2026-10-13

[Record 89](../89_GRAPH_FRESHNESS_AND_LINT.md): **Implemented and locally verified** exact file replacement with surviving incoming edges, ctime-aware persisted freshness, source-race/failed-parse fences, new TS/Python path discovery, shared batch Programs and revision/key-safe graph caches. Twenty tests, fourteen source faults, a real graph-checkpoint SIGKILL and SQLite rollback qualify this slice. The 19 known lint errors are cleared; warnings remain. The heap candidate is **rejected** by recorded timing tradeoffs; ordered-input cost, full installed C01/C04/R02, hosted CI, exhaustive semantic review, sustained memory/energy and release remain **Target/unmeasured**. No CU implementation/UI change or Win.

## Algorithm inventory and first implementation pass — 2026-10-12

[Record 88](../88_ALGORITHM_AUDIT_AND_UPGRADE.md): **Implemented** four exact-result data-structure changes: inverted BM25 query traversal, bounded dense score heaps, circular exact-time breaker samples and access-ordered file-cache storage. Structural coverage is 744 baseline first-party files / 10,494 JS/TS function bodies, with 38 scoped family decisions and 27 primary references; this does **not** claim exhaustive semantic review. **Measured** paired local component timings preserve output equality and include common-term/build and ordered-score regressions. Twelve source faults fail assertions. HNSW/DiskANN, W-TinyLFU, Gradient2 and DDSketch remain **Target experiments**, requiring workload, correctness/quality and resource evidence. Full installed C01/C04/R01/R02, peak application RSS/energy and release remain unmeasured. CU/UI are untouched; the 19 existing lint errors remain.

## Non-CU provider request lifetime — 2026-10-12, round three

[Record 87](../87_PROVIDER_REQUEST_LIFETIME.md): **Implemented and locally verified** shared header deadlines, prompt primary completion during delayed backup selection, Stop-aware key acquisition/chunk reads, per-event cancellation fences, and neutral key/provider health on cancellation. Twenty-two added tests, five real SDK/local HTTP end states and eleven rejected source faults qualify this component slice. Full installed C01/C04/R01, live provider/model tiers, remote billing/cancellation, performance and release remain **Target/unmeasured**. CU/UI are untouched.

## Non-CU MCP ownership — 2026-10-12, round two

[Record 86](../86_MCP_CONNECTION_OWNERSHIP.md): **Implemented and locally verified** pending/replacement cancellation, owned tool disposal, stale catalog/health/watchdog fences, shared read-only healing, coalesced capability-driven catalog discovery and resource deadline/Stop propagation. Real local SDK fixtures prove cooperative process cleanup, resource-only read-back and cancellation receipt. Fixture operation counts, 23 new tests and eleven new source faults are scoped there. Full installed C01/C04/R01, hosted OAuth/SSE compatibility, hostile/resistant servers, measured latency/RSS/energy and distribution remain **Target/unmeasured**. CU/UI are unchanged; whole-repository lint retains 19 existing errors.

## Non-CU engineering reliability — 2026-10-12

[Record 85](../85_NON_CU_ENGINEERING_RELIABILITY.md): **Implemented and locally verified** provider-stream disposal; bounded early MCP stderr draining; whole-call deadlines, Stop and best-effort task cancellation; no uncertain replay for unannotated/destructive tools; malformed TIFF admission; shared exact artifact selection; and both dependency trees in CI. Local retention counts, fixture end states, seven source faults and validation limits are recorded there. Full installed C01/C04/R01, live providers/OAuth, general MCP lifecycle races, RSS/latency/energy and distribution remain **Target/unmeasured**. Whole-repository lint still has 19 pre-existing errors. CU source and visual design are deliberately outside this work.

## Messaging verification — 2026-10-11, record 84

The source finding below is addressed for the new bounded SEND_MESSAGE path by
[record 84](../84_MESSAGING_RELIABILITY.md): a cleared composer is consumed only
when recipient, exact draft and exactly one new outgoing message are independently
verified. Normal persistent fields keep their strict checks. Recipient/draft/baseline
changes during approval stop before Send; unknown completion never authorizes a retry.
Host contracts and an owned messaging fixture are implemented, with assertion-caught
source faults and an end-state grader. One installed selected-conversation fixture send with injected Pause/Resume is
locally **Measured**; the initial no-input failure is retained separately. Do not infer WhatsApp readiness from the fixture.
WhatsApp contact selection, real-account sends, delivery/read receipts, full M01,
model-tier repetition, durable idempotency and Product-ready status remain **Target**.

Historical source finding: the former generic workflow required a SET_VALUE composer
to keep its old text after CLICK Send cleared it. That could falsely fail after a
successful send. A generic Send click now refuses; it cannot bypass the message proof.

## Direct @CU experience — 2026-10-11, record 83

[Record 83](../83_DIRECT_AT_CU_EXPERIENCE.md) supersedes records 81–82’s required app/window picker at the
owner’s request. Send `@CU <task>` in either composer: Do is the default, and the
CU model discovers actual running apps/windows after dispatch. Guide/Teach and
saved workflows are optional. Read grants, per-input approval, exact observations,
Pause/Stop and no-replay barriers remain. Main-owned ephemeral single-use admission
refuses restored/expired requests; discovery metadata grants no input authority.
Mac owns CU through its private host channel. Broader model reliability, full M02/X01
and release qualification remain Target. The signed local arm64 app is installed;
one direct saved-model Do task is Measured on the owned fixture (two verified
inputs, exact text, exactly one Save). Local typecheck, 392 regression tests, ten
renderer checks and seven source faults pass; record 83 scopes the receipts.


## CU modes and verification recovery — 2026-10-11, record 82

[Record 82](../82_CU_MODES_AND_VERIFICATION_RECOVERY.md) adds Do/Guide/Teach,
revision-bound in-panel approvals, Pause/Take over/Resume/Stop, and explicit
read-only correction of a changed unexpected status. Guide has no native input;
Teach saves only verified literal instructions and reuse requires a fresh target
and consent. Exact postconditions and no-replay barriers remain. Local host and
renderer contracts are scoped in record 82; assisted correction is not autonomous
model inference. The signed local arm64 v2 app is installed. Individual Teach
(assisted), Guide (zero native inputs) and Do outcomes are Measured on one owned
fixture; 33 grader faults are rejected. Interrupted/rejected attempts remain
recorded. Broader model planning/prose reliability, repeated model tiers, full
M02/X01 and distribution remain Target.

## Explicit @CU messages — 2026-10-10, record 81

[Record 81](../81_AT_CU_MESSAGE_ROUTING.md) implements per-message Computer Use in the project composer
and ⌘2 floating bar: autocomplete, a visible chip and explicit running-app/window
selection. Main-owned single-use receipts and native enforcement bind the exact
window; the engine advertises and executes only CU plus clarification for that
turn. Ordinary coding messages cannot activate CU by guessing its tool name.
Picker consent is separate from task read/input approvals. Queued/restarted routes
never silently become coding turns. Native ownership remains Bimax for Mac through
its private host channel, without an MCP connector. Local contracts, renderer end
states and assertion-caught faults are scoped in record 81. Full M02/X01, repeated
model reliability and release/performance qualification remain Target.
The signed local arm64 v2 app is installed with matching staged bytes and preserved
profile/history. One saved gpt-oss-20b request with an explicit full postcondition
is Measured: two verified inputs and exactly one additional persisted Save. An
earlier inferred-postcondition attempt remains partial; repeated reliability is
Target. Record 81 scopes the native/dialog and distribution evidence.

## Full Arc source owned by Bimax CU — 2026-10-07, record 80

[Record 80](../80_FULL_ARC_SOURCE_AND_BUILT_IN_CU_FEATURE.md) places all 100 original
Arc files inside `app/native/computer/vendor/arc-cua/` and ships that full source
snapshot plus all 34 Python package modules inside Bimax CU. Original MIT identity,
authorship and byte hashes remain. The upstream MCP/CLI code is retained; Bimax's
entry refuses its `mcp`/`run` commands and exposes only the private app component.
Computer Use is a File menu action and readable chat activity. Its engine connection
remains the birth-transferred internal MessagePort, never a managed MCP connector.
Record 79's module exclusions and the earlier third_party location are superseded.
The installed v4 app is **Measured** on one owned fixture with the saved gpt-oss-20b:
one verified field edit, one verified Save click, exact persisted text and save count
one, plus independent native AX read-back. Flat arguments, safe read correction and
standalone window-target import defects are fixed. Failed attempts remain recorded.
Full native/saved-model M02/X01, clean-Mac distribution and performance remain Target.


## Internal Bimax CU and saved-model sequencing — 2026-10-07

[Record 79](../79_INTERNAL_BIMAX_CU_AND_WORKFLOW_RELIABILITY.md): internal app-owned
capability and bounded ordered workflow are **Implemented**. This supersedes
record 78's active MCP route and Arc product identity. The pinned Arc backend and
license are preserved; two selected first-party archived Bimax policies now serve
the active implementation. Native ownership stays in Mac; the engine receives only
a generic transferred host channel. Remove native MCP approval exceptions and
prevent environment descriptors from installing Mac CU. Clarification duplicates
are suppressed within a user run; cancelled questions release the run.

Qualification order: internal channel and workflow contracts → assertion-caught
fault mutations → native freeze and app/engine/package gates → independent native
fixture end-state → installed app/saved-model test. Consult record 79's current
receipts for exactly how far this sequence ran. Native/provider full M02/X01,
clean-Mac/Intel, private API distribution and performance remain **Target**. No
Product-ready or Win upgrade follows from a component test.

The record 78 section below describes the superseded MCP build and its receipts.


## Arc runtime activation — 2026-10-07

[Record 78](../78_ARC_APP_INTEGRATION.md): **Implemented**, with a locally graded
native fixture through MCP → authenticated broker → Mac authority → frozen arc
Driver. Pinned source `74ffae1108b1cb4b1f6b161084af12646f544ba5`, version 0.1.1,
MIT; all 100 imported files remain unchanged. The full driver supplies AX, hybrid
OCR, window-bound background inputs and menu operations. Bimax's existing model
chooses tools; arc's standalone JEV decision loop is not connected or required.
Package Python 3.13.1, PyObjC 12.2.2 and PyInstaller 6.20.0 from the checked-in lock;
retain dependency licenses. Source inspected locally; no new competitor win claimed. Final signed arm64 app installed; bundle hashes and user-data preservation checked. Actual main performed approved native CLICK and SET_VALUE; deterministic final packaged fixture saved the exact text once. The saved model's multistep run was invalid; general model reliability remains unqualified.
No legacy path is restored. Full M02/X01, provider reliability, clean-Mac/Intel,
private-API release compatibility and performance remain **Target/unmeasured**.


## CU source availability — 2026-10-07

[Record 77](../77_CU_SOURCE_IMPORT_RECORD.md): complete pinned arc-cua source and
the 55-file archived Bimax source snapshot are now in the repository, with licenses,
provenance and byte-identity checks. Source import is **Implemented**; runtime
integration is unimplemented. CU remains retired in the app. This creates no
Measured native journey, Product-ready capability, performance claim or Win.

## Starting and switching chats — 2026-10-06, round 5

[Record 75](../75_CHAT_EXPERIENCE_AND_RENDERING_SPRINT.md): renderer request ownership, scoped
approval acknowledgements and initial floating-bar snapshot/context retirement are Implemented
with local qualification recorded there. Unchanged content avoids repeated Markdown/highlight work;
operation counts are Measured on one production-browser fixture. Cold-start/installed switching
latency, RSS/energy, native clipboard, same-Thread startup stream/history revision ordering and full
C01/R01 remain Target/unmeasured. No Product-ready/Win. `03_CAPABILITY_MATRIX.md`, example
`P01_FAST_CODE_AND_COWORK.md` and record 34 are absent; their stale pointers are not evidence.
Computer Use remains retired; Outputs Shelf remains Target.

Local qualification: 60 focused tests, 28 assertion-caught mutants, 3,977 Jest / 132 Bun tests,
root/app builds/typechecks, production-browser end states and seven staged engine exchanges pass.
Lint introduces zero errors; five unchanged legacy errors remain. Installed/provider qualification
and cold-start/energy measurements remain Target/unmeasured.

## PDF production and reading — 2026-10-06, round 4

[Record 74](../74_PDF_RELIABILITY_SPRINT.md): **Implemented and locally verified.** Footers no
longer create an additional page, and every completed page is numbered. Final text pages survive;
real errors retain their diagnosis. PDF subprocess deadlines/Stop/captured-byte bounds and fresh
owned render jobs replace unbounded execution and stale/missing-image acceptance. Mixed documents
render only the unreadable-page envelope; OCR consumers dispose jobs on success/failure. This
repairs a reproduced unnecessary-OCR cause of prior layout timeouts. General native OCR,
recognizer cancellation, whole-document/raster resource budgets, installed/provider/full R01 and
measured performance remain Target/unmeasured. Outputs Shelf remains Target; Computer Use retired.

Local qualification: 50 focused tests, 26 assertion-caught mutants, 3,949 Jest / 132 Bun tests,
root/app builds/typechecks and seven staged engine exchanges pass; three bundled PDF pages are
independently read and visually inspected. This is local evidence, not installed/provider qualification.

## Bimax Thread undo coverage and progress — 2026-10-06, round 3

[Record 73](../73_THREAD_UNDO_RELIABILITY_SPRINT.md): **Implemented and locally verified.** Undo
preflights saved copies and canonical paths, serializes aliases/batches, stages replacements before
Bin moves and checks disk postconditions. Indexed verified receipts let retries skip completed
steps and retain later human edits; history exposes progress and missing coverage. Engine backup
failures remain explicit as unprotected operations. Sixty-seven focused tests and nineteen
behavioral mutants pass. Installed Finder/permission, crash durability, historical backup
integrity, cross-process atomicity, full R01 and measured performance remain Target/unmeasured.
The known PDF-layout timeout issue is retained and unresolved.

## Transaction coverage and recovery — 2026-10-06, round 2

[Record 72](../72_TRANSACTION_RELIABILITY_SPRINT.md): **Implemented and locally verified.** Same-path
captures coalesce; pending tracking and restoration fence lifecycle commands; multiple unresolved
recoveries survive later rollback. Byte/mode read-back applies to forced rollback too. A shared
64 MiB baseline budget bounds simultaneous captures and retained recovery buffers; status exposes
coverage and memory. Forty-four focused tests and twenty-one behavioral mutants pass. Full R01,
installed/provider/crash recovery, external-writer atomicity and measured RSS/energy/latency remain
Target/unmeasured. Broad and isolated PDF timeout failures are preserved, not claimed repaired.

## Background command inspection and cancellation — 2026-10-06

[Record 71](../71_BACKGROUND_TASK_RELIABILITY_SPRINT.md): **Implemented and locally verified.**
TasksTool now reaches shell IDs returned by BashTool, including bounded output,
exit/failure state and real pause/resume/stop. Wait targets one task, responds to Stop and uses
one deadline instead of periodic scans. Paused/resistant process cancellation, paused-close
lifecycle, fragmented UTF-8/lines, explicit short timeouts and synchronous failed-spawn success
are repaired. Thirteen mutants, 3,870 Jest / 132 Bun tests, builds and seven staged worker exchanges
pass; 316 unrelated dirty-file hashes remain unchanged. An initial PDF-routing timeout run and its
unchanged passing reruns are retained. Output stays untrusted; inspection cannot certify code correctness. Full installed
C04/R01, live providers, escaped process groups and measured performance remain Target/unmeasured.

## Fresh-chat/replay repair — Implemented, locally verified, 2026-10-05

[Record 69](../69_FRESH_CHAT_AND_REPLAY_ISOLATION.md) replaces latest-chat auto-resume on explicit
repository open, renames New and isolates real recorded harness replay from live events and state.
Eight behavioral mutations qualify the focused assertions. Full R01, provider-backed installed
conversation, crash/reaper/load performance and distribution remain unmeasured.

[Record 70](../70_CODE_BEHAVIOR_ENGINE_RECOMMENDATIONS.md) proposes a narrower engineering wedge:
follow one TypeScript app behavior through browser/server/data/code → produce a reproducer → change
intent across the stack → compare behavior across revisions. All four slices remain **Target**;
no novelty/Win claim and no replacement of record 67's selected Outputs Shelf scope.


## Supplied fault audit — Implemented and locally verified, 2026-10-04

[Record 68](../68_FAULT_AUDIT_AND_REPAIR.md) closes reproduced gaps in background/retry OS isolation,
blanket shell grants, approval answer validation, hard-loop halt, direct task verification, build
criterion scope, file-derived provenance, trace export redaction, shared per-run admission budgets,
VectorStore reload cost and camelCase BM25 retrieval. Permission checks are stricter than concurrency
classification. Scoped green runner verification requires execution evidence, not a filename alone.
The VectorStore cache uses nanosecond file identity and rejects stale identity association after a
save/external-writer race. An intermittent native Vision OCR empty result remains unresolved;
passing isolated/full retries do not establish OCR reliability.
Existing modern redaction, BM25/FTS5/RRF and app sandbox defaults refute the audit's stale claims.

Unmeasured/Target: arbitrary requirement/visual evaluation, full installed R01/R02 qualification,
provider-backed semantic retrieval quality, provider-specific multimodal/cache-creation accounting,
unknown-route prices and prepaid service accounting. Native DeepSeek peak rates/configurable route
rates replace silent flat arithmetic; fallback charges remain explicitly estimates. Saved model
choices and BYOK stay unchanged. No Product-ready/Win or measured latency/cost improvement claim.


## Outputs Shelf — selected, Target, 2026-10-04

[Record 67](../67_OUTPUTS_SHELF_RESEARCH_AND_PLAN.md) maps the owner's selected feature to current
source and primary-source research. Document writers and reusable skill capture already exist;
typed output descriptors, durable global discovery, verified retention/version identity,
cross-chat output actions, and optional cloud sharing remain **Target/unmeasured**. Current
document receipts are text, not a durable shelf registration contract. S0/S1 prioritize
owner-bound registration and opening an exact retained output offline with its engine stopped.
The [O01 contract](examples/O01_FIND_AND_OPEN_OUTPUT.md) extends C04/R01 recovery with output
ownership, replay deduplication, persistence faults, and independent reopened-file hashes;
its fixture/runner remain Target. No Product-ready, novelty, competitor Win, or cloud-cost claim.
The other suggested features were not selected; Computer Use remains archived.

## Computer Use retirement — 2026-10-04

**Owner-withdrawn scope, Implemented and locally installed:** Computer Use is archived, with no active tools, preview menus, native driver dependency
or permission request path. Record [66](../66_COMPUTER_USE_RETIREMENT_RECORD.md) and the
[retirement evidence](../evidence/2026-10-04-cu-retirement/README.md) supersede record 65's active build sequence.
X01 and Computer Use journeys are archived rather than claimed achieved. Coding and Thread reliability journeys
remain applicable. Local proof cannot upgrade clean-Mac distribution or installed C04/R01 race qualification.

## Renderer Thread ownership — 2026-10-04

**Implemented and locally verified:** the main window's engine-message and lifecycle IPC preserve the owning
Bimax Thread ID through preload. The renderer rejects foreign or unscoped events after adopting a Thread, before
query resolution, streaming or reduction; the reducer independently checks scoped actions, including transcript
restores. The composer's separate clear/restore listener also checks ownership. Same-Thread history restores remain
supported. The restore payload's ID identifies an engine session, not a Thread; ownership uses the IPC envelope.

Evidence and remaining boundaries are in
[`../evidence/2026-10-04-thread-ipc-isolation/README.md`](../evidence/2026-10-04-thread-ipc-isolation/README.md).
Installed-app race/reaper/crash qualification for C04/R01 remains **Target/unmeasured**. Fresh-open selection,
project reopening an existing conversation, same-Thread history hydration timing, and stale-stamped sends rejected
by main are deliberately outside this fix. No Product-ready or Win claim is made.

## Historical Computer Use return — retired 2026-10-04

Stage 1 is **Measured** outside the product; stage 2 is **Measured in the installed app** (exit met; one Mac, one model);
stage 3, one press in the test app on two cards, is **Measured outside and inside the installed app** (exit met;
record 65 §6e). Stage 4's small models (laya-mlx, CUA-S1 nano/forms) were researched and **declined** (§6f). Stage 5's X01 is **not
Measured**: its parts were built and the owner set the stage aside (§6g).
**Stage 6 (2026-10-02, §6h): general abilities, not workflows** — the owner rejected per-app workflows; press any named
control and type one line into one box, in any app the person allows per task, with the app's card before anything
that commits (send, pay, delete, confirm, a dialog, the first press after typing, an unreadable name, typing over the
person's own text). **Implemented**, and **Measured outside the installed app on Bimax's own fixture only** (real
embedded driver, scripted steps, independent reader: 2 clean runs, 3 planted faults each caught; 28 service and 8 driver
mutants caught). Then Return, pick and scroll were added; on the owner's real apps, reading (across desktops) and
scrolling work in the background, while Music's search and WhatsApp's New Chat do not act unless the app is in front —
a bring-forward step (asked every time) is **Measured once**: with the owner switching apps it failed (0 of 7
characters; New Chat unchanged; once the person's app not put back); with the owner idle it worked 2/2 (Music search
typed and run, WhatsApp New Chat opened; the previous front app back both times). No message was sent; the 3/15 baseline and the 20-repetition send bar are
not met.
The local app includes these abilities; its installed stage 2/3 exits remain Measured with their own evidence.
The first stage 6 model tasks exposed shell-control bypass (fixed in `d91bb81`) and repeated invented control names
(refused without pressing). The name-recovery continuation now suggests at most five observed names/roles, while the
requested action remains refused and copied names still meet exact-target and approval checks. **Implemented and
locally verified**: 274 focused tests and 6 rejected behaviour mutants; installed-model recovery remains unmeasured
until an actual retry. Installed run 4 failed on native session expiry and label reuse, with false Accessibility
coaching by the model. Session renewal is now Implemented and locally verified (277 tests, 8 controlled checks,
5 rejected mutants). Run 5 failed on model recovery despite the confirmed latest install. A read-only look default
and explicit targeting/foreground-search hints are Implemented and locally verified (292 tests, 3 rejected mutants); live playback and the owner-approved WhatsApp send still require end-state evidence. See record 65 §6h and `evidence/2026-10-02-cu-name-recovery/`.
An additional false permission diagnosis (any error mentioning Accessibility) is corrected with a nonprompting
native trust check and one bounded transient read retry; 300 tests, three diagnosis and six driver mutants pass locally.
The owner's macOS 27 setting is Device Control and Data Access; Bimax was already enabled in the inspected UI. The next installed task failed before a Music read: Music was absent from discovery and the model ignored background-launch recovery. Exact literal launch and observed-name advice are Implemented and locally verified (322 tests, three caught mutants); run 6 followed the launch hint but did not complete Music: blocked AppleScript, guessed/ineffective controls and no foreground retry. Broader installed recovery/playback remain unverified.
Stage 6's baseline/repetition/distribution exit, M02's current mutation/persistence journey, X01, clean-Mac qualification
and any Win remain **Target/unmeasured**. Record 46's “disabled” status below is historical.

## UI behavior update — 2026-10-01

**Owner review, batch 21 (2026-10-01):** the owner rejected parts of batches 11–19 after using them installed. The motion
ladder's faster springs, the Goal/Step/Files/Next block, the brightened quiet inks and the press outline are reversed;
the rotating working words and the welcome/history motion are restored; a model-window close that folded into its own
Done button and a Files tree that jumped on every refresh are fixed. Quiet text is again AA only under Increase
Contrast. The paragraph below describes batches 11–20 as built; read it with batch 21 in the applied record.

The current monolith's UI fix-list continuation is **Implemented and locally verified** through batches 11–20 in
[the applied record](../../../front%20inspo/15-ui-fix-list-applied.md): a bounded motion ladder with impossible-edge
rest corrected, named attention marks, readable quiet type in both themes, 26 wired palette outcomes, and persistent
goal/step/current-run files/next action. A review beat describes only a live check after edits; scoped engine evidence
still decides whether checks passed. Local Send/Stop acknowledgement was measured through the next browser frame,
not through native WindowServer presentation. Geometry, theme and keyboard end states have deliberate mutants. Ordinary controls now acknowledge presses;
ambient status/starter spectacle is removed, history leads with the title, and the Files panel rejects stale replies
inside a fixed viewport. Conversation Bin now has bounded five-minute/five-copy private recovery and actual Undo;
one native system-Bin fallback restored exact bytes. Unsaved-buffer/rewind/authority confirmations remain.
Settled primary exits now meet 75% plus one 60Hz frame while retaining interruption momentum and movement bounds;
the tiny in-place exit is deliberately faster. The local build from `f307d98` is installed; its ASAR and engine bytes
match the build, deep signature verification passes, installed bundle actions pass 3/3 and the packaged worker
answers 7/7 exchanges. A native fixture confirms real file tabs/tree navigation and a palette appearance outcome.
The build is locally signed and unnotarized; the inherited usage descriptions are unchanged. The historical 08
no-Microphone clause conflicts with current dictation/voice packaging and remains explicitly unresolved in batch 20.
Native display latency, full wallpaper/native-vibrancy range, provider-backed
quality, human mis-click/task-completion studies and clean-Mac release qualification remain **Target/unmeasured**.
No Product-ready or Win status is assigned, and no historical Computer Use route is activated.

## Threads audit and proposed Computer Use return — 2026-09-13

[Record 46](../46_COMPUTER_USE_RETURN_AND_THREADS_STRATEGY.md) records the owner's strategy request.
Computer Use remains disabled; the optional Desktop return is **Target**, not Implemented.
Current Threads has process separation, scoped tools, nonce-bound approvals, linked messaging and
snapshot history. Four existing suites passed 64 tests; Desktop typecheck passed. Six additional
audit probes reproduced current defects/limitations; no Product-ready or competitive Win is claimed.

| New finding | Evidence / required next step | Status |
|---|---|---|
| Queued inputs disappear from persisted thread state | T01; persist input lifecycle before acknowledging acceptance | Reproduced defect; fix Target |
| Missing session acknowledgement strands Continue; failed engine reference blocks sidebar Resume | T02/T03; typed restore failure/deadline and one restart authority | Reproduced defects; fixes Target |
| Stop releases same-folder writer ownership before process-drain confirmation | T04 and supervisor dispose source; await termination before releasing lease | Early dispatch reproduced; actual lingering-process collision unmeasured |
| One storage failure rejects subsequent flushes after filesystem repair | T05; recover promise chain, retain pending writes and surface unsaved state | Reproduced defect; fix Target |
| Thread shell is not a read-confidentiality boundary | T06 real sandbox with synthetic sibling file; define explicit read/connector/temp authority | Confirmed limitation; stronger scope Target |
| History caps at 200 without remove/archive controls; blocked queues appear idle | Manager/IPC/UI source; lifecycle UX and retention controls | Implemented limitation; correction Target |
| Peer context uses ordinary input plus prose warning | Typed provenance, link-generation validation and revocable pending handoffs | Target hardening |
| Native CU archive and active ownership docs disagree | External archive dependency/hash inventory; reconcile one active Desktop product with Desktop-only permission ownership; missing `03_CAPABILITY_MATRIX.md` | Target documentation/reintegration work |

Raw probes and source hashes:
[`../evidence/2026-09-13-threads-audit/results.json`](../evidence/2026-09-13-threads-audit/results.json).
Historical CU results below remain historical; no capability was restored by this audit.

## Silent failure update — 2026-09-12

**Implemented, locally verified within record 45's stated boundaries:** retrieval fallback and
incomplete indexing now emit proactive capability notices; tool/MCP errors remain errors through
rendering; explicit document requests have bounded activation checks; directory writes obey the
workspace floor. Desktop persists notices across clear/reload and CLI print mode uses stderr.
See `../45_CAPABILITY_FAILURE_VISIBILITY_RECORD.md` for raw fault runs, caught mutations, discarded
fixture attempts and remaining Targets. Broad “every capability is healthy,” live-provider quality,
and release qualification are not established.


## Speed and efficiency planning update — 2026-09-08

Second-pass correction: `../33_REFACTOR_RECHECK_AND_RESEARCH.md` confirms existing persisted
OutcomeContract, adaptive dependency scheduling, SQLite EventLedger, pipeline/subagent journals
and test-dependency attribution. The Target is integration and stronger durability/resource/cache
contracts, not their first implementation. Nine focused suites passed (91 tests); temporary-file
reproduction confirmed empty-file deletion and later-human-edit overwrite on rollback.

**Delivery update, 2026-09-08:** stages 1, 0, 2 and the transport, batching and live-tail subscription slices of stage 3 are
**Implemented and locally verified** — see `../34_FAST_CODE_AND_COWORK_IMPLEMENTATION_RECORD.md`. Stage 1, the transaction correctness floor,
fixes both reproduced rollback defects together with the read-error, failed-rollback,
binary-content and file-mode cases (`evidence/2026-09-08-transaction-correctness/`). Stage 0 adds
the F01 measurement primitives and the P01 paired runner, whose seven-case self-check and
seven-mutant campaign both pass (`evidence/2026-09-08-p01-harness/`). Every other stage, the
paper-informed E1–E5 experiments and all speed targets remain unmeasured Target. No fixture is
frozen and no Bimax path has a baseline, so no latency improvement is claimed by any of them.
Stage 2 replaces the Desktop git-refresh burst and its unfenced replies with one in-flight read, a
dirty follow-up and a monotonic project generation; on a scripted burst-plus-switch sequence that is
101 reads and one stale delivery before, 2 reads and none after — an operation count, not a timing
(`evidence/2026-09-08-git-refresh-fencing/`). Stage 3a bounds the engine's outbound protocol pipe:
on a stalled consumer, 4,144,980 retained bytes with no notice before, 263,124 within a declared
ceiling with the withheld output announced and the approval request still admitted after — again a
count, not a timing (`evidence/2026-09-08-transport-backpressure/`). Stage 3b coalesces adjacent
streaming deltas into one reducer pass per frame: 2,034 passes for one turn before, 683/126/47 after
at 200/1,000/3,000 events per second, with the resulting transcript state identical field for field
(`evidence/2026-09-08-stream-batching/`).

See `../32_FAST_CODE_AND_COWORK_REFACTOR_PLAN.md` and `examples/P01_FAST_CODE_AND_COWORK.md`.
This is a proposed delivery program, not a change in runtime capability or measured performance.

| Gap identified from current source | Planned response | Status |
|---|---|---|
| Repeated recursive discovery despite incremental chunk updates | Shared project manifest, bounded invalidation and reconciliation | Target |
| Desktop git refresh had no in-flight guard, so a change burst started one `git status` per event | **Closed 2026-09-08.** One read in flight, a dirty bit folding the burst into a single follow-up; 101 reads → 2 on the scripted sequence | Implemented, locally verified (record 34) |
| A slow git reply for a closed project was applied to the newly opened one, and a closed watcher could still wake it | **Closed 2026-09-08.** Replies are stamped with the project and generation captured before the read; a monotonic fence drops retired ones; `watchProject`'s handle cancels its own debounce timer | Implemented, locally verified (record 34) |
| Per-event broad renderer updates and stdio writes without drain handling | **Transport, batching and live-tail isolation implemented 2026-09-08** — the stdio pipe is a bounded ordered queue that honours backpressure and reserves capacity for lifecycle/approval traffic, and adjacent display deltas now coalesce into one reducer pass per frame with the transcript byte-identical. Stage 3c adds stable domain snapshots and isolates the live tail: a browser sample preserved selection and final output with zero further workspace renders during streaming. Remaining non-stream consumer migration and latency measurements stay Target | Partly Implemented, locally verified (record 34) |
| Observer ledger tolerates write failure; durable work needs stronger effect admission | Versioned TaskContract, authoritative effect records and crash reconciliation | Target |
| TransactionManager conflates absent/empty/read-error state and ignores later edits on rollback | **Closed 2026-09-08.** Explicit file/absent/unreadable before-state, declared-write verification so a later external edit is kept rather than overwritten, retained originals plus `/tx recover` after a failed restoration, per-path receipts, exact bytes and mode. 22 regressions, 6/6 defect cases failing pre-fix and passing post-fix, 5 mutants caught | Implemented, locally verified (record 34) |
| Document ingestion/export pieces exist without the proposed complete editable-output lifecycle | Artifact registry, bounded extraction, deterministic analysis and independent export checks | Target integration |
| Existing scheduling/context optimizations need workload-wide budgets and quality evidence | Extend current tool batches, capacity leases, stable context and provider deadlines | Target |
| Turn timings describe the first model round only, and a streamed character count was reported as `tokens` | **Closed 2026-09-08.** Every provider round is now recorded individually; token totals come only from a provider usage report and read `unavailable` — never 0 — otherwise; `TurnPerf.tokens` is now `streamedChars` | Implemented, locally verified (record 34) |
| No runner existed to compare a candidate against a baseline without rewarding fast wrong answers | **Closed 2026-09-08.** Independent end-state grading, valid-run denominators, quality-before-latency and cost-per-accepted gates, alternating order, predeclared hashed config, no outlier dropping. 7/7 self-check cases and 7/7 harness mutants | Implemented, locally verified (record 34) |
| P01 has no frozen fixtures and no baseline distribution for any proposed budget | Freeze the six fixture families, then run the predeclared paired samples | Target |

Existing bounded parallelism, transcript virtualization, corpus deduplication, lazy document writers
and cooperative indexing are preserved foundations. W01/W02/W03 are proposed journeys in plan 32;
P01 is an evaluation contract only. No new Measured, Product-ready or Win status is assigned.

## Unified workspace direction — 2026-09-07

Owner-directed general coding/work expansion is planned in
`../31_UNIFIED_WORKSPACE_AND_COMPOSER_PLAN.md`. Composer task briefs, output preferences, local text
drafts, attachment readiness/retry and review-held next messages are **Implemented** in source;
U01 defines their local verification boundary. Persistent TaskContract, artifact registry,
permission-aware organization graph, live blocks, investigations, workflows, shared workspaces and
decision inbox remain **Target**. This does not revive any historical Computer Use row below.

Current product decision (2026-09-02): Computer Use is deliberately removed from Terminal and
Desktop. The active P0 is a code-only agentic IDE with project-scoped create/edit/shell/test/git/
review workflows, no TCC prompts, no native CU payload, and no `mac_control` registration.

Snapshot: local Bimax checkout at `715dda91`, research date 2026-08-08.

Status meanings:

- **Measured** — preserved non-vacuous end-state run exists.
- **Implemented / revalidate** — code exists, but the two-product reset or current product journey
  still needs direct proof.
- **Partial** — meaningful pieces exist, but the product contract is incomplete.
- **Missing** — no acceptable implementation/evidence found.
- **Deliberate no** — not a launch requirement.

## Strengths to preserve

| Capability | Current evidence | Status | Next proof |
|---|---|---|---|
| Headless coding engine + versioned NDJSON | Semantic hello + legacy ready; generated TS/schema/fixtures; current/v2 goldens; pinned per-chip release artifact | Measured, bounded 2026-08-09 | Real tag publication, clean-Mac coding smoke and update rollback |
| Local code/file/shell agent loop | Core tools, tests, current TUI | Implemented / revalidate | Eight-task Terminal release matrix |
| Multiple providers, key pool, retry/fallback | Provider adapters and circuit breaker | Implemented / revalidate | Capability probes + config-integrity outage test |
| Worktree-isolated subagents | `src/core/worktree.manager.ts`; infra tests | Implemented / revalidate | Crash, conflict, handoff, cleanup E2E |
| Checkpoints/rewind and agent-tree state | checkpoint modules and tests | Implemented / revalidate | Restart mid-task and exact rollback fixture |
| MCP + long-running task handling | MCP client/tasks implementation | Implemented / revalidate | Current spec contract fixture and Desktop rendering |
| Code graph/impact tooling | Index/graph commands | Partial | Accuracy/latency evaluation on real repos |
| Native macOS service foundation | Swift kit, XPC/service/bridge, AX/capture/input paths; packaged arm64 component matrix | Measured, bounded | Clean-machine release matrix and broader real-app corpus |
| Narrow CU exact-state benchmark | Frozen Phase 10 denominator; qualified Phase 12.6 record | Measured, narrow only | Preserve raw record; never generalize to arbitrary GUI |

## P0 — blockers for a credible alpha

| Gap | Why it matters against rivals | Required result | Owner |
|---|---|---|---|
| Terminal boundary is landed but not clean-Mac qualified | Source/profile tests and the arm64 artifact now omit CU tools, commands, posture, presentation, and native payload embeds; x64 inventory and a clean install have not been run | Both Mac archives contain engine/TUI/licenses only and never prompt TCC on the fresh-Mac matrix | Terminal |
| Repository split is locally materialized; hosted cutover is external | Two filtered histories now build/test independently and Desktop pins the exact split Terminal engine manifest, but no GitHub migration branch or hosted CI exists yet | Owner confirms organization/names; both migration branches pass hosted CI and history/license inspection before becoming default | Shared / Release |
| ~~Desktop compiled adjacent Terminal source~~ — **Implemented, locally Measured 2026-08-09** | A copied source tree is not a stable cross-repo engine boundary | Desktop pins the engine manifest digest, verifies architecture/size/SHA-256/protocol, permits only an explicit dev override, and builds in a checkout with no Terminal `src/`; external tag publication remains release evidence | Shared / Release |
| ~~CU coordination remained in the generic engine~~ — **Implemented, locally Measured 2026-08-09** | Provider-specific policy in Terminal would violate the two-product boundary | Terminal now consumes a generic dynamic MCP descriptor; Desktop owns runtime, tools, policy, prompts, tests and benchmarks. The stored provider-schema probe and complete local Phase 4 ladder pass | Desktop |
| Desktop production CU ownership — package components Measured; production XPC topology repaired and locally package-Measured 2026-08-27; model-facing Phase 0–4 core locally Measured 2026-08-22; Phase 5–7 policy cores locally Measured 2026-08-23; live adapter qualification Target | Multiple fallbacks make behavior slow and opaque | Phase 0 freezes packaged compatibility; Phase 1 binds native operations behind one `mac_control`; Phase 2 requires typed fresh completion proof and preserves explicit foreground leases; Phase 3 admits only ready, full, revisioned exact-window authority and measures latency separately; Phase 4 authenticates the pre-observation task graph and quarantines screen text. The production bridge now reaches the named app-bundled XPC service instead of embedding its core; the service validates the exact bridge plus a signed Bimax app ancestor, and the app connects the generic provider before readiness. Phase 5 adds a private bounded journey/replay-safety core, Phase 6 a fixed-manifest app-source broker, and Phase 7 optional-model evaluation/rehearsal/training gates. None is silently advertised: live journey activation/speedup, real Shortcuts/JXA/keyboard/clipboard workers, model/device measurements, raw-HID/menu/visual-recovery delivery, broad adversarial/latency corpora and clean-Mac rows remain Target | Desktop |
| ↳ *component ownership* — **Implemented, locally Measured 2026-08-27** | A shipped app that obeys `BIMAX_ENGINE_CMD`/`BIMAX_CU_*`, walks to a dev engine, or stages an unused XPC bundle is not the host it claims to be | Packaged runs resolve engine/XPC/bridge/helper from the bundle only; overrides are refused, reported and stripped from the child env; missing engine fails visibly. The signed packaged executable's no-window gate now proves Electron → bridge → exact intact `ai.bimax.cu.service`, while direct embedded-core routing is development-only. Clean-machine identity remains Target | Desktop |
| ~~Current Electron line is unsupported~~ — **Implemented, locally Measured 2026-08-08** | Trust, security, and release quality lose before UX is judged | Electron `^43.3.0` on a supported line; `sandbox`/context-isolation/no-Node stated explicitly; sender, navigation, permission and payload validation on all 22 privileged channels; macOS 13 floor enforced by packaging and the native target | Desktop |
| No provider capability conformance suite | “Provider agnostic” can mean broken tool calling | Versioned probe results gate model selection and Computer Use | Engine |
| ↳ *Desktop provider credentials and CU model preflight* — **Implemented, renderer-Measured 2026-08-11; activation and live two-step route verified 2026-08-18; send completion Target** | A typed model ID or loading spinner is not proof that an agent can see screenshots or call tools | Desktop stores provider secrets behind main-process Keychain-backed encryption, gives catalogue requests a visible bounded failure, keeps provider setup reachable when discovery fails, and holds Control Mac until a served curated Work row plus a served screenshot-capable route are read back. The catalogue keeps one row per model with many-to-many slot recommendations; preflight validates requested slot membership, and `avoidAutoSelect` remains an automatic-selection policy rather than a ban on the user's explicit choice. A 2026-08-18 Messages run exposed that the app's compact execution contract reached the engine but the persona dropped AgentLoop's `requireTool`/tool allow-list/skip-repo-map options; the handoff now isolates and requires `mcp__bimax-mac__mac_control`, suppresses pre-tool refusal prose, stops honestly after bounded activation failures, and skips coding self-review for CU. In the installed app, Step 3.7 then invoked the native tool, opened Messages in 7.9s and selected the requested Mom conversation in 4.6s; the run was deliberately interrupted before typing or sending, and the composer was independently observed blank. A fresh approved safe-contact send end state remains Target | Desktop / Engine |
| No durable outcome/task contract | Models can forget completion criteria after compaction/failover | Persisted outcome, constraints, checks, budgets, and revisions | Engine protocol |
| ~~Mac receipt inspector is implemented; cross-lane final receipt remains incomplete~~ — **Implemented, locally Measured 2026-08-09; packaged-native mutation contract hardened 2026-08-22** | Rivals show tools/diffs; Bimax needs a stronger proof surface | The Receipt lane links claims to evidence across both lanes and refuses completion after failed, stale, or takeover-refused work. CU Phase 2 now also prevents the packaged-native logical adapter from producing that evidence falsely: each accepted mutation carries a typed condition, exact target/window binding, fresh read-back and delivery/focus truth; performed-only and stop-result mutants fail. Accepted physical/menu/visual-recovery/programmatic adapter paths and live X01 remain Target | Shared/Desktop |
| Background Mac operation is package-component proven locally; the pause journey now has a UI | Earlier demo stole focus and felt much slower than ChatGPT CU | M02 fixture/grader is **Implemented, locally Measured 2026-08-09** at 9/9 through the arm64 bundle's service. The **user-facing pause/takeover/resume control is Implemented and locally Measured**: main owns the latch, the provider mirrors it read-only and fails closed, and J5 grades the visible end state while `takeover.guard.test.ts` grades that nothing crosses the bridge. Clean-machine remains Target | Desktop/native |
| Exact-window background Live Target and semantic-first interaction — **Implemented, locally package-Measured 2026-08-20; packaged live-app journey Target** | Users should remain in Bimax and see the controlled app continuously without normal semantic actions stealing focus | The nonactivating ScreenCaptureKit window helper defaults on and is staged beside the bundled provider. General, observation-specific AX readiness; editable-only typing; Menu command intent; visual eligibility for semantically absent content; and background Menu foreground-invariance are package-fixture measured with no per-app production branch. Product-ready evidence still requires a continuous-frame/frontmost live-app journey and honest foreground escalation proof | Desktop/native |
| ~~Physical-input path is end-state-unverified~~ — **locally Measured 2026-08-09** | `CGEvent.postToPid` was correctly falsified instead of trusted | Approved HID/WindowServer typing changed the exact live fixture target, with receipt and independent effect read-back; targeted events stay unadvertised | Native |
| ~~Visual capture path is red on the current local machine~~ — **locally Measured 2026-08-09** | The old grader selected a 33-pixel auxiliary window; a suspended stream also needed a bounded fallback | Exact visible-window stream produced complete 1120×984 frames; macOS 14+ one-shot fallback is implemented | Native/Desktop |
| Crash recovery has a renderer journey; the live kill/resume journey is still open | Long tasks are table stakes | J3 proves the app STATES a crashed engine, offers Try again / Start safely / Restore last task, and restores the thread and its review evidence — the recovery banner existed since Phase 2 but had no consumer, so a crashed engine previously produced a silently dead task surface. Killing a real engine/app mid-task (C04) remains Target | Shared |
| Public install/update trust has a local manual-alpha path; publication is blocked | A beautiful app that Gatekeeper/TCC distrusts is not a product | Arm64 candidate has exact DMG + 294-entry app manifest, prominent unsigned/unnotarized UI/docs, mutation rejection, rollback installer and regrant warning. Public v1.1.0 engine URL is 404; clean-Mac/publication remain Target **2026-09-29:** the manual-alpha manifest/installer scripts and `phase7-local-gate.sh` were retired to `~/Developer/bimax-archive` — no npm script produced the manifest any more and the gate called three missing npm scripts. Local installs use `app/scripts/build-local-mac.sh`; there is no public Desktop channel, so this row stays blocked | Release |
| ↳ *in-app build and component identity* — **Implemented, locally Measured 2026-08-09** | "Exact in-app build/service hashes" is a manual-alpha distribution requirement | Trust Center measures app executable plus exact resolver-selected engine/provider/XPC/bridge/helper SHA-256 and real codesign/Gatekeeper/notarization state. Candidate is truthfully ad-hoc/unnotarized; stable identity remains Target | Desktop / Release |
| ↳ *live permission truth and add-by-drag guidance* — **Implemented; locally Measured through 2026-08-23** | A stale green tick, false red state, or decorative drag affordance makes the safety surface untrustworthy | Trust Center uses a newly spawned bundled helper for fresh host Accessibility/Screen Recording truth, carries `helper` versus `in-process` provenance through IPC, renders an explicit checking state before the first answer, and offers restart only for the degraded in-process fallback. On 2026-08-23, a second changed build under the stable local certificate requirement preserved host 2/2 and both separately owned XPC grants at the same approved exact hash. The same run repaired the packaged provider descriptor's missing native-routing opt-in and confirmed the corrected flag on the live provider process. Host and native-service identities remain separate. The real native bundle drag, deterministic icon, prompt-safe handoff/return, Full Disk and Microphone behavior remain as previously measured. Final `ai.bimax.app` clean-Mac deny/grant/revoke/regrant and a model-backed real-app end-state remain Target | Desktop/native |
| ↳ *app-owned CU approval handoff* — **Implemented and locally Measured 2026-08-13** | Repeating a generic destructive-tool prompt for every Mac action makes the app lane unusable; broadly suppressing prompts would erase trust boundaries | An explicit Control Mac submission creates a task-scoped token that auto-answers only the exact `mcp__bimax-mac__mac_control` approval question. Taint warnings, other MCP providers and non-Mac tasks still surface normally. Two consecutive installed app runs reached the provider and completed open/focus operations without a visible Allow modal; engine logs recorded both internal approvals. Stronger mutation/end-state proof remains Target | Desktop/Engine |
| ↳ *Accessibility regrant loop after local rebuild* — **Implemented and locally Measured across one changed local-certificate update 2026-08-23** | An old Bimax row can remain visibly On after a new ad-hoc signature while a launch-cached `AXIsProcessTrusted` answer stays false, making setup look like an app loop | The bundled desktop helper remains authoritative for fresh truth. The local build now prefers the existing `Bimax Local Code Signing` certificate, whose certificate-root-and-identifier designated requirement was identical across two changed probe binaries; the native CU service deliberately remains ad-hoc and exact-hash approved. The next changed installed build preserved host 2/2 and both service grants Allowed with no regrant. Developer ID/notarized update persistence remains the stable-release Target | Desktop / Release |
| ~~Native CU artifacts were staged but not source-reproducible in this checkout~~ — **Implemented, locally Measured 2026-08-27** | Ad-hoc re-signing an existing service is not the same as rebuilding an owned native capability | The Swift bridge/focus/service seams and Desktop helper source are restored and rebuilt from this checkout as one generation. The native harness passes 60/60; Security.framework peer-requirement mutants pass; and the signed arm64 app proves its real bridge-to-XPC topology in the package gate. Earlier packaged semantic/physical/visual/stop/M02 conformance remains 11/11. The temporary app is locally signed but not Developer ID/notarized, so clean-Mac persistence remains Target | Desktop/native |
| ↳ *unsigned local CU service approval* — **Implemented, locally Measured 2026-08-11** | Manual alpha has no Developer ID identity, but a blanket unsigned bypass would erase the service boundary | The in-app bridge probes the sealed service, displays its full Code Directory hash, accepts only that exact re-probed hash, persists/revokes the local decision, and re-runs the service handshake. It explicitly does not claim builder provenance or bypass TCC. 17 targeted trust tests and J10 pass; Developer ID remains Target | Desktop / Release |

## P1 — table stakes before stable

| Gap | Competitive baseline | Required result |
|---|---|---|
| Agent Skills standard and discovery UX | Hermes/OpenCode/Codex/Claude/Zed | Compatible SKILL.md loading, permission scopes, cache-safe refresh, manager UI |
| Narrow hooks/plugin boundary | Hermes/Codex/Claude/OpenCode | Lifecycle hooks with concrete consumers; no universal speculative framework |
| First-class review scopes | Codex/Cursor/Hermes/Zed | Last turn, uncommitted, staged, branch; line comments and safe revert/stage |
| Worktree task handoff | Codex/Zed/Cursor | Local ↔ isolated continuation preserving thread and git state |
| Visible subagent steering | Codex/Claude/Cursor | Inspect, message, interrupt, and close without transcript confusion |
| Goal controls | OpenAI/Claude | Pause, resume, edit success criteria, status recap, bounded continuation. Phase 5 landed the task's one state, plan progress, Stop and the Mac pause/resume; editing success criteria and bounded continuation remain Target |
| Browser-first testing | OpenAI/Cursor/Hermes | Web tasks use structured browser before generic Mac clicks; artifacts attached |
| Context/prompt cache discipline | Hermes/Codex | Content-addressed fragments, diff updates, cache metrics, safe compaction |
| Semantic code search over the repo | Cursor (syntactic chunks + embeddings, Merkle sync); Cody (keyword ∥ embeddings, reranked); Claude Code / Codex (grep-class only, by design) | **Implemented; local regression journey verified 2026-08-17; not yet Measured**: symbol-shaped contextual chunks, local FTS5/BM25, optional int8 dense scan, RRF, optional reranking, graph expansion, project-scoped indexes, active-space migration, explicit dense abstention, and bounded incremental sync. First-launch/restart persistence, Bun statement iteration, refused-write manifest integrity, exact long-chunk identifiers, project switching, and model-space backfill are pinned by `R02_RETRIEVAL_TRUTH.md`. Local lexical indexing is default; remote source embeddings/reranking require explicit consent (`codeIndexRemoteEmbeddings` or `BIMAX_CODE_INDEX_REMOTE=1`). The 4,000-chunk RAM ledger and 28-query stand-in corpus are engineering fixtures only, not preserved live-provider or rival quality proof. **Target**: a passing immutable artifact from `scripts/live-retrieval-run.ts`, then a like-for-like rival head-to-head journey. |
| Long-term memory recall in the turn | Claude/Codex session-memory patterns | **Implemented; offline fixture results are not yet Measured under this pack's preserved-run definition**: one store, chunk → BM25 ∥ dense → reciprocal rank fusion → cross-encoder rerank, with per-stage null degradation reported by `lastSearchMode()` and recall guards against stale-block injection. Historical labelled fake-transport figures were lexical 0.80 recall@3 / 0.767 MRR, hybrid 1.00 / 0.844, and reranked 0.93 / 0.933. Record 95 rechecks the current corpus against frozen starting and updated source: both report lexical 0.80 / 0.733, hybrid 1.00 / 0.844, and reranked 1.00 / 0.900; these remain simulated regression figures, not live quality claims. Persona recall, AgentLoop auto-recall, and subagent workers share the configured hybrid store; tag scopes prevent duplicate injection; writes deduplicate only with corroborated signals; multiple coalesced recency updates survive reload; model and dimension changes invalidate stale spaces. `/retrieval` probes the live memory space and backfills missing vectors. The first Desktop context bridge now gives a CU turn the read-only `MemoryQueryTool` and `CodeSearchTool` beside its required app-owned `mac_control`, while the schema/prompt allow-list excludes shell, writes, coding mutation and third-party CU; the required-tool gate still prevents retrieval-only narration from completing an operation. **Target**: preserve an assertion-based provider run, exercise a live memory-informed CU journey, and broaden the quality corpus before upgrading to Measured. |
| Programmatic bounded tool calls | Hermes/OpenAI model tooling | **Partly Implemented, 2026-09-10:** deferred read-only ToolWorkflowTool with dependency graphs, result bindings, nested guards, bounded previews and interruption draining ([record 41](../41_TOOL_WORKFLOW_RECORD.md)). Actual-byte/directory evidence, stale descendant invalidation and scoped selective refresh extend it in [record 42](../42_WORKFLOW_EVIDENCE_RECORD.md). Continuous watching, test/patch claim integration, arbitrary-code sandbox, durable resume, structured search outputs and live model-tier qualification remain Target |
| ACP support | Zed/Hermes/OpenCode ecosystem | Bimax Terminal usable as external agent without copying engine into the host |
| Always-allowed Mac apps | ChatGPT Computer Use documents a revocable always-allowed list | Named capability grants that survive a task, visible and revocable in Trust Center. Phase 5 deliberately shipped no UI for this because the capability does not exist |
| Diagnostics export — **Implemented, locally Measured 2026-08-09** | Mature desktop products | Trust Center writes a user-chosen local allowlisted JSON with build/signature/hash/permission and bounded crash metadata; paths, source/file contents, transcripts, secrets/env, raw logs and crash tails are omitted. Fresh packaged UI journey remains Target |

## P2 — differentiation after stable foundations

| Capability | Why it can win | Gate |
|---|---|---|
| Cross-lane tasks | One request edits code, runs it, operates app, proves outcome | Three real-app fixtures with code + Mac receipts |
| Model-normalized router | Best verified route per task class, not vendor default | Offline A/B replay plus live canary without config mutation |
| Workflow record/replay | Turn successful Mac flows into inspectable deterministic skills | Replay on changed window state without stale coordinates |
| Evidence-aware review | Reviewer sees claim → evidence links, not only diff | Findings cite fresh receipt/test/action object |
| Private local eval lab | Continuous failure corpus becomes harness advantage | Same task across model tiers, builds, and executor paths |
| Optional remote worker | Long jobs can leave the laptop later | Local semantics preserved; explicit data/secret boundary |
| Contextual Task Guard (section 28) | Bimax can compare agent/toolchain behavior with the actual task and project | S28-A/B/C landed 2026-08-09: causal receipts across every Bimax-owned subsystem, deterministic Layer A/B/C floors, drift detection that rescans after overflow and never infers an actor, and reversible correction where an unestablished postcondition rolls back. S28-01–09 and S28-11 pass as deterministic fixtures. S28-10 and S28-12 remain open — no labeled corpus, so no false-positive or overhead budget is measured, and no fresh-Mac run exists |
| Verified capability ecosystem (section 29) | Modular environments without turning plugins into an unbounded attack surface | S29-A/B and S29-C are **Implemented locally**: manifest, one-rung graph, non-executing inventory, skill/MCP authority separation, TUF-shaped metadata, bounded staging, byte-exact rollback, opaque path handles and a Desktop-owned out-of-process digest-bound worker. Runtime composition landed 2026-08-10. Open: a real signing key/catalog operator, promoted executable pack and clean-Mac activation gates |
| ML Alchemist (section 29) | Apple-silicon-focused model research through deployment with evidence | Named isolated MLX/Core ML workflows and baseline/candidate quality, behavior, device, latency, memory, size, energy and export-integrity gates are **Implemented locally**. CU Phase 7 now adds Foundation Models/FastVLM capability admission, non-authorizing high-risk rehearsal and consent/redaction/license/corpus gates. Real workers, packages, models, device measurements and training remain Target |
| CU governor safety floor (engine side) | Every CU-capable rival gates acting behind approvals | **Repaired 2026-08-18**: the 2026-08-15 corruption-recovery commit (f7caa05) silently deleted the governor's entire CU machinery — sensitive-target hard deny (credential managers, system security, wallets), COMPUTER_CONTROL handling in plan-block and Layer-4, the high-impact exemption from blanket allow rules, and the session-grant API — leaving COMPUTER_CONTROL approvals UNPROMPTED in every mode except strict, one commit after the Desktop's consent channel was literally named 'engine-governor'. Restored verbatim from pre-regression 398f5b8 and pinned by the reinstated computer.use.safety.test.ts (15 tests). Still Target: Desktop-owned named capability grants that survive a task, visible and revocable in Trust Center (the session grants restored here are session-scoped by design) |
| CU code health + real-task qualification (Desktop) | Rivals qualify CU on real apps with receipts | **Desktop suites green in the real macOS environment 2026-08-27**: 102/102 suites, **1167/1167 tests**, including signed-handshake mutants, isolated takeover loopback, late-provider authenticated-plan binding and truthful blocked-action receipts. The live Messages failure was first traced to plan creation depending on ToolRegistry timing; explicit CU turns now bind authority before model execution even if the Desktop provider registers or reconnects during the turn. A later no-reply run proved the visible Step 3.7 selection was being silently healed to Nemotron before a 120-second first-token hang. The Desktop engine contract then pinned Work, Quick, Vision and worker routes to the exact model family, refused automatic healing/failover and model-setting persistence, and surfaced a failed strict provider attempt after a 45-second first-token ceiling. A subsequent 12-round Messages trace exposed a second implementation defect: the prompt advertised `focus`, but packaged `launch_app` was background-only and the logical adapter rejected `focus`; native receipts also leaked a structured app identity as `[object Object]`, while alternating stopped actions evaded the identical-call loop detector. The Electron-owned authenticated focus broker is now forwarded only to the Desktop provider, exposed as an exact-PID approved/verified capability, and composed with foreground open/focus plus fresh exact-window observation. The app prompt is limited to actual packaged verbs, native app identity is rendered as scalar text, and a terminal native stop forces an answer-only model round while named snapshot/selector recoveries remain available. Focused regression suites pass (14 engine loop tests and 112 Desktop/native/renderer tests). On 2026-08-28, three authenticated NVIDIA chat shapes returned HTTP 410 with an explicit Step 3.7 end-of-life time and NVIDIA's authenticated model list contained no StepFun id. A temporary provider-continuity build added direct StepFun/OpenRouter routes and passed focused routing plus local package/signature checks; it did not establish a successful model answer or real-app completion. **2026-08-29 current state:** an authenticated NVIDIA `/models` request listed 83 ids including `moonshotai/kimi-k3` and no StepFun id. StepFun has been removed from active provider/default routing. Desktop now defaults Work and Vision to Kimi K3 and Quick to plain Mistral 7B while keeping all slots user-configurable. One unique curated row can recommend a model in several slots; slot recommendations carry tags, parameter scale and release date (or an explicit publisher-unknown state), while Browse all and search expose the complete live provider inventory. Kimi's required `reasoning_content` replay is implemented without persisting ordinary hidden thinking. Focused catalogue/config/capability and Desktop picker/runtime tests pass 119/119; root TypeScript and Desktop production builds plus protocol generation/mirror checks pass. A bounded Kimi K3 completion/stream probe produced no payload within 60 seconds on this key, so live answer latency, tool fidelity, broad real-app journeys, approved safe-contact send completion and clean-Mac TCC evidence remain Target. No real message was sent. |
| Measured adaptive runtime/rendering (sections 27/29) | Preserve interaction while using device state intelligently | One bounded background-concurrency canary plus signal replay is **Implemented locally**; rendering stays shadow except Reduce Motion. Supported-device energy/frame matrix remains Target |

Local installed-build update, 2026-08-29: the stale `/Applications/Bimax.app` was preserved as a
recoverable temporary backup and replaced with the rebuilt arm64 manual-alpha bundle. Signature and
Desktop package gates pass against the installed path. Fresh UI inspection shows 83 unique NVIDIA
models served, Quick using the plain Mistral 7B default, Vision using Kimi K3, multi-slot
recommendations with metadata, a bottom-of-list Browse all control, and a Quick search that finds
the heavy GPT-OSS 120B route without promoting it as a fast recommendation. Work preserves the
owner's existing DeepSeek selection, proving the former Desktop lock is gone. This closes the
stale-package/display and picker-mechanism gaps only; healthy repeated model answers, real-app
Computer Use qualification, notarized distribution and clean-Mac gates remain Target.

## Deliberate no through stable v1

| Feature | Decision |
|---|---|
| Dozens of messaging gateways | Deliberate no; integrate later via MCP/plugins if demanded |
| Voice/wake word/TTS marketplace | Deliberate no |
| Image-generation catalog | Deliberate no |
| Many memory-provider plugins | Deliberate no; ship one inspectable memory contract first |
| Greenfield code-editor engine | Deliberate no; compose Bimax's integrated IDE from current CodeMirror/xterm/git/review/task surfaces and retain editor handoff/ACP |
| User-selectable AX/OCR/physical modes | Deliberate no in normal UX; Diagnostics can force paths for testing. Phase 5 keeps executor/mechanism vocabulary inside a per-action Details disclosure in the Live Target and the transcript |
| “100% arbitrary computer use” claim | Deliberate no; publish denominators and confidence |

## Old claims that require revalidation

The following may exist in code but cannot be used as current competitive claims until their journey
passes `06_HEAD_TO_HEAD_EVALS.md`:

- “verified end-to-end” Swarm;
- “unique” Council;
- safe self-evolution;
- self-healing until green;
- provider failover through a long autonomous run;
- code-graph accuracy;
- worktree isolation “never touches your branch”;
- full checkpoint/rewind safety;
- arbitrary computer-use success.

This is not a judgment that they are fake. It separates implementation history from current
product evidence after a major architecture split.

## Historical learning-loop census — 2026-09-09

**Partial / Implemented and locally verified**, not a closed learning loop. Record
[`35_LEARNING_LOOP_MEASUREMENT_RECORD.md`](../35_LEARNING_LOOP_MEASUREMENT_RECORD.md) preserves
the actual 59,454-span census: 16,303 observational trace episodes, zero attributable correctness
outcomes, all 388 claims expired unverified, zero policy assignments and no measurable holdout
effect or calibration improvement. These are not replayable episodes and are not admitted to the
existing tuner/replay engines. Scope-aware mining, idempotent disk-backed storage and a guarded
holdout interval API exist; joint live policy/episode identity, verifier provenance, production
traffic, causal baseline isolation and behavioral benefit remain **Target**. No Product-ready or
Win status is assigned. The epistemic red-evidence command-path fallback was removed to match its
stated no-file/no-settlement rule. See the preserved tests, mutants, raw corpus hashes and limits.

## Live epistemic sensor — 2026-09-09

**Implemented and locally verified, bounded:** [record 36](../36_LIVE_LEARNING_HANDOFF.md) now
supersedes the prior zero-resolution observation for fresh controlled data. The normal AgentLoop
observer emits canonical mutation scope and completed command outcomes, persists the epistemic
transition and records linked ledger events. Source and bundled real-tool proofs each resolve one
claim while refusing red output naming no file. Strict attribution: 1/1 claims, 1/10 spans per run;
74 focused tests and three live-path mutants. The mined archive remains unused. Background
completions, representative/live-model quality and policy effects remain Target; no Product-ready
or Win claim. See preserved data and explicit limits in record 36.

## Background epistemic completion — 2026-09-09

**Implemented and locally verified:** [record 37](../37_BACKGROUND_LEARNING_RECORD.md) connects
AgentLoop background Bash completion to captured claim IDs and exact diagnostic scope. Named failure
resolves one claim; launch, no-file failure, cancellation and changed-file probes resolve none.
Five reopened SQLite proofs, 81 focused tests and two real-path mutants are preserved. Atomic
snapshot replacement and the known AgentLoop lint error are also addressed. Detached background
spans do not bypass the strict tree attributor. Green positive scope, retry/restart identity,
concurrent/power-loss durability and policy-effect measurement remain Target.

### Desktop visual iteration — 2026-09-10

**Implemented:** task/project welcome atmosphere, action-card motion, compact split-pane treatment,
and a composer Send/Stop column. Typecheck/build and 26 composer tests pass; local browser input
and installed-app launch/files checks are recorded in `../44_DESKTOP_VISUAL_REFRESH_RECORD.md`.
**Target / unmeasured:** visual usability study, rendering/energy budgets, full U01 and live-model
release journeys. No competitive Win or Product-ready status is inferred from this visual refresh.


## RAG and context evidence contracts — 2026-09-14

[Record 47](../47_RAG_AND_CONTEXT_COMPILER_UPGRADE.md) records eight reproduced synthetic
limitations: metadata-only freshness, scoped-candidate starvation/path boundary, lost matching
memory span, durable stale recall, context-budget overflow, graph-cache invalidation, non-Latin
lexical loss, and numeric compression loss. These are local audit observations, not a measured
prevalence or live quality score. Existing six focused suites passed 56 tests.

**Target:** repair those contracts, then introduce shared versioned evidence, dependency-driven
context repair, budgeted evidence selection, continuation/residency state, and bounded evidence
queries. Hybrid retrieval, reranking, graph context, document provenance, numeric FactStore, and
outcome contracts already exist and should be extended. No runtime fix is claimed by this report;
R02, mutation-qualified end states, and applicable release gates remain outstanding.


## Context qualification audit — 2026-09-14

The preceding RAG entry is the pre-implementation observation. Record 50 and backlog 48 subsequently
recorded C0/C1 implementation. [Audit 51](../51_CONTEXT_UPGRADE_AUDIT.md) now qualifies that status:
25 existing tests pass and 26/33 benchmark grades reproduce, but legacy version adoption, concurrent
version binding, dependency lifetime/identity, archive handling and independent grading still need
repair. Eleven reproduced findings and two source-based risks are separated in the audit. C0/C1
are not fully qualified; live R02 and Product-ready remain Target. No competitive Win is claimed.

[Record 52](../52_NOVEL_FEATURE_RECOMMENDATIONS.md) adds ten ranked research proposals with narrow
contracts, existing-backlog distinctions and falsifiers. These are Target recommendations, not new
implemented capabilities or an automatic expansion of the committed build sequence.


## Reranking reality — 2026-09-25

[Record 61](../61_CONTEXT_RERANK_AND_CU_PLAN.md): the "reranked" figures above come from a stand-in cross-encoder in
unit tests. In use, no search was reranked — the live rerank function answers 404 and keyless installs have none. An
on-device reranker is **Implemented, off by default** (`BIMAX_LOCAL_RERANK=1`); quality is **not Measured** beyond a
15-query set, and its ~240 MB cost is why it is off. **Target:** a completed SciFact (or R02 live) comparison, one
model per process, before it is turned on.


## Providers, key pool and MCP — 2026-09-28

[Record 62](../62_PROVIDERS_KEYS_MCP_AND_BUGFIX_RECORD.md). **Implemented, locally tested with mutants:** every provider
selectable with a pool of keys in the app; one per-key request ledger shared by every engine on the Mac, hybrid round
robin under each key's requests/min; provider-safe tool names/schemas with a 128-tool cap; GPT-6's tools-without-reasoning
rule; Gemini thought-signature echo; MCP OAuth sign-in, VS Code/Windsurf/Gemini CLI config shapes, `${VAR}` secrets,
`tools/list_changed`, resources, roots. The P0 row "No provider capability conformance suite" is **partly addressed**
(wire-level compatibility) and stays **Target** for live probes. **Target:** live runs on OpenAI/Anthropic/Google/DeepSeek/
OpenRouter, a native Anthropic Messages adapter, cross-provider failover, throughput measured under real 429s, OAuth
against a real hosted server.

### Rich chat and retained output workspace — 2026-10-19

Record [103](../103_RICH_CHAT_AND_OUTPUT_WORKSPACE.md) implements optional rich presentation parts,
configuration notices outside task progress, streaming Markdown/math/diagrams, Desktop-owned
immutable text outputs, editing/charts/tables/forms, offline HTML/React guests and a restricted MCP
Apps host. Local filesystem/browser/Electron end states and assertion-caught faults scope Measured.
Complete binary-output O01, automatic file registration, installed performance/accessibility,
minimum/balanced/frontier generation, broader MCP interoperability, release and Win remain Target.

## Phone runtime compatibility — 2026-10-24 SDK-58 follow-up

The owner observed SDK-58 incompatibility and Expo Go/CLI account mismatch on the physical iPhone.
The project now uses SDK 58 with one resolved native runtime; Doctor 20/20, full mobile checks,
real development/Hermes bundles, cross-repo and installed pairing fixtures pass. A resolved-runtime
guard precedes npm check. The Mac build remains installed with its prior bundle backed up.
Expo CLI browser authentication must use the same `sid7vish` account as Expo Go; no auth bypass is
introduced. Successful physical login/pairing, native permissions and Expo-Go Face ID remain open.
See record 105 and its SDK-58 evidence for observed end states and retained failed attempts.

## Mobile account availability — 2026-10-24, record 106

Owner-observed Google/Safari failure is traced to an inactive configured Auth project and an
unsupported Expo Go OAuth path. Record 106 resumes the same existing Free project and adds bounded
in-app availability, no unsupported browser launch, and session-checked callbacks. No local auth
bypass is introduced. Health, local tests and actual email/provider/phone outcomes remain separate
qualification dimensions; see the service end-state receipt before claiming live recovery.

### Desktop long conversation performance — 2026-12-06

The [signed concurrent-project follow-up](../119_HISTORY_LIMIT_AND_RECOVERY.md#signed-desktop-performance-with-concurrent-projects--2026-12-08)
covers Desktop rendering while three engines work, idle engine release and
restored chat content. Sustained workloads with build subprocesses, first launch
on a clean Mac and public release qualification remain Target.

The [Desktop chat follow-up](../119_HISTORY_LIMIT_AND_RECOVERY.md#desktop-chat-following-and-timeline-updates--2026-12-08)
qualifies bottom following, table scroll with Outputs open and checkpoint-driven
timeline updates in the local signed package.

**Implemented** in [record 119](../119_HISTORY_LIMIT_AND_RECOVERY.md). Conversation discovery
runs off Electron main. Large chat selection loads collapsed reasoning on demand. Incremental
saves preserve the existing transcript base. Crash/provider qualification across R01, aggregate
history memory budgets and in-app history above 32 MiB remain Target or unmeasured.


**Startup follow-up** in [record 119](../119_HISTORY_LIMIT_AND_RECOVERY.md#startup-critical-path-follow-up--2026-12-06).
Optional renderer surfaces load on demand. The installed fixture measured a smaller entry and
faster warm window mounting while preserving long-history and input identity. Signed first-launch
latency before renderer navigation and clean-Mac qualification remain unmeasured/Target.


**Measured** one same-Mac local signed update with an unchanged, reused Electron runtime
in [record 119](../119_HISTORY_LIMIT_AND_RECOVERY.md#first-launch-after-a-signed-local-update--2026-12-06).
The prior framework's signed bytes were reused under the same local certificate. A fresh
or changed Electron runtime and Apple-notarized clean-Mac distribution remain Target.


### Durable project runs — 2026-12-06

[Record 121](../121_CLEAN_CHECKOUT_AND_DIRTY_REPO_RECOVERY.md#durable-run-checkpoints-and-timeline--2026-12-06)
implements tool-start and result checkpoints with Resume, Stop and Review for the latest supported
repository turn. Resume reconciles already recorded effects; unknown or unfinished effects require
a new instruction. Automatic continuation and the rest of R01 remain Target.


[Unfinished verification recovery](../121_CLEAN_CHECKOUT_AND_DIRTY_REPO_RECOVERY.md#resume-unfinished-verification-after-an-app-crash--2026-12-07)
adds an independent live-command receipt and guarded continuation before a first check. Bimax
keeps unknown or untracked effects in Review. Arbitrary interrupted tools, cross-model failover and
the rest of R01 remain Target.

[Retry after verification process death](../121_CLEAN_CHECKOUT_AND_DIRTY_REPO_RECOVERY.md#resume-a-killed-verification-process--2026-12-07)
allows Resume to run the exact interrupted foreground check when the supervisor has a confirmed
death receipt and completed edits match disk. The retry goes through shell approval, retains
attempt lineage, and sends no model request. Missing receipts and arbitrary side effects remain Target.

[Mac restart recovery](../121_CLEAN_CHECKOUT_AND_DIRTY_REPO_RECOVERY.md#recover-verification-across-a-mac-restart--2026-12-07)
records the boot session and persists a launch gate. Signed-app simulations measured confirmed
retry, durable exit reuse and Review for an unknown command. A physical Mac restart, abrupt power
loss and general R01 remain Target.
