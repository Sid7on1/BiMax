# Welcome screen and first verified task

## Simplified Welcome — 2026-12-10

Welcome opens or resumes work with one primary action and a compact recent
project list. Workspace owns activity and Artifacts. Settings owns account
details and the quick task lesson. The sample, counters, and pre-project draft
below describe the earlier Welcome design. New project chats start empty.

The installed signed arm64 build restored the same account and opened Welcome.
Live Settings showed the four groups, the saved provider key summary, Account,
and Keyboard Shortcuts. Closed-profile hashes matched across the swap, and all
200 saved chats and local settings matched after relaunch. [Install receipt](evidence/2026-12-10-installed-welcome-settings.json).

## New-project composer follow-up

Welcome starts with an empty optional draft. The project picker transfers
text the user wrote once, to the new chat for the selected folder. The
composer no longer shows an absolute folder path. The original design and
verification below record the earlier prefilled draft and path row.

## Checkpoint-backed recovery and provider access

In a signed fixture containing 26 saved conversations, the prior build chose
Resume Mission and showed 25 more attention entries. The updated build chose
Continue Project with zero attention entries. A separate saved repair with a
matching checkpoint resumed and adopted its recorded passing check without
repeating the edit, the check, or a model call.

A loopback provider returned HTTP 403 on the selected model. The signed app
made one attempt, displayed Open Providers, and retained the selected model.
An explicit second send after the fixture restored access succeeded on the
same model. Reopening kept each message and notice once. Saved errors in the
previous format also expose Open Providers. Live account entitlements were
outside this check.
[Measured results](evidence/2026-12-08-home-recovery-and-provider-access.json).

### Local update with an existing profile

The locally signed arm64 bundle replaced the previous installation with the
same designated signing requirement. All 995 audited profile and engine
entries matched across the replacement. All 202 protected entries, including
169 saved conversation snapshots and both settings files, also matched after
launch. The installed Home accessibility tree showed Continue Project,
recent projects, and no Needs Attention or Resume action on this profile.
The previous signed bundle was retained for rollback. This is an existing
Mac update check, with clean-Mac and wider distribution qualification separate.

## Audit and metric

The signed welcome screen groups navigation and fits the minimum window. Its
large Open Project panel still dominates when an existing run needs a decision.
First launch gives a folder picker and shortcut lesson, then leaves the intent
for the next screen. The project list exposes available folders but carries no
verified result. Home has no local proof to show a first-time user who has yet
to configure a model.

Use **saved verified missions** as the visible number. Count the most recent
checkpoint per saved project chat only when its identity matches that chat and
its selected verification command actually finished successfully. Add the one
saved sample verification when it passes. The count covers the receipts that
Home can inspect today. It measures stock on the device and provides a specific
local milestone to reach. A cohort conversion rate remains a future measurement.

## Layout comparison

1. **Keep the launch dashboard.** A large folder-picker panel with activity below
   it makes first launch easy. Returning work stays visually secondary even when
   it is blocked on a decision. Its connection to the first verified result is weak.
2. **Put a universal prompt in the center.** A compose-first screen invites intent.
   It requires choosing a folder before sending, and an approval already waiting
   becomes hard to discover. A single composer becomes an extra stop for returning work.
3. **One task to advance, with supporting lists.** The main action follows saved
   evidence in order of approval, Resume, active work and the most recent usable
   project. A first-time visitor can edit a proposed check in their words, open
   a folder, or try an offline sample. A verified result has a stated source.
   Choose this layout to shorten the path to the next verifiable outcome in each state.

## Screen plan before implementation

| State | Intent and default primary action | Secondary and detail placement | Feedback and focus |
| --- | --- | --- | --- |
| First launch, no project or history | Open Project with an editable documented-check draft ready. It carries the user's goal into the selected conversation. | A sample check offers a one-tap populated task and exact local read scope. Quick task, Workspace and Outputs use the existing destinations. No profile or model questionnaire. | Show the actual draft and zero saved verifications. The heading announces Home, then Tab reaches the primary button. The draft is editable and empty drafts can still open a project. |
| Returning with recent projects | Continue the latest available project. Prefer its saved conversation when the thread list identifies one. | Other projects appear as dense rows. Remaining work, history, and proof stay in Workspace or the selected conversation. | Opening and failure use inline status. The promoted action is the first keyboard stop. The folder picker remains available. |
| Returning with active work | View the active run, prioritizing an approval or a recoverable run when one exists. | Grouped activity stays below and outside the accent treatment. The detailed run belongs to the selected conversation. | Use current thread status broadcasts. Opening an active run never calls Resume. |
| Approval waiting | Review the exact approval for the visible task so it can move forward. | The actual command, scope and decision remain on the in-chat approval card. | Opening the chat transfers focus to its existing surface. It never approves a request. |
| Resume ready | Resume the project task when the latest matching checkpoint has recorded work or an exact interrupted check. | Evidence, unsupported recovery and other projects remain accessible. Ordinary interrupted conversations stay in Workspace history. | A checkpoint that changes after Home renders goes to Review. Home never selects another run by fallback. |
| No recent projects | Open Project, or continue existing work if a live thread is available. | Offer the populated sample route in the empty project section. A saved proof remains visible after the sample completes. | Distinguish loading, empty, and unavailable lists. Give the user Open Project in each state. |
| Recent folder moved or missing | Continue the next valid item or use Open Project to locate the moved folder. | Remove the stale recent row from the displayed list. Keep its saved chat intact. | Name the missing path. Move focus to the new primary action if the pressed row disappears. |
| Folder picker cancelled | Keep the same default action and editable draft. | Keep Workspace, Outputs and sample available. | Cancel generates no error, no new task and no retained permission. Restore focus to the caller. |
| Quick task fails | Keep the task already promoted as primary. Offer the quick task control again and retain Open Project. | The inline alert explains the failed action. | Restore focus to the trigger so it can be retried. |
| Minimum 720 × 480 window | Keep the primary action and its reason visible in the initial viewport. | Use a single vertical flow for dense lists and saved results. Wide windows can put supporting sections side by side. | Standard vertical scroll, visible focus, shared motion preference, and no horizontal scroll. |

