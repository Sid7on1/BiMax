/**
 * Core interface contracts for BreakGlassWing.
 * These decouple concrete implementations from consumers,
 * enabling dependency injection and testability.
 */

/** Internal evidence from the exact patch executor. Cannot be supplied by JSON tool arguments. */
export const EXACT_PROJECT_EDIT = Symbol('exactProjectEdit');
export const PATCH_PREVIEW = Symbol('patchPreview');

/** Only the foreground Bash implementation can accept an offline, read-only launch. */
export const DEFER_UNDO = Symbol('deferUndo');
/** A local GitTool checkpoint in the desktop's assigned worktree. */
export const SHIFT_COMMIT = Symbol('shiftCommit');
export const OFFLINE_CHECK = Symbol('offlineCheck');

export interface IGovernor {
  approveTaskExecution(taskType: string, payload: any): Promise<void>;
}

export interface IEventBus {
  emit(event: string, ...args: any[]): boolean;
  on(event: string, handler: (...args: any[]) => void): void;
  off(event: string, handler: (...args: any[]) => void): void;
}

export interface ILogger {
  info(message: string): void;
  warn(message: string): void;
  error(message: string): void;
}

export interface IShutdownCoordinator {
  registerTeardownHook(hook: () => Promise<void>): void;
  initiateShutdown(): Promise<void>;
}
