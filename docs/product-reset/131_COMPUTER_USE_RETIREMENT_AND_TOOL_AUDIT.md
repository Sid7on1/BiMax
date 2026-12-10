# Computer Use retirement and default tool audit

The owner retired Computer Use on 2026-12-09. This decision supersedes the
feature return in records 79–84. The implementation, native dependencies,
desktop target picker, composer routes, menu action, packaging resources,
feature-only automation, and executable probes moved out of the repository.
The owner’s local archive retains their paths and SHA-256 manifests. Earlier
records and captured test results document the retired implementation.

The main app refuses an explicit retired request before sending it to the
provider. It replies to a legacy host call with an unavailable result. A
saved queued request with the old route produces a notice and lets the next
ordinary message proceed. Historical tool rows remain readable.
The isolated host binding still carries Artifacts. Terminal gains no macOS
automation authority. Finder attachments and explicit voice controls keep
their existing behavior.

## Verification

**Implemented and Measured** on a signed local Mac candidate with a separate
profile and a loopback provider. The app registered exactly 54 built-ins.
Comparison with the previous signed runtime showed that only `BimaxCuTool`
left the registry. Tool discovery and context continue to determine which
registered tools a model sees on a particular turn.

- The package, nested code signature, and App Intents checks passed. The
  retirement gate rejected the previous bundle because it still contains
  the native payload.
- The Bun contract passed all 54 tools through schema and pre-execution
  cancellation checks, with the Desktop Artifacts binding in the registry.
  The full Bun run reported 131 passes and one scanned-PDF OCR failure.
- The live 720 × 480 fixture used Glob, Grep, Read File, Git, Edit File and
  Bash for a disposable repository repair. The test failed before the
  approved edit and passed on an independent run after the edit. Review
  displayed the changed file and verification, Files returned the repaired
  source, Terminal preserved its output, and the unrelated README edit
  matched byte for byte.
- The signed app also ran Tool Search, which made a deferred memory tool
  available, and published an Artifact through Output. The saved text,
  owner, and SHA-256 matched through the app.
- Type checks, release script tests, repository cleanliness and 103 focused
  Jest tests passed. The broad Jest run also surfaced chat and sidebar style
  assertions, scanned-PDF OCR, and a disk-space interruption. The affected
  history and graph suites passed in isolation.

The fixture applies the end-state checks from
[C01](competitive/examples/C01_DIRTY_REPO_REPAIR.md) to the default tool path.
Other tool operations, live account connectors, and deployment to the
regular app profile remain unmeasured. The independently installed app and
the user’s profile were left in place. Full fresh-bundle assembly hit a
disk-space limit. The signed candidate uses a compacted app archive with the
freshly built main, preload, renderer and engine on the existing signed
Electron shell.

[Signed tool results](evidence/2026-12-09-computer-use-retirement-tools.json).
