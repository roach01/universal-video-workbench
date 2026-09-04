import { createHmac, timingSafeEqual } from 'node:crypto';
import { HttpStatus, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { z } from 'zod';
import { DomainError } from '../common/domain-error.js';
import type { Environment } from '../config/environment.js';

const tokenTtlSeconds = 300;
const tokenPayloadSchema = z.object({
  userId: z.string().min(1).max(128),
  canvasId: z.string().min(1).max(128),
  expiresAt: z.number().int().positive(),
});

@Injectable()
export class CanvasArtifactArchiveTokenService {
  private readonly signingKey: string;

  constructor(environment: ConfigService<Environment, true>) {
    this.signingKey = environment.getOrThrow('JWT_ACCESS_SECRET');
  }

  issue(userId: string, canvasId: string): { url: string; expiresIn: number } {
    const body = Buffer.from(JSON.stringify({
      userId,
      canvasId,
      expiresAt: Date.now() + tokenTtlSeconds * 1_000,
    })).toString('base64url');
    const signature = createHmac('sha256', this.signingKey).update(body).digest('base64url');
    return { url: `runs/artifacts/archive-download/${body}.${signature}`, expiresIn: tokenTtlSeconds };
  }

  verify(token: string): { userId: string; canvasId: string } {
    const [body, signature, extra] = token.split('.');
    if (!body || !signature || extra) throw this.invalidToken();
    const actual = Buffer.from(signature, 'base64url');
    const expected = createHmac('sha256', this.signingKey).update(body).digest();
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) throw this.invalidToken();
    let value: unknown;
    try { value = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')); } catch { throw this.invalidToken(); }
    const parsed = tokenPayloadSchema.safeParse(value);
    if (!parsed.success || parsed.data.expiresAt <= Date.now()) throw this.invalidToken();
    return { userId: parsed.data.userId, canvasId: parsed.data.canvasId };
  }

  private invalidToken(): DomainError {
    return new DomainError('CANVAS_ARCHIVE_TOKEN_INVALID', '画布产物下载地址无效或已过期', HttpStatus.UNAUTHORIZED);
  }
}
