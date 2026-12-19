import { BashStaticAnalyzer } from '../governor/bash.analyzer';
import { isApprovalReadOnlyShellCommand } from '../tools/shell.readonly';

/** The non-thread auto fallback cannot waive the desktop shell policy. */
export class YoloClassifier {
  private readonly analyzer = new BashStaticAnalyzer();
  private ready?: Promise<void>;

  constructor(_llm?: unknown) {}

  public async evaluateAction(action: string, _context?: unknown): Promise<boolean> {
    if (!isApprovalReadOnlyShellCommand(action)) return false;
    await (this.ready ??= this.analyzer.warmUp());
    if (!this.analyzer.isAstReady()) return false;
    const result = this.analyzer.analyze(action);
    return result.category === 'read' && result.risk === 'none';
  }
}
