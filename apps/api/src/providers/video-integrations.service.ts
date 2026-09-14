import { Injectable } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { readFile, writeFile, mkdir, rename } from 'node:fs/promises';
import { openAsBlob, createWriteStream } from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { scailParametersSchema, type ExternalVideoProvider, type VideoIntegrationOptions, type VideoIntegrationStatus, type VideoModelDetail, type VideoQuote } from '@uvb/contracts';
import { ServerConfigService, type StoredEncryptedCredential } from '../server-config/server-config.service.js';
import { DomainError } from '../common/domain-error.js';
import { ProviderSubmissionUncertainError } from './provider-errors.js';
import type { ComfyUiControlState, ComfyUiVideoOutput } from './comfyui.service.js';

type ScailConfig = { baseUrl: string; enabled: boolean; credential?: StoredEncryptedCredential | undefined };
type Media = { nodeId: string; assetId: string; kind: 'image' | 'video' | 'audio'; filePath: string; duration?: number };
type Job = { id: string; state: string; error?: unknown; remoteId?: string; projectId?: string; files?: string[]; outputs?: Array<{ id: string; filename?: string }>; billing?: Record<string, unknown> };
class VideoHttpError extends Error { constructor(readonly status: number, detail: string) { super(`HTTP ${status}: ${detail}`); } }
const message = (e: unknown) => e instanceof Error ? e.message : String(e);

