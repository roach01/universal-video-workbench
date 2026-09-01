import { createWriteStream, openAsBlob, promises as fsPromises } from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { HttpStatus, Injectable, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { BASE_URL_ENV_VAR, Comfy, ComfyError, JobFailed, type Output, type Workflow, type WorkflowGraph } from '@comfyorg/sdk';
import { Client as NativeComfyUiClient, HttpError } from '@stable-canvas/comfyui-client';
import { applyComfyUiWorkflowSeeds, randomizeComfyUiWorkflowSeeds, type ComfyUiInputBinding, type ComfyUiMediaInputBinding, type ComfyUiSeedValue } from '@uvb/contracts';
import { lookup as lookupMime } from 'mime-types';
import { nanoid } from 'nanoid';
import pRetry, { AbortError } from 'p-retry';
import { DomainError } from '../common/domain-error.js';
import { externalHttpFailure, externalNetworkFailure } from '../common/external-request-error.js';
import { matchesAnyHostPattern } from '../common/host-pattern.js';
import type { Environment } from '../config/environment.js';
import { ServerConfigService } from '../server-config/server-config.service.js';
import { ProviderSubmissionUncertainError } from './provider-errors.js';

export type ComfyUiControlState = 'run' | 'pause' | 'cancel' | 'lost';

export interface ComfyUiVideoOutput {
  name: string;
  mimeType: string;
  sizeBytes: number;
  saveTo: (filePath: string) => Promise<void>;
}

export interface ComfyUiInvocation {
  prompt: string;
  promptBinding?: ComfyUiInputBinding;
  assets: Array<{ binding: ComfyUiMediaInputBinding; filePath: string }>;
  seedValues?: ComfyUiSeedValue[];
  excludedSeedValues?: number[];
}

export interface ComfyUiSubmission {
  taskId: string;
  seeds: ComfyUiSeedValue[];
}

type ComfyUiTransport = 'api-v2' | 'native';

interface NativeOutputReference {
  filename: string;
  subfolder?: string;
  type?: 'output' | 'temp' | 'input';
  format?: string;
  mime_type?: string;
  content_type?: string;
}

interface NativeHistoryEntry {
  outputs: Record<string, Record<string, unknown>>;
  status?: {
    completed?: boolean;
    status_str?: string;
    messages?: unknown[];
  };
}

const nativeTaskPrefix = 'native:';

const definitelyUnreachableCodes = new Set([
  'ECONNREFUSED',
  'ENOTFOUND',
  'EAI_AGAIN',
  'UND_ERR_CONNECT_TIMEOUT',
  'ERR_TLS_CERT_ALTNAME_INVALID',
  'CERT_HAS_EXPIRED',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'SELF_SIGNED_CERT_IN_CHAIN',
]);

function nestedErrorCode(error: unknown): string | undefined {
  let current = error;
  const visited = new Set<unknown>();
  for (let depth = 0; depth < 5 && current && typeof current === 'object' && !visited.has(current); depth += 1) {
    visited.add(current);
    const record = current as { code?: unknown; cause?: unknown };
    if (typeof record.code === 'string') return record.code;
    current = record.cause;
  }
  return undefined;
}

function errorMessage(error: unknown): string {
  return error instanceof Error && error.message.trim() ? error.message.trim() : '无法整理工作流请求';
}

function isTimeoutError(error: unknown): boolean {
  return error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
}

function serverRoute(serverUrl: string, route: string): string {
  return `${serverUrl.replace(/\/$/, '')}${route}`;
}

function workflowInput(workflow: Record<string, unknown>, binding: Pick<ComfyUiInputBinding, 'nodeId' | 'inputName'>): Record<string, unknown> {
  const node = workflow[binding.nodeId];
  if (!node || typeof node !== 'object' || Array.isArray(node)) throw new Error(`工作流中找不到节点 ${binding.nodeId}`);
  const inputs = (node as Record<string, unknown>).inputs;
  if (!inputs || typeof inputs !== 'object' || Array.isArray(inputs)) throw new Error(`节点 ${binding.nodeId} 缺少 inputs`);
  return inputs as Record<string, unknown>;
}

function nativeReferencePath(reference: { name: string; subfolder?: string }): string {
  return reference.subfolder ? `${reference.subfolder.replace(/\\/g, '/')}/${reference.name}` : reference.name;
}

function nativeVideoReferences(history: NativeHistoryEntry): NativeOutputReference[] {
  const references: NativeOutputReference[] = [];
  for (const output of Object.values(history.outputs)) {
    if (!output || typeof output !== 'object' || Array.isArray(output)) continue;
    for (const value of Object.values(output)) {
      if (!Array.isArray(value)) continue;
      for (const candidate of value) {
        if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) continue;
        const reference = candidate as Record<string, unknown>;
        if (typeof reference.filename !== 'string' || !reference.filename) continue;
        const declared = [reference.content_type, reference.mime_type, reference.format].find((item): item is string => typeof item === 'string');
        const inferred = lookupMime(reference.filename);
        if (!(typeof inferred === 'string' && inferred.startsWith('video/')) && !(declared?.toLowerCase().startsWith('video/'))) continue;
        references.push({
          filename: reference.filename,
          ...(typeof reference.subfolder === 'string' ? { subfolder: reference.subfolder } : {}),
          ...(reference.type === 'output' || reference.type === 'temp' || reference.type === 'input' ? { type: reference.type } : {}),
          ...(typeof reference.format === 'string' ? { format: reference.format } : {}),
          ...(typeof reference.mime_type === 'string' ? { mime_type: reference.mime_type } : {}),
          ...(typeof reference.content_type === 'string' ? { content_type: reference.content_type } : {}),
        });
      }
    }
  }
  return references;
}

