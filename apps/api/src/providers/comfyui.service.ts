import { HttpStatus, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { BASE_URL_ENV_VAR, Comfy, ComfyError, JobFailed, type Output, type Workflow, type WorkflowGraph } from '@comfyorg/sdk';
import type { ComfyUiInputBinding, ComfyUiMediaInputBinding } from '@uvb/contracts';
import { DomainError } from '../common/domain-error.js';
import type { Environment } from '../config/environment.js';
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
}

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

@Injectable()
export class ComfyUiService {
  constructor(private readonly config: ConfigService<Environment, true>) {}

  async submit(serverUrl: string, workflowJson: Record<string, unknown>, invocation?: ComfyUiInvocation): Promise<string> {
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
      if (error instanceof ComfyError) throw this.toDomainError(error);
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
      return new DomainError('COMFYUI_TASK_FAILED', error.error?.message || 'ComfyUI 视频任务失败', HttpStatus.BAD_GATEWAY, error.error);
    }
    if (error instanceof ComfyError) {
      return new DomainError('COMFYUI_REQUEST_FAILED', error.message, HttpStatus.BAD_GATEWAY, { code: error.code, httpStatus: error.httpStatus, details: error.details });
    }
    return new DomainError('COMFYUI_REQUEST_FAILED', error instanceof Error ? error.message : 'ComfyUI 请求失败', HttpStatus.BAD_GATEWAY);
  }
}
