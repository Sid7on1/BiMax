# 120 — Bimax for Mac architecture and code audit

December 6, 2026. This map covers the current Desktop checkout, its embedded coding engine, and the boundaries to the native helpers and phone. It reconciles the earlier [product depth audit](117_PRODUCT_DEPTH_AND_UX_AUDIT.md) with the subsequent persistence, history and queued-message fixes. The separate mobile product, cloud services and marketing site are covered at their interface with the Mac.

## Product shape

Bimax for Mac is an Electron workspace around a TypeScript coding engine. The conversation and approvals belong to the Mac host. Each running Bimax Thread uses its own Node engine worker, with a memory budget for live engines. Delegated sub-agent workers have a separate CPU budget. The headless engine comes from this checkout and ships as JavaScript under the app bundle's resources. The historical Terminal product and the older split-repository architecture are documented in [record 55](55_ONE_CODEBASE_ENGINE_RECORD.md) and the [target architecture](05_TARGET_ARCHITECTURE.md).

God's Land has been retired from the live app. The notch shelf, automatic clipboard history, conversions, file recall, animations and task-result delivery are gone with their Swift helper and build step. The global ⌘2 bar, Finder file handoff, voice and notifications have their own paths. The retirement preserves the private `gods-land` profile directory, including any copied shelf files and generated outputs. Clipboard records remain in their original format, including any encrypted fields. The normal clipboard copy/paste actions are separate from the retired clipboard history.

```mermaid
flowchart TD
    R["React workspace, composer, transcript, ⌘2 bar"] --> P["Typed preload bridge"]
    P --> E["Electron main: window ownership and IPC validation"]
    F["Finder, app links, menu and Shortcuts"] --> E
    M["Paired iPhone via responder"] <--> E
    E --> T["ThreadManager: admission, queue, approvals and lifecycle"]
    T <--> S["Saved conversations, recovery catalog and undo journals"]
    T <--> W["Supervisor → engine worker over MessagePort"]
    W --> H["HeadlessSession → AgentLoop"]
    H <--> C["Context, memory, code index and model routing"]
    H --> G["Tool registry → validation → governor → tools"]
    G --> O["Filesystem, shell, Git, web, MCP and delegates"]
    G --> V["Completion checks, review and evidence"]
    V --> W
    W --> T
    E --> N["Mac-only helpers: project files, voice, App Intents and internal Computer Use"]
    E --> A["Saved Outputs → isolated preview"]
    T --> P
    P --> R
```

### What owns what

| Layer | Main source | Responsibility |
|---|---|---|
| Renderer | [App](../../app/src/renderer/src/App.tsx), [useEngine](../../app/src/renderer/src/useEngine.ts), [state](../../app/src/renderer/src/engine.state.ts), [store](../../app/src/renderer/src/engine.store.ts) | Draws project and chat surfaces. Batches streaming updates, applies thread ownership and displays an immediate user bubble. |
| Preload and host | [Preload](../../app/src/preload/index.ts), [main](../../app/src/main/index.ts), [security](../../app/src/main/security.ts) | Exposes narrow IPC, validates sender and arguments, owns native windows, project selection, credentials and privileged calls. |
| Conversation | [Manager](../../app/src/main/thread.manager.ts), [storage](../../app/src/main/thread.storage.ts), [Bin](../../app/src/main/thread.bin.recovery.ts), [undo](../../app/src/main/thread.undo.ts) | Owns the durable queue, send/retry decisions, approvals, archived conversations, recovery and edit history. Project and ⌘2 windows use this same owner. |
| Worker and protocol | [Engine launch](../../app/src/main/engine.ts), [supervisor](../../app/src/main/supervisor/supervisor.ts), [contract](../../src/protocol/protocol.ts), [session](../../src/protocol/headless.session.ts) | Boots and supervises the embedded engine. A typed MessagePort carries ready, requests, replies, streaming and state. CPU and memory caps have separate owners in [worker capacity](../../src/core/subagent.capacity.ts) and [engine budget](../../app/src/main/thread.budget.ts). |
| Agent and models | [Agent loop](../../src/core/agent.loop.ts), [model adapter](../../src/core/llm.adapter.ts), [tool round](../../src/core/agent.tool.round.ts), [registry](../../src/tools/tool.registry.ts) | Selects available tools, builds the model request, processes tool calls, handles cancellation/limits and publishes replies. Provider credentials and user-visible route controls begin on the Mac side. |
| Knowledge and context | [Context](../../src/context), [memory](../../src/memory), [recall](../../src/memory/recall.ts), [code index](../../src/graph) | Budgets model input and reply space, prepares continuations, indexes the workspace, recalls memory and assembles source-backed excerpts. |
| Actions and trust | [Governor](../../src/governor/governor.ts), [sandbox](../../src/sandbox), [project files](../../app/src/main/project.files.ts), [completion](../../src/outcome/completion.check.ts), [evidence](../../src/evidence) | Applies permission, path, spend and scope policy, records actions and checks concrete outcomes where a checker exists. |
| Linked phone | [Responder](../../app/src/main/responder), [history projection](../../app/src/main/responder/adapter.ts), [cloud checkout](../CLOUD_CHECKOUT.md) | Projects a selected Mac conversation, routes paired instructions and decisions, and exposes connection status. Mobile UI and shared mobile packages live in a separate checkout. |
| App delivery | [Packager](../../app/electron-builder.yml), [local build](../../app/scripts/build-local-mac.sh), [artifact verification](../../scripts/verify-desktop-package.mjs), [CI](../../.github/workflows/ci.yml) | Bundles Electron, engine, licensed native resources, App Intents and the renderer. Local signing and release verification use different paths. |

