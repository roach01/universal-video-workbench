import { JwtService } from '@nestjs/jwt';
import { nanoid } from 'nanoid';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AuthService } from '../src/auth/auth.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

const integration = process.env.RUN_DATABASE_INTEGRATION_TESTS === 'true' ? describe : describe.skip;

integration('MySQL registration integration', () => {
  let prisma: PrismaService;
  let createdUserId: string | undefined;

  beforeAll(async () => {
    prisma = new PrismaService({ getOrThrow: () => process.env.DATABASE_URL } as never);
    await prisma.$connect();
  });

  afterAll(async () => {
    if (createdUserId) await prisma.user.deleteMany({ where: { id: createdUserId } });
    await prisma.$disconnect();
  });

  it('creates only a uniquely marked user and its default project/canvas', async () => {
    const marker = nanoid(12).toLowerCase();
    const values = { JWT_ACCESS_SECRET: 'a'.repeat(32), JWT_REFRESH_SECRET: 'b'.repeat(32), JWT_ACCESS_TTL: '15m', JWT_REFRESH_TTL: '7d' };
    const service = new AuthService(prisma, new JwtService(), { getOrThrow: (key: keyof typeof values) => values[key] } as never);
    const result = await service.register({ email: `integration-${marker}@example.test`, displayName: marker, password: 'integration-password' });
    createdUserId = result.user.id;

    const user = await prisma.user.findUnique({ where: { id: createdUserId }, include: { projects: { include: { canvas: true } }, assetFolders: true } });
    expect(user?.projects).toHaveLength(1);
    expect(user?.projects[0]?.canvas).toMatchObject({ revision: 0 });
    expect(user?.assetFolders.map((folder) => folder.name).sort()).toEqual(['图片', '视频', '音频']);
  });
});
