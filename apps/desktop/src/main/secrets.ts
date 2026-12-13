import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { app, safeStorage } from 'electron';

/**
 * API keys encrypted with Electron safeStorage (macOS Keychain-backed) and kept
 * in the app's userData directory — never in the Git vault.
 */

const file = (): string => path.join(app.getPath('userData'), 'secrets.json');

function readAll(): Record<string, string> {
  try {
    return existsSync(file()) ? (JSON.parse(readFileSync(file(), 'utf8')) as Record<string, string>) : {};
  } catch {
    return {};
  }
}

/** Which OS store protects the keys: keychain (macOS), dpapi (Windows), or the Linux backend name. */
export function secretBackend(): string {
  if (process.platform === 'darwin') return 'keychain';
  if (process.platform === 'win32') return 'dpapi';
  try {
    return safeStorage.getSelectedStorageBackend();
  } catch {
    return 'unknown';
  }
}

export function secretsAvailable(): boolean {
  return safeStorage.isEncryptionAvailable();
}

export function setSecret(id: string, value: string | null): void {
  const all = readAll();
  if (value === null || value === '') delete all[id];
  else {
    if (!safeStorage.isEncryptionAvailable()) throw new Error('OS secure storage (Keychain) is unavailable — refusing to store the key in plaintext');
    all[id] = safeStorage.encryptString(value).toString('base64');
  }
  mkdirSync(path.dirname(file()), { recursive: true });
  writeFileSync(file(), JSON.stringify(all, null, 2), { mode: 0o600 });
}

export function getSecret(id: string): string | null {
  const enc = readAll()[id];
  if (!enc || !safeStorage.isEncryptionAvailable()) return null;
  try {
    return safeStorage.decryptString(Buffer.from(enc, 'base64'));
  } catch {
    return null;
  }
}

export function hasSecret(id: string): boolean {
  return id in readAll();
}
