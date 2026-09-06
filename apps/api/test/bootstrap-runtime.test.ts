import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { PrismaBetterSqlite3 } from '@prisma/adapter-better-sqlite3';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { stringify as stringifyYaml } from 'yaml';
import { PrismaClient as SqlitePrismaClient } from '../generated/prisma-sqlite/index.js';
import { deployConfiguredMigrations } from '../src/bootstrap-runtime.js';

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((directory) => rm(directory, { force: true, recursive: true })));
});

async function runtimeDirectory(database: unknown): Promise<string> {
  const directory = await mkdtemp(path.join(tmpdir(), 'uvb-runtime-'));
  temporaryDirectories.push(directory);
  await writeFile(path.join(directory, 'server.yml'), stringifyYaml({ version: 1, database }), 'utf8');
  return directory;
}

describe('runtime database migrations', () => {
  it('deploys pending SQLite migrations against the persisted Docker volume database', async () => {
    const directory = await runtimeDirectory({ kind: 'sqlite' });
    const runner = vi.fn().mockResolvedValue(undefined);

    await expect(deployConfiguredMigrations(directory, runner)).resolves.toBe('sqlite');

    expect(runner).toHaveBeenCalledWith(
      { kind: 'sqlite' },
      `file:${path.join(directory, 'sqlite', 'app.db').replaceAll('\\', '/')}`,
    );
  });

  it('skips SQLite migrate deploy when every migration is already applied', async () => {
    const directory = await runtimeDirectory({ kind: 'sqlite' });
    const databaseDirectory = path.join(directory, 'sqlite');
    const databasePath = path.join(databaseDirectory, 'app.db');
    await mkdir(databaseDirectory, { recursive: true });
    const database = new DatabaseSync(databasePath);
    database.exec(`CREATE TABLE _prisma_migrations (
      id TEXT PRIMARY KEY,
      checksum TEXT NOT NULL,
      finished_at DATETIME,
      migration_name TEXT NOT NULL,
      logs TEXT,
      rolled_back_at DATETIME,
      started_at DATETIME NOT NULL DEFAULT current_timestamp,
      applied_steps_count INTEGER UNSIGNED NOT NULL DEFAULT 0
    )`);
    const insert = database.prepare('INSERT INTO _prisma_migrations (id, checksum, finished_at, migration_name) VALUES (?, ?, ?, ?)');
    const migrationNames = await readdir(path.resolve('prisma/providers/sqlite/migrations'));
    for (const migrationName of migrationNames) insert.run(migrationName, 'checksum', Date.now(), migrationName);
    database.close();
    const runner = vi.fn();

    await expect(deployConfiguredMigrations(directory, runner)).resolves.toBe('sqlite');

    expect(runner).not.toHaveBeenCalled();
  });

  it('normalizes a MariaDB URL for the MySQL Prisma migration provider', async () => {
    const directory = await runtimeDirectory({ kind: 'mysql', url: 'mariadb://user:password@database:3306/workbench' });
    const runner = vi.fn().mockResolvedValue(undefined);

    await expect(deployConfiguredMigrations(directory, runner)).resolves.toBe('mysql');

    expect(runner).toHaveBeenCalledWith(
      { kind: 'mysql', url: 'mariadb://user:password@database:3306/workbench' },
      'mysql://user:password@database:3306/workbench',
    );
  });

  it('skips migrations before first-run setup has created server.yml', async () => {
    const directory = await mkdtemp(path.join(tmpdir(), 'uvb-runtime-'));
    temporaryDirectories.push(directory);
    const runner = vi.fn();

    await expect(deployConfiguredMigrations(directory, runner)).resolves.toBeNull();

    expect(runner).not.toHaveBeenCalled();
  });

  it('applies the real pending migrations before Prisma queries the existing SQLite database', async () => {
    const directory = await runtimeDirectory({ kind: 'sqlite' });
    const databasePath = path.join(directory, 'sqlite', 'app.db');

    await expect(deployConfiguredMigrations(directory)).resolves.toBe('sqlite');

    const prisma = new SqlitePrismaClient({ adapter: new PrismaBetterSqlite3({ url: `file:${databasePath.replaceAll('\\', '/')}` }) });
    try {
      await expect(prisma.user.findMany()).resolves.toEqual([]);
      await expect(prisma.run.findMany({ select: { stopScheduling: true } })).resolves.toEqual([]);
    } finally {
      await prisma.$disconnect();
    }
  }, 20_000);
});
