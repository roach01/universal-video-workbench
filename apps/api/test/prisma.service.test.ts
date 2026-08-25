import { describe, expect, it } from 'vitest';
import { PrismaService, toMariaDbAdapterUrl } from '../src/prisma/prisma.service.js';

describe('PrismaService', () => {
  it('normalizes Prisma mysql URLs for the MariaDB driver adapter', () => {
    expect(toMariaDbAdapterUrl('mysql://user:p%40ss@127.0.0.1:3306/video_generator'))
      .toBe('mariadb://user:p%40ss@127.0.0.1:3306/video_generator');
  });

  it('constructs Prisma 7 with the official MariaDB driver adapter', async () => {
    const service = new PrismaService({ getOrThrow: () => 'mysql://user:password@127.0.0.1:3306/video_generator' } as never);
    expect(service).toBeDefined();
    await service.$disconnect();
  });
});
