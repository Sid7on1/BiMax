# Bimax verification status

See the [stabilization checkpoint](STABILIZATION.md) for the latest local build,
live Nemotron results and remaining work. The checks below cover earlier builds.

Checked on December 12, 2026. The signed arm64 trial used a scripted loopback
model endpoint, disposable profiles, a synthetic account, and mock Keychain storage.

## Verified in the signed app

- **Welcome and Settings.** Saved a provider key before opening a project, cancelled
  and retried the picker, and opened an empty composer. All 17 Settings pages were
  reachable at 720 × 480 and 1180 × 800. The key, appearance, and token limits survived
  relaunch.
- **Local and Isolated Review.** Both repairs changed one line, passed three tests
  independently, and reopened with the same diff, ordered timeline, and test receipt.
  Isolated handoff showed the diff first, rejected a stale preview and a duplicate
  application, and applied the approved edit with the dirty README and Git index intact.
- **Ordinary edits.** Three phrasings of the same coupon bug ran through file read,
  diff approval, edit, and verification in separate signed-app profiles. All produced
  the same Git diff, preserved the dirty README, passed three independent tests,
  and reopened their receipts. Each run used scripted loopback and skipped staged
  plan review. A separate engine test still opened Review for an explicit staged plan.

The [renderer checks](../app/scripts/ui/settings-redesign.mjs) also exercised MCP
preview and approval, Skills discovery, phone setup, and voice preview with fixtures.
The [Welcome checks](../app/scripts/ui/welcome-transition.mjs) covered Open, Continue,
and Resume, including Reduce Motion. These checks used fixture services.

## Project search and recovery

- Scoped search refusals and denied shell commands leave the current run able
  to continue. The engine still stops when a tool may have changed files and
  its outcome is unknown, or when the checkpoint cannot be saved.
- The source navigator follows tracked imports when a generated renderer is
  missing from a fresh checkout. Grep clips long lines around the match and caps
  the total excerpt. A clipped excerpt cannot authorize an exact edit.

Both behaviors have regression coverage. The packaged engine also passed its
startup and protocol checks.

In a signed candidate, two equivalent mobile empty-chat prompts ran with
Nemotron Ultra in fresh Isolated checkouts. Each produced a diff in the chat
screen source without opening a repair plan. The first run found tracked
callers of the missing renderer. The second continued reading files after a
shell command was declined. Both diffs passed targeted ESLint and Git's
whitespace check. All nine mobile preference and transcript tests passed in
each copy. Full mobile typechecking remains unverified in these checkouts.

That signed candidate was installed in `/Applications/Bimax.app`. Its signature,
packaged engine and startup protocol were verified at the installed path. The
previous bundle was retained for rollback.

## Reproduced issues

- **Local model selection.** Bimax detected the Ollama fixture, but selecting the
  model failed because the credential validator rejected its HTTP loopback address.
  [Endpoint validation](../app/src/main/provider.credentials.ts)
- **Stale test receipt.** When Git sees the app-generated `.bimax/user-model.json`,
  it can make a passing test receipt appear out of date after relaunch. In the
  reproduction, omitting only that file matched the recorded revision.
  [Workspace revision](../src/review/workspace.revision.ts)
- **Packaged engine startup.** The signed engine logged a missing Tree-sitter WASM
  path. The tested repair and verification still completed.
- **Animation test harness.** The morph check stops at a duplicate `PROFILE`
  declaration. The separate Welcome checks passed.
  [Morph harness](../app/scripts/ui/morph-regression.mjs)
