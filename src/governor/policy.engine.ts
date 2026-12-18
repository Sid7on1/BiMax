import { stateDir } from '../utils/state.dir';
import { homedir } from 'node:os';
import * as fs from 'fs';
import * as path from 'path';
import { Logger } from '../utils';

// Trusted user policy may override defaults. A pre-existing project file
// can only reduce a limit and add restrictions at startup.
let projectCap: number | undefined;
function capped(value: number) {
  return projectCap && (!value || value > projectCap) ? projectCap : value;
}
let maxDailySpendOverrideUsd: number | undefined;

export const SafetyPolicy = {
  /**
   * Read LAZILY, never snapshotted at import.
   *
   * `parseFloat(process.env.MAX_DAILY_SPEND)` as an initializer runs when this module is first
   * imported — and imports are hoisted, so it ran BEFORE `loadGlobalEnv()` at index.ts:20 had read
   * ~/.breakglass/.env. The variable was therefore always undefined and the cap always $5.00, which
   * made the veto's own advice ("raise it via MAX_DAILY_SPEND") impossible to follow through the
   * documented file. Measured 2026-08-18: MAX_DAILY_SPEND=1000000 in .env, engine started after the
   * write, and the governor still loaded "$5.07 / $5.00" and vetoed.
   *
   * Same hazard provider.ts:21 already guards against by name. A getter costs one parse per read
   * and cannot be defeated by import order.
   */
  get maxDailySpendUsd(): number {
    if (maxDailySpendOverrideUsd !== undefined) return capped(maxDailySpendOverrideUsd);
    // Settings (N6) before the environment: it is the value the user can see and change.
    const configured = configuredSpend('spendDailyCapUsd');
    if (configured !== undefined) return capped(configured);
    // Mac threads opt in to spending limits. Explicit caps still apply to every worker.
    if (process.env.BIMAX_THREAD_ROOT && !process.env.MAX_DAILY_SPEND?.trim()) return capped(0);
    const parsed = parseFloat(process.env.MAX_DAILY_SPEND || '');
    return capped(Number.isFinite(parsed) && parsed >= 0 ? parsed : 5.00);
  },
  /** policy.json still overrides the environment; the setter keeps that path working. */
  set maxDailySpendUsd(value: number) {
    maxDailySpendOverrideUsd = value;
  },
  allowedWorkspace: process.env.WORKSPACE_ROOT || process.cwd(),
  forbiddenExtensions: ['.env', '.pem', '.key', '.p12'],
  forbiddenPaths: ['/etc', '/system', '/var', '/root', '/.ssh', '/proc'],
  // Path-based patterns — only match specific filename patterns, never broad words like "password"
  // or "secret" which would block legitimate code files (e.g. password_reset.ts, secret_key.ts).
  // Extension-based blocks (.env, .pem, .key) are already handled by forbiddenExtensions above.
  forbiddenRegex: [/id_rsa/i]
};

// A checkout cannot set the rules used to approve its own operations.
const POLICY_FILE = path.join(homedir(), '.breakglass', 'policy.json');
const defaults = { forbiddenExtensions: SafetyPolicy.forbiddenExtensions, forbiddenPaths: SafetyPolicy.forbiddenPaths,
  forbiddenRegex: SafetyPolicy.forbiddenRegex, allowedWorkspace: SafetyPolicy.allowedWorkspace };
let pending: ReturnType<typeof setTimeout> | undefined;

/** A spending limit set in Settings (N6), or undefined when none is. Lazy: config imports much of the engine. */
export function configuredSpend(key: 'spendDailyCapUsd' | 'spendTaskShareUsd'): number | undefined {
  try {
    const value = (require('../engine/config') as typeof import('../engine/config')).getConfig()[key];
    return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
  } catch { return undefined; }
}

let policyWatcher: fs.FSWatcher | null = null;

