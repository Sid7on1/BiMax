import { NODE_SHIFT_CHECK } from './shift.project';
import { offlineProjectCheck } from '../tools/shell.checks';
import { isRepoWideEvidenceCommand } from '../mind/epistemic.ledger';
import type { ToolRegistry } from '../tools/tool.registry';

type Schema = ReturnType<ToolRegistry['getSchemas']>[number];

// Presentation only. No approved commands, grants or task inputs originate here.
export function isMainShift(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.BIMAX_UNATTENDED === '1' && !!env.BIMAX_THREAD_ROOT &&
    /^bimax\/night-[a-z0-9-]+$/.test(env.BIMAX_SHIFT_BRANCH ?? '') && !(Number(env.BIMAX_SUBAGENT_DEPTH) > 0);
}

export function isOngoingReview(): boolean {
  return process.env.BIMAX_SHIFT_REVIEW === '1' && isMainShift();
}

export const SHIFT_CRITERIA_GUIDANCE = 'Define testable product behavior with verification="build_test". The runner separately checks the Git revision and clean checkout. Track commits and Git status as tasks. User sign-off is unavailable during unattended work. A self-reported claim cannot verify a criterion. Preserve any requirement you cannot test as an unresolved gap.';

// The displayed goal omits the runner's boilerplate. Only recognize our
// own fixed check when the user hasn't named a check. This labels required
// evidence, never permission to run a shell command.
export function shiftVerificationCommands(explicit: string[], query: string): string[] {
  if (!explicit.length && isOngoingReview() &&
      query.endsWith('\n' + NODE_SHIFT_CHECK)) return ['node --test'];
  return explicit;
}

export function shiftChecks(required: readonly string[] = []): string[] {
  return required.filter(command => offlineProjectCheck(command) && !/[\r\n;&|<>]/.test(command));
}

export function shiftInstructions(checks: string[]) {
  return [
    '### UNATTENDED CHECKOUT',
    'Inspect source and tests with ReadFileTool, GrepTool and GlobTool. Define measurable build_test criteria in OutcomeTool before implementation.',
    ...(isOngoingReview() ? [SHIFT_CRITERIA_GUIDANCE, 'Deletion is unavailable. Keep diagnostics inside a real regression test with assertions. Avoid temporary scripts and debug files. Repair a broken test fixture in place and keep the assertion meaningful.'] : []),
    'Always use paths relative to the checkout. Change existing files with EditFileTool or MultiEditTool, one function or smaller region per edit. WriteFileTool can only create new files.',
    checks.length ? 'Run each requested check directly in BashTool, one per call, exactly as written: ' + checks.join(', ') + '.' :
      'Use BashTool for direct offline project checks. For a new JavaScript project without a test script, write node:test cases for the actual code and run node --test alone.',
    'No installs, debug scripts, inline commands, shell wrappers, prompts or network calls. Diagnose using the failure output. Rerun failing checks after correcting the source, before adding new tests.',
    'Inspect the diff and test each milestone. Mark implemented tasks completed before running final checks. Never set a task to verified without fresh trusted evidence.',
    'Commit through GitTool with named paths and a message beginning "milestone: ". Read GitTool status for filenames and include all required source, tests, documentation and dependencies. A passing test with untracked files may fail in a clean checkout.',
    'Review the changes against each requirement. Rerun the project checks after the last commit, confirm clean GitTool status and finish through OutcomeTool.',
  ].join('\n');
}

const editing = new Set(['EditFileTool', 'MultiEditTool', 'WriteFileTool', 'CreateDirectoryTool']);
const interactive = new Set(['AskUserTool', 'DeleteTool', 'ChangeDirectoryTool', 'SymbolEditTool']);

