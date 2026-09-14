import { HttpStatus, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { isApiMartGptImage25, type ImageQuality } from '@uvb/contracts';
import { fileTypeFromBuffer } from 'file-type';
import pRetry, { AbortError } from 'p-retry';
import { z } from 'zod';
import { DomainError } from '../common/domain-error.js';
import { externalErrorDetail, externalHttpFailure, externalNetworkFailure } from '../common/external-request-error.js';
import { matchesAnyHostPattern } from '../common/host-pattern.js';
import type { Environment } from '../config/environment.js';
import type { ImageProviderConnection } from '../image-provider-configs/image-provider-configs.service.js';
import { ServerConfigService } from '../server-config/server-config.service.js';
import { ProviderSubmissionUncertainError } from './provider-errors.js';

const submissionSchema = z.object({
  code: z.number(),
  data: z.array(z.object({ status: z.string(), task_id: z.string().min(1) })).min(1),
});

export interface ImageSubmission {
  prompt: string;
  size: string;
  resolution: string;
  quality?: ImageQuality;
  imageReferences?: string[];
}

@Injectable()
export class ApiMartService {
  constructor(
    private readonly config: ConfigService<Environment, true>,
    private readonly serverConfig: ServerConfigService,
  ) {}

  async submit(input: ImageSubmission, connection: ImageProviderConnection): Promise<string> {
    const apiKey = connection.apiKey;
    if (input.imageReferences && input.imageReferences.length > 16) throw new DomainError('TOO_MANY_REFERENCE_IMAGES', '图生图最多支持 16 张参考图');
    const imageReferences = [];
    for (const reference of input.imageReferences ?? []) {
      imageReferences.push(isApiMartGptImage25(connection.model) && reference.startsWith('data:')
        ? await this.uploadReference(reference, connection)
        : reference);
    }
    const body = {
      // The pricing-page alias is not a routable image model on APIMart.
      model: connection.model === 'gpt-image-2.5' ? 'gpt-image-2.5-flare' : connection.model,
      prompt: input.prompt,
      n: 1,
      size: input.size,
      resolution: input.resolution,
      // Avoid the provider's auto quality, which reserves funds at the max tier.
      ...(isApiMartGptImage25(connection.model) ? { quality: input.quality ?? 'high' } : {}),
      ...(imageReferences.length ? { image_urls: imageReferences } : {}),
    };
    let response: Response;
    try {
      response = await fetch(`${connection.baseUrl}/images/generations`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
    } catch (error) {
      throw new ProviderSubmissionUncertainError('APIMart', { cause: error });
    }
    if (!response.ok) {
      const responseBody = await response.text();
      const upstreamError = z.object({ error: z.object({ code: z.string() }) }).safeParse((() => {
        try { return JSON.parse(responseBody) as unknown; } catch { return null; }
      })());
      if (upstreamError.success && upstreamError.data.error.code === 'model_not_found') {
        throw new DomainError('IMAGE_PROVIDER_MODEL_UNAVAILABLE', `${connection.name} 不支持生图模型“${body.model}”（model_not_found）。请在生图服务中配置该账号 /v1/models 返回的模型名称，再重新运行。`, HttpStatus.UNPROCESSABLE_ENTITY, { status: response.status, model: body.model, providerCode: 'model_not_found' });
      }
      throw new DomainError('APIMART_SUBMISSION_REJECTED', externalHttpFailure(connection.name, '提交生图任务', response.status, responseBody), HttpStatus.BAD_GATEWAY, { status: response.status });
    }
    const parsed = submissionSchema.safeParse(await response.json());
    if (!parsed.success) throw new ProviderSubmissionUncertainError('APIMart', { cause: parsed.error });
    return parsed.data.data[0]!.task_id;
  }

  private async uploadReference(reference: string, connection: ImageProviderConnection): Promise<string> {
    const match = /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/\s]+={0,2})$/.exec(reference);
    if (!match) throw new DomainError('IMAGE_PROVIDER_REFERENCE_INVALID', 'APIMart 2.5 参考图必须是 PNG、JPEG、WebP 或 GIF 图片');
    const bytes = Buffer.from(match[2]!, 'base64');
    if (!bytes.length || bytes.length > 20 * 1024 * 1024) throw new DomainError('IMAGE_PROVIDER_REFERENCE_INVALID', 'APIMart 参考图不能为空，且不能超过 20 MB');
    const form = new FormData();
    form.append('file', new Blob([bytes], { type: match[1]! }), `reference.${match[1]!.split('/')[1]}`);
    let response: Response;
    try {
      response = await fetch(`${connection.baseUrl}/uploads/images`, {
        method: 'POST', headers: { Authorization: `Bearer ${connection.apiKey}` }, body: form,
        signal: AbortSignal.timeout(60_000),
      });
    } catch (error) {
      // No generation has been submitted yet; retrying an upload cannot duplicate a paid task.
      throw new DomainError('IMAGE_PROVIDER_REFERENCE_UPLOAD_FAILED', externalNetworkFailure(connection.name, '上传参考图', error), HttpStatus.BAD_GATEWAY);
    }
    if (!response.ok) throw new DomainError('IMAGE_PROVIDER_REFERENCE_UPLOAD_FAILED', externalHttpFailure(connection.name, '上传参考图', response.status, await response.text()), HttpStatus.BAD_GATEWAY);
    const parsed = z.object({ url: z.url().refine((url) => ['http:', 'https:'].includes(new URL(url).protocol)) }).safeParse(await response.json().catch(() => null));
    if (!parsed.success) throw new DomainError('IMAGE_PROVIDER_REFERENCE_UPLOAD_FAILED', `${connection.name} 上传参考图后未返回有效图片 URL，尚未提交生图任务。`, HttpStatus.BAD_GATEWAY);
    return parsed.data.url;
  }

  async poll(taskId: string, shouldContinue: (() => Promise<boolean>) | undefined, connection: ImageProviderConnection): Promise<string> {
    const deadline = Date.now() + this.config.getOrThrow('APIMART_JOB_TIMEOUT_MS');
    while (Date.now() < deadline) {
      if (shouldContinue && !(await shouldContinue())) throw new Error('RUN_INTERRUPTED');
      let payload: unknown;
      try {
        payload = await pRetry(() => this.getTask(taskId, connection), { retries: 3, minTimeout: 500, maxTimeout: 4_000 });
      } catch (error) {
        if (error instanceof DomainError) throw error;
        throw new DomainError('APIMART_STATUS_QUERY_FAILED', externalNetworkFailure(connection.name, '查询生图任务', error), HttpStatus.BAD_GATEWAY);
      }
      const data = this.taskData(payload);
      const status = String(data.status ?? '').toLowerCase();
      if (status === 'completed') {
        const images = (data.result as { images?: Array<{ url?: string[] }> } | undefined)?.images ?? [];
        const url = images.flatMap((image) => image.url ?? [])[0];
        if (!url) throw new DomainError('APIMART_RESULT_MISSING', 'APIMart 已完成任务但未返回图片 URL', HttpStatus.BAD_GATEWAY);
        return url;
      }
      if (status === 'failed' || status === 'cancelled') {
        const detail = externalErrorDetail(data);
        throw new DomainError('APIMART_TASK_FAILED', `${connection.name} 图片任务${status === 'cancelled' ? '已取消' : '失败'}${detail ? `：${detail}` : ''}。解决办法：到服务控制台查看任务详情，修正提示词、参考图、模型或账户状态后再重试。`, HttpStatus.BAD_GATEWAY, data);
      }
      if (!['pending', 'submitted', 'processing', 'in_progress'].includes(status)) {
        throw new DomainError('APIMART_TASK_INVALID', `${connection.name} 返回了未知任务状态“${status || '空值'}”。解决办法：检查该服务是否真正兼容 APIMart 异步任务协议。`, HttpStatus.BAD_GATEWAY, data);
      }
      await new Promise((resolve) => setTimeout(resolve, this.config.getOrThrow('APIMART_POLL_INTERVAL_MS')));
    }
    throw new DomainError('APIMART_TASK_TIMEOUT', `${connection.name} 图片任务等待超时。解决办法：先在服务控制台确认原任务状态，避免重复提交和重复扣费。`, HttpStatus.GATEWAY_TIMEOUT);
  }

  async downloadResult(resultUrl: string): Promise<{ body: Uint8Array; mimeType: string }> {
    const url = new URL(resultUrl);
    const policies = await this.serverConfig.getNetworkPolicies();
    const hostname = url.hostname.toLowerCase();
    const allowed = matchesAnyHostPattern(hostname, policies.providers.imageResultAllowedHosts);
    if (url.protocol !== 'https:' || !allowed) {
      throw new DomainError('APIMART_RESULT_URL_REJECTED', `生图服务返回的下载主机“${hostname}”不在允许列表。解决办法：确认该地址可信后，由管理员在“系统设置 → 网络与安全 → 模型服务”中添加。`);
    }
    let response: Response;
    try {
      response = await pRetry(async () => {
        const current = await fetch(url, { redirect: 'error' });
        if (!current.ok) {
          const failure = new DomainError('APIMART_RESULT_DOWNLOAD_FAILED', externalHttpFailure('生图服务', '下载结果', current.status, await current.text()), HttpStatus.BAD_GATEWAY);
          if (current.status >= 400 && current.status < 500) throw new AbortError(failure);
          throw failure;
        }
        return current;
      }, { retries: 3, minTimeout: 500, maxTimeout: 4_000 });
    } catch (error) {
      if (error instanceof DomainError) throw error;
      throw new DomainError('APIMART_RESULT_DOWNLOAD_FAILED', externalNetworkFailure('生图服务', '下载结果', error), HttpStatus.BAD_GATEWAY);
    }
    const body = new Uint8Array(await response.arrayBuffer());
    if (body.byteLength > this.config.getOrThrow('ASSET_IMAGE_MAX_BYTES')) throw new DomainError('PROVIDER_RESULT_TOO_LARGE', 'Provider 返回图片超过大小限制');
    const declared = response.headers.get('content-type')?.split(';')[0];
    const detected = await fileTypeFromBuffer(body);
    const mimeType = detected?.mime ?? declared;
    if (!mimeType?.startsWith('image/')) throw new DomainError('PROVIDER_RESULT_INVALID', 'Provider 返回内容不是有效图片');
    return { body, mimeType };
  }

  private async getTask(taskId: string, connection: ImageProviderConnection): Promise<unknown> {
    const response = await fetch(`${connection.baseUrl}/tasks/${encodeURIComponent(taskId)}?language=en`, {
      headers: { Authorization: `Bearer ${connection.apiKey}` },
    });
    if (!response.ok) {
      const failure = new DomainError('APIMART_STATUS_QUERY_FAILED', externalHttpFailure(connection.name, '查询生图任务', response.status, await response.text()), HttpStatus.BAD_GATEWAY);
      if (response.status >= 400 && response.status < 500) throw new AbortError(failure);
      throw failure;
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
}