## Permission, continuity, and scope

Folder selection is explicit. Present the chosen scope with the editable draft
before sending in the project. Real coding runs retain Bimax's existing tool
and exact-command approvals. The sample runs a fixed bundled check in a freshly
created app-owned folder after the user sees the command and scope. It does not
need a provider, user files, Computer Use, or a notification grant. Bimax can
show the exact alert preview and opt in to completion alerts from active work.
Keep ordinary Home entry free of account, promotion, sharing and payment asks.

Use the current thread library and recent projects for continuity. Credit
indexed project knowledge only when a saved snapshot has a ready graph. Count
saved knowledge separately from passing verification. The saved-facts number
uses the most recent available facts snapshot for each project. A complete count
of every memory store requires a separate read-only aggregate. Workspace
transitions use Bimax navigation and retain the welcome draft and scroll position.
The sample and suggested project check are skippable. A verified sample presents
an editable next check for the user's own folder.

## Before and after

Before, first launch opened the selected folder and left the next request to the
new conversation. The folder picker retained the strongest styling when an
existing project run needed a decision. The redesigned Home carries the edited
request to the selected conversation as an unsent draft. A user without a
configured model can first run the bundled invoice check and see its saved
receipt. Returning work determines the primary action, while existing project
history, approvals, and Review remain the source of detail.

## Playbook checklist

| Rule | Status and scope |
| --- | --- |
| Real work before setup, with a skippable first step | The offline sample runs two local invoice checks. The project route pre-fills an editable task and waits for the normal Send action. |
| One primary action and clear defaults | Promote Open Project, Continue Project, View Run, Review Approval, or Resume Mission. Existing provider and autonomy preferences remain authoritative. |
| Explain permissions at the moment of need | The project picker asks for a folder. The composer repeats the selected path before Send. Existing approval cards own real tool requests and decisions. |
| Contextual, optional alerts | Active work exposes a single-run completion alert with outcome copy. The opt-in is bound to the run identity. Native notification acceptance and delivery need separate qualification. |
| Live state and no misleading rewards | Live run and approval states come from Desktop. Verified missions count a matching finished command with a zero exit and a completed checkpoint. A historical sample receipt is clearly identified. |
| Visible accumulated value | Show the verified count, projects with recorded index readiness, and facts from the latest saved snapshot per project. Counts from other memory stores and lifetime mission totals remain Target. |
| Empty and failed paths stay usable | Empty Home offers the project action and a populated sample. Missing folders leave the list with their path in the alert. Cancellation keeps the draft. Quick-task errors leave the normal project path available. |
| Consistent navigation and density | Reuse the shared Button, Workspace, Outputs, timeline and approval flow. Keep recent folders compact. Return to the prior Home draft and scroll position. |
| No account, email, commercial, or sharing interruption | The welcome flow adds none. Feedback, sharing, and upgrade prompts remain outside this slice. |
| Import and progress history | Surface existing local chats and project evidence. External history import and a full verified-history view remain P1. |
| Visual or motion signature | Keep P2 polish deferred. The screen uses the existing appearance and reduced-motion behavior. |

The [frontend plan](04_FRONTEND_PLAN.md), [architecture](05_TARGET_ARCHITECTURE.md),
[Mac vision](vision/BIMAX_MAC_BUDDY_PRODUCT_VISION.md), [Desktop gates](08_ACCEPTANCE_GATES.md),
[I01](competitive/examples/I01_FRESH_MAC.md), and [X01](competitive/examples/X01_BUILD_RUN_PROVE.md)
guide this work. Full clean-Mac distribution and a fresh hosted-model coding
mission are wider journeys.

## Signed verification

The arm64 package ran with disposable profiles at 720 × 480 and 1,100 × 760.
Light, dark and reduced-motion checks passed. Open Project, Continue Project,
View Run, Review Approval and Resume Mission each had one accent button and
worked with keyboard focus and activation. The real preload and main process handled simulated native
picker outcomes. Cancellation restored focus without opening a conversation.
Selecting a folder carried the edited prompt and exact scope to the composer
without sending it. A failed quick task and a missing recent folder showed
recoverable errors. Workspace preserved the draft and scroll position. Outputs
opened and closed in place.

The invoice sample recorded two real passes and zero provider calls. A broken
copy failed the independent check and the original receipt survived relaunch.
A stored completed checkpoint counted once while a mismatched checkpoint did
not. The signed fixture read one indexed project and three saved facts from
the saved snapshot. A loopback provider exercised a real engine and produced
the transition from working to an approval waiting on the exact conversation.
Resume selected the recorded conversation. The notification preview passed.
Native notification authorization, delivery, and VoiceOver remain unverified.

Desktop typecheck, 1,234 desktop tests, motion tokens, deep signature and
package checks passed. The local end-state grader rejected thirteen altered
observations. [Signed evidence](evidence/2026-12-08-first-verified-mission.json).

## Local update

The verified arm64 package replaced the previous local bundle at
`/Applications/Bimax.app`. The installed ASAR matched the signed test package
and macOS deep signature verification passed. The update preserved 992 checked
profile files and links byte-for-byte across the replacement. After a normal
launch, 221 chat, settings and engine-profile paths still matched. The real
welcome screen loaded the recent projects and saved-work counts. The installer
retained the old bundle for rollback and used the same local signing identity.
Clean-Mac distribution remains Target.
