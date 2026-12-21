import { realpathSync, statSync } from 'node:fs';
import * as path from 'node:path';
import type { CodeIndex } from '../memory/code.index';

/** What commands and a run may ask their existing project for. No creation or root switching. */
export interface ProjectReader {
  readonly root: string;
  currentIndex(cwd: string): CodeIndex | null;
}

/** One worker's client bindings. The existing folder and tool policy still authorize reads. */
export class ProjectContext implements ProjectReader {
  readonly reader: ProjectReader;
  private readonly canonicalRoot: string;
  private readonly identity: { dev: bigint; ino: bigint };
  private readonly indexes = new Map<string, { canonical: string; index: CodeIndex }>();
  private active?: string;
  private closed = false;

  constructor(readonly root: string) {
    if (!path.isAbsolute(root)) throw new Error('Expected an absolute project root');
    this.canonicalRoot = realpathSync(root);
    this.identity = statSync(this.canonicalRoot, { bigint: true });
    this.reader = Object.freeze({ root, currentIndex: (cwd: string) => this.currentIndex(cwd) });
  }

  // ChangeDirectory may narrow the working folder, never attach another checkout.
  private resolve(cwd: string): string {
    if (this.closed) throw new Error('Project context closed');
    if (!path.isAbsolute(cwd)) throw new Error('Expected an absolute working directory');
    const root = statSync(this.root, { bigint: true });
    if (root.dev !== this.identity.dev || root.ino !== this.identity.ino) throw new Error('Primary checkout changed');
    const canonical = realpathSync(cwd);
    const relative = path.relative(this.canonicalRoot, canonical);
    if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) {
      throw new Error('Working directory outside the primary project');
    }
    return canonical;
  }

  indexFor(cwd: string, create: (root: string) => CodeIndex): CodeIndex {
    const canonical = this.resolve(cwd);
    // Keep the spelling the folder shim uses. CodeIndex checks both that path
    // and the real directory before admitting evidence.
    const key = path.resolve(cwd);
    let binding = this.indexes.get(key);
    if (!binding) {
      binding = { canonical, index: create(key) };
      this.indexes.set(key, binding);
    }
    if (binding.canonical !== canonical) throw new Error('Working directory changed identity');
    this.active = key;
    return binding.index;
  }

  currentIndex(cwd: string): CodeIndex | null {
    if (!this.active || this.closed) return null;
    try {
      const binding = this.indexes.get(this.active);
      return binding && path.resolve(cwd) === this.active && this.resolve(cwd) === binding.canonical
        ? binding.index : null;
    } catch { return null; } // A moved or revoked folder cannot supply report evidence.
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.active = undefined;
    for (const { index } of this.indexes.values()) index.close();
    this.indexes.clear();
  }
}
