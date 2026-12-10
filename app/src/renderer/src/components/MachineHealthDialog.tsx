import React, { useCallback, useState } from 'react';
import { CapabilityBanner } from './CapabilityBanner';
import type { CapabilityNotice } from '../engine.state';
import {
  Cpu, HardDrive, Thermometer, CheckCircle2, ShieldCheck, Activity, X,
  ScrollText, ChevronRight, ChevronDown, Copy, Check, RefreshCcw,
} from 'lucide-react';
import { Dialog, DialogContent, DialogTitle } from './ui/dialog';
import { copyText } from '../copy.text';
import type { Phase9View } from '../usePhase9';
import type { WorkspaceToolStatus } from '../../../phase9/workspace.capabilities';
import './settings.css';

/**
 * Machine & Environment — measured, not asserted.
 *
 * Every figure in this dialog used to be a literal typed into the JSX: "CPU Load 14%", "6.4 GB of
 * 16 GB", "Thermal Nominal", "Python v3.13", "Bun v1.2", and a green banner declaring "Zero
 * toolchain conflicts detected on this Mac". App.tsx passed `trustReport={null}`, so none of it was
 * ever connected to anything — on an 8 GB machine it still reported 16 GB, and it named an Electron
 * version two majors behind the one it was running in.
 *
 * The data it needed was already arriving twice over and being discarded:
 *   hardware  → `phase9.runtime.signals`, measured in main by `currentRuntimeSignals()`
 *   toolchain → `phase9.environment.tools`, a bounded read-only probe of 13 real executables
 * Both are polled every 30 s by `usePhase9`, which App.tsx already holds.
 *
 * Two rules this file now keeps:
 *   1. Nothing is displayed that is not measured. CPU *load* is measured nowhere, so the tile shows
 *      core count instead of inventing a percentage.
 *   2. The health line reports what the probe found, including "still checking" and "some tools
 *      were not found". It never claims a clean bill of health it did not verify.
 */

function gb(mb: number): string {
  return `${(mb / 1024).toFixed(1)} GB`;
}

const PRESSURE_TONE: Record<string, string> = {
  normal: 'text-green',
  warning: 'text-amber',
  critical: 'text-rust',
  unknown: 'text-dim',
};

const THERMAL_LABEL: Record<string, string> = {
  nominal: 'Nominal',
  fair: 'Fair',
  serious: 'Serious',
  critical: 'Critical',
  unknown: 'Unknown',
};

const THERMAL_TONE: Record<string, string> = {
  nominal: 'text-green',
  fair: 'text-green',
  serious: 'text-amber',
  critical: 'text-rust',
  unknown: 'text-dim',
};

/** A dash, never a guess: the tile renders this whenever the signal has not arrived yet. */
const PENDING = '—';

function Tile({ label, value, note, tone }: {
  label: string; value: string; note: string; tone?: string;
}): React.ReactElement {
  return (
    <div className="settings-health-tile">
      <div className="text-[10px] text-dim uppercase tracking-wide">{label}</div>
      <div className="text-[16px] font-semibold tabular-nums text-ink mt-0.5">{value}</div>
      <div className={`text-[9.5px] mt-0.5 ${tone ?? 'text-dim'}`}>{note}</div>
    </div>
  );
}

function ToolRow({ tool }: { tool: WorkspaceToolStatus }): React.ReactElement {
  return (
    <div className="settings-data-row">
      <span className="text-ink font-mono text-[12px] truncate">{tool.label}</span>
      {tool.state === 'ready' ? (
        <span className="font-mono text-[11px] text-dim shrink-0">
          {tool.version ? `v${tool.version.replace(/^v/, '')}` : (
            <span className="text-green flex items-center gap-1"><CheckCircle2 size={12} /> Installed</span>
          )}
        </span>
      ) : (
        <span className="font-mono text-[11px] text-dim shrink-0">
          {tool.state === 'missing' ? 'not found' : 'unverified'}
        </span>
      )}
    </div>
  );
}

/**
 * The engine's recent stderr, on demand.
 *
 * A crashed engine already left a redacted `logTail` in the crash journal, so the reason a DEAD
 * engine died was recoverable. The reason a LIVE one was misbehaving was not reachable from
 * inside the app at all: engine stderr is diverted to <userData>/engine.log precisely so it can
 * never corrupt the NDJSON protocol stream, and no surface ever read it back. `crashHistory()`
 * and `diagnostics()` have both been on the preload bridge since Phase 2 with no caller. So an
 * engine-side fault presented as a task that had quietly stopped responding, and the only way to
 * learn why was to know that file existed and go read it in a terminal.
 *
 * Collapsed by default, and fetched only when it is opened rather than on every dialog open —
 * this is several KB of text nobody needs while they are reading the memory tile.
 */