### How a normal request runs

1. The composer gives the input an ID, shows its bubble, and submits to the selected conversation through preload. Main verifies that the sender owns the active conversation. Direct ⌘2 and phone submissions reach the same queue through separate host entry points.
2. The manager records the input, saves acceptance, and waits for the engine, an available folder or an earlier turn as needed. It saves the sent state before dispatch. Storage refusal holds the input with a visible failure.
3. The worker enters the headless session, budgets context, invokes the chosen provider and sends proposed tool calls through the registry, argument checks and policy. Where applicable, the host waits for a user decision. The tool result goes back into the next model round.
4. The worker echoes the input ID and emits assistant text, tools, and task state. Main stores the conversation and the renderer updates incrementally. The phone reads a projection of the same Mac-owned state. Outputs and review expose the artifacts and checks the user can inspect.
5. A restarted engine restores context through its session record. The Mac has its own conversation snapshot and queued-input authority. Resolving those two views during a failed or interrupted turn is one of the most important parts of the architecture to verify.

## Feature inventory

| Surface | What is implemented | Evidence and limits |
|---|---|---|
| Main workspace | Home/recent folders, folder-bound chats, attachments and images, rich Markdown/code/math/diagrams, reasoning and tool displays, model and appearance settings, command palette | The Desktop route shares message presentation with the phone renderer. Installed accessibility and long-session resource use still need measurement. [Record 116](116_CLASSIC_RENDERER_AND_STREAM_RECOVERY.md) |
| Conversation lifecycle | Queue, steering, interrupt, model retry, archive, Bin restore, failed-save warnings and exact-byte recovery export | Records 118–119 and the December queue work provide local tests. Histories beyond the 32 MiB snapshot limit can be exported and need in-app paging. Full process-crash recovery remains **Target**. [History recovery](119_HISTORY_LIMIT_AND_RECOVERY.md) |
| ⌘2, Finder and voice | Global quick bar, folder choice, Finder attachment handoff, dictation, speech, task notifications, approvals and quick-task history | The quick bar is a conversation entry point. Finder and quick-bar regressions passed after the notch removal. [Finder integration](../../app/src/main/finder.action.ts) · [Quick UI](../../app/src/renderer/src/components/ThreadSurfaces.tsx) |
| Project workbench | Files/editor, Git diff and review, Terminal, GitHub workbench, saved Outputs | Review and completion can distinguish test edits and attach verification evidence. Verify the entire edit-to-review journey in the installed app. [Workbench IPC](../../app/src/main/workspace.ipc.ts) · [Review](../../src/review) |
| Artifacts and MCP | Retained versions, editor, export, charts/tables/forms, HTML/React previews, MCP tools/resources and restricted MCP Apps | Main owns artifacts and previews have independent policy. The full installed output journey is still **Target**. [Record 103](103_RICH_CHAT_AND_OUTPUT_WORKSPACE.md) |
| Agent execution | Workspace file tools, shell, search, structured documents, Git, browser research, worktree delegation, scoped approvals, spend/time controls, rollback and checks | Component mechanisms are **Implemented**. Exact repo state, sibling worktree isolation and resume need paired journey qualification. [Engine map](../../ENGINE-MAP.md) · [Evaluations](competitive/06_HEAD_TO_HEAD_EVALS.md) |
| Background work | Schedules, folder triggers, waits/wakes, overnight work, task outcomes, skill capture and folder rules | These are separate host modules. Unattended success and recovery depend on the same admission, cancellation and evidence contracts. [Schedule runner](../../app/src/main/schedule.runner.ts) · [Night runner](../../app/src/main/night.runner.ts) |
| Mac-native actions | App Intents, local provider settings, voice, explicit Computer Use per conversation when available | Computer Use is Mac-owned via the private host boundary and pinned native backend. Broad live action reliability and release qualification remain **Target**. [Architecture](05_TARGET_ARCHITECTURE.md) |
| Phone connection | Pairing, selected Mac conversations, live stream/updates, remote approval workflow and Stop, LAN/cloud paths | Physical-device reconnect, background and mobile-data cases need current runs. A handset is a separate product with its own standalone chats. [Records 110](110_TRUSTED_PHONE_LIVE_CONNECTION.md) and [116](116_CLASSIC_RENDERER_AND_STREAM_RECOVERY.md) |
| Memory and bots | Local hybrid memory, code indexing, bounded continuations, personal bot kernel with isolated definitions, scoped tools and private memory | Ranking is implemented with open quality defects. Bot creation UI, scheduled bot execution and nested writable teams remain **Target**. [Bot kernel](102_MEMORY_REPAIRS_AND_BOT_KERNEL.md) |

