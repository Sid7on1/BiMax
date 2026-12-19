import { BOOT_LADDER, type CrashRecord, type SupervisorStatus } from './supervisor/types';

export const DIAGNOSTIC_EXPORT_OMISSIONS = [
  'API keys, tokens, passwords and environment variables',
  'project paths, file contents and source code',
  'conversation and model transcript content',
  'raw engine logs and crash log tails',
] as const;

// Crash history is read from disk. TypeScript types alone do not constrain
// extra keys, free-form reasons or malformed values in old journal records.
const phases = [...BOOT_LADDER, 'idle', 'degraded', 'restarting', 'stopping', 'exited', 'failed'];
const kinds = [
  'clean_shutdown',
  'crash',
  'external_kill',
  'startup_timeout',
  'unresponsive',
  'protocol_failure',
  'spawn_error',
];
const profiles = ['full', 'conservative', 'minimal'];
const ids = ['nativeCompression', 'headroomProxy', 'codebaseMemory', 'persistentGraph', 'autoIndex', 'drivesBoot'];
const reasons = [
  ...kinds,
  'ready',
  'stopped',
  'stop_requested',
  'relaunch',
  'launch',
  'boot_progress',
  'capabilities_shed',
  'restart_budget_exhausted',
];
const number = (value: unknown) => (Number.isFinite(value) ? value : undefined);
const flag = (value: unknown) => (typeof value === 'boolean' ? value : undefined);
const allowed = (value: string, values: string[]) => (values.includes(value) ? value : undefined);
function capabilities(items: CrashRecord['capabilities']) {
  return Array.isArray(items)
    ? items
        .filter((item) => ids.includes(item?.id))
        .slice(0, ids.length)
        .map((item) => ({ id: item.id, enabled: flag(item.enabled) }))
    : [];
}

/**
 * A deliberately allowlisted support bundle. Adding a new field requires choosing it here; passing
 * a large runtime object through JSON.stringify can never silently widen the privacy boundary.
 */
export function buildDiagnosticExport(input: {
  now: () => Date;
  status: SupervisorStatus | null;
  crashes: CrashRecord[];
}): Record<string, unknown> {
  const heartbeat = input.status?.lastHeartbeat;
  return {
    schemaVersion: 1,
    generatedAt: input.now().toISOString(),
    privacy: {
      localFirst: true,
      destinationChosenByUser: true,
      omitted: [...DIAGNOSTIC_EXPORT_OMISSIONS],
    },
    product: {
      mode: 'agentic-coding-ide',
      nativeAutomation: 'disabled',
    },
    supervisor: input.status
      ? {
          phase: allowed(input.status.phase, phases),
          reason: allowed(input.status.reason, reasons),
          attempt: number(input.status.attempt),
          generation: number(input.status.generation),
          profile: allowed(input.status.profile, profiles),
          capabilities: capabilities(input.status.capabilities),
          degradedCapabilities: ids.filter(
            (id) =>
              Array.isArray(input.status?.degradedCapabilities) &&
              input.status.degradedCapabilities.some((value) => value === id),
          ),
          lastHeartbeat: heartbeat
            ? {
                at: number(heartbeat.at),
                uptimeMs: number(heartbeat.uptimeMs),
                rssMb: number(heartbeat.rssMb),
                heapMb: number(heartbeat.heapMb),
                eventLoopDelayMs: number(heartbeat.eventLoopDelayMs),
                activeTurn: flag(heartbeat.activeTurn),
              }
            : null,
        }
      : null,
    crashes: input.crashes.slice(-10).map((crash) => ({
      at:
        typeof crash.at === 'string' && Number.isFinite(Date.parse(crash.at))
          ? new Date(crash.at).toISOString()
          : undefined,
      kind: allowed(crash.kind, kinds),
      lastPhase: allowed(crash.lastPhase, phases),
      uptimeMs: number(crash.uptimeMs),
      exitCode: number(crash.exitCode) ?? null,
      signal:
        typeof crash.signal === 'string'
          ? (allowed(crash.signal, [
              'SIGKILL',
              'SIGABRT',
              'SIGTERM',
              'SIGSEGV',
              'SIGBUS',
              'SIGINT',
              'SIGHUP',
              'SIGTRAP',
            ]) ?? null)
          : null,
      protocol: number(crash.protocol),
      memory: { freeMb: number(crash.memory?.freeMb), totalMb: number(crash.memory?.totalMb) },
      profile: allowed(crash.profile, profiles),
      capabilities: capabilities(crash.capabilities),
      attempt: number(crash.attempt),
      interruptedWork: flag(crash.interruptedWork),
      recovery: allowed(crash.recovery, ['auto_restart', 'budget_exhausted', 'intentional', 'manual']),
    })),
  };
}
