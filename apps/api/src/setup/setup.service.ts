import { randomBytes } from 'node:crypto';
import { mkdir, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { HeadBucketCommand, S3Client } from '@aws-sdk/client-s3';
import { HttpStatus, Injectable } from '@nestjs/common';
import type { InitializeServerInput, ServerDatabaseConfig, ServerStorageConfig } from '@uvb/contracts';
import { DomainError } from '../common/domain-error.js';
import { PrismaService, toMariaDbAdapterUrl } from '../prisma/prisma.service.js';
import { ServerConfigService } from '../server-config/server-config.service.js';

const apiDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

@Injectable()
export class SetupService {
  constructor(
    private readonly serverConfig: ServerConfigService,
    private readonly prisma: PrismaService,
  ) {}

  async status() {
    await this.serverConfig.load();
    if (this.serverConfig.getConfig()) await this.prisma.refresh();
    return this.serverConfig.getStatus();
  }

  async testDatabase(database: ServerDatabaseConfig) {
    try {
      await this.prisma.testConnection(database);
      return { ok: true as const, message: database.kind === 'sqlite' ? 'SQLite 文件可创建并连接' : '数据库连接成功' };
    } catch (error) {
      const reason = this.safeReason(error);
      throw new DomainError('DATABASE_CONNECTION_FAILED', `数据库连接失败：${reason}。解决办法：检查地址、端口、账号权限和数据库是否已启动；Docker 连接宿主机时使用 host.docker.internal。`, HttpStatus.BAD_GATEWAY);
    }
  }

  async testStorage(storage: ServerStorageConfig) {
    try {
      if (storage.kind === 'local') {
        await mkdir(this.serverConfig.assetsDirectory, { recursive: true });
        const probe = path.join(this.serverConfig.assetsDirectory, `.write-test-${process.pid}-${randomBytes(4).toString('hex')}`);
        await writeFile(probe, 'ok', { encoding: 'utf8', flag: 'wx' });
        await unlink(probe);
        return { ok: true as const, message: '本地素材目录可读写' };
      }
      const client = this.r2Client(storage);
      try {
        await client.send(new HeadBucketCommand({ Bucket: storage.bucketName }));
      } finally {
        client.destroy();
      }
      return { ok: true as const, message: 'Cloudflare R2 存储桶连接成功' };
    } catch (error) {
      const reason = this.safeReason(error);
      throw new DomainError('STORAGE_CONNECTION_FAILED', `存储连接失败：${reason}。解决办法：本地存储请检查目录权限；R2 请检查 Endpoint、Bucket、Access Key 权限和后端网络。`, HttpStatus.BAD_GATEWAY);
    }
  }

  async initialize(input: InitializeServerInput) {
    try {
      this.serverConfig.beginInitialization();
    } catch (error) {
      throw new DomainError('SETUP_CONFLICT', error instanceof Error ? error.message : '服务器无法开始初始化', HttpStatus.CONFLICT);
    }
    let persisted = false;
    try {
      await this.testDatabase(input.database);
      await this.testStorage(input.storage);
      await this.deployMigrations(input.database);
      await this.serverConfig.saveInitial(input.database, input.storage);
      persisted = true;
      if (!(await this.prisma.refresh())) {
        throw new DomainError('DATABASE_UNAVAILABLE', this.prisma.getIssue() || '数据库迁移后无法连接', HttpStatus.SERVICE_UNAVAILABLE);
      }
      return this.serverConfig.getStatus();
    } catch (error) {
      if (!persisted) this.serverConfig.cancelInitialization(error instanceof Error ? error.message : '初始化失败');
      throw error;
    }
  }

  private async deployMigrations(database: ServerDatabaseConfig): Promise<void> {
    await this.serverConfig.ensureLocalDirectories();
    const configName = database.kind === 'sqlite'
      ? 'prisma.sqlite.config.ts'
      : database.kind === 'postgresql' ? 'prisma.postgresql.config.ts' : 'prisma.config.ts';
    const configPath = path.join(apiDirectory, configName);
    const prismaCli = path.join(apiDirectory, 'node_modules/prisma/build/index.js');
    const databaseUrl = database.kind === 'mysql' ? toMariaDbAdapterUrl(database.url).replace(/^mariadb:/, 'mysql:') : this.serverConfig.databaseUrl(database);
    const output = await new Promise<{ code: number | null; stderr: string; stdout: string }>((resolve, reject) => {
      const child = spawn(process.execPath, [prismaCli, 'migrate', 'deploy', '--config', configPath], {
        cwd: apiDirectory,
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
    if (output.code !== 0) {
      const reason = this.safeReason((output.stderr || output.stdout || 'Prisma migrate deploy failed').slice(-2_000));
      throw new DomainError('DATABASE_MIGRATION_FAILED', `数据库迁移失败，未写入服务器配置：${reason}。解决办法：停止占用 SQLite 的旧进程，确认数据库账号具备 DDL 权限，再重新初始化。`, HttpStatus.UNPROCESSABLE_ENTITY);
    }
  }

  private r2Client(storage: Extract<ServerStorageConfig, { kind: 'r2' }>): S3Client {
    return new S3Client({
      region: storage.region,
      endpoint: storage.endpoint,
      requestChecksumCalculation: 'WHEN_REQUIRED',
      responseChecksumValidation: 'WHEN_REQUIRED',
      credentials: { accessKeyId: storage.accessKeyId, secretAccessKey: storage.secretAccessKey },
    });
  }

  private safeReason(error: unknown): string {
    const message = error instanceof Error ? error.message : typeof error === 'string' ? error : '未知错误';
    return message.replace(/(?:mysql|mariadb|postgresql|postgres):\/\/[^\s]+/gi, '[REDACTED_DATABASE_URL]').slice(0, 1_000);
  }
}