function nativeOutputMime(reference: NativeOutputReference): string {
  const inferred = lookupMime(reference.filename);
  if (typeof inferred === 'string' && inferred.startsWith('video/')) return inferred;
  const declared = reference.content_type ?? reference.mime_type ?? reference.format;
  if (declared?.toLowerCase().startsWith('video/')) return declared.toLowerCase().includes('mp4') ? 'video/mp4' : declared;
  return 'video/mp4';
}

function nativeExecutionError(history: NativeHistoryEntry): Record<string, unknown> | undefined {
  for (const message of [...(history.status?.messages ?? [])].reverse()) {
    if (!Array.isArray(message) || message[0] !== 'execution_error') continue;
    return message[1] && typeof message[1] === 'object' && !Array.isArray(message[1]) ? message[1] as Record<string, unknown> : undefined;
  }
  return undefined;
}

@Injectable()
export class ComfyUiService {
  constructor(
    private readonly config: ConfigService<Environment, true>,
    @Optional() private readonly serverConfig?: ServerConfigService,
  ) {}

  async submit(serverUrl: string, workflowJson: Record<string, unknown>, invocation?: ComfyUiInvocation): Promise<string> {
    return (await this.submitWithSeedInfo(serverUrl, workflowJson, invocation)).taskId;
  }

  async submitWithSeedInfo(serverUrl: string, workflowJson: Record<string, unknown>, invocation?: ComfyUiInvocation): Promise<ComfyUiSubmission> {
    await this.assertAllowedServer(serverUrl);
    let seeded: { workflow: Record<string, unknown>; seeds: ComfyUiSeedValue[] };
    try {
      seeded = invocation && 'seedValues' in invocation
        ? applyComfyUiWorkflowSeeds(workflowJson, invocation.seedValues ?? [])
        : randomizeComfyUiWorkflowSeeds(workflowJson, undefined, invocation?.excludedSeedValues);
    } catch (error) {
      const replay = Boolean(invocation && 'seedValues' in invocation);
      throw new DomainError(
        replay ? 'COMFYUI_REPLAY_SEED_MISMATCH' : 'COMFYUI_REQUEST_PREPARATION_FAILED',
        `${replay ? '无法复现所选抽卡结果' : 'ComfyUI 请求整理失败'}：${errorMessage(error)}`,
        HttpStatus.UNPROCESSABLE_ENTITY,
      );
    }
    const transport = await this.detectTransport(serverUrl);
    const taskId = transport === 'native'
      ? await this.submitNative(serverUrl, seeded.workflow, invocation)
      : await this.submitApiV2(serverUrl, seeded.workflow, invocation);
    return { taskId, seeds: seeded.seeds };
  }