## Code worth preserving

- **Durable admission and explicit recovery.** A queued input is saved before the host admits dispatch. A failed sent-state write prevents execution. Shared size limits and an independent byte check let recovery export exact saved bytes without loading a damaged transcript. Preserve these properties through any storage redesign. [Dispatch repair](118_PERSISTENCE_AND_DISPATCH_REPAIR.md) · [History recovery](119_HISTORY_LIMIT_AND_RECOVERY.md)
- **Main-owned authority.** Exact renderer checks, approval tokens and bounded project-file operations keep the renderer from independently choosing privileged scope. Keep this seam when extracting IPC modules. [Security boundaries](104_SECURITY_BOUNDARIES_AND_MOBILE_LINK.md)
- **Verification can run outside the model.** Completion checks, review status and evidence receipts provide the basis for grading file/test end states. Preserve the checks that distinguish a changed test from independent proof. [Completion checks](../../src/outcome/completion.check.ts) · [Verification scope](../../src/review/verification.scope.ts)
- **Context and worker boundaries.** The code reserves reply space, fences stale asynchronous results, and separates worker lifecycle from transcript rendering. The pure reducer, domain store and stream coalescer are valuable regression seams. [Context orchestration](93_CONTEXT_ORCHESTRATION.md) · [Stream coalescer](../../app/src/renderer/src/stream.coalescer.ts)

## Bugs, weak code and optimization candidates

