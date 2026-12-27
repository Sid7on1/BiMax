/**
 * On-device OCR. No network, no model download, no service.
 *
 * ## Why two backends and not one
 *
 * macOS ships Vision, which is already on the machine, needs no weights, and reads handwriting
 * materially better than the alternatives — which matters when the input is a hand-annotated
 * inspection note. Linux does not have it, and a refinery's GPU server is a Linux box, so Tesseract
 * is the second backend. Both run entirely offline; the choice is availability, not preference.
 *
 * ## Why the macOS helper is compiled here rather than shipped
 *
 * Vision is only reachable from a native process. Compiling a ~90-line Swift file on first use and
 * caching the binary keeps the repository free of a checked-in Mach-O, keeps the helper's source
 * reviewable beside the code that calls it, and costs about two seconds once per installation. The
 * compile is local: `swiftc` is part of the Command Line Tools, and nothing is fetched.
 *
 * If neither backend is available the failure is REPORTED, never silently degraded. An OCR layer
 * that quietly returns empty text would make a scanned report look like a blank one, and the model
 * would then confidently summarise a document it never read.
 */

import { execFile } from 'child_process';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { promisify } from 'util';

const run = promisify(execFile);

/** The Command Line Tools' own toolchain, which has no Xcode licence gate. */
const CLT_DEVELOPER_DIR = '/Library/Developer/CommandLineTools';

export interface OcrPage {
  imagePath: string;
  text: string;
  /** Mean recognizer confidence, 0..1, when the backend reports one. */
  confidence?: number;
  lines: number;
  error?: string;
}

export interface OcrBackend {
  readonly name: 'vision' | 'tesseract';
  /** Is this backend usable on this machine right now? */
  available(): Promise<boolean>;
  recognize(imagePaths: string[]): Promise<OcrPage[]>;
}

/** Where the compiled Vision helper is cached between runs. */
function helperPath(sourceHash: string): string {
  return path.join(os.tmpdir(), `bimax-ocr-${sourceHash.slice(0, 12)}`);
}

// Injected by relocate-engine-paths.mjs. In the single-file engine Bun
// hoists several modules' __dirname bindings into the same scope.
declare const __bimaxPackagedPath: ((relative: string) => string) | undefined;

function helperSource(): string {
  if (typeof __bimaxPackagedPath === 'function') {
    return __bimaxPackagedPath('src/documents/native/ocr.swift');
  }
  return path.join(__dirname, 'native', 'ocr.swift');
}

/**
 * Apple Vision, via a locally compiled helper.
 *
 * The binary is keyed by a hash of its source, so editing the Swift file produces a new binary
 * rather than silently reusing a stale one — the failure that would otherwise be invisible, because
 * a cached helper runs perfectly well and simply does the old thing.
 */
export class VisionOcrBackend implements OcrBackend {
  readonly name = 'vision' as const;
  private binary: string | null = null;

  /**
   * A swiftc that will actually compile, or null.
   *
   * `swiftc` on PATH is a shim that dispatches through whatever `xcode-select` points at. When that
   * is Xcode.app, EVERY invocation is refused until someone runs `sudo xcodebuild -license` — which
   * an Xcode update silently re-arms. The refusal is not ENOENT, so a plain "does swiftc exist"
   * probe answered YES and the compile then failed, which is how one scanned page in an otherwise
   * readable report ended the whole extraction. The Command Line Tools carry their own swiftc with
   * no such gate and build this helper identically, so they are the fallback rather than a prompt
   * for the user's password. Measured 2026-09-19; app/scripts/build-voice.sh does the same thing.
   */
  private static async workingSwiftc(): Promise<{ env?: NodeJS.ProcessEnv } | null> {
    const candidates: Array<{ env?: NodeJS.ProcessEnv }> = [
      {},
      { env: { ...process.env, DEVELOPER_DIR: CLT_DEVELOPER_DIR } },
    ];
    for (const candidate of candidates) {
      try {
        await run('swiftc', ['--version'], { timeout: 15_000, ...candidate });
        return candidate;
      } catch { /* try the next toolchain */ }
    }
    return null;
  }

  async available(): Promise<boolean> {
    if (process.platform !== 'darwin') return false;
    if (!fs.existsSync(helperSource())) return false;
    return (await VisionOcrBackend.workingSwiftc()) !== null;
  }

  /** Compile once per source revision; reuse thereafter. */
  private async ensureBinary(): Promise<string> {
    if (this.binary && fs.existsSync(this.binary)) return this.binary;
    const source = helperSource();
    const hash = crypto.createHash('sha256').update(fs.readFileSync(source)).digest('hex');
    const target = helperPath(hash);
    if (!fs.existsSync(target)) {
      const toolchain = await VisionOcrBackend.workingSwiftc();
      if (!toolchain) throw new Error('swiftc is unavailable (install the Xcode Command Line Tools: xcode-select --install)');
      // -O because recognition is the cost, but the compile itself should not be gratuitously slow.
      await run('swiftc', ['-O', '-o', target, source], { timeout: 120_000, ...toolchain });
    }
    this.binary = target;
    return target;
  }

