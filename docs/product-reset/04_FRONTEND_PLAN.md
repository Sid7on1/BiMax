# Frontend plan

## Desktop inspector on launch — 2026-12-06

The right panel starts collapsed, including when reopening a project or conversation with outputs,
review changes or GitHub updates. Open it through Outputs, a file, or another explicit panel command.

The updated arm64 app and engine were installed locally on 2026-12-06 with the existing signing
identity. The package gate passed, 76 packaged build files and the engine matched the current
build, and 922 saved-profile files matched across the closed replacement. The previous bundle
is retained for rollback. The installed notch helper was carried forward after the new helper's
self-test stalled in macOS Vision OCR. The installed process launched and waited for Keychain access
before opening a window. Native window verification is pending. The production renderer fixture
verified that launch leaves the panel collapsed and the Outputs button opens it.


## Explicit workspace/new-chat flow and canvas — record 114

[Record 114](114_WORKSPACE_CHATS_RETRIEVAL_AND_CANVAS.md) makes New context-sensitive: Phone is standalone; Mac opens a folder picker and creates an empty folder-bound conversation. Show folder identity, reset previous transcript/draft owners, and keep the Desktop live/final message layout identical. Phone supports saved Comfortable/Large reading scale with one code toolbar/table frame. Native visual acceptance remains Target.

## Phone preferences and Mac connection — record 112

[Record 112](112_PHONE_PREFERENCES_AND_CONNECTION_SETTINGS.md) supersedes the duplicate Mac chat page: Your Mac is connection settings; Mac chat history stays in the exclusive drawer tab. Persisted reduce-motion/thinking/follow controls affect the shared transcript, with restrained drawer motion and frame-coalesced bridge delivery. Actual native gestures/resources remain Target.

## Phone history navigation and full message presentation — record 111

[Record 111](111_SHARED_MESSAGES_AND_PHONE_DRAWER.md) replaces the phone-only message wrapper with shared Desktop presentation and introduces one searchable source-aware drawer with a Phone/Mac switch and permanent Settings. The actual Desktop thinking indicator now supplies generation words, elapsed time, reasoning controls and loop/motion guards on the phone. Remove the duplicate instruction workflow; preserve Copy, meaningful action review and explicit Stop. Owner-confirmed physical chat delivery is separate from the new drawer visual/gesture gate.

## Trusted phone interaction — record 110, 2026-10-25

[Record 110](110_TRUSTED_PHONE_LIVE_CONNECTION.md) supersedes the ordinary-operation consent/banner policy below: pair once, follow/reply live, review tool actions on the phone and retain a small Mac menu-bar Stop. Settings also opens without a selected project. Selected history is a baseline plus pushed revisions, with incremental WebView updates. Current native phone interaction/resource qualification remains Target.

## Open Mac chats with the shared renderer — 2026-10-24, record 109

[Record 109](109_PHONE_CONVERSATIONS_AND_SHARED_RENDERER.md) makes Mac conversation rows actionable and uses one shared offline transcript renderer for standalone and remote phone chat. Reading has selected-conversation native Mac consent; replies address the selected Bimax Thread. Moonlight typography/colors, GFM, code, maths and diagrams share Desktop source. Owner-confirmed pairing/listing supersede record 108’s pending retry; new physical history/reply/rendering remain Target.

## Native pairing progress — 2026-10-24, record 108

[Record 108](108_NATIVE_PHONE_PAIRING_ADMISSION.md) replaces the pre-handshake “Waiting for desktop approval” claim with actual connecting/reconnecting/secure-handshake states and phase-specific timeout recovery. The phone-native transport now adapts RN's implicit Origin to the existing LAN admission policy. Code comparison remains mandatory. Real server admission and pure progress regressions qualify this slice; physical pairing and the outer App's projectless Settings gate remain Target.


## Dark phone chat and useful failure states — 2026-10-24, record 107

[Record 107](107_PHONE_CHAT_RECOVERY_AND_DARK_UI.md) implements a shared default dark appearance, line icons without UI emoji, subdued user bubbles/open assistant replies and a growing rounded composer across the Expo phone surfaces. Show waiting, exact bounded errors, real Stop and Retry without duplicating a prompt; hide unconfigured provider choices and inactive remote panels before pairing. The owner confirms GPT OSS responds after reload. Actual rendered source controls and iOS export qualify this slice; native accessibility/keyboard/device breadth, physical pairing and release remain Target.


