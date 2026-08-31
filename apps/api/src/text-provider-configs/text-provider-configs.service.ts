import { HttpStatus, Injectable } from '@nestjs/common';
import { Prisma, type TextProviderConfig } from '@prisma/client';
import type { CreateTextProviderConfigInput, TextProviderKind, UpdateMediaNamingModelPreferenceInput, UpdateTextProviderConfigInput } from '@uvb/contracts';
import { DomainError } from '../common/domain-error.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { TextProviderCredentialsService } from '../providers/text-provider-credentials.service.js';
import { DEEPSEEK_BASE_URL, TextProviderService, type TextProviderConnection } from '../providers/text-provider.service.js';

function uniqueModels(models: string[]): string[] {
  return [...new Set(models.map((model) => model.trim()).filter(Boolean))].sort((left, right) => left.localeCompare(right));
}

function jsonStringArray(value: Prisma.JsonValue | undefined): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

export const DEEPSEEK_RESPONSES_MODELS = [
  'deepseek-v4-flash',
  'deepseek-v4-pro',
  'deepseek-v4-flash-vision-exp',
] as const;

@Injectable()
export class TextProviderConfigsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly credentials: TextProviderCredentialsService,
    private readonly providers: TextProviderService,
  ) {}

  async list(userId: string) {
    const configs = await this.prisma.textProviderConfig.findMany({ where: { userId }, orderBy: { updatedAt: 'desc' } });
    return configs.map((config) => this.toDto(config));
  }

  async resolveAgentConnection(userId: string, configId: string, modelId: string): Promise<{
    connection: TextProviderConnection;
    availableModels: string[];
    supportsVision: boolean;
  }> {
    const config = await this.requireConfig(userId, configId);
    const responsesModels = this.modelIds(config).filter((model) => DEEPSEEK_RESPONSES_MODELS.includes(model as (typeof DEEPSEEK_RESPONSES_MODELS)[number]));
    if (config.kind !== 'deepseek' || new URL(config.baseUrl).origin !== DEEPSEEK_BASE_URL || !responsesModels.includes(modelId)) {
      throw new DomainError(
        'AGENT_RESPONSES_MODEL_UNAVAILABLE',
        '所选生文模型不支持当前 Agent 所需的 Responses API',
        HttpStatus.UNPROCESSABLE_ENTITY,
      );
    }
    return {
      connection: this.providers.connection(config),
      availableModels: responsesModels,
      supportsVision: jsonStringArray(config.visionModelIds).includes(modelId),
    };
  }

  async mediaNamingPreference(userId: string) {
    const preference = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { mediaNamingTextProviderConfigId: true, mediaNamingTextModelId: true },
    });
    if (!preference) throw new DomainError('USER_NOT_FOUND', '用户不存在', HttpStatus.NOT_FOUND);
    const textProviderConfigId = preference.mediaNamingTextProviderConfigId;
    const textModelId = preference.mediaNamingTextModelId;
    if (!textProviderConfigId || !textModelId) return { textProviderConfigId: null, textModelId: null };
    const config = await this.prisma.textProviderConfig.findFirst({
      where: { id: textProviderConfigId, userId },
      select: { discoveredModels: true, manualModels: true },
    });
    if (!config || !this.modelIds(config).includes(textModelId)) return { textProviderConfigId: null, textModelId: null };
    return { textProviderConfigId, textModelId };
  }

  async updateMediaNamingPreference(userId: string, input: UpdateMediaNamingModelPreferenceInput) {
    if (input.textProviderConfigId && input.textModelId) {
      const config = await this.prisma.textProviderConfig.findFirst({
        where: { id: input.textProviderConfigId, userId },
        select: { discoveredModels: true, manualModels: true },
      });
      if (!config) throw new DomainError('TEXT_PROVIDER_CONFIG_NOT_FOUND', '生文配置不存在', HttpStatus.NOT_FOUND);
      if (!this.modelIds(config).includes(input.textModelId)) {
        throw new DomainError('TEXT_PROVIDER_MODEL_UNAVAILABLE', '所选自动命名模型已不在该供应商的模型列表中', HttpStatus.UNPROCESSABLE_ENTITY);
      }
    }
    await this.prisma.user.update({
      where: { id: userId },
      data: {
        mediaNamingTextProviderConfigId: input.textProviderConfigId,
        mediaNamingTextModelId: input.textModelId,
      },
    });
    return input;
  }

  async create(userId: string, input: CreateTextProviderConfigInput) {
    if (input.kind === 'deepseek') {
      const existing = await this.prisma.textProviderConfig.findFirst({ where: { userId, kind: 'deepseek' }, select: { id: true } });
      if (existing) throw new DomainError('TEXT_PROVIDER_CONFIG_EXISTS', '每位用户只能添加一条 DeepSeek 配置', HttpStatus.CONFLICT);
    }
    const name = input.kind === 'deepseek' ? 'DeepSeek' : input.name;
    const baseUrl = input.kind === 'deepseek' ? DEEPSEEK_BASE_URL : this.normalizeBaseUrl(input.baseUrl);
    const manualModels = input.kind === 'deepseek' ? [] : uniqueModels(input.manualModelIds);
    const discovery = await this.discover({ kind: input.kind, name, baseUrl, apiKey: input.apiKey }, manualModels);
    const availableModels = uniqueModels([...discovery.models, ...manualModels]);
    const visionModelIds = this.requireAvailableVisionModels(input.visionModelIds, availableModels);
    const encrypted = this.credentials.encrypt(input.apiKey);
    try {
      return this.toDto(await this.prisma.textProviderConfig.create({
        data: {
          userId,
          name,
          kind: input.kind,
          baseUrl,
          apiKeyCiphertext: encrypted.ciphertext,
          apiKeyIv: encrypted.iv,
          apiKeyAuthTag: encrypted.authTag,
          apiKeyHint: this.keyHint(input.apiKey),
          discoveredModels: discovery.models as Prisma.InputJsonValue,
          manualModels: manualModels as Prisma.InputJsonValue,
          visionModelIds: visionModelIds as Prisma.InputJsonValue,
          modelsFetchedAt: discovery.fetchedAt,
        },
      }));
    } catch (error) {
      if (this.isUniqueConstraint(error)) throw new DomainError('TEXT_PROVIDER_CONFIG_EXISTS', '已存在同名生文配置', HttpStatus.CONFLICT);
      throw error;
    }
  }

  async update(userId: string, configId: string, input: UpdateTextProviderConfigInput) {
    const current = await this.requireConfig(userId, configId);
    if (current.kind !== input.kind) throw new DomainError('TEXT_PROVIDER_KIND_IMMUTABLE', '不能修改生文配置的供应商类型', HttpStatus.CONFLICT);
    const name = input.kind === 'deepseek' ? 'DeepSeek' : input.name;
    const baseUrl = input.kind === 'deepseek' ? DEEPSEEK_BASE_URL : this.normalizeBaseUrl(input.baseUrl);
    const apiKey = input.apiKey ?? this.providers.connection(current).apiKey;
    const manualModels = input.kind === 'deepseek' ? [] : uniqueModels(input.manualModelIds);
    const discovery = await this.discover({ kind: input.kind, name, baseUrl, apiKey }, manualModels);
    const availableModels = uniqueModels([...discovery.models, ...manualModels]);
    const visionModelIds = input.visionModelIds === undefined
      ? jsonStringArray(current.visionModelIds).filter((modelId) => availableModels.includes(modelId))
      : this.requireAvailableVisionModels(input.visionModelIds, availableModels);
    const encrypted = input.apiKey ? this.credentials.encrypt(input.apiKey) : null;
    try {
      return this.toDto(await this.prisma.textProviderConfig.update({
        where: { id: configId },
        data: {
          name,
          baseUrl,
          ...(encrypted ? {
            apiKeyCiphertext: encrypted.ciphertext,
            apiKeyIv: encrypted.iv,
            apiKeyAuthTag: encrypted.authTag,
            apiKeyHint: this.keyHint(input.apiKey!),
          } : {}),
          discoveredModels: discovery.models as Prisma.InputJsonValue,
          manualModels: manualModels as Prisma.InputJsonValue,
          visionModelIds: visionModelIds as Prisma.InputJsonValue,
          modelsFetchedAt: discovery.fetchedAt,
        },
      }));
    } catch (error) {
      if (this.isUniqueConstraint(error)) throw new DomainError('TEXT_PROVIDER_CONFIG_EXISTS', '已存在同名生文配置', HttpStatus.CONFLICT);
      throw error;
    }
  }

  async refreshModels(userId: string, configId: string) {
    const current = await this.requireConfig(userId, configId);
    const models = await this.providers.listModels(this.providers.connection(current));
    const availableModels = uniqueModels([...models, ...jsonStringArray(current.manualModels)]);
    const visionModelIds = jsonStringArray(current.visionModelIds).filter((modelId) => availableModels.includes(modelId));
    return this.toDto(await this.prisma.textProviderConfig.update({
      where: { id: configId },
      data: {
        discoveredModels: models as Prisma.InputJsonValue,
        visionModelIds: visionModelIds as Prisma.InputJsonValue,
        modelsFetchedAt: new Date(),
      },
    }));
  }

  async remove(userId: string, configId: string): Promise<void> {
    const result = await this.prisma.textProviderConfig.deleteMany({ where: { id: configId, userId } });
    if (!result.count) throw new DomainError('TEXT_PROVIDER_CONFIG_NOT_FOUND', '生文配置不存在', HttpStatus.NOT_FOUND);
  }

  private async discover(connection: TextProviderConnection, manualModels: string[]): Promise<{ models: string[]; fetchedAt: Date | null }> {
    try {
      return { models: await this.providers.listModels(connection), fetchedAt: new Date() };
    } catch (error) {
      if (connection.kind === 'openai-compatible' && manualModels.length && error instanceof DomainError && error.code === 'TEXT_PROVIDER_MODEL_DISCOVERY_FAILED') {
        return { models: [], fetchedAt: null };
      }
      throw error;
    }
  }

  private async requireConfig(userId: string, configId: string): Promise<TextProviderConfig> {
    const config = await this.prisma.textProviderConfig.findFirst({ where: { id: configId, userId } });
    if (!config) throw new DomainError('TEXT_PROVIDER_CONFIG_NOT_FOUND', '生文配置不存在', HttpStatus.NOT_FOUND);
    return config;
  }

  private modelIds(config: Pick<TextProviderConfig, 'discoveredModels' | 'manualModels'>): string[] {
    return uniqueModels([...jsonStringArray(config.discoveredModels), ...jsonStringArray(config.manualModels)]);
  }

  private requireAvailableVisionModels(requested: string[], available: string[]): string[] {
    const selected = uniqueModels(requested);
    const unavailable = selected.filter((modelId) => !available.includes(modelId));
    if (unavailable.length) {
      throw new DomainError(
        'TEXT_PROVIDER_VISION_MODEL_UNAVAILABLE',
        `以下图片输入模型不在当前供应商列表中：${unavailable.join('、')}`,
        HttpStatus.UNPROCESSABLE_ENTITY,
      );
    }
    return selected;
  }

  private normalizeBaseUrl(value: string): string {
    const url = new URL(value);
    if (url.pathname === '/') url.pathname = '';
    return url.toString().replace(/\/$/, '');
  }

  private keyHint(apiKey: string): string {
    return `••••${apiKey.slice(-4)}`;
  }

  private toDto(config: TextProviderConfig) {
    const discovered = jsonStringArray(config.discoveredModels);
    const discoveredSet = new Set(discovered);
    const visionModels = new Set(jsonStringArray(config.visionModelIds));
    return {
      id: config.id,
      name: config.name,
      kind: config.kind as TextProviderKind,
      baseUrl: config.baseUrl,
      apiKeyHint: config.apiKeyHint,
      models: [
        ...discovered.map((id) => ({ id, source: 'discovered' as const, supportsVision: visionModels.has(id) })),
        ...jsonStringArray(config.manualModels).filter((id) => !discoveredSet.has(id)).map((id) => ({ id, source: 'manual' as const, supportsVision: visionModels.has(id) })),
      ],
      modelsFetchedAt: config.modelsFetchedAt?.toISOString() ?? null,
      createdAt: config.createdAt.toISOString(),
      updatedAt: config.updatedAt.toISOString(),
    };
  }

  private isUniqueConstraint(error: unknown): boolean {
    return typeof error === 'object' && error !== null && 'code' in error && error.code === 'P2002';
  }
}
