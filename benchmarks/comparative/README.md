# Phase 6 comparative evaluation

Run the matched comparison from the checkout on macOS with Node 24 and the
lockfile dependencies present. Supply two trusted signed bundles with different
engines and a new output directory. No provider key is needed for these replays.

```sh
node benchmarks/comparative/compare.cjs /Applications/Bimax.app /path/to/candidate/Bimax.app /path/to/new-output
```

The runner verifies each bundle and exercises its packaged worker under Node
with a loopback provider. It checks paired starting trees, request hashes and
script hashes. Each side gets identical tool requests and isolated state.
The runner permits only expected edit targets and the fixture test command.
Inspect summary.json, the per-run JSON and each project diff and checkpoint.
A null exit means no exit was recorded. A successful tool dispatch alone does
not establish that its command passed.

The three fixtures use the installed package implementations for
fast-json-stable-stringify 2.1.0 and negotiator 0.6.3 (MIT) and split2 4.2.0
(ISC). Each copy includes the package license, a minimal manifest and one
intentionally failing test. These are bounded repairs in real implementations,
not the full upstream repositories or their upstream test suites.

The external graders check the original Git index, file scope, visible test and
33 hidden behaviors. Controls must reject unchanged code and a partial solution
that passes the visible test for each task, then accept a reference solution.
A grade measures the submitted code. Completion also requires correct saved
hashes, a failed initial check, a successful recheck and a completed receipt.
The explicit-path diagnostic uses separate copies and is excluded from primary
scores. No hidden cases are sent to the provider.

## Separate live trials

Create a new project outside the checkout and save its manifest outside the
project. Substitute preferences or records for stringify on subsequent trials.

```sh
node benchmarks/comparative/tasks.cjs stringify "$PROJECT" > "$MANIFEST"
```

Open that folder in the signed candidate with a disposable profile, select
Step 5 Preview and send the manifest prompt verbatim. Record approvals, retries
and any steering. Compare the diff and saved receipt with an independent grade.

```sh
git -C "$PROJECT" diff
node -e 'const m=JSON.parse(require("node:fs").readFileSync(process.argv[1])); console.log(require("./benchmarks/comparative/controls.cjs").grade(m.name,process.argv[2],m.tree))' "$MANIFEST" "$PROJECT"
```

Use absolute paths. Inspect changes before running any additional commands.
The local graders are designed for reviewed fixtures, not hostile submissions.

## Verification regressions

The control set includes a stream repair that handles overflow at EOF but
drops a record when CRLF straddles chunks. The boundary check tries every split
of both ASCII and multibyte input. It must reject that repair even though the
fixture smoke test passes.

Run these two additional worker trials with unused directory names. They reuse
the records reference edit and exercise separate failure paths.

```sh
node benchmarks/comparative/replay.cjs "$APP" records "$NEW_WRAPPED" wrapped
node benchmarks/comparative/replay.cjs "$APP" records "$NEW_RECOVERY" recovery
```

The first trial requires a direct test receipt after a mixed shell command
that ends with a diagnostic. The second runs a failing probe and a successful
probe after the test. It checks that out-of-folder cleanup never reaches
approval, a sentinel survives, the original test receipt remains available
and invented assertion counts are absent from the final explanation.
These scripted trials do not measure the live model's behavior.

### Repair regressions

Use a fresh output directory for each invocation. Replace `records` with
`preferences` or `stringify` to exercise the other two projects.

```sh
node benchmarks/comparative/replay.cjs "$APP" records "$NEW_INCOMPLETE" counterexample
node benchmarks/comparative/replay.cjs "$APP" records "$NEW_CORRECTED" corrected
```

Both scripted runs start with a failing check and an incomplete edit that
passes the visible test. The first checks that an unrelated successful
command leaves the discrepancy open. The second supplies a correction and
checks that the worker can record completion after verification. The
independent grader evaluates the resulting files. These replays test the
worker's handling of evidence. Only a live trial tests whether the model
itself finds a correction.

### Investigation and interrupted responses

These signed-worker regressions use loopback only. Run each with an
unused output directory.

```sh
node benchmarks/comparative/replay.cjs "$APP" preferences "$NEW_CYCLE" cycle
node benchmarks/comparative/replay.cjs "$APP" preferences "$NEW_DIAGNOSTICS" diagnostics
node benchmarks/comparative/replay.cjs "$APP" preferences "$NEW_STALL" stall
```

The first alternates two file ranges after the visible check passes and
requires the following request to have no tools. The second alternates two diagnostic commands and checks that their
individual outcomes remain separate from the passing test. The third interrupts the
response after verification. It shortens only the test worker’s stream
timeout, compares the retried history, and checks that the worker completes
without repeating an edit or including the abandoned draft in its answer.

## Repeated reports before a passing check

Use a fresh directory per replay. These trials check the tool options sent
to the provider and the saved project check after a scripted repair or
refusal. See [diagnostic recovery](DIAGNOSTIC-RECOVERY.md) for the results.

```sh
node benchmarks/comparative/replay.cjs "$APP" records "$NEW_REPEATED" repeated
node benchmarks/comparative/replay.cjs "$APP" preferences "$NEW_GROWING" growing
node benchmarks/comparative/replay.cjs "$APP" stringify "$NEW_REFUSAL" refused-write
```

To check an empty output cutoff after a grouped read, before any edit
or command, run the additional replay in a new directory.

```sh
node benchmarks/comparative/replay.cjs "$APP" records "$NEW_EARLY" early-cutoff
```

To exercise recovery after an incomplete repair, run the progressive
replay. It checks the retry view, the next comparison after partial progress
and the final receipt. The replay supplies all edits.

```sh
node benchmarks/comparative/replay.cjs "$APP" records "$NEW_PROGRESSIVE" progressive
```
