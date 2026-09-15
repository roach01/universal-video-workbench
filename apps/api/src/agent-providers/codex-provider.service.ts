import { HttpStatus, Injectable } from '@nestjs/common';
import type { AgentProviderSetting } from '@prisma/client';
import type { AgentProxyInput, CodexModel, CodexProviderPreferencesInput, CodexProviderStatus } from '@uvb/contracts';
import { DomainError } from '../common/domain-error.js';
import { CodexRuntimeManager } from '../codex/codex-runtime.manager.js';
import type { CodexAppServerClient } from '../codex/codex-app-server.client.js';
import type { AccountLoginCompletedNotification } from '../codex/generated/v2/AccountLoginCompletedNotification.js';
import type { GetAccountResponse } from '../codex/generated/v2/GetAccountResponse.js';
import type { LoginAccountResponse } from '../codex/generated/v2/LoginAccountResponse.js';
import type { ModelListResponse } from '../codex/generated/v2/ModelListResponse.js';
import { PrismaService } from '../prisma/prisma.service.js';

interface PendingLogin {
  id: string;
  method: 'browser' | 'device-code';
  authUrl?: string;
  verificationUrl?: string;
  userCode?: string;
  issue: string | null;
}

@Injectable()
export class CodexProviderService {
  private readonly pending = new Map<string, PendingLogin>();
  private readonly subscribed = new WeakSet<CodexAppServerClient>();

  constructor(private readonly runtime: CodexRuntimeManager, private readonly prisma: PrismaService) {}

  async connect(userId: string, browserAllowed: boolean): Promise<CodexProviderStatus> {
    if (this.pending.has(userId)) throw new DomainError('CODEX_LOGIN_IN_PROGRESS', 'Codex 授权正在进行', HttpStatus.CONFLICT);
    const setting = await this.prisma.agentProviderSetting.findUnique({ where: { userId } });
    let login: PendingLogin;
    try {
      login = await this.runtime.withClient(userId, async (client) => {
        this.subscribe(client);
        const response = await client.request<LoginAccountResponse>(
          'account/login/start',
          browserAllowed ? { type: 'chatgpt' } : { type: 'chatgptDeviceCode' },
        );
        if (response.type === 'chatgpt') {
          return { id: response.loginId, method: 'browser' as const, authUrl: response.authUrl, issue: null };
        }
        if (response.type === 'chatgptDeviceCode') {
          return {
            id: response.loginId,
            method: 'device-code' as const,
            verificationUrl: response.verificationUrl,
            userCode: response.userCode,
            issue: null,
          };
        }
        throw new DomainError('CODEX_LOGIN_UNSUPPORTED', 'Codex 未返回 ChatGPT 授权流程', HttpStatus.BAD_GATEWAY);
      }, this.profile(setting));
    } catch (error) {
      if (error instanceof DomainError) throw error;
      const reason = error instanceof Error ? error.message : String(error);
      if (/failed to request device code|error sending request|auth\.openai\.com|timed? out|dns|connection/i.test(reason)) {
        throw new DomainError(
          'CODEX_AUTH_UNREACHABLE',
          setting?.proxyUrl
            ? '无法通过已配置的 Agent 代理连接 OpenAI 授权服务。请确认宿主机代理正在运行、已开启“允许局域网”，且端口可由 Docker 访问。'
            : '无法通过直连启动 OpenAI 授权。请重试；若持续失败，请检查 Docker 出站网络、DNS 或防火墙，也可以按需配置 Agent 代理。',
          HttpStatus.BAD_GATEWAY,
        );
      }
      throw new DomainError('CODEX_LOGIN_FAILED', 'Codex 授权启动失败，请检查 app-server 状态后重试。', HttpStatus.BAD_GATEWAY);
    }
    this.pending.set(userId, login);
    await this.prisma.auditLog.create({
      data: {
        userId,
        action: 'CODEX_PROVIDER_CONNECT_STARTED',
        entityType: 'AgentProviderSetting',
        entityId: userId,
        data: { method: login.method },
      },
    });
    return { state: 'CONNECTING', account: null, login: this.loginDto(login), preferences: this.preferences(setting), proxyUrl: setting?.proxyUrl ?? null, issue: null };
  }

