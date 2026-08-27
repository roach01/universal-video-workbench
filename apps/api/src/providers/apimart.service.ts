import { HttpStatus, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { fileTypeFromBuffer } from 'file-type';
import pRetry, { AbortError } from 'p-retry';
import { z } from 'zod';
import { DomainError } from '../common/domain-error.js';
import type { Environment } from '../config/environment.js';
import type { ImageProviderConnection } from '../image-provider-configs/image-provider-configs.service.js';
import { ProviderSubmissionUncertainError } from './provider-errors.js';

const submissionSchema = z.object({
  code: z.number(),
  data: z.array(z.object({ status: z.string(), task_id: z.string().min(1) })).min(1),
});

export interface ImageSubmission {
  prompt: string;
  size: string;
  resolution: string;
  imageReferences?: string[];
}

@Injectable()
export class ApiMartService {
  constructor(private readonly config: ConfigService<Environment, true>) {}

  async submit(input: ImageSubmission, connection?: ImageProviderConnection): Promise<string> {
    const apiKey = connection?.apiKey ?? this.config.getOrThrow('APIMART_API_KEY');
    if (!apiKey) throw new DomainError('APIMART_NOT_CONFIGURED', 'APIMart 尚未配置', HttpStatus.SERVICE_UNAVAILABLE);
    if (input.imageReferences && input.imageReferences.length > 16) throw new DomainError('TOO_MANY_REFERENCE_IMAGES', '图生图最多支持 16 张参考图');
    const body = {
      model: connection?.model ?? this.config.getOrThrow('APIMART_MODEL'),
      prompt: input.prompt,
      n: 1,
      size: input.size,
      resolution: input.resolution,
      ...(input.imageReferences?.length ? { image_urls: input.imageReferences } : {}),
    };
    let response: Response;
    try {
      response = await fetch(`${connection?.baseUrl ?? this.baseUrl()}/images/generations`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
    } catch (error) {
      throw new ProviderSubmissionUncertainError('APIMart', { cause: error });
    }
    if (!response.ok) {
      const message = await response.text();
      throw new DomainError('APIMART_SUBMISSION_REJECTED', 'APIMart 拒绝了生图请求', HttpStatus.BAD_GATEWAY, { status: response.status, response: message.slice(0, 500) });
    }
    const parsed = submissionSchema.safeParse(await response.json());
    if (!parsed.success) throw new ProviderSubmissionUncertainError('APIMart', { cause: parsed.error });
    return parsed.data.data[0]!.task_id;
  }

  async poll(taskId: string, shouldContinue?: () => Promise<boolean>, connection?: ImageProviderConnection): Promise<string> {
    const deadline = Date.now() + this.config.getOrThrow('APIMART_JOB_TIMEOUT_MS');
    while (Date.now() < deadline) {
      if (shouldContinue && !(await shouldContinue())) throw new Error('RUN_INTERRUPTED');
      const payload = await pRetry(() => this.getTask(taskId, connection), { retries: 3, minTimeout: 500, maxTimeout: 4_000 });
      const data = this.taskData(payload);
      const status = String(data.status ?? '').toLowerCase();
      if (status === 'completed') {
        const images = (data.result as { images?: Array<{ url?: string[] }> } | undefined)?.images ?? [];
        const url = images.flatMap((image) => image.url ?? [])[0];
        if (!url) throw new DomainError('APIMART_RESULT_MISSING', 'APIMart 已完成任务但未返回图片 URL', HttpStatus.BAD_GATEWAY);
        return url;
      }
      if (status === 'failed' || status === 'cancelled') {
        throw new DomainError('APIMART_TASK_FAILED', `APIMart 图片任务${status === 'cancelled' ? '已取消' : '失败'}`, HttpStatus.BAD_GATEWAY, data);
      }
      if (!['pending', 'submitted', 'processing', 'in_progress'].includes(status)) {
        throw new DomainError('APIMART_TASK_INVALID', 'APIMart 返回了未知任务状态', HttpStatus.BAD_GATEWAY, data);
      }
      await new Promise((resolve) => setTimeout(resolve, this.config.getOrThrow('APIMART_POLL_INTERVAL_MS')));
    }
    throw new DomainError('APIMART_TASK_TIMEOUT', 'APIMart 图片任务等待超时', HttpStatus.GATEWAY_TIMEOUT);
  }

  async downloadResult(resultUrl: string): Promise<{ body: Uint8Array; mimeType: string }> {
    const url = new URL(resultUrl);
    const allowed = this.config.getOrThrow('APIMART_RESULT_ALLOWED_HOSTS');
    if (url.protocol !== 'https:' || !allowed.includes(url.hostname.toLowerCase())) {
      throw new DomainError('APIMART_RESULT_URL_REJECTED', 'APIMart 返回了不受信任的下载地址');
    }
    const response = await pRetry(async () => {
      const current = await fetch(url, { redirect: 'error' });
      if (!current.ok) {
        if (current.status >= 400 && current.status < 500) throw new AbortError(`Download rejected with ${current.status}`);
        throw new Error(`Download failed with ${current.status}`);
      }
      return current;
    }, { retries: 3, minTimeout: 500, maxTimeout: 4_000 });
    const body = new Uint8Array(await response.arrayBuffer());
    if (body.byteLength > this.config.getOrThrow('ASSET_IMAGE_MAX_BYTES')) throw new DomainError('PROVIDER_RESULT_TOO_LARGE', 'Provider 返回图片超过大小限制');
    const declared = response.headers.get('content-type')?.split(';')[0];
    const detected = await fileTypeFromBuffer(body);
    const mimeType = detected?.mime ?? declared;
    if (!mimeType?.startsWith('image/')) throw new DomainError('PROVIDER_RESULT_INVALID', 'Provider 返回内容不是有效图片');
    return { body, mimeType };
  }

  private async getTask(taskId: string, connection?: ImageProviderConnection): Promise<unknown> {
    const response = await fetch(`${connection?.baseUrl ?? this.baseUrl()}/tasks/${encodeURIComponent(taskId)}?language=en`, {
      headers: { Authorization: `Bearer ${connection?.apiKey ?? this.config.getOrThrow('APIMART_API_KEY')}` },
    });
    if (!response.ok) {
      if (response.status >= 400 && response.status < 500) throw new AbortError(`Task query rejected with ${response.status}`);
      throw new Error(`Task query failed with ${response.status}`);
    }
    return response.json();
  }

  private taskData(payload: unknown): Record<string, unknown> {
    if (!payload || typeof payload !== 'object') throw new DomainError('APIMART_TASK_INVALID', 'APIMart 返回了无效任务数据', HttpStatus.BAD_GATEWAY);
    const data = (payload as { data?: unknown }).data;
    const value = Array.isArray(data) ? data[0] : data;
    if (!value || typeof value !== 'object') throw new DomainError('APIMART_TASK_INVALID', 'APIMart 返回了无效任务数据', HttpStatus.BAD_GATEWAY);
    return value as Record<string, unknown>;
  }

  private baseUrl(): string {
    return this.config.getOrThrow('APIMART_BASE_URL').replace(/\/$/, '');
  }
}