// Project a fresh schema for each round. Do not mutate the shared registry
// or add a missing capability to a scoped turn.
export function shiftSchema(schema: Schema, defining: boolean, checks: string[]): Schema | undefined {
  const { name, input_schema: input } = schema;
  if (interactive.has(name) || (defining && editing.has(name))) return undefined;
  const fields = input?.properties;
  if ((name === 'EditFileTool' || name === 'MultiEditTool') && fields) return { ...schema,
    description: 'Edit a specific region of an existing file. Copy a unique oldString verbatim and provide a nonempty newString. Use relative paths. Whole-file replacement, replaceAll and changes to pre-existing project exports require approval. Avoid redundant copies.' };
  if (name === 'WriteFileTool') return { ...schema,
    description: 'Create a NEW file only. Existing paths will be refused. Use EditFileTool for existing files.' +
      (isOngoingReview() ? ' Only create deliverables. Standalone debug scripts cannot be run or deleted. Put diagnostics in meaningful regression tests.' : '') };
  if (name === 'GitTool' && fields?.action) return { ...schema,
    description: 'Inspect status, diff or log. Commit a tested milestone with explicit paths and a milestone: message. Staging is automatic.',
    input_schema: { ...input, properties: { ...fields,
      action: { ...fields.action, enum: defining ? ['status', 'diff', 'log'] : ['status', 'diff', 'log', 'commit'] },
      paths: { type: 'string', description: 'Required for commit. Space-separated relative file paths, without wildcards.' },
      message: { type: 'string', description: 'Required for commit. Start with "milestone: " followed by a summary.' },
    } } };
  if (name === 'BashTool' && fields?.command) return { ...schema,
    description: checks.length ? 'Run a requested offline check exactly as written in the foreground. No flags, wrappers or pipelines. Use GitTool for status, diff and log.' :
      'Run one direct offline project check, e.g. node --test for Node tests. No inline scripts, wrappers or pipelines. Use dedicated tools for file operations and Git.',
    input_schema: { ...input, properties: { ...fields,
      ...(fields.background && { background: { type: 'boolean', enum: [false], description: 'Only foreground checks can verify this run.' } }),
      command: { type: 'string',
      description: checks.length ? 'Requested checks: ' + checks.join(', ') : 'Single offline check command.',
      // Keep broader verification available if only targeted checks were named.
      ...(checks.some(isRepoWideEvidenceCommand) && { enum: checks }),
    } } } };
  // A review can define another contract after the first milestone.
  // Show the same verification guidance during both definitions.
  const reviewing = name === 'OutcomeTool' && isOngoingReview();
  if (name === 'OutcomeTool' && (defining || reviewing)) {
    const criteria = fields?.criteria;
    const item = criteria?.items;
    const verification = item?.properties?.verification;
    const description = 'Required before editing. Define the complete objective. Use verification="build_test" for all automated test, command and build criteria.' +
      (reviewing ? ' ' + SHIFT_CRITERIA_GUIDANCE : '');
    if (verification) schema = { ...schema, input_schema: { ...input, properties: { ...fields,
      criteria: { ...criteria, items: { ...item, required: [...new Set([...(item.required ?? []), 'verification'])],
        properties: { ...item.properties, verification: { ...verification,
          ...(reviewing && Array.isArray(verification.enum) && { enum: verification.enum.filter((value: string) => value !== 'other' && value !== 'user') }),
          description: 'Choose build_test for a command. Put the check name in description.' } } } },
    } } };
    if (defining) return { ...schema, description };
  }
  if (name === 'OutcomeTool') {
    const actions = fields?.action?.enum;
    // A solo review has no isolated assignment to merge. Do not invite
    // the model to use integration actions to attest its own test results.
    const solo = Array.isArray(actions) && reviewing;
    return { ...schema,
      ...(solo && { input_schema: { ...schema.input_schema, properties: { ...schema.input_schema.properties, action: { ...fields.action,
        enum: actions.filter((action: string) => !['integrate_task', 'confirm_integration'].includes(action)),
      } } } }),
      description: 'Inspect status. For set_tasks supply tasks with a title per milestone. For update_task use task_id and task_status completed for implemented work. Clear a resolved blocker with set_blocker and blocker="". Only an engine check can prove tests passed. Fix any failures before asking to finish. Use finish_status verified after fresh passing post-commit checks.' +
        (reviewing ? ' ' + SHIFT_CRITERIA_GUIDANCE : '') };
  }
  return schema;
}