  async getStatus(userId: string): Promise<CodexProviderStatus> {
    const setting = await this.prisma.agentProviderSetting.findUnique({ where: { userId } });
    try {
      const account = await this.runtime.withClient(userId, async (client) => {
        this.subscribe(client);
        return client.request<GetAccountResponse>('account/read', { refreshToken: false });
      }, this.profile(setting));
      const pending = this.pending.get(userId) ?? null;
      if (!account.account) {
        return {
          state: pending ? 'CONNECTING' : 'DISCONNECTED',
          account: null,
          login: this.loginDto(pending),
          preferences: this.preferences(setting),
          proxyUrl: setting?.proxyUrl ?? null,
          issue: pending?.issue ?? null,
        };
      }
      if (account.account.type !== 'chatgpt') {
        return { state: 'ERROR', account: null, login: null, preferences: this.preferences(setting), proxyUrl: setting?.proxyUrl ?? null, issue: '仅支持 ChatGPT 账号授权' };
      }
      this.pending.delete(userId);
      return {
        state: 'CONNECTED',
        account: { email: account.account.email, plan: String(account.account.planType) },
        login: null,
        preferences: this.preferences(setting),
        proxyUrl: setting?.proxyUrl ?? null,
        issue: null,
      };
    } catch (error) {
      return {
        state: 'ERROR',
        account: null,
        login: this.loginDto(this.pending.get(userId) ?? null),
        preferences: this.preferences(setting),
        proxyUrl: setting?.proxyUrl ?? null,
        issue: error instanceof Error ? error.message.slice(0, 2_000) : 'Codex app-server 连接失败',
      };
    }
  }

  async models(userId: string): Promise<CodexModel[]> {
    const stored = await this.prisma.agentProviderSetting.findUnique({ where: { userId } });
    const models = await this.runtime.withClient(userId, async (client) => {
      const all: ModelListResponse['data'] = [];
      let cursor: string | null = null;
      do {
        const page: ModelListResponse = await client.request<ModelListResponse>('model/list', { cursor, limit: 100, includeHidden: false });
        all.push(...page.data);
        cursor = page.nextCursor;
      } while (cursor);
      return all;
    }, this.profile(stored));
    const result = models.filter((model) => !model.hidden).map((model): CodexModel => ({
      id: model.model,
      displayName: model.displayName,
      description: model.description,
      isDefault: model.isDefault,
      defaultReasoningEffort: model.defaultReasoningEffort,
      supportedReasoningEfforts: (model.supportedReasoningEfforts.length ? model.supportedReasoningEfforts : [{ reasoningEffort: model.defaultReasoningEffort, description: '' }])
        .map((effort) => ({ effort: effort.reasoningEffort, description: effort.description })),
      inputModalities: model.inputModalities,
    }));
    if (!stored && result.length) {
      const defaultModel = result.find((model) => model.isDefault) ?? result[0]!;
      await this.prisma.agentProviderSetting.create({
        data: { userId, modelId: defaultModel.id, reasoningEffort: defaultModel.defaultReasoningEffort },
      });
    }
    return result;
  }

  async savePreferences(userId: string, input: CodexProviderPreferencesInput): Promise<CodexProviderPreferencesInput> {
    const models = await this.models(userId);
    const model = models.find((candidate) => candidate.id === input.modelId);
    if (!model) throw new DomainError('CODEX_MODEL_NOT_FOUND', '所选 Codex 模型不可用');
    if (!model.supportedReasoningEfforts.some((candidate) => candidate.effort === input.reasoningEffort)) {
      throw new DomainError('CODEX_REASONING_EFFORT_NOT_SUPPORTED', '所选推理强度不受该模型支持');
    }
    const setting = await this.prisma.agentProviderSetting.upsert({
      where: { userId },
      update: input,
      create: { userId, ...input },
    });
    return this.preferences(setting)!;
  }