  async recognize(imagePaths: string[]): Promise<OcrPage[]> {
    if (imagePaths.length === 0) return [];
    const binary = await this.ensureBinary();
    return readVisionPages(imagePaths, async (remaining, mode, timeout) => {
      const { stdout } = await run(binary, remaining, {
        maxBuffer: 1 << 26, timeout, killSignal: 'SIGKILL',
        env: { ...process.env, BIMAX_OCR_RECOVERY: mode },
      });
      return stdout;
    });
  }
}

type VisionPass = 'normal' | 'cpu' | 'fast';

// Native recognition can block without throwing, so a retry inside the
// same process is insufficient. Keep complete, ordered helper records
// and retry only the unread suffix. Bound the entire batch to five minutes.
export async function readVisionPages(imagePaths: string[],
  invoke: (paths: string[], mode: VisionPass, timeout: number) => Promise<string>): Promise<OcrPage[]> {
  const pages: OcrPage[] = [];
  for (const mode of ['normal', 'cpu', 'fast'] as const) {
    const remaining = imagePaths.slice(pages.length);
    if (!remaining.length) break;
    const timeout = mode === 'fast' ? Math.min(60_000, 15_000 + remaining.length * 500)
      : Math.min(120_000, 55_000 + remaining.length * 1500);
    let stdout: string;
    try { stdout = await invoke(remaining, mode, timeout); }
    catch (error) {
      // A helper returning an error for a single page still prints a
      // record for every page. A killed helper can end mid-record.
      const failure = error as { stdout?: string; killed?: boolean; code?: string | number };
      if (!failure.killed && !failure.stdout && !pages.length) throw error;
      stdout = failure.stdout ?? '';
    }
    for (const line of stdout.split('\n').slice(0, -1)) {
      if (!line) continue;
      const parsed = JSON.parse(line) as { path: string; text: string; confidence?: number; lines: number; error?: string };
      if (parsed.path !== imagePaths[pages.length] || typeof parsed.text !== 'string' || !Number.isInteger(parsed.lines))
        throw new Error('OCR returned a page out of order or with invalid text.');
      pages.push({
        imagePath: parsed.path, text: parsed.text, lines: parsed.lines,
        ...(typeof parsed.confidence === 'number' ? { confidence: parsed.confidence } : {}),
        ...(parsed.error && { error: parsed.error }),
      });
    }
  }
  for (const imagePath of imagePaths.slice(pages.length))
    pages.push({ imagePath, text: '', lines: 0, error: 'OCR stopped before returning this page.' });
  return pages;
}

/** Tesseract, the portable backend. Present on Linux servers and installable everywhere. */
export class TesseractOcrBackend implements OcrBackend {
  readonly name = 'tesseract' as const;

  async available(): Promise<boolean> {
    try {
      await run('tesseract', ['--version'], { timeout: 10_000 });
      return true;
    } catch (error: unknown) {
      return (error as { code?: string }).code !== 'ENOENT';
    }
  }

  async recognize(imagePaths: string[]): Promise<OcrPage[]> {
    const pages: OcrPage[] = [];
    for (const imagePath of imagePaths) {
      try {
        // `stdout` as the output target keeps this from writing temp files beside the input.
        const { stdout } = await run('tesseract', [imagePath, 'stdout'], { maxBuffer: 1 << 24, timeout: 120_000 });
        const text = stdout.trim();
        pages.push({ imagePath, text, lines: text ? text.split('\n').length : 0 });
      } catch (error: unknown) {
        pages.push({ imagePath, text: '', lines: 0, error: (error as Error).message });
      }
    }
    return pages;
  }
}

export class NoOcrBackend extends Error {
  constructor() {
    super(
      'No on-device OCR backend is available, so a scanned page cannot be read. ' +
      'On macOS this needs the Xcode Command Line Tools ("xcode-select --install") for swiftc, ' +
      'which lets Bimax use the built-in Vision recognizer. On Linux, install tesseract-ocr. ' +
      'Both run entirely offline. Nothing was read — rather than return empty text and let a ' +
      'scanned report look like a blank one.'
    );
    this.name = 'NoOcrBackend';
  }
}

/** The first usable backend, Vision preferred on macOS. Null when none is installed. */
export async function selectOcrBackend(candidates?: OcrBackend[]): Promise<OcrBackend | null> {
  for (const backend of candidates ?? [new VisionOcrBackend(), new TesseractOcrBackend()]) {
    if (await backend.available()) return backend;
  }
  return null;
}

/** Recognize a set of page images, or throw {@link NoOcrBackend} naming what to install. */
export async function ocrPages(imagePaths: string[], candidates?: OcrBackend[]): Promise<{ backend: string; pages: OcrPage[] }> {
  const backend = await selectOcrBackend(candidates);
  if (!backend) throw new NoOcrBackend();
  return { backend: backend.name, pages: await backend.recognize(imagePaths) };
}
