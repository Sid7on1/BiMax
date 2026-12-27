# Long runs in Bimax for Mac

The goal is a reviewable change that meets the user's request. By default, finish as soon as that is verified. You can opt into further review while there is time and budget. A longer run is useful only while the work advances.

## Product path

1. Start in the project composer or the quick bar. Review the goal, dollar budget, and deadline before starting. Keep the existing local morning option and add elapsed durations through seven days. Work from a pinned Git commit in a separate checkout. Leave the user's current branch and uncommitted changes alone.
2. Have the agent inspect the project, define measurable criteria, plan milestones, implement, test, review the diff, and record open decisions. Carry the goal and remaining resources into each follow-up. Use exact edits, supported offline checks, and local milestone commits. Keep scope, sensitive files, network consent, and explicit approvals intact.
3. Keep one scheduler responsible for the next milestone. Save the new turn identity before dispatch, keep the Mac awake only during active runs, and stop on an interrupt, expired deadline, failed persistence, exhausted budget, or repeated lack of progress. Pause on relaunch. Require an explicit resume of the original checkout with the original deadline and spend.
4. Apply one budget across UTC days in the engine's shared reservation transaction. Include unsettled and uncertain charges. The existing machine and per-turn limits still apply. A request that costs more than its estimate can exceed the estimate. Charge actual usage and refuse subsequent requests.
5. Require the engine's outcome gate, a current verification receipt, and a clean branch containing real changes before calling the work finished. Keep a briefing with the commit range, outstanding edits, checks, spending and stop reason. Leave merging and publishing to the user.

## Verification

Use temporary Git repositories and a disposable profile. Exercise the desktop launch path, elapsed deadlines, overnight rollover, stale or missing evidence, unchanged commits, repeated turns, cancellation, interrupted recovery, and failure to save. Compare the saved record and briefing to independent checks and the actual diff. Check both TypeScript projects and the locally signed Mac candidate. Separate simulated time and loopback provider results from real elapsed runs and live provider performance.

## Starting and reviewing a run

Open the top level of a Git repository with at least one commit. Commit the starting material you want included. A long run starts at the current commit, so unsaved and uncommitted edits stay in the original checkout. In the project composer choose **Approvals → Plan a long run…**. The quick bar also offers **Start a Long Run…** in its menu. Give the agent a specific goal, describe what should remain unchanged, and name the checks you expect. For example, “Fix the parser for escaped quotes, add a regression case, and preserve the public API. Run npm test.”

The defaults are eight hours and $5. Choose a duration of up to seven days or the next local clock time within 16 hours. The total budget accepts $1–$100. Leave the app open on a powered Mac with a working provider connection. The sleep assertion prevents idle sleep. It cannot run work while macOS is suspended. The original deadline keeps advancing during sleep and while the app is closed.

Follow the run in the quick bar. Spend shown there is from the last checkpoint. **Stop** ends the run and retains the branch. If Bimax quits during a run, reopen its conversation and choose **Resume** after inspecting the checkout. The deadline, branch, and budget carry over. Resume will refuse a changed checkout identity, expired deadline, or exhausted budget.

A turn that still needs a check can continue. The app normally stops after three turns without a new milestone. Every run allows at most 256 continuations and needs more than five minutes left to start another turn. Hard failures and interactive approval requests stop the run. Existing provider and per-turn limits still apply. A long run uses local search and optional on-device reranking. Remote embedding and reranking requests have no shared cost reservation and are disabled during the run.

The briefing includes the branch, checks, costs, stop reason, outstanding edits and commands to review the changes. A passing receipt describes the checks that ran. Inspect the diff, especially changes to tests and configuration, before merging. Unsupported checks and work that needs access beyond the folder can require a separate interactive task.

## Continuous review

Select **Keep reviewing and improving after the first verified result** to let Bimax revisit the project. Once the branch has changes, Bimax can review up to 13 different areas without another change. Reviews include error handling, usability, preserving user data, repeatability and independent examples. A verified result can end the run in the final 12 minutes. An earlier verified commit stays visible if later work stops before verification.

For a new project, you can start from an empty Git commit and describe a Node.js or JavaScript tool in the goal. When the built-in Node test guidance applies, Bimax can independently run a single Node command declared in the root package’s `bin` field. This additional check runs only in continuous review. Existing projects, other runtimes, multiple entry points and custom test instructions can fall outside its scope.

Bimax runs the command with `--help` in a read-only snapshot on macOS. The command has no network access and can write its temporary files only in a private test folder. Bimax uses a small set of recognized argument patterns, such as `convert <input> <output>`, `index <folder> [index-file]` or `preview <root> <path>`. File and folder checks use synthetic Markdown files. They can detect missing output, success on missing input, lost previous output, or previews that leave the selected folder. For a compatible positional ZIP argument, Bimax also compares stored and DEFLATE archives containing the same synthetic text. This can expose a decompression error even if the project’s own test writer and reader share a bug. The check does not establish whether the application interprets the contents correctly. A command that cannot handle the sample may receive only a launch check. Read the scope in the briefing.

A failed independent check sends the finding back to the next turn and prevents verified completion. Removing a command from help leaves earlier failures open. The project test exit code remains visible. The findings belong to the revision that was exercised, and a passing independent check alone cannot complete a run.

## Repeatable qualification

Use Node 24 with the project dependencies installed. Build the engine with `npm run build:engine`. Run `node app/scripts/verify-long-run.cjs` from the repository root, or pass the candidate’s `Contents/Resources/engine/index.js` as its first argument. The harness creates a disposable local repository and profile. It runs the desktop Thread manager and long-run code with a real engine worker, a scripted loopback provider, and stand-ins for Electron notifications and power assertions. It compares the saved receipt, edited file hash, final commit, clean original checkout, and independent test output. The first turn deliberately omits a requested check.

Append one of these options after the engine path to reproduce a specific recovery. Each invocation creates fresh fixtures.

| Option | Scenario |
| --- | --- |
| `--retry-check` | A failed check exhausts its retry allowance. The worker switches turns and gathers fresh evidence. |
| `--cli-review` | A converter passes its own suite and asks to finish. Missing input erases an existing output. Bimax catches that and verifies a second commit after repair. |
| `--cli-no-finish` | The converter passes its suite but the model leaves the outcome open. Independent diagnostics still reach the repair turn. |

Run `npm --prefix app run build` and `node app/scripts/ui/long-run.mjs` for the renderer fixture. The timing tests in `night.runner.test.ts` advance a simulated clock through hour 167 with seven real local commits. The spending tests exercise midnight rollover, outstanding reservations and late settlement separately. These checks do not establish continuous real-time uptime or a model’s ability to solve an arbitrary project.
