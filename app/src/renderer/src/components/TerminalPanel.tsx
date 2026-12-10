import React, { useEffect, useRef, useState } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { Minus, Plus, RotateCw, X } from 'lucide-react';
import '@xterm/xterm/css/xterm.css';

/**
 * Terminal panel — xterm.js view over a main-process pty (node-pty). The xterm instance and its
 * DOM element live in module scope, NOT React state: unmounting the panel (tab switch, dock
 * toggle) detaches the element but keeps the buffer and the pty, and remounting reattaches it.
 * Each tab owns a shell and its scrollback. The open project's tabs live across pane switches.
 */

// Moonlight ANSI map — black, white and stepped silver, never neon (TUI parity).
const THEME = {
  background: '#0d0d0d',
  foreground: '#eeeeec',
  cursor: '#ffffff',
  cursorAccent: '#0d0d0d',
  selectionBackground: 'rgba(255, 255, 255, 0.22)',
  black: '#242424',
  red: '#c8c8c5',
  green: '#d6d6d2',
  yellow: '#b9b9b5',
  blue: '#bfc0c3',
  magenta: '#c9c6cc',
  cyan: '#c5cccb',
  white: '#eeeeec',
  brightBlack: '#777773',
  brightRed: '#dededb',
  brightGreen: '#e7e7e4',
  brightYellow: '#d2d2ce',
  brightBlue: '#d5d6d8',
  brightMagenta: '#dedbe0',
  brightCyan: '#d9dfde',
  brightWhite: '#ffffff',
};

const DEFAULT_FONT_SIZE = 12;
const MIN_FONT_SIZE = 10;
const MAX_FONT_SIZE = 18;

type ShellStatus = 'idle' | 'starting' | 'running' | 'exited' | 'failed';

interface Session {
  number: number;
  term: Terminal;
  fit: FitAddon;
  el: HTMLDivElement;
  ptyId: number | null;
  status: ShellStatus;
  onStatus?: (status: ShellStatus) => void;
  disposed: boolean;
  cleanup: () => void;
}

interface TerminalWorkspace {
  project: string;
  tabs: Session[];
  active: Session | null;
  nextNumber: number;
  unsubscribe: () => void;
}

let workspace: TerminalWorkspace | null = null;

function disposeSession(current: Session): void {
  current.disposed = true;
  current.cleanup();
  if (current.ptyId !== null) window.bimax.pty.kill(current.ptyId);
  current.term.dispose();
  current.el.remove();
}

function openWorkspace(project: string): TerminalWorkspace {
  const first = createSession(1);
  const current: TerminalWorkspace = {
    project, tabs: [first], active: first, nextNumber: 2,
    unsubscribe: window.bimax.onProject(root => {
      if (root === project) return;
      current.unsubscribe();
      current.tabs.forEach(disposeSession);
      if (workspace === current) workspace = null;
    }),
  };
  workspace = current;
  return current;
}

function setShellStatus(current: Session, status: ShellStatus): void {
  current.status = status;
  current.onStatus?.(status);
}

async function spawnShell(current: Session, project: string): Promise<void> {
  if (current.disposed || current.status === 'starting' || current.ptyId !== null) return;
  setShellStatus(current, 'starting');
  try {
    const id = await window.bimax.pty.create(current.term.cols, current.term.rows, project);
    if (id < 1) throw new Error('Shell process did not start');
    if (current.disposed) {
      window.bimax.pty.kill(id);
      return;
    }
    current.ptyId = id;
    setShellStatus(current, 'running');
  } catch {
    if (!current.disposed) setShellStatus(current, 'failed');
  }
}

function createSession(number: number): Session {
  const el = document.createElement('div');
  el.style.width = '100%';
  el.style.height = '100%';
  const term = new Terminal({
    theme: THEME,
    fontFamily: "ui-monospace, 'SF Mono', SFMono-Regular, Menlo, Consolas, monospace",
    fontSize: DEFAULT_FONT_SIZE,
    lineHeight: 1.2,
    cursorBlink: true,
    scrollback: 10000,
  });
  const fit = new FitAddon();
  term.loadAddon(fit);
  term.open(el);

  const current: Session = { number, term, fit, el, ptyId: null, status: 'idle', disposed: false, cleanup: () => {} };
  const offData = window.bimax.pty.onData((id, data) => {
    if (id === current.ptyId) term.write(data);
  });
  const offExit = window.bimax.pty.onExit((id, code) => {
    if (id !== current.ptyId) return;
    current.ptyId = null;
    term.write(`\r\n[shell exited (${code})]\r\n`);
    setShellStatus(current, 'exited');
  });
  const onInput = term.onData(data => {
    if (current.ptyId !== null) window.bimax.pty.input(current.ptyId, data);
  });
  const onResize = term.onResize(({ cols, rows }) => {
    if (current.ptyId !== null) window.bimax.pty.resize(current.ptyId, cols, rows);
  });
  current.cleanup = () => { offData(); offExit(); onInput.dispose(); onResize.dispose(); };
  return current;
}

