import { lookup } from 'node:dns/promises';
import { HttpStatus, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { type TextProviderConfig } from '@prisma/client';
import type { TextProviderKind } from '@uvb/contracts';
import ipaddr from 'ipaddr.js';
import OpenAI from 'openai';
import { DomainError } from '../common/domain-error.js';
import type { Environment } from '../config/environment.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { ProviderSubmissionUncertainError } from './provider-errors.js';
import { TextProviderCredentialsService } from './text-provider-credentials.service.js';

export const DEEPSEEK_BASE_URL = 'https://api.deepseek.com';

export interface TextProviderConnection {
  kind: TextProviderKind;
  name: string;
  baseUrl: string;
  apiKey: string;
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

@Injectable()
export class TextProviderService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly credentials: TextProviderCredentialsService,
    private readonly config: ConfigService<Environment, true>,
  ) {}

  async listModels(connection: TextProviderConnection): Promise<string[]> {
    await this.assertSafeBaseUrl(connection);
    const client = this.client(connection);
    try {
      const result = await client.models.list();
      return [...new Set(result.data.map((model) => model.id.trim()).filter(Boolean))].sort((left, right) => left.localeCompare(right));
    } catch (error) {
      if (error instanceof OpenAI.APIError && typeof error.status === 'number') {
        throw new DomainError('TEXT_PROVIDER_MODEL_DISCOVERY_FAILED', '无法获取模型列表，请检查 API Key 和服务地址', HttpStatus.BAD_GATEWAY, { status: error.status });
      }
      throw new DomainError('TEXT_PROVIDER_MODEL_DISCOVERY_FAILED', '无法获取模型列表，请检查网络和服务地址', HttpStatus.BAD_GATEWAY);
    }
  }

  async generate(input: {
    userId: string;
    configId: string;
    model: string;
    prompt: string;
    systemPrompt?: string;
    timeoutMs?: number;
    onSubmitting?: (provider: TextProviderKind) => Promise<void>;
  }): Promise<{ text: string; provider: TextProviderKind; configName: string }> {
    const config = await this.requireConfig(input.userId, input.configId);
    const availableModels = new Set([...stringArray(config.discoveredModels), ...stringArray(config.manualModels)]);
    if (!availableModels.has(input.model)) {
      throw new DomainError('TEXT_PROVIDER_MODEL_UNAVAILABLE', `模型“${input.model}”不在当前生文配置中`, HttpStatus.UNPROCESSABLE_ENTITY);
    }
    const connection = this.connection(config);
    await this.assertSafeBaseUrl(connection);
    try {
      await input.onSubmitting?.(connection.kind);
      const result = await this.client(connection, input.timeoutMs).chat.completions.create({
        model: input.model,
        messages: [
          ...(input.systemPrompt ? [{ role: 'system' as const, content: input.systemPrompt }] : []),
          { role: 'user', content: input.prompt },
        ],
      });
      const text = result.choices[0]?.message.content?.trim();
      if (!text) throw new DomainError('TEXT_PROVIDER_EMPTY_RESULT', '生文服务未返回文本', HttpStatus.BAD_GATEWAY);
      return { text, provider: connection.kind, configName: connection.name };
    } catch (error) {
      if (error instanceof DomainError) throw error;
      if (error instanceof OpenAI.APIError && typeof error.status === 'number') {
        throw new DomainError('TEXT_PROVIDER_REQUEST_FAILED', '生文服务请求失败', HttpStatus.BAD_GATEWAY, { status: error.status });
      }
      throw new ProviderSubmissionUncertainError(connection.name, { cause: error });
    }
  }

  connection(config: TextProviderConfig): TextProviderConnection {
    return {
      kind: config.kind as TextProviderKind,
      name: config.name,
      baseUrl: config.baseUrl,
      apiKey: this.credentials.decrypt({ ciphertext: config.apiKeyCiphertext, iv: config.apiKeyIv, authTag: config.apiKeyAuthTag }),
    };
  }

  private client(connection: TextProviderConnection, timeoutMs?: number): OpenAI {
    return new OpenAI({
      apiKey: connection.apiKey,
      baseURL: connection.baseUrl,
      timeout: timeoutMs ?? this.config.getOrThrow('TEXT_PROVIDER_TIMEOUT_MS'),
      maxRetries: 0,
    });
  }

  private async requireConfig(userId: string, configId: string): Promise<TextProviderConfig> {
    const config = await this.prisma.textProviderConfig.findFirst({ where: { id: configId, userId } });
    if (!config) throw new DomainError('TEXT_PROVIDER_CONFIG_NOT_FOUND', '生文配置不存在或已删除', HttpStatus.UNPROCESSABLE_ENTITY);
    return config;
  }

  private async assertSafeBaseUrl(connection: TextProviderConnection): Promise<void> {
    if (connection.kind === 'deepseek') return;
    const url = new URL(connection.baseUrl);
    const hostname = url.hostname.toLowerCase();
    if (this.isAllowedPrivateHost(hostname)) return;
    let addresses: string[];
    try {
      addresses = ipaddr.isValid(hostname) ? [hostname] : (await lookup(hostname, { all: true, verbatim: true })).map((entry) => entry.address);
    } catch {
      throw new DomainError('TEXT_PROVIDER_HOST_UNRESOLVED', '生文服务地址无法解析', HttpStatus.BAD_REQUEST, { hostname });
    }
    if (!addresses.length || addresses.some((address) => ipaddr.process(address).range() !== 'unicast')) {
      throw new DomainError('TEXT_PROVIDER_HOST_REJECTED', '生文服务地址指向受保护网络，请先加入后端白名单', HttpStatus.BAD_REQUEST, { hostname });
    }
  }

  private isAllowedPrivateHost(hostname: string): boolean {
    return this.config.getOrThrow('TEXT_PROVIDER_ALLOWED_PRIVATE_HOSTS').some((pattern: string) => {
      if (!pattern.startsWith('*.')) return hostname === pattern;
      const suffix = pattern.slice(1);
      return hostname.length > suffix.length && hostname.endsWith(suffix);
    });
  }
}
