import { createHmac } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { signAssetToken, transferSecret, verifyAssetToken } from '../src/assets/storage-signing.js';

const secret = 'test-storage-secret-with-at-least-32-characters';
const assetId = 'asset-1';

function signedRawPayload(payload: string): string {
  const encodedPayload = Buffer.from(payload, 'utf8').toString('base64url');
  const signature = createHmac('sha256', secret).update(encodedPayload).digest('base64url');
  return `${encodedPayload}.${signature}`;
}

function changeLastCharacter(value: string): string {
  const last = value.at(-1);
  return `${value.slice(0, -1)}${last === 'A' ? 'B' : 'A'}`;
}

afterEach(() => {
  vi.useRealTimers();
});

describe('asset storage signing', () => {
  it('uses the dedicated transfer secret and falls back to the access secret', () => {
    expect(transferSecret({ getOrThrow: (key: string) => key === 'ASSET_TRANSFER_SECRET' ? 'dedicated-transfer-secret' : 'access-secret' } as never)).toBe('dedicated-transfer-secret');
    expect(transferSecret({ getOrThrow: (key: string) => key === 'ASSET_TRANSFER_SECRET' ? '' : 'access-secret' } as never)).toBe('access-secret');
  });

  it('verifies a token after signing it', () => {
    const token = signAssetToken(secret, 'upload', assetId, 60);

    expect(verifyAssetToken(secret, token, 'upload', assetId)).toBe(true);
  });

  it('rejects a tampered payload or signature', () => {
    const token = signAssetToken(secret, 'read', assetId, 60);
    const [payload, signature] = token.split('.') as [string, string];

    expect(verifyAssetToken(secret, `${changeLastCharacter(payload)}.${signature}`, 'read', assetId)).toBe(false);
    expect(verifyAssetToken(secret, `${payload}.${changeLastCharacter(signature)}`, 'read', assetId)).toBe(false);
  });

  it('rejects an expired token', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
    const token = signAssetToken(secret, 'read', assetId, 1);

    vi.advanceTimersByTime(2_000);

    expect(verifyAssetToken(secret, token, 'read', assetId)).toBe(false);
  });

  it('rejects a token with a different purpose or asset id', () => {
    const token = signAssetToken(secret, 'upload', assetId, 60);

    expect(verifyAssetToken(secret, token, 'read', assetId)).toBe(false);
    expect(verifyAssetToken(secret, token, 'upload', 'asset-2')).toBe(false);
  });

  it.each([
    ['missing separator', 'not-a-token'],
    ['invalid base64url payload', 'not!base64.signature'],
    ['invalid JSON payload', signedRawPayload('not-json')],
    ['non-object JSON payload', signedRawPayload('null')],
  ])('returns false for a malformed token (%s) without throwing', (_name, token) => {
    expect(() => verifyAssetToken(secret, token, 'read', assetId)).not.toThrow();
    expect(verifyAssetToken(secret, token, 'read', assetId)).toBe(false);
  });
});
