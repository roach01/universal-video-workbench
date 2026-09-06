import { describe, expect, it } from 'vitest';
import { PrismaService, toMariaDbAdapterUrl } from '../src/prisma/prisma.service.js';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

describe('PrismaService', () => {
  it('reserves the SQLite writer across separate API and worker connections before reading a snapshot', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'uvb-cross-process-tx-'));
    const configuration = { load: async () => undefined, getConfig: () => ({ database: { kind: 'sqlite' } }),
      databaseUrl: () => `file:${path.join(directory, 'test.db')}`, markReady: () => undefined, markDegraded: () => undefined };
    const services = [new PrismaService(configuration as never), new PrismaService(configuration as never)];
    let callbackCalls = 0;
    try {
      for (const service of services) await service.$connect();
      await services[0]!.$transaction(async tx => {
        await tx.$executeRawUnsafe('CREATE TABLE counter (value INTEGER)');
        await tx.$executeRawUnsafe('INSERT INTO counter VALUES (0)');
      });
      const jobs = Array.from({ length: 16 }, (_, index) => services[index % 2]!.$transaction(async tx => {
        callbackCalls++;
        const rows = await tx.$queryRawUnsafe<{ value: number }[]>('SELECT value FROM counter');
        // The other connection can attempt a write after this read. Deferred
        // transactions fail their later upgrade despite a busy timeout.
        await new Promise(resolve => setTimeout(resolve, 2));
        await tx.$executeRawUnsafe('UPDATE counter SET value = ?', Number(rows[0]!.value) + 1);
        if (index === 7) throw new Error('rollback without callback replay');
      }));
      const results = await Promise.allSettled(jobs);
      expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(15);
      expect(results.filter(result => result.status === 'rejected')).toMatchObject([{ reason: { message: 'rollback without callback replay' } }]);
      expect(callbackCalls).toBe(16);
      const rows = await services[0]!.$transaction(tx => tx.$queryRawUnsafe<{ value: number }[]>('SELECT value FROM counter'));
      expect(Number(rows[0]!.value)).toBe(15);
    } finally {
      for (const service of services) await service.$disconnect();
      await rm(directory, { recursive: true, force: true });
    }
  });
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
