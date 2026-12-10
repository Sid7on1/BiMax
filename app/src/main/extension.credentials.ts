import { app, safeStorage } from 'electron';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { ExtensionVault } from '../../../src/engine/desktop.extensions.api';

let loaded: ExtensionVault | undefined;

export function desktopExtensionVault(): ExtensionVault {
  if (loaded) return loaded;
  if (!safeStorage.isEncryptionAvailable()) throw new Error('Unlock Keychain to manage extension credentials.');
  const folder = path.join(app.getPath('userData'), 'extensions');
  fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
  const file = path.join(folder, 'vault-key');
  let key: string;
  try { key = safeStorage.decryptString(fs.readFileSync(file)); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error('Could not unlock extension credentials.');
    key = randomBytes(32).toString('hex');
    fs.writeFileSync(file, safeStorage.encryptString(key), { flag: 'wx', mode: 0o600 });
  }
  if (!/^[a-f0-9]{64}$/.test(key)) throw new Error('Invalid extension credential key.');
  return loaded = { directory: path.join(folder, 'encrypted'), key: Buffer.from(key, 'hex') };
}

export function extensionWorkerCredentials(): { directory: string; key: string } | null {
  try {
    const vault = desktopExtensionVault();
    return { directory: vault.directory, key: vault.key.toString('hex') };
  } catch {
    return null;
  }
}
