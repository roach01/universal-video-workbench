import { HttpStatus, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { deepseekModelSchema, type DeepseekModel } from '@uvb/contracts';
import OpenAI from 'openai';
import { DomainError } from '../common/domain-error.js';
import type { Environment } from '../config/environment.js';
import { ProviderSubmissionUncertainError } from './provider-errors.js';

@Injectable()
export class DeepSeekService {
  constructor(private readonly config: ConfigService<Environment, true>) {}

  async generate(input: { model: DeepseekModel; prompt: string; systemPrompt?: string }): Promise<string> {
    const model = deepseekModelSchema.parse(input.model);
    const apiKey = this.config.getOrThrow('DEEPSEEK_API_KEY');
    if (!apiKey) throw new DomainError('DEEPSEEK_NOT_CONFIGURED', 'DeepSeek 尚未配置', HttpStatus.SERVICE_UNAVAILABLE);
    const client = new OpenAI({ apiKey, baseURL: this.config.getOrThrow('DEEPSEEK_BASE_URL'), timeout: this.config.getOrThrow('DEEPSEEK_TIMEOUT_MS'), maxRetries: 0 });
    try {
      const result = await client.chat.completions.create({
        model,
        messages: [
          ...(input.systemPrompt ? [{ role: 'system' as const, content: input.systemPrompt }] : []),
          { role: 'user', content: input.prompt },
        ],
      });
      const content = result.choices[0]?.message.content;
      if (!content) throw new DomainError('DEEPSEEK_EMPTY_RESULT', 'DeepSeek 未返回文本', HttpStatus.BAD_GATEWAY);
      return content;
    } catch (error) {
      if (error instanceof DomainError) throw error;
      if (error instanceof OpenAI.APIError && typeof error.status === 'number') {
        throw new DomainError('DEEPSEEK_REQUEST_FAILED', 'DeepSeek 请求失败', HttpStatus.BAD_GATEWAY, { status: error.status });
      }
      throw new ProviderSubmissionUncertainError('DeepSeek', { cause: error });
    }
  }
}
