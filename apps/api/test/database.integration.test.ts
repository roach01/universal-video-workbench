import { JwtService } from '@nestjs/jwt';
import { nanoid } from 'nanoid';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import '../src/config/environment.js';
import { AuthService } from '../src/auth/auth.service.js';
import { ComfyUiConfigsService } from '../src/comfyui-configs/comfyui-configs.service.js';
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
    if (!prisma) return;
    if (createdUserId) await prisma.user.deleteMany({ where: { id: createdUserId } });
    await prisma.$disconnect();
  });

  it('creates only a uniquely marked user with its workspace and user-scoped ComfyUI CRUD', async () => {
    const marker = nanoid(12).toLowerCase();
    const values = { JWT_ACCESS_SECRET: 'a'.repeat(32), JWT_REFRESH_SECRET: 'b'.repeat(32), JWT_ACCESS_TTL: '15m', JWT_REFRESH_TTL: '7d' };
    const service = new AuthService(prisma, new JwtService(), { getOrThrow: (key: keyof typeof values) => values[key] } as never);
    const result = await service.register({ email: `integration-${marker}@example.test`, displayName: marker, password: 'integration-password' });
    createdUserId = result.user.id;

    const user = await prisma.user.findUnique({ where: { id: createdUserId }, include: { projects: { include: { canvases: true } }, assetFolders: true } });
    expect(user?.projects).toHaveLength(1);
    expect(user?.projects[0]?.canvases[0]).toMatchObject({ revision: 0, name: '默认场景' });
    expect(user?.assetFolders.map((folder) => folder.name).sort()).toEqual(['图片', '视频', '音频']);

    const comfyUi = new ComfyUiConfigsService(prisma, { getOrThrow: () => ['127.0.0.1'] } as never);
    const created = await comfyUi.create(createdUserId, { name: '集成测试工作站', serverUrl: 'http://127.0.0.1:8189/', workflow: { '1': { class_type: 'SaveVideo', inputs: {} } } });
    const updated = await comfyUi.update(createdUserId, created.id, { name: '集成测试工作站 2', serverUrl: 'http://127.0.0.1:8189', workflow: { '2': { class_type: 'SaveVideo', inputs: {} } } });

    expect(await comfyUi.list(createdUserId)).toEqual([updated]);
    await comfyUi.remove(createdUserId, created.id);
    expect(await comfyUi.list(createdUserId)).toEqual([]);
  });
});
