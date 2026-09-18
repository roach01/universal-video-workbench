import { HttpStatus, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { type TextProviderConfig } from '@prisma/client';
import type { TextProviderKind } from '@uvb/contracts';
import OpenAI from 'openai';
import { DomainError } from '../common/domain-error.js';
import { externalHttpFailure, externalNetworkFailure } from '../common/external-request-error.js';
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
    audio?: Buffer;
    systemPrompt?: string;
    timeoutMs?: number;
    onSubmitting?: (provider: TextProviderKind) => Promise<void>;
  }): Promise<{ text: string; provider: TextProviderKind; configName: string }> {
    const config = await this.requireConfig(input.userId, input.configId);
    const availableModels = new Set([...stringArray(config.discoveredModels), ...stringArray(config.manualModels)]);
    if (!availableModels.has(input.model)) {
      throw new DomainError('TEXT_PROVIDER_MODEL_UNAVAILABLE', `模型“${input.model}”不在当前生文配置中`, HttpStatus.UNPROCESSABLE_ENTITY);
    }
    if (input.audio && !stringArray(config.audioModelIds).includes(input.model)) {
      throw new DomainError('TEXT_PROVIDER_AUDIO_UNSUPPORTED', '该模型未启用音频输入，请在设置的生文模型中确认音频输入能力', HttpStatus.UNPROCESSABLE_ENTITY);
    }
    const connection = this.connection(config);
    try {
      await input.onSubmitting?.(connection.kind);
      const result = await this.client(connection, input.timeoutMs).chat.completions.create({
        model: input.model,
        messages: [
          ...(input.systemPrompt ? [{ role: 'system' as const, content: input.systemPrompt }] : []),
          { role: 'user', content: input.audio ? [
            { type: 'text', text: input.prompt },
            { type: 'input_audio', input_audio: { data: input.audio.toString('base64'), format: 'wav' } },
          ] : input.prompt },
        ],
      });
      const text = result.choices[0]?.message.content?.trim();
      if (!text) throw new DomainError('TEXT_PROVIDER_EMPTY_RESULT', '生文服务未返回文本', HttpStatus.BAD_GATEWAY);
      return { text, provider: connection.kind, configName: connection.name };
    } catch (error) {
      if (error instanceof DomainError) throw error;
      if (error instanceof OpenAI.APIError && typeof error.status === 'number') {
        throw new DomainError('TEXT_PROVIDER_REQUEST_FAILED', externalHttpFailure(connection.name, input.audio ? '音频识别' : '生文请求', error.status, error.error ?? error), HttpStatus.BAD_GATEWAY, { status: error.status });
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
}