## Phone connection settings — 2026-10-24, record 105

[Record 105](105_PHONE_PAIRING_AND_DESKTOP_TESTS.md) adds a main-window Phone connection page, independent of engine availability. Opening it never starts a listener. Explicit local enablement offers QR/manual pairing and exact human verification; candidate verification replaces the QR so the decision is visible. Paired/offline and connected are distinct. Disable, Forget and always-reachable Stop are real main-owned operations. Explain same-network use and Expo Go/Face ID limits. This is local pairing/settings, not cloud account UI or a new permanent workspace destination. Packaged runtime and actual renderer fixtures qualify this slice; physical phones and release remain Target.

## Direct @CU experience — 2026-10-11, record 83

[Record 83](83_DIRECT_AT_CU_EXPERIENCE.md) supersedes records 81–82’s required app/window picker at the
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

[Record 82](82_CU_MODES_AND_VERIFICATION_RECOVERY.md) adds Do/Guide/Teach,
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

[Record 81](81_AT_CU_MESSAGE_ROUTING.md) implements per-message Computer Use in the project composer
and ⌘2 floating bar: autocomplete, a visible chip and explicit running-app/window
selection. Main-owned single-use receipts and native enforcement bind the exact
window; the engine advertises and executes only CU plus clarification for that
turn. Ordinary coding messages cannot activate CU by guessing its tool name.
Picker consent is separate from task read/input approvals. Queued/restarted routes
never silently become coding turns. Native ownership remains Bimax for Mac through
its private host channel, without an MCP connector. Local contracts, renderer end
states and assertion-caught faults are scoped in record 81. Full M02/X01, repeated
model reliability and release/performance qualification remain Target.

## Full Arc source owned by Bimax CU — 2026-10-07, record 80

[Record 80](80_FULL_ARC_SOURCE_AND_BUILT_IN_CU_FEATURE.md) places all 100 original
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


## Conversation lifecycle and rendering — 2026-10-06, record 75

Pending config, catalogue and attachment reads settle on owner retirement and release deadlines;
attachments share the owner's engine-message subscription. Approval close acknowledgements match
Bimax Thread, request ID and token. A later floating-bar selection/context broadcast supersedes
its corresponding initial read, including New/null, and disposal retires reads. Unchanged Markdown
and code cache only by content/language for component lifetime; link context and Copy remain live.
[Record 75](75_CHAT_EXPERIENCE_AND_RENDERING_SPRINT.md) gives local proof and remaining startup,
installed performance and full-journey qualification limits. Computer Use remains retired.

Current conversation policy (2026-10-05, record 69): explicit repo opening starts a fresh Bimax Thread.
Old history resumes through conversation selection. The sidebar action is **New**; it creates an
empty conversation in the selected folder. Recorded harness evaluation must never render as fresh
chat/tool activity or persist in the live transcript. Credential renewal retains the selected chat.

## Computer Use retired — owner decision, 2026-10-04

The owner explicitly withdrew Computer Use: “roll off the bimax cu completely keep it in archive again i dont
want that feature at all”. [66_COMPUTER_USE_RETIREMENT_RECORD.md](66_COMPUTER_USE_RETIREMENT_RECORD.md) governs the
current boundary. The look/press/type/scroll tools, app services, preview switches, Accessibility request path,
native driver dependency and feature proof scripts are archived outside the repository. Saved flags cannot restore
them; stale host requests and governor COMPUTER_CONTROL requests refuse. Coding, Bimax Threads, Finder folder
selection and on-device dictation remain. Records 55/64 still govern engine workers in the monolith. Record 65 and
its measurements below are historical evidence, not an active rollout or authorization to reintroduce the feature.


## Historical Computer Use entry — removed 2026-10-04

The menu bar opt-ins “Let Tasks Look at Other Apps (Preview)” and “Let Tasks Use Other Apps (Preview)” are off by
default; using requires looking. They admit tools only to new ⌘2 tasks, never project windows. The app asks for
Accessibility, not Screen Recording, and grants each app per Bimax Thread. Stop or switching either preview off
invalidates pending authority. Using admits press, one-line typing, Return, pick and scroll, with commit/overwrite
cards and a card each time a press or typing brings the app forward. A missing-name refusal suggests up to five
observed names/roles without choosing or acting. Installed stage 2/3 exits are Measured; stage 6 evidence and its
remaining release gates are in record 65 §6h. Historical Control Mac/Trust Center surfaces below remain retired.

