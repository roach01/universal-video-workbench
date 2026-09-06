import { HttpStatus, Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { PrismaMariaDb } from '@prisma/adapter-mariadb';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import type { ServerDatabaseConfig } from '@uvb/contracts';
import { PrismaClient as PostgreSqlPrismaClient } from '../../generated/prisma-postgresql/index.js';
import { PrismaClient as SqlitePrismaClient } from '../../generated/prisma-sqlite/index.js';
import { DomainError } from '../common/domain-error.js';
import { ServerConfigService } from '../server-config/server-config.service.js';
import { TransactionQueue } from './transaction-queue.js';
import { PrismaSqliteWriteAdapter } from './sqlite-write-adapter.js';

export const toMariaDbAdapterUrl = (databaseUrl: string): string =>
  databaseUrl.startsWith('mysql://') ? `mariadb://${databaseUrl.slice('mysql://'.length)}` : databaseUrl;

@Injectable()
export class PrismaService implements OnModuleInit, OnModuleDestroy {
  private client: PrismaClient | null = null;
  private signature = '';
  private issue: string | null = null;
  private connecting: Promise<boolean> | null = null;
  private readonly transactions = new TransactionQueue();
  private sqlite = false;

  constructor(private readonly serverConfig: ServerConfigService) {}

  async onModuleInit(): Promise<void> {
    await this.refresh();
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
  }

  async $connect(): Promise<void> {
    if (!(await this.refresh())) throw new DomainError('DATABASE_UNAVAILABLE', this.issue || '数据库暂时不可用', HttpStatus.SERVICE_UNAVAILABLE);
  }

  async $disconnect(): Promise<void> {
    await this.disconnect();
  }

  isReady(): boolean {
    return Boolean(this.client);
  }

  getIssue(): string | null {
    return this.issue;
  }

  async refresh(): Promise<boolean> {
    if (this.connecting) return this.connecting;
    this.connecting = this.refreshInternal().finally(() => { this.connecting = null; });
    return this.connecting;
  }

  async testConnection(database: ServerDatabaseConfig): Promise<void> {
    await this.serverConfig.ensureLocalDirectories();
    const client = this.createClient(database);
    try {
      await client.$connect();
      await client.$queryRawUnsafe('SELECT 1');
    } finally {
      await client.$disconnect();
    }
  }

  get user(): PrismaClient['user'] { return this.requireClient().user; }
  get refreshSession(): PrismaClient['refreshSession'] { return this.requireClient().refreshSession; }
  get project(): PrismaClient['project'] { return this.requireClient().project; }
  get canvas(): PrismaClient['canvas'] { return this.requireClient().canvas; }
  get asset(): PrismaClient['asset'] { return this.requireClient().asset; }
  get assetFolder(): PrismaClient['assetFolder'] { return this.requireClient().assetFolder; }
  get assetReference(): PrismaClient['assetReference'] { return this.requireClient().assetReference; }
  get comfyUiConfig(): PrismaClient['comfyUiConfig'] { return this.requireClient().comfyUiConfig; }
  get autoDlConfig(): PrismaClient['autoDlConfig'] { return this.requireClient().autoDlConfig; }
  get textProviderConfig(): PrismaClient['textProviderConfig'] { return this.requireClient().textProviderConfig; }
  get run(): PrismaClient['run'] { return this.requireClient().run; }
  get nodeRun(): PrismaClient['nodeRun'] { return this.requireClient().nodeRun; }
  get batch(): PrismaClient['batch'] { return this.requireClient().batch; }
  get artifact(): PrismaClient['artifact'] { return this.requireClient().artifact; }
  get skill(): PrismaClient['skill'] { return this.requireClient().skill; }
  get skillVersion(): PrismaClient['skillVersion'] { return this.requireClient().skillVersion; }
  get agentProviderSetting(): PrismaClient['agentProviderSetting'] { return this.requireClient().agentProviderSetting; }
  get agentSession(): PrismaClient['agentSession'] { return this.requireClient().agentSession; }
  get agentProjectLock(): PrismaClient['agentProjectLock'] { return this.requireClient().agentProjectLock; }
  get agentOperation(): PrismaClient['agentOperation'] { return this.requireClient().agentOperation; }
  get agentEvent(): PrismaClient['agentEvent'] { return this.requireClient().agentEvent; }
  get agentProductionPlan(): PrismaClient['agentProductionPlan'] { return this.requireClient().agentProductionPlan; }
  get agentRoleAssignment(): PrismaClient['agentRoleAssignment'] { return this.requireClient().agentRoleAssignment; }
  get agentArtifact(): PrismaClient['agentArtifact'] { return this.requireClient().agentArtifact; }
  get agentArtifactReview(): PrismaClient['agentArtifactReview'] { return this.requireClient().agentArtifactReview; }
  get agentPlanApproval(): PrismaClient['agentPlanApproval'] { return this.requireClient().agentPlanApproval; }
  get agentPlanCommit(): PrismaClient['agentPlanCommit'] { return this.requireClient().agentPlanCommit; }
  get auditLog(): PrismaClient['auditLog'] { return this.requireClient().auditLog; }
  get $transaction(): PrismaClient['$transaction'] {
    const client = this.requireClient();
    const execute = client.$transaction.bind(client);
    if (!this.sqlite) return execute as PrismaClient['$transaction'];
    return ((work: unknown, options?: unknown) => typeof work === 'function'
      ? this.transactions.run(() => execute(work as never, options as never))
      : execute(work as never, options as never)) as PrismaClient['$transaction'];
  }

  private async refreshInternal(): Promise<boolean> {
    await this.serverConfig.load();
    const config = this.serverConfig.getConfig();
    if (!config) {
      await this.disconnect();
      this.issue = this.serverConfig.getStatus().issue;
      return false;
    }
    const signature = JSON.stringify(config.database);
    if (this.client && signature === this.signature) return true;
    const next = this.createClient(config.database);
    try {
      await next.$connect();
      await next.$queryRawUnsafe('SELECT 1');
      if (config.database.kind === 'sqlite') {
        await next.$executeRawUnsafe('PRAGMA journal_mode = WAL');
        await next.$executeRawUnsafe('PRAGMA busy_timeout = 5000');
        await next.$executeRawUnsafe('PRAGMA foreign_keys = ON');
      }
      await this.disconnect();
      this.client = next;
      this.sqlite = config.database.kind === 'sqlite';
      this.signature = signature;
      this.issue = null;
      this.serverConfig.markReady();
      return true;
    } catch (error) {
      await next.$disconnect().catch(() => undefined);
      this.issue = error instanceof Error ? `数据库连接失败：${error.message}` : '数据库连接失败';
      this.serverConfig.markDegraded(this.issue);
      return false;
    }
  }

  private createClient(database: ServerDatabaseConfig): PrismaClient {
    const url = this.serverConfig.databaseUrl(database);
    if (database.kind === 'sqlite') {
      return new SqlitePrismaClient({ adapter: new PrismaSqliteWriteAdapter({ url }), transactionOptions: { maxWait: 30_000, timeout: 30_000 } }) as unknown as PrismaClient;
    }
    if (database.kind === 'postgresql') {
      return new PostgreSqlPrismaClient({ adapter: new PrismaPg(url) }) as unknown as PrismaClient;
    }
    return new PrismaClient({ adapter: new PrismaMariaDb(toMariaDbAdapterUrl(url)) });
  }

  private requireClient(): PrismaClient {
    if (this.client) return this.client;
    const status = this.serverConfig.getStatus();
    if (status.state === 'REQUIRED' || status.state === 'INITIALIZING') {
      throw new DomainError('SETUP_REQUIRED', '服务器尚未完成初始化', HttpStatus.SERVICE_UNAVAILABLE);
    }
    throw new DomainError('DATABASE_UNAVAILABLE', this.issue || '数据库暂时不可用', HttpStatus.SERVICE_UNAVAILABLE);
  }

  private async disconnect(): Promise<void> {
    if (!this.client) return;
    const current = this.client;
    this.client = null;
    this.signature = '';
    await current.$disconnect();
  }
}