  private async submitApiV2(serverUrl: string, workflowJson: Record<string, unknown>, invocation?: ComfyUiInvocation): Promise<string> {
    const client = this.createClient(serverUrl);
    let workflow: Workflow;
    try {
      workflow = client.workflows.fromJson(structuredClone(workflowJson) as WorkflowGraph);
      if (invocation?.promptBinding) workflow.setInput(invocation.promptBinding.nodeId, invocation.promptBinding.inputName, invocation.prompt);
      for (const input of invocation?.assets ?? []) {
        workflow.setInput(input.binding.nodeId, input.binding.inputName, client.assets.fromFile(input.filePath));
      }
    } catch (error) {
      if (error instanceof ComfyError) throw this.toDomainError(error);
      throw new DomainError('COMFYUI_REQUEST_PREPARATION_FAILED', `ComfyUI 请求整理失败：${errorMessage(error)}`, HttpStatus.UNPROCESSABLE_ENTITY);
    }

    try {
      return (await client.submit(workflow)).id;
    } catch (error) {
      if (error instanceof ComfyError) {
        if (error.httpStatus === 404 || error.httpStatus === 405) {
          throw new DomainError('COMFYUI_ENDPOINT_INCOMPATIBLE', '当前地址不是可用的 Comfy API v2 服务；原生 ComfyUI 请填写 8188 地址，系统会自动识别', HttpStatus.BAD_GATEWAY, { httpStatus: error.httpStatus });
        }
        throw this.toDomainError(error);
      }
      const code = nestedErrorCode(error);
      if (code && definitelyUnreachableCodes.has(code)) {
        throw new DomainError(
          'COMFYUI_UNREACHABLE',
          '无法连接 ComfyUI 服务，请确认服务器已启动并可从后端访问',
          HttpStatus.BAD_GATEWAY,
          { causeCode: code },
        );
      }
      throw new ProviderSubmissionUncertainError('ComfyUI', { cause: error });
    }
  }

  async waitForVideos(serverUrl: string, jobId: string, control: () => Promise<ComfyUiControlState>): Promise<ComfyUiVideoOutput[]> {
    await this.assertAllowedServer(serverUrl);
    if (jobId.startsWith(nativeTaskPrefix)) return this.waitForNativeVideos(serverUrl, jobId.slice(nativeTaskPrefix.length), control);
    const client = this.createClient(serverUrl);
    let job;
    try {
      job = await client.jobs.get(jobId);
    } catch (error) {
      throw this.toDomainError(error);
    }

    const abort = new AbortController();
    let interrupted: ComfyUiControlState | null = null;
    let timedOut = false;
    let checking = false;
    const controlTimer = setInterval(() => {
      if (checking || interrupted || timedOut) return;
      checking = true;
      void control().then(async (state) => {
        if (state === 'run') return;
        interrupted = state;
        if (state === 'cancel') {
          try { await job.cancel(); } catch { /* the local run still stops even if remote cancellation races */ }
        }
        abort.abort();
      }).finally(() => { checking = false; });
    }, this.config.getOrThrow('COMFYUI_CONTROL_INTERVAL_MS'));
    controlTimer.unref();
    const timeout = setTimeout(() => { timedOut = true; abort.abort(); }, this.config.getOrThrow('COMFYUI_JOB_TIMEOUT_MS'));
    timeout.unref();

    try {
      await job.result(abort.signal);
    } catch (error) {
      if (interrupted) throw new Error('RUN_INTERRUPTED');
      if (timedOut) throw new DomainError('COMFYUI_TASK_TIMEOUT', 'ComfyUI 视频任务等待超时', HttpStatus.GATEWAY_TIMEOUT);
      throw this.toDomainError(error);
    } finally {
      clearInterval(controlTimer);
      clearTimeout(timeout);
    }

    const outputs = job.outputs.filter((output) => output.type === 'video' || output.contentType.toLowerCase().startsWith('video/'));
    if (!outputs.length) throw new DomainError('COMFYUI_VIDEO_OUTPUT_MISSING', 'ComfyUI 工作流已完成，但没有返回视频产物', HttpStatus.BAD_GATEWAY);
    return outputs.map((output) => this.toVideoOutput(output));
  }

