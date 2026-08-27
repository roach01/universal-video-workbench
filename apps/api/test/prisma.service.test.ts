import { describe, expect, it } from 'vitest';
import { PrismaService, toMariaDbAdapterUrl } from '../src/prisma/prisma.service.js';

describe('PrismaService', () => {
  it('normalizes Prisma mysql URLs for the MariaDB driver adapter', () => {
    expect(toMariaDbAdapterUrl('mysql://user:p%40ss@127.0.0.1:3306/video_generator'))
      .toBe('mariadb://user:p%40ss@127.0.0.1:3306/video_generator');
  });

  it('constructs without connecting before server initialization', async () => {
    const serverConfig = {
      load: async () => undefined,
      getConfig: () => null,
      getStatus: () => ({ state: 'REQUIRED', issue: null }),
    };
    const service = new PrismaService(serverConfig as never);
    expect(service).toBeDefined();
    await service.$disconnect();
  });
});
