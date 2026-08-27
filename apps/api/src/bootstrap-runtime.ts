import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { stringify as stringifyYaml } from 'yaml';
import { runtimeSecretsPath, serverDataDirectory } from './config/environment.js';

function generateSecret(): string {
  return randomBytes(48).toString('base64url');
}

export function ensureRuntimeSecrets(): void {
  mkdirSync(serverDataDirectory, { recursive: true });
  if (existsSync(runtimeSecretsPath)) return;
  try {
    const descriptor = openSync(runtimeSecretsPath, 'wx', 0o600);
    try {
      writeFileSync(descriptor, stringifyYaml({
        jwtAccessSecret: generateSecret(),
        jwtRefreshSecret: generateSecret(),
        credentialEncryptionKey: randomBytes(32).toString('base64'),
      }), 'utf8');
      fsyncSync(descriptor);
    } finally {
      closeSync(descriptor);
    }
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error;
  }
}

ensureRuntimeSecrets();
console.log(`Runtime data ready: ${serverDataDirectory}`);