  async saveProxy(userId: string, input: AgentProxyInput): Promise<AgentProxyInput> {
    const activeLock = await this.prisma.canvasAgentSession.findFirst({
      where: { userId, status: { in: ['RUNNING', 'WAITING'] } },
      select: { id: true },
    });
    if (activeLock) {
      throw new DomainError(
        'AGENT_SESSION_ACTIVE',
        '请先停止所有活动 Agent Session',
        HttpStatus.CONFLICT,
      );
    }
    await this.prisma.agentProviderSetting.upsert({
      where: { userId },
      update: { proxyUrl: input.proxyUrl },
      create: { userId, proxyUrl: input.proxyUrl },
    });
    this.runtime.closeUser(userId);
    return input;
  }

  async cancel(userId: string, loginId: string): Promise<void> {
    const pending = this.pending.get(userId);
    if (!pending || pending.id !== loginId) throw new DomainError('CODEX_LOGIN_NOT_FOUND', '找不到待取消的 Codex 授权', HttpStatus.NOT_FOUND);
    const setting = await this.prisma.agentProviderSetting.findUnique({ where: { userId } });
    await this.runtime.withClient(userId, (client) => client.request('account/login/cancel', { loginId }), this.profile(setting));
    this.pending.delete(userId);
  }

  async disconnect(userId: string): Promise<void> {
    const lock = await this.prisma.canvasAgentSession.findFirst({ where: { userId, status: { in: ['RUNNING', 'WAITING'] } } });
    if (lock) throw new DomainError('AGENT_SESSION_ACTIVE', '请先停止所有活动 Agent Session', HttpStatus.CONFLICT);
    const setting = await this.prisma.agentProviderSetting.findUnique({ where: { userId } });
    await this.runtime.withClient(userId, (client) => client.request('account/logout'), this.profile(setting));
    await this.prisma.$transaction(async (transaction) => {
      await transaction.agentProviderSetting.deleteMany({ where: { userId } });
      await transaction.auditLog.create({
        data: { userId, action: 'CODEX_PROVIDER_DISCONNECTED', entityType: 'AgentProviderSetting', entityId: userId },
      });
    });
    this.pending.delete(userId);
    this.runtime.closeUser(userId);
  }

  private subscribe(client: CodexAppServerClient): void {
    if (this.subscribed.has(client)) return;
    this.subscribed.add(client);
    client.onNotification((method, params) => {
      if (method !== 'account/login/completed') return;
      const event = params as AccountLoginCompletedNotification;
      for (const [userId, pending] of this.pending) {
        if (event.loginId && pending.id !== event.loginId) continue;
        if (event.success) this.pending.delete(userId);
        else this.pending.set(userId, { ...pending, issue: event.error || 'Codex 授权失败' });
      }
    });
  }

  private preferences(setting: Pick<AgentProviderSetting, 'modelId' | 'reasoningEffort'> | null): CodexProviderPreferencesInput | null {
    return setting?.modelId && setting.reasoningEffort ? { modelId: setting.modelId, reasoningEffort: setting.reasoningEffort } : null;
  }

  private profile(setting: Pick<AgentProviderSetting, 'proxyUrl'> | null) {
    return { type: 'chatgpt' as const, proxyUrl: setting?.proxyUrl ?? null };
  }

  private loginDto(login: PendingLogin | null): CodexProviderStatus['login'] {
    if (!login) return null;
    const dto: NonNullable<CodexProviderStatus['login']> = { id: login.id, method: login.method };
    if (login.authUrl) dto.authUrl = login.authUrl;
    if (login.verificationUrl) dto.verificationUrl = login.verificationUrl;
    if (login.userCode) dto.userCode = login.userCode;
    return dto;
  }
}