  private async detectTransport(serverUrl: string): Promise<ComfyUiTransport> {
    const requestTimeout = this.config.getOrThrow('COMFYUI_REQUEST_TIMEOUT_MS');
    let v2Status: number | undefined;
    let nativeStatus: number | undefined;
    try {
      const response = await fetch(serverRoute(serverUrl, '/api/v2/health'), { method: 'GET', redirect: 'error', signal: AbortSignal.timeout(requestTimeout) });
      v2Status = response.status;
      if (response.ok || response.status === 401 || response.status === 403) return 'api-v2';
      const native = await fetch(serverRoute(serverUrl, '/system_stats'), { method: 'GET', redirect: 'error', signal: AbortSignal.timeout(requestTimeout) });
      nativeStatus = native.status;
      if (native.ok) return 'native';
    } catch (error) {
      throw new DomainError(
        'COMFYUI_UNREACHABLE',
        externalNetworkFailure('ComfyUI', '连接', error),
        HttpStatus.BAD_GATEWAY,
        { causeCode: nestedErrorCode(error), cause: errorMessage(error) },
      );
    }
    throw new DomainError(
      'COMFYUI_ENDPOINT_INCOMPATIBLE',
      `该地址既不是原生 ComfyUI，也不是 Comfy API v2 Proxy（v2 health: ${v2Status ?? '无响应'}；native system_stats: ${nativeStatus ?? '无响应'}）。解决办法：原生 ComfyUI 通常填写 8188 端口，API v2 Proxy 通常填写 8189 端口。`,
      HttpStatus.BAD_GATEWAY,
      { v2HealthStatus: v2Status, nativeSystemStatus: nativeStatus },
    );
  }

  private async submitNative(serverUrl: string, workflowJson: Record<string, unknown>, invocation?: ComfyUiInvocation): Promise<string> {
    const client = this.createNativeClient(serverUrl);
    let workflow: Record<string, unknown>;
    try {
      workflow = structuredClone(workflowJson);
      if (invocation?.promptBinding) workflowInput(workflow, invocation.promptBinding)[invocation.promptBinding.inputName] = invocation.prompt;
      for (const input of invocation?.assets ?? []) workflowInput(workflow, input.binding);
    } catch (error) {
      throw new DomainError('COMFYUI_REQUEST_PREPARATION_FAILED', `ComfyUI 请求整理失败：${errorMessage(error)}`, HttpStatus.UNPROCESSABLE_ENTITY);
    }

    for (const input of invocation?.assets ?? []) {
      const uploaded = await this.uploadNativeInput(serverUrl, input.filePath, input.binding.kind);
      workflowInput(workflow, input.binding)[input.binding.inputName] = nativeReferencePath(uploaded);
    }

    try {
      const result = await client.queuePrompt(0, { prompt: workflow, workflow: {} });
      if (!('prompt_id' in result) || !result.prompt_id) {
        throw new DomainError('COMFYUI_WORKFLOW_REJECTED', `ComfyUI 拒绝了工作流：${JSON.stringify(result)}`, HttpStatus.UNPROCESSABLE_ENTITY);
      }
      return `${nativeTaskPrefix}${result.prompt_id}`;
    } catch (error) {
      if (error instanceof DomainError) throw error;
      const message = errorMessage(error);
      const status = error instanceof HttpError ? String(error.status) : /(?:request failed|Bad Request).*?(\d{3})/i.exec(message)?.[1];
      if (status === '400' || status === '422') {
        throw new DomainError('COMFYUI_WORKFLOW_REJECTED', `ComfyUI 拒绝了工作流：${message}`, HttpStatus.UNPROCESSABLE_ENTITY);
      }
      if (status === '401' || status === '403') throw new DomainError('COMFYUI_AUTH_FAILED', 'ComfyUI 拒绝访问，请检查服务器鉴权配置', HttpStatus.BAD_GATEWAY);
      if (status === '404' || status === '405') throw new DomainError('COMFYUI_ENDPOINT_INCOMPATIBLE', 'ComfyUI 提交接口不可用，请确认填写的是原生 ComfyUI 8188 地址', HttpStatus.BAD_GATEWAY, { httpStatus: Number(status) });
      const code = nestedErrorCode(error);
      if (code && definitelyUnreachableCodes.has(code)) {
        throw new DomainError('COMFYUI_UNREACHABLE', '无法连接 ComfyUI 服务，请确认服务器已启动并可从后端访问', HttpStatus.BAD_GATEWAY, { causeCode: code });
      }
      throw new ProviderSubmissionUncertainError('ComfyUI', { cause: error });
    }
  }

