import { describe, expect, it } from 'vitest';
import { PrismaService, toMariaDbAdapterUrl } from '../src/prisma/prisma.service.js';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

describe('PrismaService', () => {
  it('commits concurrent SQLite writes and rolls back a failed callback without poisoning the queue', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'uvb-tx-'));
    const service = new PrismaService({ load: async () => undefined, getConfig: () => ({ database: { kind: 'sqlite' } }), databaseUrl: () => `file:${path.join(directory, 'test.db')}`, markReady: () => undefined, markDegraded: () => undefined } as never);
    try {
      await service.$connect();
      await service.$transaction(async tx => { await tx.$executeRawUnsafe('CREATE TABLE counter (value INTEGER)'); await tx.$executeRawUnsafe('INSERT INTO counter VALUES (0)'); });
      const results = await Promise.allSettled(Array.from({ length: 12 }, (_, i) => service.$transaction(async tx => {
        await tx.$executeRawUnsafe('UPDATE counter SET value = value + 1');
        await Promise.resolve();
        if (i === 5) throw new Error('rollback');
      })));
      expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(11);
      const rows = await service.$transaction(tx => tx.$queryRawUnsafe<{ value: number }[]>('SELECT value FROM counter'));
      expect(Number(rows[0]!.value)).toBe(11);
    } finally { await service.$disconnect(); await rm(directory, { recursive: true, force: true }); }
  });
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
