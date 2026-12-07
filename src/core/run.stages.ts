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

export function stageFiles(stage: RepairStage): string[] {
  return [stage.file, ...(stage.additionalFiles ?? [])];
}

function validFile(file: unknown): file is string {
  return typeof file === 'string' && file.length <= 240 && /^[\w-][\w.-]*(?:\/[\w-][\w.-]*)*$/.test(file);
}

export function validRepairStages(value: unknown): value is RepairStage[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > 8 || (value.length === 1 && !value[0]?.generalCheck)) return false;
  if (!value.every(stage =>
    stage && validFile(stage.file)
    && (stage.additionalFiles === undefined || (Array.isArray(stage.additionalFiles)
      && stage.additionalFiles.length <= 3 && stage.additionalFiles.every(validFile)))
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
  return new Set(files).size === files.length && !files.some(file => protectedFiles.has(file))
    && new Set(value.map(stage => stage.command)).size === value.length;
}

export function repairStageLines(stages: readonly RepairStage[]): string {
  return stages.map((stage, index) => {
    const info = `${index + 1}. ${stage.packageDir ? `Package ${stage.packageDir}\n   ` : ''}Edit ${stageFiles(stage).join(', ')}${stage.goal ? ` — ${stage.goal}` : ''}\n   Run ${stage.command}`;
    const check = stage.generalCheck;
    if (!check) return info;
    return `${info}\n   Check source: ${check.evidenceFile}\n   Require exit code 0${check.successLine ? ` and the output line ${JSON.stringify(check.successLine)}` : ''}`;
  }).join('\n\n');
}

/** Bind only explicit, sequential file/check pairs in the person's instruction. */
export function repairStages(prompt: string): RepairStage[] | undefined {
  const entries = prompt.split(/\r?\n/).map(line => line.trim()).filter(line => /^\d+\.\s/.test(line));
  const stages: RepairStage[] = [];
  for (const [index, entry] of entries.entries()) {
    const match = /^(\d+)\. Edit `([^`]+)`[^;`]*; verify with `([^`]+)`\.?$/i.exec(entry);
    if (!match || Number(match[1]) !== index + 1) return undefined;
    const command = normalizeVerificationCommand(match[3]);
    const packageDir = javascriptRepairCheck(command)?.packageDir;
    stages.push({ file: match[2], ...(packageDir ? { packageDir } : {}), command });
  }
  if (validRepairStages(stages)) return stages;
  return undefined;
}
