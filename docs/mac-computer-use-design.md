# Mac Computer Use: Calculator preview

This is an explicitly armed **Calculator preview**, not general Mac control. It observes the frontmost, built-in Calculator and can press a recognized arithmetic control after native confirmation. It does not capture screenshots, inject global keys or clicks, navigate other apps, or work in background jobs. TextEdit is not exposed by the preview.

## Why this design

- **Observe the selected app, not the desktop.** A short-lived preview uses one helper process, compact macOS Accessibility observations, and fresh references. The host owns the grant and the native helper checks the foreground application, window and target again after approval. The user can revoke the grant; an uncertain press is never blindly retried. See Apple's [Accessibility permission check](https://developer.apple.com/documentation/applicationservices/1459186-axisprocesstrustedwithoptions) and [AX UI element API](https://developer.apple.com/documentation/applicationservices/axuielement_h).
- **One contract across tools-capable models.** A model can use semantic roles/labels without vision. Support does not imply every provider/model follows the contract reliably. Selected numeric display values and button labels are screen-derived data; they may be sent to the configured model under the regular chat flow. For custom controls without usable AX semantics, report the limitation instead of guessing. [OSWorld](https://arxiv.org/html/2404.07972v2) finds observation formats vary by model and grades actual state; [Screen2AX](https://arxiv.org/abs/2507.16704) measures native metadata gaps.
- **Measure time the user feels.** Avoid repeated app discovery and unbounded observations. [OSWorld-Human](https://arxiv.org/abs/2506.16042) reports model decisions dominate much of its sampled wall time. The [Skydive release](https://openai.com/index/meet-skydive/) uses continuous desktop frames and optimized inference; its screen-change-to-click numbers aren't general task benchmarks or results for this preview. BiMax still uses discrete tool calls and per-action approval.

## How to verify

Use the [signed Mac checklist](mac-computer-use-acceptance.md). For actual speed comparisons, repeat identical tasks on the same Mac, model/effort, and starting state. Grade Calculator's result and number of presses independently; report p50/p95 end-to-end with provider wait, AX time and approval time separate. Record failures and repeats, not just a good demo. Check both a text-only tool-capable model and one vision-capable provider on the same text contract. No signed-GUI run, live provider comparison, or measured speedup is claimed by these source changes.

[BiMax's retired trace](product-reset/evidence/2026-10-11-cu-direct/live-direct.json) used a different owned fixture and one gpt-oss-20b run; its approximately 42-second first-to-last tool-call span and 14-second window enumeration are not a matched Calculator baseline.
