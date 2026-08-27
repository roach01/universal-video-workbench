import { lookup } from 'node:dns/promises';
import { HttpStatus, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { type TextProviderConfig } from '@prisma/client';
import type { TextProviderKind } from '@uvb/contracts';
import ipaddr from 'ipaddr.js';
import OpenAI from 'openai';
import { DomainError } from '../common/domain-error.js';
import { externalHttpFailure, externalNetworkFailure } from '../common/external-request-error.js';
import { matchesAnyHostPattern } from '../common/host-pattern.js';
import type { Environment } from '../config/environment.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { ServerConfigService } from '../server-config/server-config.service.js';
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
    private readonly serverConfig: ServerConfigService,
  ) {}

  async listModels(connection: TextProviderConnection): Promise<string[]> {
    await this.assertSafeBaseUrl(connection);
    const client = this.client(connection);
    try {
      const result = await client.models.list();
      return [...new Set(result.data.map((model) => model.id.trim()).filter(Boolean))].sort((left, right) => left.localeCompare(right));
    } catch (error) {
      if (error instanceof OpenAI.APIError && typeof error.status === 'number') {
        throw new DomainError('TEXT_PROVIDER_MODEL_DISCOVERY_FAILED', externalHttpFailure(connection.name, '获取模型列表', error.status, error.error ?? error), HttpStatus.BAD_GATEWAY, { status: error.status });
      }
      throw new DomainError('TEXT_PROVIDER_MODEL_DISCOVERY_FAILED', externalNetworkFailure(connection.name, '获取模型列表', error), HttpStatus.BAD_GATEWAY);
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
        throw new DomainError('TEXT_PROVIDER_REQUEST_FAILED', externalHttpFailure(connection.name, '生文请求', error.status, error.error ?? error), HttpStatus.BAD_GATEWAY, { status: error.status });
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
    const policies = await this.serverConfig.getNetworkPolicies();
    if (this.isAllowedPrivateHost(hostname, policies.providers.textProviderAllowedPrivateHosts)) return;
    let addresses: string[];
    try {
      addresses = ipaddr.isValid(hostname) ? [hostname] : (await lookup(hostname, { all: true, verbatim: true })).map((entry) => entry.address);
    } catch {
      throw new DomainError('TEXT_PROVIDER_HOST_UNRESOLVED', `生文服务主机“${hostname}”无法解析。解决办法：检查 Base URL、DNS 和后端网络连接。`, HttpStatus.BAD_REQUEST, { hostname });
    }
    if (!addresses.length || addresses.some((address) => ipaddr.process(address).range() !== 'unicast')) {
      throw new DomainError('TEXT_PROVIDER_HOST_REJECTED', `生文服务主机“${hostname}”指向私网或保留地址。解决办法：由管理员在“系统设置 → 网络与安全 → 模型服务”中加入该主机。`, HttpStatus.BAD_REQUEST, { hostname });
    }
  }

  private isAllowedPrivateHost(hostname: string, allowedHosts: string[]): boolean {
    return matchesAnyHostPattern(hostname, allowedHosts);
  }
}
