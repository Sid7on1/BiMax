# Stabilization checkpoint · 12 December 2026

Keep feature development frozen. Resume with reliability, then performance
and UX clarity. Preserve permission boundaries and model-chosen checks.

## Installed build

Bimax 1.1.0 in `/Applications/Bimax.app` passed local signature verification.
Its CDHash was `8115359e726de97b08b65549b1fb6d9810933a87`. The bundled engine
matched the tested build. After Keychain approval, a Quick task with live
Nemotron 3 Ultra 550B A55B read a temporary file and returned the exact random
reference in 8 seconds. Both model requests succeeded. The file was unchanged.

## Phase status

| Phase | Status | Evidence |
| --- | --- | --- |
| Feature freeze | Active | Stabilization work only |
| Initial reliability fixes | Implemented | 1,208 focused Bimax tests passed across 106 suites |
| Context optimization | Partial | Search input rose from 1.81M to 1.82M tokens. Simple edit input fell from 78K to 63K. |
| Repeated investigation | Partial | First search write moved from call 27 to 16. Adjacent reads and runner retries persisted. |
| Verification and self-correction | Partial | The drawer resets worked and 36 matcher tests passed. Home search was missing and imports broke lint and typechecking. |
| Long-running reliability | Incomplete | Search stopped at the token ceiling after 48 tool calls, including 11 shell calls. |
| Instruction following | Incomplete | The simple edit gave three suggestions when asked for one. Bimax marked it complete. |
| Performance and memory | Partial | Peak sampled process-tree RSS rose from 818 to 996 MiB on search. Rate limits affected timing. |
| Signed local update | Complete | Verified the installed build and live read-only task. |

The coding results were single trials in separate Isolated mobile checkouts
at `87bcf74bf1c632d69a67e2792be95bc99caec1da`. Both passed 28 of 29
regression stages. The [linked renderer check](../app/scripts/verify-mobile-renderer.mjs)
timed out on the Copy selector. No mobile changes were applied to the source.

## Where to resume

1. Check task completion against the original request. Use independent behavioral
   checks on fresh tasks to catch omissions even when an agent's own tests pass.
2. Investigate workspace dependency resolution and repeated attempts to run
   the same unavailable test runner. Reconcile request counts with saved receipts.
3. Measure tokens, calls, peak memory and completion across unfamiliar projects.
   Separate provider throttling from engine time. Avoid prompt-specific fixes.