  private async uploadNativeInput(serverUrl: string, filePath: string, kind: ComfyUiMediaInputBinding['kind']): Promise<{ name: string; subfolder?: string }> {
    const fallbackExtension = { image: '.png', video: '.mp4', audio: '.mp3' }[kind];
    const filename = `frameflow-${nanoid(16)}${path.extname(filePath) || fallbackExtension}`;
    const form = new FormData();
    try {
      form.append('image', await openAsBlob(filePath), filename);
    } catch (error) {
      throw new DomainError('COMFYUI_REQUEST_PREPARATION_FAILED', `无法读取待上传的${kind === 'image' ? '图片' : kind === 'video' ? '视频' : '音频'}：${errorMessage(error)}`, HttpStatus.UNPROCESSABLE_ENTITY);
    }
    form.append('type', 'input');
    form.append('overwrite', 'true');
    try {
      const response = await fetch(serverRoute(serverUrl, '/upload/image'), {
        method: 'POST',
        body: form,
        redirect: 'error',
        signal: AbortSignal.timeout(this.config.getOrThrow('COMFYUI_JOB_TIMEOUT_MS')),
      });
      if (!response.ok) {
        const details = await response.text();
        throw new DomainError('COMFYUI_INPUT_UPLOAD_FAILED', externalHttpFailure('ComfyUI', '上传输入素材', response.status, details), HttpStatus.BAD_GATEWAY, { httpStatus: response.status });
      }
      const result = await response.json() as { name?: unknown; subfolder?: unknown };
      if (typeof result.name !== 'string' || !result.name) throw new DomainError('COMFYUI_INPUT_UPLOAD_FAILED', 'ComfyUI 上传接口未返回文件名', HttpStatus.BAD_GATEWAY);
      return { name: result.name, ...(typeof result.subfolder === 'string' && result.subfolder ? { subfolder: result.subfolder } : {}) };
    } catch (error) {
      if (error instanceof DomainError) throw error;
      const code = nestedErrorCode(error);
      throw new DomainError('COMFYUI_INPUT_UPLOAD_FAILED', externalNetworkFailure('ComfyUI', '上传输入素材', error), HttpStatus.BAD_GATEWAY, { causeCode: code });
    }
  }