function fitVisible(current: Session): void {
  if (current.el.clientWidth > 0 && current.el.clientHeight > 0) current.fit.fit();
}

export function TerminalPanel({ project, interactive }: { project: string; interactive: boolean }): React.ReactElement {
  const hostRef = useRef<HTMLDivElement>(null);
  const [status, setStatus] = useState<ShellStatus>('idle');
  const [fontSize, setFontSize] = useState(DEFAULT_FONT_SIZE);
  const [, setTabsVersion] = useState(0);
  const focusNew = useRef<Session | null>(null);
  const currentWorkspace = workspace?.project === project ? workspace : null;
  const current = currentWorkspace?.active ?? null;

  useEffect(() => {
    // Passing through Terminal can reveal an existing session without creating a new shell.
    if (!interactive || !project || workspace?.project === project) return;
    if (workspace) {
      workspace.unsubscribe();
      workspace.tabs.forEach(disposeSession);
    }
    openWorkspace(project);
    setTabsVersion(version => version + 1);
  }, [project, interactive]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host || !current) return undefined;
    current.onStatus = setStatus;
    setStatus(current.status);
    setFontSize(current.term.options.fontSize ?? DEFAULT_FONT_SIZE);
    host.appendChild(current.el);
    fitVisible(current);
    if (interactive && current.status === 'idle') void spawnShell(current, project);
    if (focusNew.current === current) {
      focusNew.current = null;
      current.term.focus();
    }

    let frame = 0;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => fitVisible(current));
    });
    observer.observe(host);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
      current.onStatus = undefined;
      if (current.el.parentElement === host) host.removeChild(current.el);
    };
  }, [current, project, interactive]);

  const addTerminal = (): void => {
    if (!currentWorkspace || !interactive) return;
    const tab = createSession(currentWorkspace.nextNumber++);
    currentWorkspace.tabs.push(tab);
    currentWorkspace.active = tab;
    focusNew.current = tab;
    setTabsVersion(version => version + 1);
  };

  const closeTerminal = (): void => {
    if (!currentWorkspace || !current) return;
    const index = currentWorkspace.tabs.indexOf(current);
    currentWorkspace.tabs.splice(index, 1);
    currentWorkspace.active = currentWorkspace.tabs[index] ?? currentWorkspace.tabs[index - 1] ?? null;
    disposeSession(current);
    setTabsVersion(version => version + 1);
  };

  const resizeText = (next: number): void => {
    if (!current) return;
    current.term.options.fontSize = next;
    setFontSize(next);
    requestAnimationFrame(() => { if (!current.disposed) fitVisible(current); });
  };

  const canRestart = current && (status === 'exited' || status === 'failed');

  return (
    <div className="workbench-terminal">
      <div className="workbench-terminal-bar">
        {current && currentWorkspace ? (
          <select aria-label="Terminal session" title={project} className="workbench-terminal-select" value={current.number}
            onChange={event => {
              const next = currentWorkspace.tabs.find(tab => tab.number === Number(event.target.value));
              if (!next) return;
              currentWorkspace.active = next;
              setTabsVersion(version => version + 1);
            }}>
            {currentWorkspace.tabs.map(tab => <option key={tab.number} value={tab.number}>Terminal {tab.number}</option>)}
          </select>
        ) : <span className="min-w-0 flex-1 truncate">No terminal open</span>}
        <button type="button" className="workbench-tool" title="New terminal" aria-label="New terminal"
          disabled={!currentWorkspace || !interactive} onClick={addTerminal}><Plus size={14} aria-hidden /></button>
        {current && <button type="button" className="workbench-tool" title="Close terminal" aria-label="Close terminal"
          onClick={closeTerminal}><X size={13} aria-hidden /></button>}
        <div role="group" aria-label="Terminal text size" className="flex shrink-0 items-center gap-1">
          <button type="button" className="workbench-tool" title="Decrease terminal text size"
            aria-label="Decrease terminal text size" disabled={!current || fontSize <= MIN_FONT_SIZE}
            onClick={() => resizeText(fontSize - 1)}><Minus size={13} /></button>
          <span className="tabular-nums">{fontSize}</span>
          <button type="button" className="workbench-tool" title="Increase terminal text size"
            aria-label="Increase terminal text size" disabled={!current || fontSize >= MAX_FONT_SIZE}
            onClick={() => resizeText(fontSize + 1)}><Plus size={13} /></button>
        </div>
      </div>
      <div ref={hostRef} className="workbench-terminal-screen" />
      {current && status === 'failed' && <div role="status" className="px-2 py-1 text-xs">The shell could not start.</div>}
      {canRestart && (
        <button type="button" onClick={() => void spawnShell(current, project)} className="workbench-terminal-restart">
          <RotateCw size={12} aria-hidden /> Restart shell
        </button>
      )}
    </div>
  );
}
