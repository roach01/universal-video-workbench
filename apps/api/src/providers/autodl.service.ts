import { createWriteStream } from 'node:fs';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { HttpStatus, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { AutoDlModel } from '@uvb/contracts';
import { Agent } from 'undici';
import { DomainError } from '../common/domain-error.js';
import { externalErrorDetail, externalHttpFailure, externalNetworkFailure } from '../common/external-request-error.js';
import type { Environment } from '../config/environment.js';
import { ProviderSubmissionUncertainError } from './provider-errors.js';

export const AUTODL_BASE_URL = 'https://autodl.art';
export const AUTODL_SUBMIT_TIMEOUT_MS = 10 * 60_000;
export const AUTODL_RESULT_GRACE_MS = 10 * 60_000;
// Native fetch also has a five-minute transport timeout. Extending only the
// abort signal would still cut off receipts arriving later than five minutes.
const submissionDispatcher = new Agent({ headersTimeout: AUTODL_SUBMIT_TIMEOUT_MS, bodyTimeout: AUTODL_SUBMIT_TIMEOUT_MS });

export interface AutoDlVideoInput {
  model: AutoDlModel;
  prompt: string;
  durationSeconds: number;
  // Workflows that pin their own output size reject any resolution value and
  // receive no `resolution` field at all.
  resolution?: string | undefined;
  imageUrls: string[];
  audioUrls: string[];
}

export interface AutoDlWaitOptions {
  completedWithoutResultAt?: Date;
  onCompletedWithoutResult?: (completedAt: Date) => Promise<void>;
}

export type AutoDlResultCheck =
  | { state: 'pending' }
  | { state: 'completed-without-result' }
  | { state: 'ready'; url: string };

type AutoDlEnvelope = {
  code?: unknown;
  msg?: unknown;
  request_id?: unknown;
  data?: {
    task_id?: unknown;
    status?: unknown;
    results?: unknown;
    message?: unknown;
  };
  error?: { message?: unknown };
};

@Injectable()
export class AutoDlService {
  constructor(private readonly config: ConfigService<Environment, true>) {}

  async testConnection(apiToken: string) {
    const response = await this.request(`${AUTODL_BASE_URL}/api/v1/comfyui/comfyui_workflow/minimax_h3_lightx2v_v5_15s`, {
      method: 'POST',
      headers: this.headers(apiToken),
      body: '{}',
    }, '连接测试');
    if (response.status === 400 || response.status === 422) return { ok: true as const, message: 'AutoDL Token 有效' };
    if (response.status === 401) throw new DomainError('AUTODL_AUTH_FAILED', 'AutoDL Token 无效或已过期', HttpStatus.UNAUTHORIZED);
    if (response.status === 403) throw new DomainError('AUTODL_ACCESS_DENIED', 'AutoDL 拒绝访问，请检查 Token 分组、权限和账户余额', HttpStatus.FORBIDDEN);
    if (response.ok) return { ok: true as const, message: 'AutoDL Token 有效' };
    throw await this.httpError(response, 'AUTODL_CONNECTION_FAILED', '连接测试');
  }

  async submit(apiToken: string, input: AutoDlVideoInput): Promise<string> {
    const payload: Record<string, unknown> = {
      prompt: input.prompt,
      duration: input.durationSeconds,
      ...(input.resolution ? { resolution: input.resolution } : {}),
    };
    input.imageUrls.forEach((url, index) => { payload[`ref_image_${index}`] = url; });
    input.audioUrls.forEach((url, index) => { payload[`ref_audio_${index}`] = url; });
    let response: Response;
    let body: AutoDlEnvelope;
    try {
      const init = {
        method: 'POST', headers: this.headers(apiToken), body: JSON.stringify(payload),
        signal: AbortSignal.timeout(AUTODL_SUBMIT_TIMEOUT_MS), dispatcher: submissionDispatcher,
      };
      response = await fetch(`${AUTODL_BASE_URL}/api/v1/comfyui/comfyui_workflow/${input.model}`, init);
      if (!response.ok) {
        const error = await this.httpError(response, 'AUTODL_REQUEST_REJECTED', '提交视频任务');
        if (response.status >= 500 || response.status === 408) throw new ProviderSubmissionUncertainError('AutoDL', { cause: error });
        throw error;
      }
      // A body timeout is just as ambiguous as losing the response headers.
      body = await this.json(response, 'AUTODL_RESPONSE_INVALID');
    } catch (error) {
      if (error instanceof ProviderSubmissionUncertainError || (error instanceof DomainError && !['AUTODL_RESPONSE_INVALID', 'AUTODL_UNREACHABLE'].includes(error.code))) throw error;
      throw new ProviderSubmissionUncertainError('AutoDL', { cause: error });
    }
    const taskId = body.data?.task_id;
    // Keep any usable receipt: querying it is read-only, whereas discarding it
    // can make the user submit (and pay for) the same generation again.
    if (typeof taskId === 'string' && taskId.trim()) return taskId.trim();
    const requestId = typeof body.request_id === 'string' && /^[\w-]{1,128}$/.test(body.request_id) ? body.request_id : undefined;
    const detail = externalErrorDetail(body);
    if (body.code !== undefined && body.code !== 'Success') {
      throw new DomainError('AUTODL_REQUEST_REJECTED', `AutoDL 未返回任务回执${detail ? `：${detail}` : ''}${requestId ? `（请求编号 ${requestId}）` : ''}`, HttpStatus.BAD_GATEWAY, { providerCode: body.code, requestId });
    }
    throw new ProviderSubmissionUncertainError('AutoDL', { cause: new Error(`响应缺少可查询的任务 ID${requestId ? `（请求编号 ${requestId}）` : ''}`) });
  }

  async waitForResult(
    apiToken: string,
    taskId: string,
    control: () => Promise<'run' | 'pause' | 'cancel' | 'lost'>,
    options: AutoDlWaitOptions = {},
  ): Promise<string> {
    const timeout = this.config.getOrThrow('AUTODL_JOB_TIMEOUT_MS');
    const taskDeadline = Date.now() + timeout;
    const recordedCompletion = options.completedWithoutResultAt;
    let completedWithoutResultAt = recordedCompletion && Number.isFinite(recordedCompletion.getTime())
      ? new Date(recordedCompletion)
      : undefined;
    let queried = false;
    const deadline = () => completedWithoutResultAt ? completedWithoutResultAt.getTime() + AUTODL_RESULT_GRACE_MS : taskDeadline;
    while (!queried || Date.now() < deadline()) {
      if (await control() !== 'run') throw new Error('RUN_INTERRUPTED');
      queried = true;
      let result: AutoDlResultCheck;
      try {
        const remaining = deadline() - Date.now();
        const requestTimeout = this.config.getOrThrow('AUTODL_REQUEST_TIMEOUT_MS');
        result = await this.queryResult(apiToken, taskId, remaining > 0 ? Math.min(requestTimeout, remaining) : requestTimeout);
      } catch (error) {
        const httpStatus = error instanceof DomainError ? (error.details as { httpStatus?: number } | undefined)?.httpStatus : undefined;
        const retryable = error instanceof DomainError && (['AUTODL_UNREACHABLE', 'AUTODL_RATE_LIMITED'].includes(error.code)
          || (error.code === 'AUTODL_STATUS_QUERY_FAILED' && httpStatus !== undefined && (httpStatus >= 500 || [404, 408].includes(httpStatus))));
        if (!retryable) throw error;
        if (Date.now() >= deadline()) break;
        await new Promise((resolve) => setTimeout(resolve, Math.min(this.config.getOrThrow('AUTODL_POLL_INTERVAL_MS'), Math.max(0, deadline() - Date.now()))));
        continue;
      }
      if (result.state === 'ready') return result.url;
      if (result.state === 'completed-without-result') {
        if (!completedWithoutResultAt) {
          completedWithoutResultAt = new Date();
          await options.onCompletedWithoutResult?.(completedWithoutResultAt);
        }
      }
      if (Date.now() >= deadline()) break;
      await new Promise((resolve) => setTimeout(resolve, Math.min(this.config.getOrThrow('AUTODL_POLL_INTERVAL_MS'), Math.max(0, deadline() - Date.now()))));
    }
    if (completedWithoutResultAt) {
      throw new DomainError('AUTODL_VIDEO_OUTPUT_MISSING', 'AutoDL 任务完成后已继续查询 10 分钟，仍未返回视频地址', HttpStatus.GATEWAY_TIMEOUT);
    }
    throw new DomainError('AUTODL_TASK_TIMEOUT', 'AutoDL 视频任务等待超时', HttpStatus.GATEWAY_TIMEOUT);
  }

  async queryResult(apiToken: string, taskId: string, timeoutMs = this.config.getOrThrow('AUTODL_REQUEST_TIMEOUT_MS')): Promise<AutoDlResultCheck> {
    const response = await this.request(`${AUTODL_BASE_URL}/api/v1/comfyui/comfyui_workflow/result/${encodeURIComponent(taskId)}`, {
      method: 'GET', headers: this.headers(apiToken), signal: AbortSignal.timeout(timeoutMs),
    }, '查询视频任务');
    if (!response.ok) throw await this.httpError(response, 'AUTODL_STATUS_QUERY_FAILED', '查询视频任务');
    const body = await this.json(response, 'AUTODL_RESPONSE_INVALID');
    if (body.code !== 'Success' || !body.data) throw new DomainError('AUTODL_RESPONSE_INVALID', 'AutoDL 状态响应格式不正确', HttpStatus.BAD_GATEWAY);
    const status = typeof body.data.status === 'string' ? body.data.status.toUpperCase() : '';
    if (status === 'SUCCESS' || status === 'COMPLETED') {
      const results = Array.isArray(body.data.results) ? body.data.results : [];
      const video = results.find((item): item is { url: string; type?: string } => Boolean(
        item && typeof item === 'object' && typeof (item as { url?: unknown }).url === 'string' && Boolean((item as { url: string }).url.trim())
        && (!('type' in item) || (item as { type?: unknown }).type === 'video'),
      ));
      if (!video) return { state: 'completed-without-result' };
      this.assertResultUrl(video.url);
      return { state: 'ready', url: video.url };
    }
    if (status === 'FAILED' || status === 'CANCELLED') {
      const detail = typeof body.data.message === 'string' ? body.data.message : typeof body.msg === 'string' ? body.msg : '';
      throw new DomainError('AUTODL_TASK_FAILED', `AutoDL 视频任务失败${detail ? `：${detail}` : ''}`, HttpStatus.BAD_GATEWAY);
    }
    if (status === 'QUEUED' || status === 'RUNNING') return { state: 'pending' };
    throw new DomainError('AUTODL_STATUS_UNKNOWN', `AutoDL 返回了未知任务状态：${status || '空'}`, HttpStatus.BAD_GATEWAY);
  }

  async downloadToFile(url: string, filePath: string): Promise<{ mimeType: string; sizeBytes: number }> {
    this.assertResultUrl(url);
    let response: Response;
    try {
      response = await fetch(url, { method: 'GET', signal: AbortSignal.timeout(this.config.getOrThrow('AUTODL_JOB_TIMEOUT_MS')) });
    } catch (error) {
      throw new DomainError('AUTODL_OUTPUT_DOWNLOAD_FAILED', externalNetworkFailure('AutoDL', '下载视频产物', error), HttpStatus.BAD_GATEWAY);
    }
    if (!response.ok) throw await this.httpError(response, 'AUTODL_OUTPUT_DOWNLOAD_FAILED', '下载视频产物');
    if (!response.body) throw new DomainError('AUTODL_OUTPUT_DOWNLOAD_FAILED', 'AutoDL 下载响应没有内容', HttpStatus.BAD_GATEWAY);
    const limit = this.config.getOrThrow('ASSET_VIDEO_MAX_BYTES');
    let sizeBytes = 0;
    const counter = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        sizeBytes += chunk.length;
        callback(sizeBytes > limit ? new DomainError('PROVIDER_RESULT_TOO_LARGE', 'AutoDL 返回视频超过大小限制', HttpStatus.PAYLOAD_TOO_LARGE) : null, chunk);
      },
    });
    try {
      await pipeline(Readable.from(response.body as unknown as AsyncIterable<Uint8Array>), counter, createWriteStream(filePath, { flags: 'wx' }));
    } catch (error) {
      if (error instanceof DomainError) throw error;
      throw new DomainError('AUTODL_OUTPUT_DOWNLOAD_FAILED', externalNetworkFailure('AutoDL', '保存视频产物', error), HttpStatus.BAD_GATEWAY);
    }
    const contentType = response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase();
    return { mimeType: contentType?.startsWith('video/') ? contentType : 'video/mp4', sizeBytes };
  }

  private async request(url: string, init: RequestInit, action: string): Promise<Response> {
    try {
      return await fetch(url, { ...init, signal: init.signal ?? AbortSignal.timeout(this.config.getOrThrow('AUTODL_REQUEST_TIMEOUT_MS')) });
    } catch (error) {
      throw new DomainError('AUTODL_UNREACHABLE', externalNetworkFailure('AutoDL', action, error), HttpStatus.BAD_GATEWAY);
    }
  }

  private headers(apiToken: string): Record<string, string> {
    return { Authorization: apiToken.trim(), 'Content-Type': 'application/json', Accept: 'application/json' };
  }

  private async json(response: Response, code: string): Promise<AutoDlEnvelope> {
    let body: unknown;
    try { body = await response.json(); }
    catch (error) {
      if (!(error instanceof SyntaxError)) throw new DomainError('AUTODL_UNREACHABLE', externalNetworkFailure('AutoDL', '读取响应', error), HttpStatus.BAD_GATEWAY);
      throw new DomainError(code, 'AutoDL 返回了无法解析的响应', HttpStatus.BAD_GATEWAY);
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new DomainError(code, 'AutoDL 返回了无法解析的响应', HttpStatus.BAD_GATEWAY);
    return body as AutoDlEnvelope;
  }

  private async httpError(response: Response, code: string, action: string): Promise<DomainError> {
    const details = (await response.text().catch(() => '')).slice(0, 2_000);
    if (response.status === 401) return new DomainError('AUTODL_AUTH_FAILED', 'AutoDL Token 无效或已过期', HttpStatus.UNAUTHORIZED);
    if (response.status === 403) return new DomainError('AUTODL_ACCESS_DENIED', 'AutoDL 拒绝访问，请检查 Token 分组、权限和账户余额', HttpStatus.FORBIDDEN);
    if (response.status === 429) return new DomainError('AUTODL_RATE_LIMITED', 'AutoDL 请求过于频繁，请稍后重试', HttpStatus.TOO_MANY_REQUESTS);
    return new DomainError(code, externalHttpFailure('AutoDL', action, response.status, details), response.status >= 500 ? HttpStatus.BAD_GATEWAY : HttpStatus.UNPROCESSABLE_ENTITY, { httpStatus: response.status });
  }

  private assertResultUrl(value: string): void {
    let url: URL;
    try { url = new URL(value); }
    catch { throw new DomainError('AUTODL_RESULT_URL_REJECTED', 'AutoDL 返回了无效的视频地址', HttpStatus.BAD_GATEWAY); }
    if (!['http:', 'https:'].includes(url.protocol)) {
      throw new DomainError('AUTODL_RESULT_URL_REJECTED', 'AutoDL 返回的视频地址必须是 HTTP(S) URL', HttpStatus.BAD_GATEWAY);
    }
  }
}