  private async waitForNativeVideos(serverUrl: string, promptId: string, control: () => Promise<ComfyUiControlState>): Promise<ComfyUiVideoOutput[]> {
    const client = this.createNativeClient(serverUrl);
    const startedAt = Date.now();
    const timeoutMs = this.config.getOrThrow('COMFYUI_JOB_TIMEOUT_MS');
    const intervalMs = this.config.getOrThrow('COMFYUI_CONTROL_INTERVAL_MS');
    let queryFailures = 0;
    while (Date.now() - startedAt < timeoutMs) {
      const state = await control();
      if (state !== 'run') {
        if (state === 'cancel') await this.cancelNative(client, promptId);
        throw new Error('RUN_INTERRUPTED');
      }
      let history: NativeHistoryEntry | undefined;
      try {
        history = await this.getNativeHistory(client, promptId);
        queryFailures = 0;
      } catch (error) {
        if (errorMessage(error).includes('History not found')) queryFailures = 0;
        else if ((queryFailures += 1) >= 3) throw this.nativeQueryError(error);
      }
      const executionError = history ? nativeExecutionError(history) : undefined;
      if (executionError || history?.status?.status_str === 'error') {
        const reason = typeof executionError?.exception_message === 'string' ? executionError.exception_message : history?.status?.status_str;
        throw new DomainError('COMFYUI_TASK_FAILED', `ComfyUI 工作流执行失败：${reason}`, HttpStatus.BAD_GATEWAY, executionError);
      }
      if (history?.status?.completed) {
        if (history.status.status_str !== 'success') {
          const reason = history.status.status_str;
          throw new DomainError('COMFYUI_TASK_FAILED', `ComfyUI 工作流执行失败：${reason}`, HttpStatus.BAD_GATEWAY, executionError);
        }
        const references = nativeVideoReferences(history);
        if (!references.length) throw new DomainError('COMFYUI_VIDEO_OUTPUT_MISSING', 'ComfyUI 工作流已完成，但没有返回视频产物', HttpStatus.BAD_GATEWAY);
        return references.map((reference) => ({
          name: reference.filename,
          mimeType: nativeOutputMime(reference),
          sizeBytes: 0,
          saveTo: (filePath) => this.downloadNativeOutput(serverUrl, reference, filePath),
        }));
      }
      await delay(intervalMs);
    }
    throw new DomainError('COMFYUI_TASK_TIMEOUT', 'ComfyUI 视频任务等待超时', HttpStatus.GATEWAY_TIMEOUT);
  }

  private async getNativeHistory(client: NativeComfyUiClient, promptId: string): Promise<NativeHistoryEntry | undefined> {
    const response = await client.fetchApi(`/history/${encodeURIComponent(promptId)}`, { cache: 'no-store' });
    const payload = await response.json() as Record<string, unknown>;
    const entry = payload[promptId];
    return entry && typeof entry === 'object' && !Array.isArray(entry) ? entry as NativeHistoryEntry : undefined;
  }

  private async cancelNative(client: NativeComfyUiClient, promptId: string): Promise<void> {
    try {
      const queue = await client.getQueue();
      if (queue.Pending.some((item) => item[1] === promptId)) await client.deleteItem('queue', promptId);
      else if (queue.Running.some((item) => item[1] === promptId)) await client.interrupt(promptId);
    } catch { /* local cancellation still wins if the remote request races */ }
  }

  private nativeQueryError(error: unknown): DomainError {
    const code = nestedErrorCode(error);
    if ((code && definitelyUnreachableCodes.has(code)) || isTimeoutError(error)) {
      return new DomainError('COMFYUI_UNREACHABLE', '运行期间无法连接 ComfyUI 服务，请检查服务器状态后重试查询', HttpStatus.BAD_GATEWAY, { causeCode: code });
    }
    return new DomainError('COMFYUI_STATUS_QUERY_FAILED', `无法查询 ComfyUI 任务状态：${errorMessage(error)}`, HttpStatus.BAD_GATEWAY);
  }

