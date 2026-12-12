# Bimax repository instructions

## Current product

Bimax for Mac is the active coding workspace. The Electron app lives in `app/` and
bundles the TypeScript engine from `src/`. Terminal is archived. Computer Use and
God's Land are retired. Reintroducing any retired feature requires an explicit new
product decision from the owner.

Use the current request, source, configuration and tests to determine product behavior.
Check the normal entry point and the installed or packaged build when the task requires it.
Historical roadmaps, archived designs and benchmark snapshots are evidence of their own
builds. Treat them as historical even when a source comment links to one. Verify current
platform or competitor claims against first-party sources before relying on them.
Confirm the license and provenance before reusing external source or assets.

## Naming

- **Bimax Thread** means the product's folder-bound conversation. Live engine capacity
  is a memory budget owned by `app/src/main/thread.budget.ts`.
- **Sub-agent worker** means a Node worker managed by `src/core/subagent.manager.ts`.
  Its concurrency cap in `src/core/subagent.capacity.ts` is a CPU budget.
- **Core** means a hardware CPU core. Identify the resource in each capacity limit.

## Verification

Preserve the user's work and existing behavior outside the requested change. Test the
actual end state. For coding runs, compare the diff and independent test results with
the saved receipt. For a signed candidate, identify the exact bundle, verify the
signature and use a disposable profile unless the user requests their installed app.
State which paths ran and identify anything unverified. A local signing check and
loopback exercise qualify only that candidate and those paths. Before reporting a
competitive result, check that the grader rejects invalid or unchanged outcomes.
