import { HttpStatus, Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { Prisma, type CanvasAgentSession } from '@prisma/client';
import {
  canvasAgentBrainSchema, type CanvasAgentBrain, type CanvasAgentSessionDto, type CanvasAgentEventDto, type CanvasAgentSettings,
} from '@uvb/contracts';
import { DomainError } from '../common/domain-error.js';
import { CodexRuntimeManager, type CodexRuntimeProfile } from '../codex/codex-runtime.manager.js';
import { CodexAppServerClient } from '../codex/codex-app-server.client.js';
import type { JsonValue } from '../codex/generated/serde_json/JsonValue.js';
import type { Thread } from '../codex/generated/v2/Thread.js';
import type { ThreadItem } from '../codex/generated/v2/ThreadItem.js';
import type { ThreadStartParams } from '../codex/generated/v2/ThreadStartParams.js';
import type { ThreadStartResponse } from '../codex/generated/v2/ThreadStartResponse.js';
import type { ThreadReadResponse } from '../codex/generated/v2/ThreadReadResponse.js';
import type { ThreadResumeResponse } from '../codex/generated/v2/ThreadResumeResponse.js';
import type { TurnStartResponse } from '../codex/generated/v2/TurnStartResponse.js';
import type { TurnPlanUpdatedNotification } from '../codex/generated/v2/TurnPlanUpdatedNotification.js';
import type { ToolRequestUserInputParams } from '../codex/generated/v2/ToolRequestUserInputParams.js';
import type { ToolRequestUserInputResponse } from '../codex/generated/v2/ToolRequestUserInputResponse.js';
import type { DynamicToolCallParams } from '../codex/generated/v2/DynamicToolCallParams.js';
import { CodexProviderService } from '../agent-providers/codex-provider.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { CanvasService } from '../projects/canvas.service.js';
import { TextProviderService } from '../providers/text-provider.service.js';
import { canvasAgentToolDefinitions, CanvasAgentToolsService } from './canvas-agent-tools.service.js';
import { canvasAgentDelegationInstructions, canvasAgentInstructions } from './canvas-agent-instructions.js';
import { generateCanvasAgentTitle } from './canvas-agent-title.js';

const json = (value: unknown) => JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
const object = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const textError = (error: unknown) => error instanceof Error ? error.message : String(error);
interface LiveSession {
  sessionId: string; userId: string; projectId: string; canvasId: string; epoch: number;
  brain: CanvasAgentBrain; selectedNodeIds: string[]; supportsVision: boolean;
  client: CodexAppServerClient; profile: CodexRuntimeProfile; release: () => void;
}
interface LiveQuestion {
  sessionId: string;
  client: CodexAppServerClient;
  requestId: unknown;
  resolve: (answer: ToolRequestUserInputResponse) => void;
  reject: (error: Error) => void;
}

@Injectable()
export class CanvasAgentService implements OnModuleInit, OnModuleDestroy {
  private readonly live = new Map<string, LiveSession>();
  private readonly questions = new Map<string, LiveQuestion>();
  private readonly clients = new WeakMap<CodexAppServerClient, { queue: Promise<void> }>();
  private readonly threads = new Map<string, { sessionId: string; epoch: number }>();
  private readonly starting = new Set<string>();
  private readonly naming = new Map<string, { controller: AbortController; done: Promise<void> }>();
  private readonly logger = new Logger(CanvasAgentService.name);

  constructor(
    private readonly prisma: PrismaService, private readonly canvas: CanvasService,
    private readonly runtime: CodexRuntimeManager, private readonly codex: CodexProviderService,
    private readonly textProviders: TextProviderService, private readonly tools: CanvasAgentToolsService,
  ) {}

  async onModuleInit() {
    if (!this.prisma.isReady()) return;
    await this.prisma.canvasAgentSession.updateMany({ where: { status: 'RUNNING' }, data: { status: 'PAUSED' } });
    await this.prisma.canvasAgentThread.updateMany({ where: { status: 'RUNNING' }, data: { status: 'INTERRUPTED', turnId: null } });
  }

  async onModuleDestroy() {
    for (const { controller } of this.naming.values()) controller.abort();
    for (const waiter of this.questions.values()) waiter.reject(new Error('Agent 服务正在重启'));
    this.questions.clear();
    for (const live of this.live.values()) live.release();
    this.live.clear();
    await Promise.all([...this.naming.values()].map(item => item.done));
  }

  async create(userId: string, input: { projectId: string; canvasId: string; brain: CanvasAgentBrain }) {
    await this.canvas.getById(userId, input.projectId, input.canvasId);
    await this.resolveProfile(userId, input.brain);
    const session = await this.prisma.canvasAgentSession.create({ data: { userId, canvasId: input.canvasId, brain: json(input.brain), selection: [] } });
    return this.get(userId, session.id);
  }

  async settings(userId: string): Promise<CanvasAgentSettings> {
    const saved = await this.prisma.agentProviderSetting.findUnique({ where: { userId } });
    const brain = canvasAgentBrainSchema.safeParse(saved?.canvasAgentBrain);
    return { brain: brain.success ? brain.data : saved?.modelId && saved.reasoningEffort ? { provider: 'codex', modelId: saved.modelId, reasoningEffort: saved.reasoningEffort } : null };
  }

  async saveSettings(userId: string, brain: CanvasAgentBrain): Promise<CanvasAgentSettings> {
    await this.resolveProfile(userId, brain, false);
    await this.prisma.agentProviderSetting.upsert({ where: { userId }, update: { canvasAgentBrain: json(brain) }, create: { userId, canvasAgentBrain: json(brain) } });
    return { brain };
  }

  async list(userId: string, projectId: string, canvasId: string) {
    await this.canvas.getById(userId, projectId, canvasId);
    const sessions = await this.prisma.canvasAgentSession.findMany({ where: { userId, canvasId }, orderBy: { updatedAt: 'desc' }, take: 50 });
    return Promise.all(sessions.map(session => this.get(userId, session.id)));
  }

  async get(userId: string, sessionId: string): Promise<CanvasAgentSessionDto> {
    const session = await this.prisma.canvasAgentSession.findFirst({
      where: { id: sessionId, userId, canvas: { deletedAt: null, project: { userId, deletedAt: null } } },
      include: { canvas: { select: { projectId: true } }, threads: true, questions: { where: { status: 'PENDING' }, orderBy: { createdAt: 'asc' } }, events: { where: { type: 'user.message' }, orderBy: { id: 'asc' }, take: 1, select: { data: true } } },
    });
    if (!session) throw new DomainError('CANVAS_AGENT_NOT_FOUND', 'Agent 会话不存在', HttpStatus.NOT_FOUND);
    return {
      id: session.id, title: session.title ?? this.firstQuestionTitle(session.events[0]?.data), canvasId: session.canvasId, projectId: session.canvas.projectId, status: session.status,
      brain: canvasAgentBrainSchema.parse(session.brain), createdAt: session.createdAt.toISOString(), updatedAt: session.updatedAt.toISOString(),
      threads: session.threads.map(thread => ({ id: thread.id, parentThreadId: thread.parentThreadId, name: thread.name, status: thread.status })),
      questions: session.questions.map(question => ({ id: question.id, threadId: question.threadId, status: question.status, questions: (question.payload as unknown as ToolRequestUserInputParams).questions })),
    };
  }

  async events(userId: string, sessionId: string, after = 0): Promise<CanvasAgentEventDto[]> {
    await this.get(userId, sessionId);
    const events = await this.prisma.canvasAgentEvent.findMany({ where: { sessionId, id: { gt: after } }, orderBy: { id: 'asc' }, take: 200 });
    return events.map(event => ({ id: event.id, type: event.type, threadId: event.threadId, data: event.data as Record<string, unknown>, createdAt: event.createdAt.toISOString() }));
  }

  async message(userId: string, sessionId: string, input: { text: string; selectedNodeIds: string[] }) {
    const session = await this.get(userId, sessionId);
    if (session.questions.length) throw new DomainError('CANVAS_AGENT_AWAITING_ANSWER', '请先回答当前问题，或新建会话', HttpStatus.CONFLICT);
    if (session.status === 'RUNNING' || this.starting.has(sessionId)) throw new DomainError('CANVAS_AGENT_BUSY', 'Agent 正在工作，可以停止后补充要求', HttpStatus.CONFLICT);
    const canvas = await this.canvas.getById(userId, session.projectId, session.canvasId);
    const references = [...new Set([...input.text.matchAll(/\{\{node:([^{}]+)\}\}/g)].map(match => match[1]!))].map(nodeId => {
      const node = canvas.graph.nodes.find(node => node.id === nodeId);
      if (!node) throw new DomainError('CANVAS_REFERENCE_NOT_FOUND', '引用的节点已删除，请更新任务中的节点引用');
      return { nodeId, name: node.name };
    });
    await this.begin(userId, sessionId, input.text, [...new Set([...input.selectedNodeIds, ...references.map(ref => ref.nodeId)])], true, references);
    return this.get(userId, sessionId);
  }

  async resume(userId: string, sessionId: string) {
    const session = await this.get(userId, sessionId);
    if (session.questions.length) return session;
    if (session.status === 'RUNNING') return session;
    const saved = await this.prisma.canvasAgentSession.findUniqueOrThrow({ where: { id: sessionId } });
    const answers = await this.prisma.canvasAgentQuestion.findMany({ where: { sessionId, status: 'ANSWERED' }, orderBy: { createdAt: 'asc' } });
    const context = answers.map(answer => ({ questions: (answer.payload as unknown as ToolRequestUserInputParams).questions, answers: answer.answers }));
    await this.begin(userId, sessionId, '继续当前任务。先检查当前画布，沿用以下用户实际回答；不要把未选选项当作答案。\n' + JSON.stringify(context), saved.selection as string[], false);
    return this.get(userId, sessionId);
  }

  async stop(userId: string, sessionId: string) {
    await this.get(userId, sessionId);
    await this.prisma.$transaction(async transaction => {
      await transaction.canvasAgentSession.update({ where: { id: sessionId }, data: { status: 'STOPPED', epoch: { increment: 1 } } });
      await transaction.canvasAgentEvent.create({ data: { sessionId, type: 'status', data: { status: 'STOPPED' } } });
    });
    await this.interruptThreads(sessionId);
    for (const [id, question] of this.questions) if (question.sessionId === sessionId) { question.reject(new Error('用户已停止任务')); this.questions.delete(id); }
    this.release(sessionId);
    return this.get(userId, sessionId);
  }

  async answer(userId: string, sessionId: string, questionId: string, input: ToolRequestUserInputResponse) {
    await this.get(userId, sessionId);
    const question = await this.prisma.canvasAgentQuestion.findFirst({ where: { id: questionId, sessionId } });
    if (!question) throw new DomainError('CANVAS_QUESTION_NOT_FOUND', '问题不存在', HttpStatus.NOT_FOUND);
    if (question.status === 'ANSWERED') {
      if (JSON.stringify(question.answers) !== JSON.stringify(input)) throw new DomainError('CANVAS_QUESTION_ANSWERED', '问题已经回答', HttpStatus.CONFLICT);
      return this.get(userId, sessionId);
    }
    const payload = question.payload as unknown as ToolRequestUserInputParams;
    this.validateAnswer(payload, input);
    await this.prisma.$transaction(async transaction => {
      // Take the same session row lock as canvas_apply before changing any waiting state.
      await transaction.canvasAgentSession.update({ where: { id: sessionId }, data: { updatedAt: new Date() } });
      const updated = await transaction.canvasAgentQuestion.updateMany({ where: { id: questionId, status: 'PENDING' }, data: { status: 'ANSWERED', answers: json(input) } });
      if (!updated.count) throw new DomainError('CANVAS_QUESTION_ANSWERED', '问题已经回答', HttpStatus.CONFLICT);
      const pending = await transaction.canvasAgentQuestion.count({ where: { sessionId, status: 'PENDING' } });
      if (!pending) await transaction.canvasAgentSession.updateMany({ where: { id: sessionId, status: 'WAITING' }, data: { status: 'RUNNING' } });
      await transaction.canvasAgentEvent.create({ data: { sessionId, threadId: question.threadId, type: 'answer', data: json({ questionId, answers: Object.fromEntries(payload.questions.map(item => [item.id, item.isSecret ? { answers: ['已填写'] } : input.answers[item.id]])) }) } });
    });
    const waiter = this.questions.get(questionId);
    const current = await this.prisma.canvasAgentSession.findUniqueOrThrow({ where: { id: sessionId } });
    if (waiter && current.status !== 'STOPPED') { this.questions.delete(questionId); waiter.resolve(input); }
    else {
      const pending = await this.prisma.canvasAgentQuestion.count({ where: { sessionId, status: 'PENDING' } });
      if (!pending && current.status !== 'STOPPED') {
        await this.interruptThreads(sessionId);
        this.release(sessionId);
        await this.prisma.canvasAgentSession.update({ where: { id: sessionId }, data: { status: 'PAUSED' } });
        await this.resume(userId, sessionId);
      }
    }
    return this.get(userId, sessionId);
  }

  validateAnswer(payload: ToolRequestUserInputParams, input: ToolRequestUserInputResponse): void {
    const expected = new Set(payload.questions.map(question => question.id));
    if (Object.keys(input.answers).some(key => !expected.has(key))) throw new DomainError('CANVAS_ANSWER_INVALID', '回答包含未知问题');
    for (const question of payload.questions) {
      const answers = input.answers[question.id]?.answers;
      if (!answers?.length || answers.some(answer => !answer.trim())) throw new DomainError('CANVAS_ANSWER_REQUIRED', '请回答：' + question.question);
      if (question.options?.length && !question.isOther && answers.some(answer => !question.options!.some(option => option.label === answer))) throw new DomainError('CANVAS_ANSWER_INVALID', '请选择问题提供的选项');
    }
  }

  private async begin(userId: string, sessionId: string, text: string, selectedNodeIds: string[], userMessage: boolean, references: Array<{ nodeId: string; name: string }> = []) {
    if (this.starting.has(sessionId)) throw new DomainError('CANVAS_AGENT_BUSY', 'Agent 正在启动', HttpStatus.CONFLICT);
    this.starting.add(sessionId);
    try {
      const saved = await this.prisma.canvasAgentSession.findUniqueOrThrow({ where: { id: sessionId } });
      const dto = await this.get(userId, sessionId);
      const brain = canvasAgentBrainSchema.parse(saved.brain);
      const resolved = await this.resolveProfile(userId, brain);
      const release = await this.runtime.retain(userId, resolved.profile);
      const client = await this.runtime.withClient(userId, async client => client, resolved.profile);
      this.subscribe(client);
      const session = await this.prisma.$transaction(async transaction => {
        const claim = await transaction.canvasAgentSession.updateMany({ where: { id: sessionId, epoch: saved.epoch, status: { notIn: ['RUNNING', 'WAITING'] } }, data: { epoch: { increment: 1 }, status: 'RUNNING', selection: selectedNodeIds } });
        if (!claim.count) throw new DomainError('CANVAS_AGENT_BUSY', '会话状态已改变，请刷新后重试', HttpStatus.CONFLICT);
        await transaction.canvasAgentThread.updateMany({ where: { sessionId }, data: { status: 'INTERRUPTED', turnId: null } });
        if (userMessage) await transaction.canvasAgentEvent.create({ data: { sessionId, type: 'user.message', data: { text, references } } });
        await transaction.canvasAgentEvent.create({ data: { sessionId, type: 'status', data: { status: 'RUNNING' } } });
        return transaction.canvasAgentSession.findUniqueOrThrow({ where: { id: sessionId } });
      }).catch(error => { release(); throw error; });
      this.release(sessionId);
      const live: LiveSession = { sessionId, userId, projectId: dto.projectId, canvasId: dto.canvasId, epoch: session.epoch, brain, selectedNodeIds, supportsVision: resolved.supportsVision, client, profile: resolved.profile, release };
      this.live.set(sessionId, live);
      const config: Record<string, JsonValue> = {
        'agents.default_subagent_model': brain.modelId,
        'agents.default_subagent_reasoning_effort': brain.reasoningEffort,
        'model_reasoning_effort': brain.reasoningEffort,
        'features.multi_agent_v2.multi_agent_mode_hint_text': canvasAgentDelegationInstructions,
      };
      let threadId = session.rootThreadId;
      if (threadId) {
        // Loaded threads ignore resume overrides. Unload this inactive thread
        // first, then replace its base instructions without losing history.
        await client.request('thread/unsubscribe', { threadId });
        await client.request('thread/resume', { threadId, model: brain.modelId, modelProvider: resolved.profile.type === 'responses' ? 'uvb_text' : 'openai', config, baseInstructions: canvasAgentInstructions, excludeTurns: true }, 60_000);
      } else {
        const params: ThreadStartParams = {
          model: brain.modelId, modelProvider: resolved.profile.type === 'responses' ? 'uvb_text' : 'openai',
          allowProviderModelFallback: false, config, approvalPolicy: 'never', sandbox: 'read-only',
          baseInstructions: canvasAgentInstructions,
          ephemeral: false, historyMode: 'paginated', environments: [], runtimeWorkspaceRoots: [],
          dynamicTools: canvasAgentToolDefinitions(),
        };
        const started = await client.request<ThreadStartResponse>('thread/start', params, 60_000);
        threadId = started.thread.id;
        await this.prisma.canvasAgentSession.update({ where: { id: sessionId }, data: { rootThreadId: threadId } });
      }
      await this.registerThread(live, threadId, null, '主智能体');
      const state = await this.prisma.canvasAgentSession.findUniqueOrThrow({ where: { id: sessionId } });
      if (state.epoch !== live.epoch || state.status !== 'RUNNING') { this.release(sessionId); return; }
      if (!session.title) this.nameSession(live);
      const selectionText = selectedNodeIds.length ? '\n当前选中节点 ID：' + selectedNodeIds.join(', ') : '\n当前未选中节点。';
      const started = await client.request<TurnStartResponse>('turn/start', { threadId, model: brain.modelId, effort: brain.reasoningEffort, input: [{ type: 'text', text: text + selectionText, text_elements: [] }], environments: [], runtimeWorkspaceRoots: [] }, 60_000);
      const active = await this.prisma.canvasAgentSession.findUniqueOrThrow({ where: { id: sessionId } });
      if (active.epoch !== live.epoch || !['RUNNING', 'WAITING'].includes(active.status)) {
        await client.request('turn/interrupt', { threadId, turnId: started.turn.id }).catch(() => undefined);
        return;
      }
      // turn/started and even turn/completed can arrive before this RPC response.
      await this.prisma.canvasAgentThread.updateMany({ where: { id: threadId, turnId: null }, data: { turnId: started.turn.id, status: 'RUNNING' } });
    } catch (error) {
      await this.prisma.canvasAgentSession.updateMany({ where: { id: sessionId, status: 'RUNNING' }, data: { status: 'FAILED' } });
      await this.event(sessionId, null, 'error', { message: textError(error) });
      this.release(sessionId);
      throw error;
    } finally { this.starting.delete(sessionId); }
  }

  private firstQuestionTitle(data: unknown): string {
    return [...this.firstQuestionText(data).replace(/\s+/g, ' ').trim()].slice(0, 40).join('') || '新对话';
  }

  private firstQuestionText(data: unknown): string {
    const question = object(data);
    const references = (question.references ?? []) as Array<{ nodeId: string; name: string }>;
    return String(question.text ?? '').replace(/\{\{node:([^{}]+)\}\}/g, (_, id: string) => '@' + (references.find(ref => ref.nodeId === id)?.name ?? '画布节点'));
  }

  private nameSession(live: LiveSession) {
    if (this.naming.has(live.sessionId)) return;
    const controller = new AbortController();
    const done = (async () => {
      const first = await this.prisma.canvasAgentEvent.findFirst({ where: { sessionId: live.sessionId, type: 'user.message' }, orderBy: { id: 'asc' } });
      if (!first) return;
      const title = await this.runtime.withClient(live.userId, client => generateCanvasAgentTitle(client, live.brain, this.firstQuestionText(first.data), controller.signal), live.profile);
      if (controller.signal.aborted) return;
      await this.prisma.$transaction(async transaction => {
        const updated = await transaction.canvasAgentSession.updateMany({ where: { id: live.sessionId, title: null }, data: { title } });
        if (updated.count) await transaction.canvasAgentEvent.create({ data: { sessionId: live.sessionId, type: 'session.named', data: { title } } });
      });
    })().catch(error => { if (!controller.signal.aborted) this.logger.warn('会话命名失败，暂用首条消息：' + textError(error)); })
      .finally(() => this.naming.delete(live.sessionId));
    this.naming.set(live.sessionId, { controller, done });
  }

  private async resolveProfile(userId: string, brain: CanvasAgentBrain, requireLogin = true): Promise<{ profile: CodexRuntimeProfile; supportsVision: boolean }> {
    const settings = await this.prisma.agentProviderSetting.findUnique({ where: { userId } });
    if (brain.provider === 'codex') {
      if (requireLogin && (await this.codex.getStatus(userId)).state !== 'CONNECTED') throw new DomainError('CODEX_LOGIN_REQUIRED', '请先在系统设置的智能体配置中登录 Codex');
      const model = (await this.codex.models(userId)).find(model => model.id === brain.modelId);
      if (!model || !model.supportedReasoningEfforts.some(effort => effort.effort === brain.reasoningEffort)) throw new DomainError('CODEX_MODEL_UNAVAILABLE', '所选 Codex 模型或推理强度不可用');
      return { profile: { type: 'chatgpt', proxyUrl: settings?.proxyUrl ?? null }, supportsVision: model.inputModalities?.includes('image') ?? false };
    }
    const config = await this.prisma.textProviderConfig.findFirst({ where: { id: brain.providerConfigId ?? '', userId, kind: 'deepseek' } });
    if (!config) throw new DomainError('DEEPSEEK_CONFIG_REQUIRED', '请先在系统设置中配置 DeepSeek');
    const models = [...new Set([...(config.discoveredModels as string[]), ...(config.manualModels as string[])])];
    if (!models.includes(brain.modelId)) throw new DomainError('DEEPSEEK_MODEL_UNAVAILABLE', '所选 DeepSeek 模型不可用，请刷新模型列表');
    if (!['low', 'high', 'max'].includes(brain.reasoningEffort)) throw new DomainError('DEEPSEEK_EFFORT_UNAVAILABLE', 'DeepSeek 推理强度请选择 low、high 或 max');
    const connection = this.textProviders.connection(config);
    return {
      profile: { type: 'responses', id: config.id, name: config.name, baseUrl: connection.baseUrl.replace(/\/v1\/?$/, ''), apiKey: connection.apiKey, proxyUrl: settings?.proxyUrl ?? null,
        models: models.map(id => ({ id, displayName: id, efforts: ['low', 'high', 'max'], contextWindow: 1_048_576, supportsVision: (config.visionModelIds as string[]).includes(id) })) },
      supportsVision: (config.visionModelIds as string[]).includes(brain.modelId),
    };
  }

  private subscribe(client: CodexAppServerClient) {
    if (this.clients.has(client)) return;
    const state = { queue: Promise.resolve() };
    this.clients.set(client, state);
    client.onNotification((method, params) => {
      state.queue = state.queue.then(() => this.notification(client, method, params)).catch(async error => {
        for (const live of this.live.values()) if (live.client === client) await this.event(live.sessionId, null, 'error', { message: textError(error) });
      });
    });
    client.setRequestHandler(async (method, params, requestId) => {
      await state.queue;
      if (method === 'item/tool/requestUserInput') return this.ask(client, params as ToolRequestUserInputParams, requestId);
      if (method === 'item/tool/call') return this.callTool(client, params as DynamicToolCallParams);
      throw new Error('当前 Agent 不支持此请求：' + method);
    });
    client.onClose(reason => {
      void state.queue.then(async () => {
        for (const [sessionId, live] of [...this.live]) if (live.client === client) {
          await this.prisma.canvasAgentSession.updateMany({ where: { id: sessionId, epoch: live.epoch, status: 'RUNNING' }, data: { status: 'PAUSED' } });
          await this.event(sessionId, null, 'status', { status: 'PAUSED', message: reason.message });
          for (const [id, waiter] of this.questions) if (waiter.sessionId === sessionId) { waiter.reject(reason); this.questions.delete(id); }
          this.release(sessionId);
        }
      }).catch(() => undefined);
    });
  }

  private async binding(client: CodexAppServerClient, threadId: string): Promise<LiveSession> {
    let binding = this.threads.get(threadId);
    if (!binding) {
      const response = await client.request<ThreadReadResponse>('thread/read', { threadId, includeTurns: false });
      const parent = response.thread.parentThreadId;
      if (parent && parent !== threadId) {
        const live = await this.binding(client, parent);
        await this.registerThread(live, threadId, parent, response.thread.name ?? null);
        binding = this.threads.get(threadId);
      }
    }
    const live = binding ? this.live.get(binding.sessionId) : undefined;
    if (!live || live.client !== client || binding!.epoch !== live.epoch) throw new Error('此智能体所属任务已停止或尚未恢复');
    const configured = await client.request<ThreadReadResponse>('thread/read', { threadId, includeTurns: false });
    const expectedProvider = live.profile.type === 'responses' ? 'uvb_text' : 'openai';
    if (configured.thread.modelProvider !== expectedProvider || configured.thread.model !== live.brain.modelId
      || (configured.thread.reasoningEffort && configured.thread.reasoningEffort !== live.brain.reasoningEffort)) {
      await this.interruptThread(client, threadId);
      throw new Error('主智能体与子智能体必须继承当前会话的供应商、模型和推理强度');
    }
    return live;
  }

  private async registerThread(live: LiveSession, threadId: string, parentThreadId: string | null, name: string | null) {
    const fresh = this.threads.get(threadId)?.epoch !== live.epoch;
    this.threads.set(threadId, { sessionId: live.sessionId, epoch: live.epoch });
    await this.prisma.canvasAgentThread.upsert({
      where: { id: threadId }, create: { id: threadId, sessionId: live.sessionId, parentThreadId, name },
      update: { parentThreadId, ...(name ? { name } : {}) },
    });
    if (parentThreadId && fresh) {
      // Native v2 emits subAgentActivity on the parent. Resume attaches the
      // child event listener; thread/read alone does not subscribe to it.
      const snapshot = await live.client.request<ThreadResumeResponse>('thread/resume', {
        threadId, excludeTurns: true, initialTurnsPage: { limit: 1, sortDirection: 'desc', itemsView: 'full' },
      });
      const turn = snapshot.initialTurnsPage?.data[0];
      const status = !turn || turn.status === 'inProgress' ? 'RUNNING' : turn.status === 'failed' ? 'FAILED' : turn.status === 'interrupted' ? 'INTERRUPTED' : 'DONE';
      await this.prisma.canvasAgentThread.update({ where: { id: threadId }, data: { status, turnId: turn?.id ?? null } });
      for (const item of turn?.items ?? []) if (item.type === 'agentMessage') await this.event(live.sessionId, threadId, 'message', { itemId: item.id, text: item.text });
      for (const item of turn?.items ?? []) if (item.type === 'userMessage') await this.event(live.sessionId, threadId, 'thread.task', { itemId: item.id, text: item.content.flatMap(part => part.type === 'text' ? [part.text] : []).join('\n') });
      await this.event(live.sessionId, threadId, 'thread.status', { status });
    }
  }

  private async activeStage(sessionId: string, threadId: string, turnId: unknown) {
    if (typeof turnId !== 'string') return undefined;
    const latest = await this.prisma.canvasAgentEvent.findFirst({ where: { sessionId, threadId, type: 'plan.updated' }, orderBy: { id: 'desc' } });
    const plan = latest?.data as unknown as TurnPlanUpdatedNotification | undefined;
    if (!plan || plan.turnId !== turnId) return undefined;
    const index = plan.plan.findIndex(step => step.status === 'inProgress');
    return index < 0 ? undefined : { id: turnId + ':' + index, name: plan.plan[index]!.step };
  }

  private async callTool(client: CodexAppServerClient, params: DynamicToolCallParams) {
    const live = await this.binding(client, params.threadId);
    const thread = await this.prisma.canvasAgentThread.findUnique({ where: { id: params.threadId } });
    const session = await this.prisma.canvasAgentSession.findUniqueOrThrow({ where: { id: live.sessionId } });
    if (session.epoch !== live.epoch || ['STOPPED', 'PAUSED', 'FAILED'].includes(session.status) || (thread?.turnId && thread.turnId !== params.turnId)) {
      return { success: false, contentItems: [{ type: 'inputText', text: '此调用来自已停止的任务，请等待用户继续。' }] };
    }
    const startedAt = Date.now();
    const stage = await this.activeStage(live.sessionId, params.threadId, params.turnId);
    await this.event(live.sessionId, params.threadId, 'tool.started', { tool: params.tool, callId: params.callId, arguments: params.arguments, ...(stage ? { stage } : {}) });
    try {
      const result = await this.tools.call(params.tool, params.arguments, { ...live, threadId: params.threadId, callId: params.callId });
      const content = result.contentItems.find(item => item.type === 'inputText');
      const payload = ['canvas_apply', 'music_add_to_canvas'].includes(params.tool) && content?.type === 'inputText' ? JSON.parse(content.text) : undefined;
      const summary = params.tool === 'music_add_to_canvas' ? payload?.changeSet : payload;
      const output = result.contentItems.map(item => item.type === 'inputText' ? { type: 'text', text: item.text } : { type: 'image', text: '图片已提供给模型' });
      await this.event(live.sessionId, params.threadId, 'tool.completed', { tool: params.tool, callId: params.callId, success: result.success, durationMs: Date.now() - startedAt, output, ...(summary ? { changeSet: summary } : {}) });
      return result;
    } catch (error) {
      const failure = { message: textError(error), ...(error instanceof DomainError ? { code: error.code, details: error.details } : {}) };
      await this.event(live.sessionId, params.threadId, 'tool.completed', { tool: params.tool, callId: params.callId, success: false, durationMs: Date.now() - startedAt, ...failure });
      return { success: false, contentItems: [{ type: 'inputText', text: JSON.stringify(failure) }] };
    }
  }

  private async ask(client: CodexAppServerClient, params: ToolRequestUserInputParams, requestId: unknown): Promise<ToolRequestUserInputResponse> {
    const live = await this.binding(client, params.threadId);
    const question = await this.prisma.$transaction(async transaction => {
      const thread = await transaction.canvasAgentThread.findUnique({ where: { id: params.threadId } });
      if (!thread?.turnId || thread.turnId !== params.turnId) throw new Error('提问来自已经结束的轮次');
      const claim = await transaction.canvasAgentSession.updateMany({ where: { id: live.sessionId, epoch: live.epoch, status: { in: ['RUNNING', 'WAITING'] } }, data: { status: 'WAITING' } });
      if (!claim.count) throw new Error('任务已停止');
      const question = await transaction.canvasAgentQuestion.upsert({
        where: { sessionId_itemId: { sessionId: live.sessionId, itemId: params.itemId } }, update: {},
        create: { sessionId: live.sessionId, threadId: params.threadId, itemId: params.itemId, epoch: live.epoch, payload: json(params) },
      });
      if (question.status === 'ANSWERED') {
        const pending = await transaction.canvasAgentQuestion.count({ where: { sessionId: live.sessionId, status: 'PENDING' } });
        if (!pending) await transaction.canvasAgentSession.update({ where: { id: live.sessionId }, data: { status: 'RUNNING' } });
        return question;
      }
      await transaction.canvasAgentEvent.create({ data: { sessionId: live.sessionId, threadId: params.threadId, type: 'question', data: { questionId: question.id } } });
      return question;
    });
    if (question.status === 'ANSWERED') return question.answers as unknown as ToolRequestUserInputResponse;
    return new Promise((resolve, reject) => { this.questions.set(question.id, { sessionId: live.sessionId, client, requestId, resolve, reject }); });
  }

  private async notification(client: CodexAppServerClient, method: string, value: unknown) {
    const params = object(value);
    if (method === 'serverRequest/resolved') {
      for (const [id, waiter] of this.questions) if (waiter.client === client && waiter.requestId === params.requestId) {
        this.questions.delete(id);
        waiter.reject(new Error('原生提问请求已结束，等待用户回答后恢复会话'));
      }
      return;
    }
    if (method === 'thread/started') {
      const thread = params.thread as Thread | undefined;
      if (thread?.parentThreadId) {
        const parent = this.threads.get(thread.parentThreadId), live = parent ? this.live.get(parent.sessionId) : undefined;
        if (live && parent!.epoch === live.epoch) await this.registerThread(live, thread.id, thread.parentThreadId, thread.name ?? null);
      }
      return;
    }
    const threadId = typeof params.threadId === 'string' ? params.threadId : null;
    if (!threadId) return;
    const mapped = this.threads.get(threadId), live = mapped ? this.live.get(mapped.sessionId) : undefined;
    if (!live || live.client !== client || mapped!.epoch !== live.epoch) return;
    if (method === 'turn/plan/updated') {
      const plan = value as TurnPlanUpdatedNotification;
      await this.event(live.sessionId, threadId, 'plan.updated', { turnId: plan.turnId, explanation: plan.explanation, plan: plan.plan });
    } else if (method === 'turn/started') {
      const turn = object(params.turn);
      await this.prisma.canvasAgentThread.update({ where: { id: threadId }, data: { turnId: String(turn.id), status: 'RUNNING' } });
      await this.event(live.sessionId, threadId, 'thread.status', { status: 'RUNNING' });
    } else if (method === 'item/agentMessage/delta') {
      await this.event(live.sessionId, threadId, 'message.delta', { itemId: params.itemId, text: params.delta });
    } else if (method === 'item/completed' || method === 'item/started') {
      const item = object(params.item);
      if (item.type === 'agentMessage' && method === 'item/completed') await this.event(live.sessionId, threadId, 'message', { itemId: item.id, text: item.text });
      if (item.type === 'plan' && method === 'item/completed') await this.event(live.sessionId, threadId, 'plan', { itemId: item.id, text: item.text });
      if (item.type === 'userMessage' && method === 'item/completed') {
        const thread = await this.prisma.canvasAgentThread.findUnique({ where: { id: threadId } });
        const message = params.item as Extract<ThreadItem, { type: 'userMessage' }>;
        if (thread?.parentThreadId) await this.event(live.sessionId, threadId, 'thread.task', { itemId: item.id, text: message.content.flatMap(part => part.type === 'text' ? [part.text] : []).join('\n') });
      }
      if (item.type === 'subAgentActivity' && method === 'item/started' && typeof item.agentThreadId === 'string') {
        if (this.threads.get(item.agentThreadId)?.epoch !== live.epoch) {
          const target = await client.request<ThreadReadResponse>('thread/read', { threadId: item.agentThreadId, includeTurns: false });
          await this.registerThread(live, item.agentThreadId, target.thread.parentThreadId, typeof item.agentPath === 'string' ? item.agentPath.split('/').at(-1)! : null);
        }
        if (item.kind === 'interrupted' || item.kind === 'completed') {
          await this.prisma.canvasAgentThread.updateMany({ where: { id: item.agentThreadId, status: 'RUNNING' }, data: { status: item.kind === 'completed' ? 'DONE' : 'INTERRUPTED' } });
        }
        const stage = await this.activeStage(live.sessionId, threadId, params.turnId);
        await this.event(live.sessionId, threadId, 'collaboration', { itemId: item.id, kind: item.kind, receiverThreadIds: [item.agentThreadId], ...(stage ? { stage } : {}) });
      }
      if (item.type === 'collabAgentToolCall') {
        const receiverIds = Array.isArray(item.receiverThreadIds) ? item.receiverThreadIds.filter((id): id is string => typeof id === 'string') : [];
        const wrongModel = item.model && item.model !== live.brain.modelId;
        for (const id of receiverIds) if (this.threads.get(id)?.epoch !== live.epoch) await this.registerThread(live, id, threadId, null);
        if (wrongModel) {
          for (const id of receiverIds) await this.interruptThread(client, id);
          await this.event(live.sessionId, threadId, 'error', { message: '子智能体必须使用当前会话的模型，请继承模型后重新分配工作。' });
        }
        const stage = await this.activeStage(live.sessionId, threadId, params.turnId);
        await this.event(live.sessionId, threadId, 'collaboration', { itemId: item.id, tool: item.tool, status: item.status, prompt: item.prompt, receiverThreadIds: receiverIds, agentsStates: item.agentsStates, ...(stage ? { stage } : {}) });
      }
    } else if (method === 'turn/completed') {
      const turn = object(params.turn), status = turn.status === 'failed' ? 'FAILED' : turn.status === 'interrupted' ? 'INTERRUPTED' : 'DONE';
      const updated = await this.prisma.canvasAgentThread.updateMany({ where: { id: threadId, turnId: String(turn.id) }, data: { status } });
      if (!updated.count) return;
      await this.event(live.sessionId, threadId, 'thread.status', { status });
      if (turn.error) await this.event(live.sessionId, threadId, 'error', { message: object(turn.error).message ?? '模型运行失败' });
      const [pending, running] = await Promise.all([
        this.prisma.canvasAgentQuestion.count({ where: { sessionId: live.sessionId, status: 'PENDING' } }),
        this.prisma.canvasAgentThread.count({ where: { sessionId: live.sessionId, status: 'RUNNING' } }),
      ]);
      const next = pending ? 'WAITING' : running ? 'RUNNING' : status === 'FAILED' ? 'FAILED' : 'IDLE';
      await this.prisma.canvasAgentSession.updateMany({ where: { id: live.sessionId, epoch: live.epoch, status: { in: ['RUNNING', 'WAITING'] } }, data: { status: next } });
      await this.event(live.sessionId, null, 'status', { status: next });
      if (!pending && !running) this.release(live.sessionId);
    } else if (method === 'error') {
      await this.event(live.sessionId, threadId, 'error', { message: object(params.error).message ?? 'Codex 运行错误' });
    }
  }

  private async interruptThread(client: CodexAppServerClient, threadId: string) {
    const thread = await this.prisma.canvasAgentThread.findUnique({ where: { id: threadId } });
    if (thread?.turnId) await client.request('turn/interrupt', { threadId, turnId: thread.turnId }).catch(() => undefined);
  }
  private async interruptThreads(sessionId: string) {
    const live = this.live.get(sessionId);
    const threads = await this.prisma.canvasAgentThread.findMany({ where: { sessionId } });
    if (live) await Promise.all(threads.map(thread => this.interruptThread(live.client, thread.id)));
    await this.prisma.canvasAgentThread.updateMany({ where: { sessionId }, data: { status: 'INTERRUPTED', turnId: null } });
  }
  private release(sessionId: string) { const live = this.live.get(sessionId); this.live.delete(sessionId); live?.release(); }
  private async event(sessionId: string, threadId: string | null, type: string, data: Record<string, unknown>) {
    await this.prisma.canvasAgentEvent.create({ data: { sessionId, threadId, type, data: json(data) } });
  }
}