## Current composer and planned workspace expansion — 2026-09-07

See `31_UNIFIED_WORKSPACE_AND_COMPOSER_PLAN.md` for the owner's general coding/work direction.
The composer now has visible output preferences, an optional constraints/completion brief,
expandable text, project-local text recovery, review-held follow-ups, caret-aware references and
attachment readiness/retry. Preferences use the current engine and do not enable new permissions.
The existing visual tokens and task/inspector hierarchy remain the reference. Historical Control
Mac sections below remain retired.

> **Superseded scope, 2026-09-02:** both frontends are code-only agentic IDE surfaces. The Control
> Mac lane, Trust Center permission journey, Live Target, takeover controls, and native Mac action
> receipts below are historical evidence and must not be exposed or shipped. See
> `30_CODE_ONLY_AGENTIC_IDE_RESET_RECORD.md`.

## Product 1: Bimax Terminal

Promise: **the coding agent that finishes work in the terminal you already use.** Mac-only support at
launch, even if the engine remains internally portable.

### Default surface

1. Transcript: user requests, concise agent updates, tool/evidence blocks.
2. Composer: text, `@` context, slash commands, current autonomy.
3. Task strip: plan progress, elapsed time, and one clear state (`working`, `needs you`, `verified`).
4. Review on demand: changed files, per-file diff, test evidence, accept/reject/checkpoint.

Remove from the Terminal product:

- `/computer`, CU permissions, capture, PiP, grants, rollout and trust-service menus;
- computer posture in the footer and protocol snapshots;
- embedded CU driver, native service, bridge, live PiP, and desktop helper;
- the idea that Terminal can switch to Messages/Finder and drive them.

Keep diagnostics behind one command (`/doctor`) rather than permanent UI. Keep subagents, map, and
memory as commands or contextual views; do not make them compete with the current task.

### Terminal quality bar

- useful first paint under one second on a warm machine;
- no permission prompts at launch;
- resize, paste, Unicode, scrollback, interrupt, resume, and diff review fully keyboard usable;
- clean install contains one terminal executable and its licensing manifest;
- `bimax --json` and NDJSON/stream output documented and tested.

## Product 2: Bimax for Mac

Promise: **give Bimax a task, watch the evidence, step in when it matters.** It codes and it can
operate Mac apps, but computer operation exists only here.

### Information architecture

```text
┌ Tasks / Projects ┬ Current task ──────────────────────┬ Evidence ─────────────┐
│ Project A        │ user + agent conversation          │ contextual inspector │
│  • active task   │ plan and approval cards            │                      │
│  • older task    │ concise tool/action blocks         │ Code: diff/tests     │
│ Project B        │                                    │ Mac: live target +   │
│                  │ composer + attachments             │ action receipts      │
└──────────────────┴────────────────────────────────────┴──────────────────────┘
```

The left side navigates projects and tasks only. Review, Files, Terminal, Agents, Map, Memory and
Health stop being seven peer destinations. The right inspector is contextual:

- coding task: Changes, Files, Terminal, Tests;
- Mac task: Live Target, Action Timeline, Verification;
- contextual-security task: Findings, Causal Evidence, Proposed Correction, Rollback;
- environment task: Inventory, Proposed Changes, Capabilities, Verification;
- ML task: Model, Architecture, Experiments, Comparisons, Export;
- mixed task: Evidence tabs appear only after that evidence exists;
- diagnostics: a single Support/Diagnostics sheet.

These are contextual inspector states, not new permanent navigation destinations. The integrated
Bimax IDE is this task/evidence workspace plus the existing editor, diff, terminal, git and review
components; it does not require a greenfield editor engine.

### Composer

One composer across modes. The app infers the lane from the request and shows a visible chip:
`Code` or `Control Mac`. The user can correct it before execution. Keep three understandable control
levels:

- Ask before changes;
- Work automatically in this project;
- Custom rules.

Internal names like general/explore/sketch/code/beast, rollout modes, drivers, and fallback names do
not belong in the default UI.

### Computer-use experience

Before a Control Mac instruction reaches the engine, Desktop must prove a compatible model route:
the active provider has a credential, the provider's bounded live catalogue confirms the Work
model, and either Work or the dedicated Vision slot accepts screenshots. If any part is unknown,
the instruction waits in a dedicated **Models for Control Mac** window; coding remains available.
Provider credentials are configured from that window, stored through the main process in macOS
Keychain-backed encryption, and never cross renderer-to-engine NDJSON.

