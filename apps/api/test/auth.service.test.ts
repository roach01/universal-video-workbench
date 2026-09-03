import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { describe, expect, it, vi } from 'vitest';
import { AuthService } from '../src/auth/auth.service.js';
import type { Environment } from '../src/config/environment.js';

describe('AuthService', () => {
  it('creates a user with a default project and canvas on registration', async () => {
    const createdAt = new Date('2026-08-25T00:00:00.000Z');
    const createUser = vi.fn().mockResolvedValue({ id: 'user-1', email: 'user@example.com', displayName: 'User', role: 'ADMIN', createdAt });
    const createSession = vi.fn().mockResolvedValue({ id: 'session-1' });
    const prisma = {
      user: { findUnique: vi.fn().mockResolvedValue(null), count: vi.fn().mockResolvedValue(0), create: createUser },
      refreshSession: { create: createSession },
    };
    const settings = {
      JWT_ACCESS_SECRET: 'a'.repeat(32),
      JWT_REFRESH_SECRET: 'b'.repeat(32),
      JWT_ACCESS_TTL: '15m',
      JWT_REFRESH_TTL: '7d',
    };
    const config = { getOrThrow: (key: keyof typeof settings) => settings[key] } as ConfigService<Environment, true>;
    const service = new AuthService(prisma as never, new JwtService(), config);

    const result = await service.register({ email: 'user@example.com', displayName: 'User', password: 'password-123' });

    expect(result.user).toEqual({ id: 'user-1', email: 'user@example.com', displayName: 'User', role: 'ADMIN', createdAt: createdAt.toISOString() });
    expect(result.accessToken).toBeTruthy();
    expect(result.refreshToken).toBeTruthy();
    expect(createUser).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        role: 'ADMIN',
        projects: {
          create: {
            name: '默认项目',
            productionContext: {
              visualStyle: '', cameraLanguage: '', audioBaseline: '', qualityRules: '', negativePrompt: '', characters: [],
            },
            canvases: {
              create: {
                name: '默认场景',
                sortOrder: 0,
                graph: { nodes: [], edges: [], groups: [], viewport: { x: 0, y: 0, zoom: 1 } },
                productionContext: { location: '', geo: '', lighting: '', axis: '', ambience: '', characterIds: [], locations: [], defaultLocationId: null },
              },
            },
          },
        },
        assetFolders: { create: [
          { kind: 'IMAGE', name: '图片' },
          { kind: 'AUDIO', name: '音频' },
          { kind: 'VIDEO', name: '视频' },
        ] },
      }),
    }));
    expect(createSession).toHaveBeenCalledOnce();
  });
});
