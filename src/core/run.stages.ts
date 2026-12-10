import { redactForLedger } from './execution.ledger';
import { checkpointVerificationCommand, javascriptRepairCheck, normalizeVerificationCommand } from './run.verification';
import { generalRepairCommand, validGeneralRepairCheck, type GeneralRepairCheck } from './general.repair.check';

export interface RepairStage {
  file: string;
  additionalFiles?: string[];
  packageDir?: string;
  generalCheck?: GeneralRepairCheck;
  command: string;
  goal?: string;
}

export const MAX_RUN_STEPS = 128;

export function stageFiles(stage: RepairStage): string[] {
  return [stage.file, ...(stage.additionalFiles ?? [])];
}

// Edit paths are literal filesystem paths, including Expo/Next route segments. They never
// become command arguments. Check argv and evidence paths keep their separate validation.
export function validRepairFile(file: unknown): file is string {
  return typeof file === 'string' && file.length <= 240 && file.split('/').every(segment =>
    /^(?:[\w-][\w.-]*|(?:\[(?:\.\.\.)?[\w-]+\]|\[\[\.\.\.[\w-]+\]\])(?:\.[\w.-]+)?|\([\w-]+\))$/.test(segment));
}

export function validRepairStages(value: unknown): value is RepairStage[] {
  if (!Array.isArray(value) || !value.length || value.length >= MAX_RUN_STEPS) return false;
  if (!value.every(stage =>
    stage && validRepairFile(stage.file)
    && (stage.additionalFiles === undefined || (Array.isArray(stage.additionalFiles)
      && stage.additionalFiles.length < MAX_RUN_STEPS && stage.additionalFiles.every(validRepairFile)))
    && typeof stage.command === 'string' && stage.command.length <= 400
    && stage.command === normalizeVerificationCommand(stage.command)
    && (stage.generalCheck === undefined ? checkpointVerificationCommand(stage.command)
      : validGeneralRepairCheck(stage.generalCheck) && stage.command === generalRepairCommand(stage.generalCheck))
    && redactForLedger(stage.command) === stage.command
    && (stage.goal === undefined || (typeof stage.goal === 'string' && stage.goal.length > 0 && stage.goal.length <= 180
      // eslint-disable-next-line no-control-regex -- Approved stage goals must exclude control characters.
      && !/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/u.test(stage.goal) && stage.goal === redactForLedger(stage.goal))))) return false;
  if (!value.every(stage => {
    if (stage.generalCheck) return stage.packageDir === undefined;
    const scope = javascriptRepairCheck(stage.command)?.packageDir;
    return stage.packageDir === scope && (!scope || stageFiles(stage).every(file => file.startsWith(scope + '/')));
  })) return false;
  const files = value.flatMap(stageFiles);
  const protectedFiles = new Set(value.flatMap(stage => stage.generalCheck ? [stage.generalCheck.evidenceFile] : []));
  return files.length + value.length <= MAX_RUN_STEPS && !files.some(file => protectedFiles.has(file))
    && value.every(stage => {
      const edits = stageFiles(stage);
      return new Set(edits).size === edits.length;
    });
}

export function repairStageLines(stages: readonly RepairStage[]): string {
  return stages.map((stage, index) => {
    const info = `${index + 1}. ${stage.packageDir ? `Package ${stage.packageDir}\n   ` : ''}Edit ${stageFiles(stage).join(', ')}${stage.goal ? ` — ${stage.goal}` : ''}\n   Run ${stage.command}`;
    const check = stage.generalCheck;
    if (!check) return info;
    return `${info}\n   Check source: ${check.evidenceFile}\n   Require exit code 0${check.successLine ? ` and the output line ${JSON.stringify(check.successLine)}` : ''}`;
  }).join('\n\n');
}