| Priority | Finding | Evidence and proposed check |
|---|---|---|
| P0 · Build | Both hosted jobs install the macOS-only Electron dependency on Linux. Desktop also links two phone packages through workstation-specific paths. | The [latest known hosted run](https://github.com/Sid7on1/BiMax/actions/runs/41330695001) stopped at dependency installation. Split Linux engine checks from macOS package checks, declare reproducible mobile dependencies, and make a fresh clone build without the original workstation. |
| P1 · Confirmed bug | Dense recall admitted an unrelated memory at zero similarity in the controlled negative case. | A07 failed again on this checkout. Calibrate when recall should abstain, using irrelevant documents, genuine paraphrases and weak-but-relevant cases. [Recall](../../src/memory/recall.ts) · [Audit contracts](evidence/2026-10-31-depth-audit/audit.contract.test.ts) |
| P1 · Confirmed bug | The bounded excerpt dropped a fact located near the end of a long line that matched the query. | A08 failed again. Select a span around the supporting clause within the same budget and grade both retained evidence and the answer. [Excerpt selector](../../src/memory/recall.ts) |
| P1 · Source risk | The Desktop composer paints an accepted-looking bubble before sending a one-way IPC message. Main can reject a full queue or discard a frame following a selection change. | Inspectable in [composer submission](../../app/src/renderer/src/useEngine.ts), [main admission](../../app/src/main/thread.manager.ts) and [IPC](../../app/src/main/index.ts). Add a renderer/IPC case that fills the queue and switches threads during submission. Require either durable acceptance or a visible rejection with the user's text retained. User-facing frequency is unmeasured. |
| P1 · Measured component cost | Full-history JSON serialization and synchronous publication cost grow with conversation size and can happen twice on an idle-ready send. | The earlier warm fixture measured about 0.25 ms at 64 KiB and 23.09 ms at 16 MiB per immediate save. Test a small durable input log and segmented transcripts against interruption, failed publication and native input latency before adopting them. [Audit storage samples](evidence/2026-10-31-depth-audit/storage-performance.json) |
| P1 · Source risk | Engine startup may synchronously invoke the user's interactive login shell for up to five seconds on the app's main process. | Move PATH discovery to a cancellable cached background read. Inject a slow shell and grade initial app input, Stop responsiveness and identical executable lookup. [Startup path](../../app/src/main/engine.ts) |
| P2 · Measured component cost | The Markdown renderer lexes the full growing reply before token reuse. | Audit 117 measured 33.6 million characters lexed across 512 updates to a 131,072-character reply. Its largest prose fixture still stayed below one 16.67 ms frame per update. Measure long installed sessions before replacing the parser, preserving late references, fences, copy bytes and phone parity. [Renderer samples](evidence/2026-10-31-depth-audit/renderer-performance.json) |
| P2 · Latent confirmed bug | A legacy host approval promise remains pending after engine failure. | A05 failed again. The current production source search found no caller. Remove the unused path or guarantee settlement on every lifecycle exit if it gains a caller. [Host approval](../../app/src/main/thread.manager.ts) |
| P2 · Maintenance | Main still combines bootstrap, IPC, Finder, tray, voice, schedules, phone and Computer Use. Manager and AgentLoop each combine several lifecycle responsibilities. | Current physical sizes are 2,858 lines for main, 1,188 for ThreadManager and 1,147 for AgentLoop. Extract ownership around typed admission, runtime lifecycle and projections under end-state tests. Size is a navigation signal. |
| P2 · Qualification | Recent broad runs had OCR confidence, RAM sampler and UI-test declaration failures. The retired helper's local OCR self-test stalled during the preceding install. | These are distinct failures recorded in December. The notch removal drops that build step. The document OCR path still needs its own baseline, and the unrelated broad Jest/Bun suites were not rerun for this change. |

## Engineering sequence

1. **Restore a reproducible baseline.** Make the CI install available from a clean clone. Qualify the arm64 signed local update, first launch and first task using the [fresh-Mac journey](competitive/examples/I01_FRESH_MAC.md).
2. **Qualify the everyday loop.** Run [C01](competitive/examples/C01_DIRTY_REPO_REPAIR.md) from a dirty repository. Require the exact patch and tests, unchanged unrelated bytes, and an inspectable receipt. Separately inject engine exit and a provider outage for [R01](competitive/examples/R01_CRASH_AND_PROVIDER_RECOVERY.md). Score recovery against repeated effects and configuration changes.
3. **Improve context evidence.** First fix abstention and excerpt selection using the reproduced cases. Test temporal updates, unrelated text and multiple sources at equal prompt budget. Predeclare when a candidate helps enough to ship.
4. **Measure against a model and product baseline.** Run identical frozen fixtures on a frontier and lower-cost route, with repeated runs under the same input and tool budget. Compare exact success, unauthorized or repeated effects, interventions, wall time and cost. Add parallel worktree and review-only journeys once ordinary edit/recovery is reliable. [Model-independent strategy](competitive/04_MODEL_INDEPENDENT_STRATEGY.md) · [Comparison rules](competitive/06_HEAD_TO_HEAD_EVALS.md)

## Verification for this change

The [product-reset index](README.md), [architecture](05_TARGET_ARCHITECTURE.md), [frontend plan](04_FRONTEND_PLAN.md), [Mac Buddy vision](vision/BIMAX_MAC_BUDDY_PRODUCT_VISION.md), [migration roadmap](07_MIGRATION_ROADMAP.md) and [acceptance gates](08_ACCEPTANCE_GATES.md) guided the removal and this map. Thirteen focused suites passed with 117 tests, covering Finder, quick bar, voice-related thread behavior, queue, workbench and IPC checks. The package gate rejected the previous installed bundle for containing God's Land. The historical A05, A07 and A08 audit cases reproduced their expected assertion failures on current source. These results are scoped local evidence. Fresh-Mac qualification, live multi-model comparisons and public release remain **Target**.


The signed arm64 bundle passed the packaged engine and App Intents gates and replaced the previous
app in `/Applications`. The old and new bundles shared the signing requirement. The installed
ASAR and engine matched the current build, including 76 main, preload and renderer files checked
from the archive. All 922 regular profile files matched across the closed replacement. The installed
window opened to Home with the right panel collapsed. Clicking Outputs opened the workbench, and
Hide the panel closed it again. The new package contains no retired notch helper or menu integration.

Installed ASAR SHA-256
`990a3a2e362497dd38667f2e5af18544a16769a7a9db7a987f884b30848b5c77`.