@Injectable()
export class VideoIntegrationsService {
  constructor(private readonly server: ServerConfigService) {}
  private configFile(userId: string) { return path.join(this.server.dataDirectory, 'video-integrations', `${createHash('sha256').update(userId).digest('hex')}.json`); }
  private async config(userId: string): Promise<ScailConfig | null> {
    try { return JSON.parse(await readFile(this.configFile(userId), 'utf8')) as ScailConfig; }
    catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null; throw e; }
  }
  async getConfig(userId: string) {
    const config = await this.config(userId);
    return { baseUrl: config?.baseUrl || (process.env.SERVER_RUNTIME === 'docker' ? 'http://host.docker.internal:8000' : 'http://127.0.0.1:8000'), enabled: config?.enabled ?? false, hasToken: Boolean(config?.credential) };
  }
  async updateConfig(userId: string, input: { baseUrl: string; token?: string | undefined; enabled: boolean }) {
    const previous = await this.config(userId);
    // Never forward a saved token to a newly entered origin without a replacement token.
    if (previous?.credential && new URL(previous.baseUrl).origin !== new URL(input.baseUrl).origin && !input.token) throw new DomainError('SCAIL_TOKEN_REQUIRED', '更换服务地址时请重新填写该服务的 Token');
    const config: ScailConfig = { baseUrl: input.baseUrl.replace(/\/$/, ''), enabled: input.enabled, credential: input.token ? this.server.encryptCredential(input.token) : previous?.credential };
    if (config.enabled && !config.credential) throw new DomainError('SCAIL_TOKEN_REQUIRED', '启用 Scail Web 需要外部 API Token');
    const file = this.configFile(userId);
    await mkdir(path.dirname(file), { recursive: true });
    const temp = `${file}.${process.pid}.${Date.now()}.tmp`;
    await writeFile(temp, JSON.stringify(config), { mode: 0o600 }); await rename(temp, file);
    return this.getConfig(userId);
  }
  private async bridge(endpoint: string, init: RequestInit = {}) {
    const root = process.env.HOST_CLI_BRIDGE_URL || (process.env.SERVER_RUNTIME === 'docker' ? 'http://host.docker.internal:55102' : 'http://127.0.0.1:55102');
    const tokenFile = process.env.HOST_CLI_BRIDGE_TOKEN_FILE || path.resolve(this.server.dataDirectory, '../.host-cli/access-token');
    let token: string;
    try { token = (await readFile(tokenFile, 'utf8')).trim(); } catch { throw new Error('宿主机执行服务未启动，请运行 pnpm host-cli:start'); }
    return this.request(`${root}${endpoint}`, token, init);
  }
  private async request(url: string, token: string, init: RequestInit = {}) {
    const response = await fetch(url, { ...init, headers: { ...init.headers, Authorization: `Bearer ${token}` }, redirect: 'error', signal: AbortSignal.timeout(120000) });
    if (!response.ok) {
      const text = (await response.text()).slice(0, 2000);
      throw new VideoHttpError(response.status, text);
    }
    return response;
  }
  private async scail(userId: string, endpoint: string, init: RequestInit = {}) {
    const config = await this.config(userId);
    if (!config?.enabled || !config.credential) throw new DomainError('SCAIL_NOT_CONFIGURED', '请在设置中配置并启用 Scail Web');
    return this.request(`${config.baseUrl}${endpoint}`, this.server.decryptCredential(config.credential), init);
  }
  async statuses(userId: string): Promise<VideoIntegrationStatus[]> {
    const cliStatuses = this.bridge('/status').then(r => r.json() as Promise<VideoIntegrationStatus[]>).catch(e => ['wan','libtv'].map(provider => ({ provider: provider as ExternalVideoProvider, available: false, message: message(e) })));
    const scailStatus = (async (): Promise<VideoIntegrationStatus> => {
      try {
        // External tokens can only access documented jobs endpoints. A missing UUID tests authentication without submitting a job.
        await this.scail(userId, '/v1/jobs/00000000-0000-0000-0000-000000000000');
        return { provider: 'scail', available: true, message: '服务连接与 Token 正常' };
      } catch (e) {
        const text = message(e);
        if (text.startsWith('HTTP 404:') && /job_not_found|JOB_NOT_FOUND/.test(text)) return { provider: 'scail', available: true, message: '服务连接与 Token 正常' };
        return { provider: 'scail', available: false, message: text };
      }
    })();
    const [statuses, scail] = await Promise.all([cliStatuses, scailStatus]);
    return [...statuses, scail];
  }
  async models(provider: ExternalVideoProvider) {
    if (provider === 'scail') return [{ id: 'scail', name: 'Scail 动作迁移 / 人物替换' }];
    return (await this.bridge(`/models?provider=${provider}`)).json() as Promise<Array<{ id: string; name: string; pricingRule?: string }>>;
  }
  async model(provider: ExternalVideoProvider, model: string): Promise<VideoModelDetail> {
    if (provider !== 'scail') return (await this.bridge(`/model?provider=${provider}&model=${encodeURIComponent(model)}`)).json() as Promise<VideoModelDetail>;
    const fields: VideoModelDetail['fields'][string] = [
      { key: 'short_side', label: '输出短边（像素）', default: 720, type: 'number', min: 64, max: 4096, step: 1 },
      { key: 'fps', label: '帧率', default: 24, options: [24,30,60].map(value => ({ value, label: String(value) })) },
      { key: 'steps', label: '采样步数', default: 4, type: 'number', min: 1, max: 100, step: 1 },
      { key: 'cfg_scale', label: 'CFG', default: 1, type: 'number', min: 0, max: 30, step: 0.1 },
      { key: 'window_frames', label: '窗口帧数（4n+1）', default: 77, type: 'number', min: 25, max: 1025, step: 4 },
      { key: 'skip_leading_frames', label: '跳过前置帧', default: 0, type: 'number', min: 0, step: 1 },
      { key: 'max_subjects', label: '最多主体数', default: 5, type: 'number', min: 1, max: 20, step: 1 },
      { key: 'reference_prompt', label: '参考图主体', default: 'person', type: 'text' },
      { key: 'video_prompt', label: '驱动视频主体', default: 'person', type: 'text' },
      { key: 'negative_prompt', label: '负向提示词', default: '', type: 'text' },
      { key: 'seed', label: '随机种子（留空随机）', type: 'text' },
      { key: 'enable_sliding_window', label: '启用滑动窗口', default: true, type: 'boolean' },
    ];
    return { id: 'scail', name: 'Scail', modes: ['motion_transfer','character_replacement'], fields: { motion_transfer: fields, character_replacement: fields } };
  }
  async quote(provider: ExternalVideoProvider, model: string): Promise<VideoQuote> {
    const detail = await this.model(provider, model);
    return { amount: null, unit: provider === 'scail' ? 'CNY' : 'credits', ...(detail.pricingRule ? { pricingRule: detail.pricingRule } : {}),
      message: provider === 'scail' ? '外部 API 不提供预估价格；按实际执行时长结算，完成后展示实际费用。' : '当前官方 CLI 未提供此参数组合的积分报价；实际扣费以平台为准。' };
  }
  async submit(userId: string, key: string, provider: ExternalVideoProvider, prompt: string, options: VideoIntegrationOptions, media: Media[]) {
    if (provider !== 'scail') {
      const uploaded = [];
      for (const m of media) {
        const ext = path.extname(m.filePath).slice(1).toLowerCase();
        const result = await (await this.bridge(`/media?extension=${encodeURIComponent(ext)}`, { method: 'POST', body: await openAsBlob(m.filePath) })).json() as { file: string };
        const { filePath: _, ...metadata } = m; uploaded.push({ ...metadata, file: result.file });
      }
      try {
        return (await (await this.bridge('/jobs', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ key: `${userId}:${key}`, provider, prompt, options, media: uploaded }) })).json() as { id: string }).id;
      } catch (cause) { throw new ProviderSubmissionUncertainError(provider, { cause }); }
    }
    if (media.length !== 2 || media.filter(m => m.kind === 'image').length !== 1 || media.filter(m => m.kind === 'video').length !== 1) throw new DomainError('SCAIL_REFERENCES_REQUIRED', 'Scail 需要且只接受一张参考图片和一个驱动视频');
    const parameters = scailParametersSchema.parse(options.parameters);
    const mode = options.mode || 'motion_transfer';
    if (!['motion_transfer','character_replacement'].includes(mode)) throw new DomainError('SCAIL_MODE_INVALID', 'Scail 模式无效');
    const config = await this.config(userId);
    const journalFile = path.join(this.server.dataDirectory, 'video-submissions', `${createHash('sha256').update(`${userId}:${key}`).digest('hex')}.json`);
    const fingerprint = createHash('sha256').update(JSON.stringify({ baseUrl: config?.baseUrl, parameters, mode, prompt, media: media.map(m => m.assetId) })).digest('hex');
    let journal: { fingerprint: string; body: string; taskId?: string } | undefined;
    try { journal = JSON.parse(await readFile(journalFile, 'utf8')) as typeof journal; } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }
    if (journal && journal.fingerprint !== fingerprint) throw new DomainError('VIDEO_SUBMISSION_CONFLICT', '已有提交记录的参数不同，请检查原任务');
    if (journal?.taskId) return journal.taskId;
    if (!journal) {
      const uploaded: Record<string,string> = {};
      for (const m of media) {
        const asset = await (await this.scail(userId, `/v1/assets/${m.kind}?filename=${encodeURIComponent(path.basename(m.filePath))}`, { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: await openAsBlob(m.filePath) })).json() as { id: string };
        uploaded[`${m.kind}_asset_id`] = asset.id;
      }
      journal = { fingerprint, body: JSON.stringify({ ...parameters, ...uploaded, mode, positive_prompt: prompt.replace(/\{\{node:[^{}]+\}\}/g, ''), idempotency_key: key }) };
      await mkdir(path.dirname(journalFile), { recursive: true });
      await writeFile(journalFile, JSON.stringify(journal), { flag: 'wx', mode: 0o600 });
    }
    try {
      const job = await (await this.scail(userId, '/v1/jobs', { method: 'POST', headers: { 'content-type': 'application/json' }, body: journal.body })).json() as { id: string };
      if (!job.id) throw new Error('Scail 未返回任务 ID');
      const temporary = `${journalFile}.tmp`;
      await writeFile(temporary, JSON.stringify({ ...journal, taskId: job.id }), { mode: 0o600 }); await rename(temporary, journalFile);
      return job.id;
    } catch (cause) {
      if (cause instanceof VideoHttpError && [400,401,403,409,422,429].includes(cause.status)) throw new DomainError('SCAIL_SUBMISSION_REJECTED', cause.message);
      throw new ProviderSubmissionUncertainError('scail', { cause });
    }
  }
  async wait(userId: string, provider: ExternalVideoProvider, id: string, control: () => Promise<ComfyUiControlState>): Promise<{ outputs: ComfyUiVideoOutput[]; billing?: Record<string, unknown> }> {
    let recoveryAttempted = false;
    while (true) {
      if (await control() !== 'run') throw new Error('RUN_INTERRUPTED');
      const job = await (await (provider === 'scail' ? this.scail(userId, `/v1/jobs/${encodeURIComponent(id)}`) : this.bridge(`/jobs/${encodeURIComponent(id)}`))).json() as Job;
      if (job.state === 'uncertain' && provider !== 'scail' && job.remoteId && !recoveryAttempted) {
        recoveryAttempted = true;
        await this.bridge(`/jobs/${encodeURIComponent(id)}/recover`, { method: 'POST' });
        continue;
      }
      if (job.state === 'uncertain') throw new ProviderSubmissionUncertainError(provider, { cause: new Error(`${message(job.error)}${job.remoteId ? `；远端任务 ${job.remoteId}` : ''}${job.projectId ? `；画布 ${job.projectId}` : ''}`) });
      if (['failed','cancelled'].includes(job.state)) throw new DomainError('VIDEO_PROVIDER_FAILED', `${provider}: ${JSON.stringify(job.error || job.state)}`);
      if (job.state === 'succeeded') {
        const endpoints = provider === 'scail' ? (job.outputs || []).map(o => `/v1/jobs/${encodeURIComponent(id)}/outputs/${encodeURIComponent(o.id)}/content?download=1`) : (job.files || []).map((_, i) => `/jobs/${id}/files/${i}`);
        if (!endpoints.length) throw new DomainError('VIDEO_EMPTY_RESULT', '视频服务未返回产物');
        return { ...(job.billing ? { billing: job.billing } : {}), outputs: endpoints.map((endpoint,i) => ({ name: `video-${i + 1}.mp4`, mimeType: 'video/mp4', sizeBytes: 0,
          saveTo: async (filePath: string) => {
            const response = await (provider === 'scail' ? this.scail(userId, endpoint) : this.bridge(endpoint));
            if (!response.body) throw new Error('视频下载为空');
            await pipeline(Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0]), createWriteStream(filePath));
          },
        })) };
      }
      await delay(3000);
    }
  }
}
