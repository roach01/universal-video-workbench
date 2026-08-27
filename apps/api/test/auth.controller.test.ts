import { ConfigService } from '@nestjs/config';
import { describe, expect, it, vi } from 'vitest';
import { AuthController } from '../src/auth/auth.controller.js';
import type { AuthTokens } from '../src/auth/auth.service.js';
import type { Environment } from '../src/config/environment.js';

describe('AuthController', () => {
  it('把 refresh token 写入与 token TTL 一致的持久 HttpOnly Cookie', async () => {
    const tokens: AuthTokens = {
      accessToken: 'access-token',
      refreshToken: 'refresh-token',
      user: { id: 'user-1', email: 'user@example.com', displayName: 'User', role: 'USER', createdAt: '2026-08-25T00:00:00.000Z' },
    };
    const auth = { login: vi.fn().mockResolvedValue(tokens) };
    const settings = { JWT_REFRESH_TTL: '7d', COOKIE_SECURE: false };
    const config = { getOrThrow: (key: keyof typeof settings) => settings[key] } as ConfigService<Environment, true>;
    const response = { cookie: vi.fn() };
    const controller = new AuthController(auth as never, config);

    await controller.login({ email: 'user@example.com', password: 'password-123' }, response as never);

    expect(response.cookie).toHaveBeenCalledWith('uvb_refresh', 'refresh-token', {
      httpOnly: true,
      sameSite: 'lax',
      secure: false,
      path: '/api/v1/auth',
      maxAge: 7 * 24 * 60 * 60 * 1000,
    });
  });
});
