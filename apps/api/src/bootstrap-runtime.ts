import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, writeFileSync } from 'node:fs';
import { mkdir, open, readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { serverDatabaseConfigSchema, type ServerDatabaseConfig } from '@uvb/contracts';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { runtimeSecretsPath, serverDataDirectory } from './config/environment.js';

const apiDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const workspaceDirectory = path.resolve(apiDirectory, '../..');
const sqliteMigrationsDirectory = path.join(apiDirectory, 'prisma', 'providers', 'sqlite', 'migrations');

export type MigrationRunner = (database: ServerDatabaseConfig, databaseUrl: string) => Promise<void>;

function generateSecret(): string {
  return randomBytes(48).toString('base64url');
}

export function ensureRuntimeSecrets(): void {
  mkdirSync(serverDataDirectory, { recursive: true });
  if (existsSync(runtimeSecretsPath)) return;
  try {
    const descriptor = openSync(runtimeSecretsPath, 'wx', 0o600);
    try {
      writeFileSync(descriptor, stringifyYaml({
        jwtAccessSecret: generateSecret(),
        jwtRefreshSecret: generateSecret(),
        credentialEncryptionKey: randomBytes(32).toString('base64'),
      }), 'utf8');
      fsyncSync(descriptor);
    } finally {
      closeSync(descriptor);
    }
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error;
  }
}

export async function deployConfiguredMigrations(
  dataDirectory = serverDataDirectory,
  runner: MigrationRunner = runPrismaMigrations,
): Promise<ServerDatabaseConfig['kind'] | null> {
  const configPath = path.join(dataDirectory, 'server.yml');
  if (!existsSync(configPath)) return null;
  const stored = parseYaml(await readFile(configPath, 'utf8')) as { database?: unknown } | null;
  const database = serverDatabaseConfigSchema.parse(stored?.database);
  let databaseUrl: string;
  if (database.kind === 'sqlite') {
    const databasePath = path.join(dataDirectory, 'sqlite', 'app.db');
    await mkdir(path.dirname(databasePath), { recursive: true });
    const databaseFile = await open(databasePath, 'a');
    await databaseFile.close();
    databaseUrl = `file:${databasePath.replaceAll('\\', '/')}`;
    if (await sqliteMigrationsAreCurrent(databasePath)) return database.kind;
  } else {
    databaseUrl = database.kind === 'mysql' && database.url.startsWith('mariadb://')
      ? `mysql://${database.url.slice('mariadb://'.length)}`
      : database.url;
  }
  await runner(database, databaseUrl);
  return database.kind;
}

async function sqliteMigrationsAreCurrent(databasePath: string): Promise<boolean> {
  let database: DatabaseSync | undefined;
  try {
    const migrationNames = (await readdir(sqliteMigrationsDirectory, { withFileTypes: true }))
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name);
    if (!migrationNames.length) return true;
    database = new DatabaseSync(databasePath, { readOnly: true });
    const migrationTable = database.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = '_prisma_migrations'").get();
    if (!migrationTable) return false;
    const rows = database.prepare(
      'SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL',
    ).all() as Array<{ migration_name: string }>;
    const applied = new Set(rows.map((row) => row.migration_name));
    return migrationNames.every((migrationName) => applied.has(migrationName));
  } catch {
    return false;
  } finally {
    database?.close();
  }
}

export async function runPrismaMigrations(database: ServerDatabaseConfig, databaseUrl: string): Promise<void> {
  const configName = database.kind === 'sqlite'
    ? 'prisma.sqlite.config.ts'
    : database.kind === 'postgresql' ? 'prisma.postgresql.config.ts' : 'prisma.config.ts';
  const prismaCli = path.join(apiDirectory, 'node_modules/prisma/build/index.js');
  const output = await new Promise<{ code: number | null; stderr: string; stdout: string }>((resolve, reject) => {
    const child = spawn(process.execPath, [prismaCli, 'migrate', 'deploy', '--config', path.join(apiDirectory, configName)], {
      cwd: workspaceDirectory,
      windowsHide: true,
      env: { ...process.env, DATABASE_URL: databaseUrl, UVB_DATABASE_URL: databaseUrl },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => { if (stdout.length < 20_000) stdout += chunk.toString(); });
    child.stderr.on('data', (chunk: Buffer) => { if (stderr.length < 20_000) stderr += chunk.toString(); });
    child.once('error', reject);
    child.once('close', (code) => resolve({ code, stdout, stderr }));
  });
  const migrationOutput = [output.stdout, output.stderr].filter(Boolean).join('\n').replaceAll(databaseUrl, '[REDACTED_DATABASE_URL]').trim().slice(-4_000);
  if (output.code !== 0) {
    throw new Error(`数据库自动迁移失败：${migrationOutput || 'Prisma migrate deploy failed'}`);
  }
  if (migrationOutput) console.log(`[runtime-bootstrap] ${migrationOutput}`);
}

async function bootstrapRuntime(): Promise<void> {
  ensureRuntimeSecrets();
  const databaseKind = await deployConfiguredMigrations();
  console.log(databaseKind
    ? `Runtime data ready: ${serverDataDirectory}; database migrations applied (${databaseKind})`
    : `Runtime data ready: ${serverDataDirectory}; database setup pending`);
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  void bootstrapRuntime().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[runtime-bootstrap] ${message.replace(/(?:mysql|mariadb|postgresql|postgres):\/\/[^\s]+/gi, '[REDACTED_DATABASE_URL]')}`);
    process.exitCode = 1;
  });
}