function EngineLog(): React.ReactElement {
  const [shown, setShown] = useState(false);
  const [text, setText] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [copied, setCopied] = useState(false);

  const load = useCallback(async (): Promise<void> => {
    setLoading(true);
    try { setText(await window.bimax.supervisor.engineLog()); }
    catch { setText(''); }
    finally { setLoading(false); }
  }, []);

  const toggle = useCallback((): void => {
    setShown((was) => {
      if (!was && text === null) void load();
      return !was;
    });
  }, [load, text]);

  const copy = useCallback((): void => {
    if (!text) return;
    void copyText(text).then(
      // A refused clipboard is not worth an error state in a support panel; the button just does not say "Copied".
      (ok) => { if (ok) { setCopied(true); window.setTimeout(() => setCopied(false), 1500); } },
    );
  }, [text]);

  return (
    <div>
      <div className="flex items-baseline justify-between gap-3 mb-2">
        <button
          onClick={toggle}
          aria-expanded={shown}
          className="flex items-center gap-1 text-[11px] font-semibold uppercase tracking-wider text-dim hover:text-ink transition-colors cursor-pointer"
        >
          {shown ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
          Engine log
        </button>
        {shown ? (
          <div className="flex items-center gap-1">
            <button
              onClick={() => void load()}
              aria-label="Refresh engine log"
              className="flex items-center gap-1 rounded-lg px-1.5 py-1 text-[10px] text-dim hover:bg-hover hover:text-ink transition-colors cursor-pointer"
            >
              <RefreshCcw size={10} /> Refresh
            </button>
            <button
              onClick={copy}
              disabled={!text}
              aria-label="Copy engine log"
              className="flex items-center gap-1 rounded-lg px-1.5 py-1 text-[10px] text-dim hover:bg-hover hover:text-ink transition-colors cursor-pointer disabled:opacity-40 disabled:hover:bg-transparent"
            >
              {copied ? <Check size={10} className="text-green" /> : <Copy size={10} />}
              {copied ? 'Copied' : 'Copy'}
            </button>
          </div>
        ) : null}
      </div>

      {shown ? (
        <>
          <div className="rounded-xl border border-line bg-well max-h-56 overflow-auto">
            {loading && text === null ? (
              <div className="px-3.5 py-3 text-[11.5px] text-dim">Reading the engine log…</div>
            ) : text ? (
              <pre className="px-3.5 py-2.5 text-[10.5px] leading-relaxed font-mono text-ink whitespace-pre-wrap break-words">
                {text}
              </pre>
            ) : (
              // Said plainly rather than dressed as success: an empty ring buffer means no engine
              // has run in this session yet, which is information, not a clean bill of health.
              <div className="px-3.5 py-3 text-[11.5px] text-dim">
                Nothing logged yet. The engine writes here as it starts and runs.
              </div>
            )}
          </div>
          <div className="mt-2 flex items-center gap-1.5 text-[10px] text-dim">
            <ScrollText size={10} className="shrink-0" />
            <span>
              Recent engine output, newest last. Keys and tokens are redacted. This is not included
              in the diagnostics export — copy it deliberately if you are sharing it.
            </span>
          </div>
        </>
      ) : null}
    </div>
  );
}

export function MachineHealthDialog({
  open,
  onOpenChange,
  phase9,
  notices = [],
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  phase9: Phase9View;
  notices?: CapabilityNotice[];
}): React.ReactElement {
  return <Dialog open={open} onOpenChange={onOpenChange}>
    <DialogContent aria-describedby={undefined} className="w-[min(42rem,calc(100vw-32px))] max-w-none max-h-[calc(100vh-32px)] overflow-y-auto p-0">
      <header className="settings-heading">
        <span className="settings-page-icon" aria-hidden><Cpu size={21} /></span>
        <DialogTitle className="flex-1">Machine &amp; Environment</DialogTitle>
        <button type="button" onClick={() => onOpenChange(false)} aria-label="Close" className="settings-close"><X size={17} aria-hidden /></button>
      </header>
      <div className="p-5"><MachineDiagnostics phase9={phase9} notices={notices} /></div>
    </DialogContent>
  </Dialog>;
}

export function MachineDiagnostics({ phase9, notices = [] }: {
  phase9: Phase9View; notices?: CapabilityNotice[];
}): React.ReactElement {
  const signals = phase9.runtime?.signals ?? null;
  const environment = phase9.environment;

  const arch = signals
    ? (signals.architecture === 'arm64' ? 'Apple silicon · arm64'
      : signals.architecture === 'x64' ? 'Intel · x86_64' : 'Unknown architecture')
    : 'Reading this machine…';

  // Only tools the probe actually resolved or actively failed to find. `unverified` entries are
  // shown too — an unverified tool is information, and hiding it would be the same silent
  // optimism this dialog is being repaired for.
  const tools = environment?.tools ?? [];
  const ready = tools.filter((tool) => tool.state === 'ready').length;
  const missing = tools.filter((tool) => tool.state === 'missing').length;

  const health = (() => {
    if (!environment) {
      return { tone: 'zinc', title: 'Checking this machine', detail: 'Probing runtimes, package managers and local services. Nothing is being installed or modified.' };
    }
    if (missing === 0) {
      return { tone: 'emerald', title: `${ready} developer tools resolved`, detail: `Every tool this probe looks for was found. Read from ${environment.projectName || 'this project'} without sourcing shell profiles or running project scripts.` };
    }
    return {
      tone: 'amber',
      title: `${ready} of ${tools.length} developer tools resolved`,
      detail: `${missing} ${missing === 1 ? 'tool was' : 'tools were'} not found on PATH. That is only a problem if you need ${missing === 1 ? 'it' : 'them'} — the probe does not install anything.`,
    };
  })();

  const healthTone = health.tone === 'emerald' ? 'text-green' : health.tone === 'amber' ? 'text-amber' : 'text-dim';

  return <div className="settings-diagnostics">
    <CapabilityBanner notices={notices} />
    <section className="settings-section" aria-label="Hardware resources">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3>Hardware resources</h3>
        <span className="text-xs text-dim">{arch}</span>
      </div>
      <div className="settings-health-grid">
        <Tile label="CPU" value={signals ? String(signals.cpuCount) : PENDING} note={signals ? 'cores' : 'reading…'} />
        <Tile label="Memory free" value={signals ? gb(signals.availableMemoryMb) : PENDING}
          note={signals ? `of ${gb(signals.totalMemoryMb)} · ${signals.memoryPressure}` : 'reading…'}
          tone={signals ? PRESSURE_TONE[signals.memoryPressure] : undefined} />
        <Tile label="Thermal" value={signals ? THERMAL_LABEL[signals.thermal] : PENDING}
          note={signals ? (signals.powerSource === 'battery' ? 'on battery' : signals.powerSource === 'ac' ? 'on power' : 'power unknown') : 'reading…'}
          tone={signals ? THERMAL_TONE[signals.thermal] : undefined} />
      </div>
    </section>
    <section className="settings-section" aria-label="Runtime and toolchains">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3>Runtime &amp; toolchains</h3>
        {phase9.refreshing && <span className="flex items-center gap-1 text-xs text-dim"><Activity size={11} aria-hidden /> Refreshing</span>}
      </div>
      <div className="settings-note">
        <ShieldCheck size={17} className={healthTone} aria-hidden />
        <div><h4>{health.title}</h4><p>{health.detail}</p></div>
      </div>
      <details className="settings-disclosure settings-diagnostics-inventory">
        <summary>Toolchain inventory</summary>
        <div>
          {tools.length ? tools.map(tool => <ToolRow key={tool.id} tool={tool} />)
            : <p className="settings-message">{environment ? 'The probe returned no tools.' : 'Probing this machine…'}</p>}
        </div>
      </details>
      {!!environment?.declarations.length && <p className="mt-2 flex items-center gap-2 text-xs text-dim">
        <HardDrive size={13} className="shrink-0" aria-hidden />
        Declared by this project: {environment.declarations.map(declaration => declaration.ecosystem).join(', ')}
      </p>}
    </section>
    <section className="settings-section" aria-label="Engine output">
      <h3>Engine output</h3>
      <div className="settings-panel p-3"><EngineLog /></div>
    </section>
    {environment && <p className="flex items-center gap-2 text-xs text-dim">
      <Thermometer size={12} className="shrink-0" aria-hidden />
      Last checked at {new Date(environment.generatedAt).toLocaleTimeString()}
    </p>}
  </div>;
}