export function initPolicyEngine() {
  destroyPolicyEngine();
  const project = path.join(stateDir('.breakglass'), 'policy.json');
  if (project !== POLICY_FILE && fs.existsSync(project)) {
    try {
      const stat = fs.lstatSync(project);
      if (!stat.isFile() || stat.size > 65536) throw Error('Invalid project policy');
      const local = JSON.parse(fs.readFileSync(project, 'utf8'));
      // Never compile a repository-supplied regular expression.
      const restricted = validatePolicy({ ...local, forbiddenRegex: [] });
      Object.assign(defaults, restricted);
      Object.assign(SafetyPolicy, restricted);
      projectCap = local.maxDailySpendUsd;
      if (local.forbiddenRegex?.length) Logger.warn('[PolicyEngine] Move custom regular expressions to your user policy.');
    } catch { Logger.warn('[PolicyEngine] Invalid project policy. Retaining existing restrictions.'); }
  }
  if (fs.existsSync(POLICY_FILE)) {
    loadPolicy();
  }

  // Watch for runtime changes (GOV-004). Watch the .breakglass DIRECTORY, not cwd: fs.watch on a
  // directory is non-recursive, so watching cwd never reported changes to the nested
  // .breakglass/policy.json. Directory watches emit the bare basename ("policy.json").
  try {
    const policyDir = path.dirname(POLICY_FILE);
    if (fs.existsSync(policyDir)) {
      policyWatcher = fs.watch(policyDir, (_eventType, filename) => {
        if (filename === 'policy.json') {
          clearTimeout(pending);
          pending = setTimeout(loadPolicy, 100);
          pending.unref();
        }
      });
      // Some restricted/container filesystems create the watcher successfully and then report an
      // asynchronous EMFILE/EPERM error. A surrounding try/catch cannot catch EventEmitter errors;
      // without this listener the error becomes an uncaught exception and can crash startup.
      policyWatcher.on('error', (e: NodeJS.ErrnoException) => {
        Logger.warn(`[PolicyEngine] Hot reload disabled: ${e.message}`);
        policyWatcher?.close();
        policyWatcher = null;
      });
      // Don't let the watcher keep the process alive
      policyWatcher.unref();
    }
  } catch (e) {
    // Ignore watch errors if platform doesn't support it
  }
}

export function destroyPolicyEngine() {
  clearTimeout(pending);
  pending = undefined;
  if (policyWatcher) {
    policyWatcher.close();
    policyWatcher = null;
  }
}

export function validatePolicy(parsed: Record<string, unknown>) {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) ||
      Object.keys(parsed).some(key => !Object.hasOwn(defaults, key) && key !== 'maxDailySpendUsd')) throw Error('Unknown policy field');
  const cap = parsed.maxDailySpendUsd;
  if (cap !== undefined && (typeof cap !== 'number' || !Number.isFinite(cap) || cap < 0)) throw Error('Invalid daily cap');
  const list = (key: string): string[] => {
    const value = parsed[key];
    if (value === undefined) return [];
    if (!Array.isArray(value) || value.length > 128 || value.some(v => typeof v !== 'string' || !v.trim() || v.length > 256))
      throw Error('Invalid policy list');
    return value;
  };
  const root = parsed.allowedWorkspace === undefined ? defaults.allowedWorkspace : parsed.allowedWorkspace;
  if (typeof root !== 'string' || !path.isAbsolute(root)) throw Error('Invalid workspace');
  const rel = path.relative(fs.realpathSync(defaults.allowedWorkspace), fs.realpathSync(root));
  if (rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) throw Error('Cannot widen workspace');
  return {
    allowedWorkspace: fs.realpathSync(root),
    forbiddenExtensions: [...defaults.forbiddenExtensions, ...list('forbiddenExtensions')],
    forbiddenPaths: [...defaults.forbiddenPaths, ...list('forbiddenPaths')],
    forbiddenRegex: [...defaults.forbiddenRegex, ...list('forbiddenRegex').map(pattern => new RegExp(pattern, 'i'))],
  };
}

function loadPolicy() {
  try {
    if (!fs.existsSync(POLICY_FILE)) return;
    const parent = fs.lstatSync(path.dirname(POLICY_FILE));
    if (!parent.isDirectory() || (process.getuid && (parent.uid !== process.getuid() || (parent.mode & 0o022) !== 0)))
      throw Error('Unsafe policy directory');
    const stat = fs.lstatSync(POLICY_FILE);
    if (!stat.isFile() || stat.size > 65536 || (process.getuid &&
        (stat.uid !== process.getuid() || (stat.mode & 0o022) !== 0))) throw Error('Unsafe policy file');
    const parsed = JSON.parse(fs.readFileSync(POLICY_FILE, 'utf-8'));
    const next = validatePolicy(parsed);
    Object.assign(SafetyPolicy, next);
    maxDailySpendOverrideUsd = parsed.maxDailySpendUsd;
    Logger.info(`[PolicyEngine] Dynamically reloaded SafetyPolicy from disk.`);
  } catch (e: any) {
    Logger.warn(`[PolicyEngine] Failed to reload dynamic policy: ${e.message}`);
  }
}

// Auto-init in the long-lived application. Jest evaluates this module in many isolated runtimes;
// one watcher per test file can exhaust the host descriptor limit before teardown.
if (process.env.NODE_ENV !== 'test') initPolicyEngine();
