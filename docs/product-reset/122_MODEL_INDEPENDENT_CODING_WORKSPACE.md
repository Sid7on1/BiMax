# Model-independent coding and workspace plan

The person chooses one coding model. Bimax supplies the repository context, tool contract,
approval policy, checkpoints and verification. Every supported model goes through the same
completion rules. Model capability still affects which repairs it can solve and what they cost.
Keep the selected model visible and require an explicit choice before changing it.

| Priority | Current assessment | Work and acceptance gate |
| --- | --- | --- |
| P0 | **Implemented locally** · Required verification | The run stays open when the supported named check lacks a result. Qualify the same receipt and recovery behavior in the signed installed app. |
| P0 | **Needs serious attention** · Clean checkout and release qualification | Merge validated CI, reproduce from a clean checkout, then install, update and roll back a notarized build on a clean Mac. Reopen a large history and a saved project without duplicate input or output. |
| P1 | **Strong foundation** · Context and tool execution | Grade compact file evidence, structured tools and text-tool recovery against the same tasks. Extend deterministic file selection only when it reduces calls and input tokens at the same repair quality. |
| P1 | **Uneven experience** · Workspace UI | Give coding runs a clear state and a primary action. Then unify composer, progress, approvals and Review so the user can send, inspect, intervene and continue without leaving the chat. Test the minimum window, keyboard focus, VoiceOver, dark and light appearance, and low-motion settings. |
| P1 | **Advanced within measured cases** · Durable runs | Keep exact edit and command receipts. Extend recovery through a real mid-plan interruption with multiple outstanding edits. Hash dirty files before and after, count observed effects and route ambiguous outcomes to Review. |
| P1 | **Needs serious attention** · Cost control and use at scale | Keep per-run and per-project usage visible. Compare provider-reported input, output, reasoning and cached tokens where available. Keep estimates marked. Test a spend cap across concurrent runs, aborts and retries, then enforce subscriptions and quotas on an authoritative service before public billing. |
| P1 | **Strong within measured cases** · Chat responsiveness | Preserve fast first paint and accepted-send behavior. Measure long-history open, page-in latency and typing during active runs at the minimum window size. Track disk work and memory by run across projects. |
| P1 | **Strong foundation** · Permissions and workspace boundaries | Exercise approval denial, cancellation, dirty-file ownership and folder isolation on each coding route. Keep provider credentials and command approval in the owning process. Qualify native permission flows separately on Mac. |
| P2 | **Strong local feature** · Saved-note answers and retrieval | Preserve grounded replies and abstention. Measure retrieval usefulness on fresh real projects, including when users mix a question about their notes with a coding request. |

## Delivery checklist

- [x] Bind a single supported, explicitly named verification command to the run. Keep missing
  evidence visible in chat, the run timeline and Review. Check that ordinary chat still works,
  the unrelated pass remains visible and a first-pass check needs no extra provider round.
- [x] Apply the documented uncapped setting when the daily dollar limit is zero. Keep
  recording charges and enforce positive limits even with requests already reserved.
- [ ] Establish a held-out repair suite spanning JavaScript/TypeScript, Python and Go, with
  explicit dirty-file boundaries and independent test results. Run paired before-and-after trials
  on the same selected model, then repeat across small local, fast hosted and stronger hosted
  routes. Include native tool schemas, text-tool calls, malformed arguments and interrupted runs.
- [ ] Improve the highest-cost failure observed in those trials. Compare verified repair rate,
  first-pass success, unnecessary reads, calls, tokens and time to a passing check. Report sample
  sizes and provider failures. Require unchanged or better verified quality and zero unexpected
  dirty-file changes before claiming an efficiency win.
- [ ] Qualify the workspace journey from project and model selection through accepted send,
  live progress, approval, Review and Resume. Keep details on demand and the next action clear
  at the minimum window size. Verify the built UI and the signed app with actual keyboard input.
- [ ] Qualify multi-project queuing, interrupted effects and recovery under memory and token
  budgets. Complete clean-Mac distribution checks before the public beta.

## Implemented and locally measured

For a repair with a recognized named check, the engine compares verification receipts against that
command after the last recorded edit. It can give the model one additional opportunity to call
the check through the normal tool and approval path. An observed attempt, newer steering,
interruption or provider failure suppresses that extra request. Recovery consults the original
command and a saved outcome before it can close a run. A named check here is a single supported,
simple command directive. Backticks allow a supported command with arguments. Compound or
ambiguous prose still uses the general evidence path.

Five scripted-provider cases execute real reads, one edit and real test subprocesses per repair
in disposable dirty repositories. Native and text tool calls each completed the missing check
in one additional corrective opportunity. A turn with no check gets the same targeted request
without a separate clarification round. The script that ignored the request stayed incomplete.
The first-pass script took four model rounds and ran one check. Tracked user edits and untracked
files survived every case. Checkpoint tests cover reconciliation without repeating effects.
A source mutation that accepted any passing check failed the missing-result assertion.

The production renderer's J13 journey exercises keyboard expansion and Resume at 720 × 480.
An unrelated passing check remains visible while Review requires the named command and the
verified checkpoint action stays disabled. Dropping the named requirement fails the UI grader.
The release gate still requires the signed installed build. Live model trials, cross-model
quality, usage and latency comparisons, physical restart and public release remain Target.

The follow-up [signed repair-pair record](123_SIGNED_REPAIR_PAIRS_AND_RUN_UI.md) measures two
new JavaScript tasks on two hosted model tiers and qualifies the run receipt locally.
It records the case where Lightning passed verification and then asked for an extra tool.

Bimax Terminal owns the coding execution contract. Bimax for Mac presents the workspace,
approvals and run evidence and owns native macOS permissions. The implementation follows the
[target architecture](05_TARGET_ARCHITECTURE.md), [frontend plan](04_FRONTEND_PLAN.md),
[Mac product vision](vision/BIMAX_MAC_BUDDY_PRODUCT_VISION.md),
[acceptance gates](08_ACCEPTANCE_GATES.md),
[model-independent strategy](competitive/04_MODEL_INDEPENDENT_STRATEGY.md) and
[evaluation rules](competitive/06_HEAD_TO_HEAD_EVALS.md). Apply the
[dirty repository repair](competitive/examples/C01_DIRTY_REPO_REPAIR.md) and
[interruption recovery](competitive/examples/R01_CRASH_AND_PROVIDER_RECOVERY.md) journeys.