The Live Target inspector always shows:

- app and exact window being operated;
- whether Bimax is observing in background or temporarily taking foreground control;
- last verified state and age of that evidence;
- Pause / Take Control / Resume;
- a readable action timeline (`Opened Messages`, `Selected Mom`, `Typed “hi”`, `Sent`, `Verified`).

Raw JSON, element handles, coordinates, AX/OCR source, retries, and fallback codes are inside a
Diagnostics disclosure. Normal users see intent and evidence, not plumbing.

Foreground switching must be honest. Semantic Accessibility actions may happen without bringing the
target forward. Physical keyboard/mouse actions may require the target app to become frontmost. The
UI says this before the action and restores Bimax afterward when possible; it never markets all
computer use as background.

### Trust Center and first CU task

Code tasks enter immediately. The first Control Mac task opens a short contextual Trust Center:

1. Explain what Bimax will observe; **Continue** opens the Screen Recording request.
2. Detect the result and explain what Bimax will operate; **Continue** opens Accessibility settings.
3. Run a harmless live check, show the exact responsible app, and return to the waiting task.
4. If the build is manual-install alpha, show its artifact digest and current exact-hash approval.

When System Settings requires an item to be added, the compact permission coach is the real native
drag source. It names and drags the exact responsible host or `BimaxCuService` bundle, keeps the
destination visible in front, and provides an explicit return to Bimax. The app reports the host and
native-service grants separately; a green Electron host row cannot make native Computer Use ready.

The Trust Center remains available later with grants, permission status, revoke instructions, app
version, engine version, native-service version, and a diagnostic export. Owner sections 28 and 29
extend it with optional intelligence sensors and capability packages:

- each sensor shows purpose, data classes, scope, retention, owner binary/extension, last use,
  evidence gaps, disable/delete and macOS revoke instructions;
- each capability shows digest, publisher/provenance, permissions, dependencies, project/task
  activation, health, update/revocation and rollback;
- a finding shows the causal path and expectation mismatch before its severity;
- a correction card shows exact mutation, before-state snapshot, approval scope, postcondition and
  rollback; model-generated explanation is visibly separate from deterministic policy;
- environment preparation is a reviewable diff. Missing software never turns into a surprise
  global install;
- Computer Use remains a Desktop-owned optional capability and retains its existing contextual TCC
  flow. Code needs none of these permissions.

### Visual direction

Use the implemented **Starlight / Moonlight** foundation: Starlight is white, pearl and silver;
Moonlight is black, graphite and silver. Keep Inter/SF typography and strong transcript typography.
The identity is the exact text `BiMAX`—no glyph, badge, monogram or decorative logo. Remove the
ornamental theme set and dense status footer for v1.
Prioritize hierarchy, spacing, state animation, and native Mac behavior:

- standard hidden-inset title bar, menus, shortcuts, resizable/hideable sidebar;
- one stepped silver hierarchy; state remains explicit in labels and symbols rather than hue alone;
- 150–220 ms state transitions; never animate continuous agent text or terminal output;
- light and dark modes first; extra themes can return only if users ask;
- every icon has a label or tooltip and every primary path is keyboard reachable.

Transcript tool activity uses one quiet inline disclosure language: intent, state, elapsed time and
agent first; arguments, raw output and receipts only when expanded. Tool calls do not become a
second card system competing with user and assistant turns.

This follows Apple's guidance to use Mac space for fewer nested levels, support window/sidebar
customization, and avoid overcrowded toolbars.

Sources:

- [Apple HIG: Designing for macOS](https://developer.apple.com/design/human-interface-guidelines/designing-for-macos/)
- [Apple HIG: Sidebars](https://developer.apple.com/design/human-interface-guidelines/sidebars)
- [Apple HIG: Toolbars](https://developer.apple.com/design/human-interface-guidelines/toolbars)

## Installed Desktop visual iteration — 2026-09-10

Record `44_DESKTOP_VISUAL_REFRESH_RECORD.md` documents the owner's request for stronger visuals
and smooth motion: a finite silver orbital welcome scene, clearer starter actions, layered composer
surfaces and a reserved Send/Stop column. Compact layouts shorten the introduction before hiding
actions below the scroll boundary. Decorative welcome entrances may settle over up to 1.8 seconds;
control feedback stays 160–220ms, and Reduce Motion removes geometric entrances. This is local
implementation evidence, not a rendering-performance or public-release claim.