  private async downloadNativeOutput(serverUrl: string, reference: NativeOutputReference, filePath: string): Promise<void> {
    const url = new URL(serverRoute(serverUrl, '/view'));
    url.search = new URLSearchParams({ filename: reference.filename, subfolder: reference.subfolder ?? '', type: reference.type ?? 'output' }).toString();
    try {
      await pRetry(async () => {
        const response = await fetch(url, { method: 'GET', redirect: 'error', signal: AbortSignal.timeout(this.config.getOrThrow('COMFYUI_JOB_TIMEOUT_MS')) });
        if (!response.ok) {
          const failure = new DomainError('COMFYUI_OUTPUT_DOWNLOAD_FAILED', externalHttpFailure('ComfyUI', '下载视频产物', response.status, await response.text()), HttpStatus.BAD_GATEWAY);
          if (response.status >= 400 && response.status < 500) throw new AbortError(failure);
          throw failure;
        }
        if (!response.body) throw new DomainError('COMFYUI_OUTPUT_DOWNLOAD_FAILED', 'ComfyUI 下载响应没有内容。解决办法：检查视频保存节点和 ComfyUI 输出文件是否仍然存在。', HttpStatus.BAD_GATEWAY);
        await pipeline(Readable.from(response.body as unknown as AsyncIterable<Uint8Array>), createWriteStream(filePath));
      }, {
        retries: 2,
        minTimeout: 500,
        maxTimeout: 2_000,
        onFailedAttempt: async () => { await fsPromises.rm(filePath, { force: true }); },
      });
    } catch (error) {
      if (error instanceof DomainError) throw error;
      throw new DomainError('COMFYUI_OUTPUT_DOWNLOAD_FAILED', externalNetworkFailure('ComfyUI', '下载视频产物', error), HttpStatus.BAD_GATEWAY);
    }
  }

  private createNativeClient(serverUrl: string): NativeComfyUiClient {
    const url = new URL(serverUrl);
    const requestTimeout = this.config.getOrThrow('COMFYUI_REQUEST_TIMEOUT_MS');
    const timedFetch: typeof fetch = (input, init) => fetch(input, { ...init, signal: init?.signal ?? AbortSignal.timeout(requestTimeout) });
    return new NativeComfyUiClient({
      api_host: url.host,
      api_base: url.pathname === '/' ? '' : url.pathname.replace(/\/$/, ''),
      ssl: url.protocol === 'https:',
      fetch: timedFetch,
    });
  }

  private createClient(serverUrl: string): Comfy {
    const previous = process.env[BASE_URL_ENV_VAR];
    try {
      process.env[BASE_URL_ENV_VAR] = serverUrl;
      return new Comfy({ clientInfo: 'frameflow/0.2.0' });
    } finally {
      if (previous === undefined) delete process.env[BASE_URL_ENV_VAR];
      else process.env[BASE_URL_ENV_VAR] = previous;
    }
  }

  private toVideoOutput(output: Output): ComfyUiVideoOutput {
    return {
      name: output.name,
      mimeType: output.contentType,
      sizeBytes: output.sizeBytes,
      saveTo: async (filePath) => { await output.toFile(filePath); },
    };
  }

  private toDomainError(error: unknown): DomainError {
    if (error instanceof JobFailed) {
      const detail = error.error?.message || error.message;
      return new DomainError('COMFYUI_TASK_FAILED', `ComfyUI 视频任务失败${detail ? `：${detail}` : ''}。解决办法：在 ComfyUI 中查看失败节点、缺失模型或自定义节点依赖。`, HttpStatus.BAD_GATEWAY, error.error);
    }
    if (error instanceof ComfyError) {
      const message = typeof error.httpStatus === 'number'
        ? externalHttpFailure('ComfyUI', '请求', error.httpStatus, error.details ?? error.message)
        : externalNetworkFailure('ComfyUI', '请求', error);
      return new DomainError('COMFYUI_REQUEST_FAILED', message, HttpStatus.BAD_GATEWAY, { code: error.code, httpStatus: error.httpStatus });
    }
    return new DomainError('COMFYUI_REQUEST_FAILED', error instanceof Error ? error.message : 'ComfyUI 请求失败', HttpStatus.BAD_GATEWAY);
  }

  private async assertAllowedServer(serverUrl: string): Promise<void> {
    if (!this.serverConfig) return;
    const hostname = new URL(serverUrl).hostname.toLowerCase();
    const policies = await this.serverConfig.getNetworkPolicies();
    if (!matchesAnyHostPattern(hostname, policies.providers.comfyUiAllowedHosts)) {
      throw new DomainError('COMFYUI_HOST_REJECTED', `ComfyUI 服务器“${hostname}”已不在允许列表。解决办法：由管理员在“系统设置 → 网络与安全 → 模型服务”中重新允许该主机，或为节点选择其他 ComfyUI 配置。`, HttpStatus.BAD_REQUEST);
    }
  }
}
