import { createHmac, timingSafeEqual } from 'node:crypto';

import type { ConfigService } from '@nestjs/config';
import type { Environment } from '../config/environment.js';

export type AssetTokenPurpose = 'upload' | 'read';

export function transferSecret(config: Pick<ConfigService<Environment, true>, 'getOrThrow'>): string {
  return config.getOrThrow('ASSET_TRANSFER_SECRET') || config.getOrThrow('JWT_ACCESS_SECRET');
}

interface AssetTokenPayload {
  v: 1;
  purpose: AssetTokenPurpose;
  assetId: string;
  exp: number;
}

function encodeBase64Url(value: string): string {
  return Buffer.from(value, 'utf8').toString('base64url');
}

function decodeBase64Url(value: string): string {
  return Buffer.from(value, 'base64url').toString('utf8');
}

function isCanonicalBase64Url(value: string): boolean {
  if (!/^[A-Za-z0-9_-]+$/.test(value) || value.length % 4 === 1) return false;
  return Buffer.from(value, 'base64url').toString('base64url') === value;
}

function signatureFor(encodedPayload: string, secret: string): string {
  return createHmac('sha256', secret).update(encodedPayload).digest('base64url');
}

/** Issues a compact HMAC token binding a purpose to one asset id with an absolute expiry. */
export function signAssetToken(secret: string, purpose: AssetTokenPurpose, assetId: string, expiresInSeconds: number): string {
  const payload: AssetTokenPayload = { v: 1, purpose, assetId, exp: Math.floor(Date.now() / 1000) + Math.max(1, Math.floor(expiresInSeconds)) };
  const encodedPayload = encodeBase64Url(JSON.stringify(payload));
  return `${encodedPayload}.${signatureFor(encodedPayload, secret)}`;
}

/** Verifies signature, expiry, purpose and asset binding; returns false for any tampered input. */
export function verifyAssetToken(secret: string, token: string | undefined, purpose: AssetTokenPurpose, assetId: string): boolean {
  if (typeof token !== 'string' || !token) return false;
  const separatorIndex = token.indexOf('.');
  if (separatorIndex <= 0 || separatorIndex === token.length - 1) return false;
  const encodedPayload = token.slice(0, separatorIndex);
  if (!isCanonicalBase64Url(encodedPayload)) return false;
  const expectedSignature = Buffer.from(signatureFor(encodedPayload, secret));
  let actualSignature: Buffer;
  try {
    actualSignature = Buffer.from(token.slice(separatorIndex + 1));
  } catch {
    return false;
  }
  if (actualSignature.length !== expectedSignature.length || !timingSafeEqual(actualSignature, expectedSignature)) return false;
  let payload: AssetTokenPayload;
  try {
    payload = JSON.parse(decodeBase64Url(encodedPayload)) as AssetTokenPayload;
  } catch {
    return false;
  }
  return typeof payload === 'object'
    && payload !== null
    && payload.v === 1
    && payload.purpose === purpose
    && payload.assetId === assetId
    && Number.isFinite(payload.exp)
    && payload.exp > Math.floor(Date.now() / 1000);
}
