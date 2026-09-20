import { chmod, mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import path from 'node:path';
import { Injectable, type OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { GenerationSettings, ServerDatabaseConfig, ServerSetupState, ServerStorageConfig } from '@uvb/contracts';
import { APIMART_IMAGE_MODEL, generationSettingsSchema, serverDatabaseConfigSchema, serverStorageConfigSchema } from '@uvb/contracts';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { z } from 'zod';
import type { Environment } from '../config/environment.js';

const encryptedCredentialSchema = z.object({
  ciphertext: z.string().min(1),
  iv: z.string().min(1),
  authTag: z.string().min(1),
});

const storedImageProviderSchema = z.object({
  id: z.string().min(1).max(128),
  name: z.string().min(1).max(120),
  protocol: z.enum(['apimart-async', 'openai-images']),
  baseUrl: z.string().url().max(1_000),
  credential: encryptedCredentialSchema.optional(),
  apiKey: z.string().min(1).max(2_000).optional(),
  apiKeyHint: z.string().min(1).max(32).optional(),
  models: z.array(z.string().min(1).max(255)).min(1).max(100),
  enabled: z.boolean().default(true),
}).refine((value) => Boolean(value.credential || value.apiKey), { message: '生图配置缺少 API Key 凭据' });

const storedServerConfigSchema = z.object({
  version: z.literal(1),
  initializedAt: z.string().datetime(),
  database: serverDatabaseConfigSchema,
  storage: serverStorageConfigSchema,
  imageProviders: z.array(storedImageProviderSchema).default([]),
  generationSettings: generationSettingsSchema.optional(),
});

export type StoredServerConfig = z.infer<typeof storedServerConfigSchema>;
export type StoredImageProvider = z.infer<typeof storedImageProviderSchema>;
export type StoredEncryptedCredential = z.infer<typeof encryptedCredentialSchema>;

@Injectable()
export class ServerConfigService implements OnModuleInit {
  readonly dataDirectory: string;
  readonly configPath: string;
  readonly sqlitePath: string;
  readonly assetsDirectory: string;
  private config: StoredServerConfig | null = null;
  private state: ServerSetupState = 'REQUIRED';
  private issue: string | null = null;
  private modifiedAt = 0;

  constructor(private readonly environment: ConfigService<Environment, true>) {
    this.dataDirectory = path.resolve(environment.getOrThrow('SERVER_DATA_DIR'));
    this.configPath = path.join(this.dataDirectory, 'server.yml');
    this.sqlitePath = path.join(this.dataDirectory, 'sqlite', 'app.db');
    this.assetsDirectory = path.join(this.dataDirectory, 'assets');
  }

  async onModuleInit(): Promise<void> {
    await this.load();
    if (this.config?.imageProviders.some(provider => provider.protocol === 'apimart-async' && (provider.models.length !== 1 || provider.models[0] !== APIMART_IMAGE_MODEL))) {
      await this.replaceImageProviders(this.config.imageProviders);
    }
  }

  async load(): Promise<void> {
    try {
      const metadata = await stat(this.configPath);
      if (metadata.mtimeMs === this.modifiedAt && this.config) return;
      const raw = parseYaml(await readFile(this.configPath, 'utf8'));
      const parsed = storedServerConfigSchema.parse(raw);
      this.config = parsed;
      this.modifiedAt = metadata.mtimeMs;
      this.state = 'READY';
      this.issue = null;
    } catch (error) {
      if (this.isMissing(error)) {
        this.config = null;
        this.modifiedAt = 0;
        this.state = 'REQUIRED';
        this.issue = null;
        return;
      }
      this.config = null;
      this.state = 'DEGRADED';
      this.issue = error instanceof Error ? `服务器配置无法读取：${error.message}` : '服务器配置无法读取';
    }
  }

  getStatus() {
    return {
      state: this.state,
      runtime: this.environment.getOrThrow('SERVER_RUNTIME'),
      databaseKind: this.config?.database.kind ?? null,
      storageKind: this.config?.storage.kind ?? null,
      issue: this.issue,
    } as const;
  }

  getConfig(): StoredServerConfig | null {
    return this.config;
  }

  requireConfig(): StoredServerConfig {
    if (!this.config) throw new Error(this.issue || '服务器尚未完成初始化');
    return this.config;
  }

  beginInitialization(): void {
    if (this.state === 'INITIALIZING') throw new Error('服务器正在初始化');
    if (this.config) throw new Error('服务器已经初始化');
    this.state = 'INITIALIZING';
    this.issue = null;
  }

  cancelInitialization(issue?: string): void {
    this.state = 'REQUIRED';
    this.issue = issue ?? null;
  }

  markDegraded(issue: string): void {
    if (!this.config) return;
    this.state = 'DEGRADED';
    this.issue = issue;
  }

  markReady(): void {
    if (!this.config) return;
    this.state = 'READY';
    this.issue = null;
  }

  async saveInitial(database: ServerDatabaseConfig, storage: ServerStorageConfig): Promise<void> {
    const value = storedServerConfigSchema.parse({
      version: 1,
      initializedAt: new Date().toISOString(),
      database,
      storage,
      imageProviders: [],
    });
    await this.persist(value);
  }

  async replaceImageProviders(imageProviders: StoredImageProvider[]): Promise<void> {
    const current = this.requireConfig();
    await this.persist(storedServerConfigSchema.parse({ ...current, imageProviders: imageProviders.map(provider => provider.protocol === 'apimart-async' ? { ...provider, models: [APIMART_IMAGE_MODEL] } : provider) }));
  }

  encryptCredential(value: string): StoredEncryptedCredential {
    const key = this.credentialKey();
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    const ciphertext = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
    return { ciphertext: ciphertext.toString('base64'), iv: iv.toString('base64'), authTag: cipher.getAuthTag().toString('base64') };
  }

  decryptCredential(input: StoredEncryptedCredential): string {
    const decipher = createDecipheriv('aes-256-gcm', this.credentialKey(), Buffer.from(input.iv, 'base64'));
    decipher.setAuthTag(Buffer.from(input.authTag, 'base64'));
    return Buffer.concat([decipher.update(Buffer.from(input.ciphertext, 'base64')), decipher.final()]).toString('utf8');
  }

  private async persist(value: StoredServerConfig): Promise<void> {
    await mkdir(this.dataDirectory, { recursive: true });
    const temporaryPath = `${this.configPath}.${process.pid}.tmp`;
    await writeFile(temporaryPath, stringifyYaml(value), { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    try { await chmod(temporaryPath, 0o600); } catch { /* Windows does not expose POSIX file modes. */ }
    await rename(temporaryPath, this.configPath);
    this.config = value;
    this.modifiedAt = (await stat(this.configPath)).mtimeMs;
    this.state = 'READY';
    this.issue = null;
  }

  databaseUrl(config: ServerDatabaseConfig = this.requireConfig().database): string {
    if (config.kind === 'sqlite') return `file:${this.sqlitePath.replaceAll('\\', '/')}`;
    return config.url;
  }

  async ensureLocalDirectories(): Promise<void> {
    await Promise.all([
      mkdir(path.dirname(this.sqlitePath), { recursive: true }),
      mkdir(this.assetsDirectory, { recursive: true }),
    ]);
  }

  private isMissing(error: unknown): boolean {
    return error instanceof Error && 'code' in error && error.code === 'ENOENT';
  }

  private credentialKey(): Buffer {
    const decoded = Buffer.from(this.environment.getOrThrow('TEXT_PROVIDER_ENCRYPTION_KEY'), 'base64');
    if (decoded.length !== 32) throw new Error('TEXT_PROVIDER_ENCRYPTION_KEY 必须是 32 字节 Base64 字符串');
    return decoded;
  }

  getGenerationSettings(): GenerationSettings {
    return this.config?.generationSettings ?? {
      concurrency: Math.min(this.environment.getOrThrow('WORKER_CONCURRENCY'), this.environment.getOrThrow('WORKER_NODE_CONCURRENCY')),
    };
  }

  async updateGenerationSettings(input: GenerationSettings): Promise<GenerationSettings> {
    const generationSettings = generationSettingsSchema.parse(input);
    await this.load();
    await this.persist(storedServerConfigSchema.parse({ ...this.requireConfig(), generationSettings }));
    return generationSettings;
  }
}
