import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { workerData } from 'node:worker_threads';

export interface ExtensionVault { directory: string; key: Buffer }
export interface McpSecrets { headers?: Record<string, string>; env?: Record<string, string> }

export function workerVault(): ExtensionVault | undefined {
  const { directory, key } = workerData?.bimaxExtensionVault ?? {};
  return directory && key && /^[a-f0-9]{64}$/.test(key) ? { directory, key: Buffer.from(key, 'hex') } : undefined;
}
export const isDesktopExtensionWorker = () => workerData?.bimaxExtensionVault !== undefined;

export function vaultFile(vault: ExtensionVault, category: string, identity: string): string {
  return path.join(vault.directory, category + '-' + createHash('sha256').update(identity).digest('hex'));
}

export function readExtensionSecret<T>(vault: ExtensionVault, file: string): T | undefined {
  try {
    const input = fs.readFileSync(file);
    if (input.length > 256 * 1024 || input.length < 29) throw new Error('Invalid encrypted extension entry.');
    const cipher = createDecipheriv('aes-256-gcm', vault.key, input.subarray(0, 12));
    cipher.setAAD(Buffer.from(path.basename(file)));
    cipher.setAuthTag(input.subarray(12, 28));
    const text = Buffer.concat([cipher.update(input.subarray(28)), cipher.final()]);
    return JSON.parse(text.toString('utf8'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw new Error('Could not read the encrypted extension configuration.', { cause: error });
  }
}

export function writeExtensionSecret(vault: ExtensionVault, file: string, value: unknown): void {
  fs.mkdirSync(vault.directory, { recursive: true, mode: 0o700 });
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', vault.key, iv);
  cipher.setAAD(Buffer.from(path.basename(file)));
  const bytes = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
  const temp = file + '.' + randomBytes(8).toString('hex');
  try {
    fs.writeFileSync(temp, Buffer.concat([iv, cipher.getAuthTag(), bytes]), { mode: 0o600, flag: 'wx' });
    fs.renameSync(temp, file);
  } finally { fs.rmSync(temp, { force: true }); }
}

export const extensionIdentity = (root: string, name: string, target: string) => JSON.stringify([fs.realpathSync(root), name, target]);
