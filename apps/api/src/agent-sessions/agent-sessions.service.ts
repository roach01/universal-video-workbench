import { HttpStatus, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  canvasGraphSchema,
  canvasOperationBatchSchema,
  generationDefaultsSchema,
  agentQuestionDraftSchema,
   type AgentBrain,
   type AgentEventDto,
   type AgentEventType,
  type AgentQuestion,
  type AgentSessionDto,
  type AgentSessionAnswerInput,
  type AgentSessionMessageInput,
  type CanvasGraph,
  type CreateAgentSessionInput,
  type GenerationDefaults,
} from '@uvb/contracts';
import { z } from 'zod';
import { CodexProviderService } from '../agent-providers/codex-provider.service.js';
import { DomainError } from '../common/domain-error.js';
import {
  CodexAgentRuntime,
  type CodexAgentTurnResult,
  type CodexDynamicToolContext,
} from '../codex/codex-agent-runtime.js';
import type { JsonValue } from '../codex/generated/serde_json/JsonValue.js';
import type { DynamicToolSpec } from '../codex/generated/v2/DynamicToolSpec.js';
import type { CodexRuntimeProfile } from '../codex/codex-runtime.manager.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { SYSTEM_SKILLS, systemSkillVersionById } from '../skills/system-skills.js';
import { TextProviderConfigsService } from '../text-provider-configs/text-provider-configs.service.js';
import { AgentSessionStore, type AgentToolBinding } from './agent-session.store.js';

const emptyToolInputSchema = z.object({}).strict();
const assetSearchInputSchema = z.object({
  query: z.string().trim().max(200).optional(),
  kind: z.enum(['image', 'audio', 'video']).optional(),
  limit: z.number().int().min(1).max(20).default(10),
}).strict();
const finishInputSchema = z.object({ summary: z.string().trim().max(2_000).optional() }).strict();
const sessionTitleInputSchema = z.object({ title: z.string().trim().min(1).max(80) }).strict();

interface AgentSelection {
  brainType: 'codex' | 'text';
  textProviderConfigId: string | null;
  modelId: string;
  reasoningEffort: string;
  runtimeProfile: CodexRuntimeProfile;
}

interface AgentContextSnapshot {
  canvas: { revision: number; graph: CanvasGraph };
  assets: Array<{ id: string; name: string; kind: string; mimeType: string }>;
  skills: Array<{ name: string; description: string; versionId: string; version: string }>;
  generationDefaults: GenerationDefaults;
  textProviders: Array<{ id: string; name: string; kind: string; models: string[] }>;
  comfyUiConfigs: Array<{ id: string; name: string }>;
}

interface AgentReferencedNode {
  id: string;
  name: string;
  type: string;
  config: unknown;
  resultSnapshot: unknown;
}

const responsesDirectorToolNames: Record<string, string> = {
  canvas_inspect: 'canvas.inspect',
  canvas_apply: 'canvas.apply',
  canvas_validate: 'canvas.validate',
  canvas_finish: 'canvas.finish',
  assets_search: 'assets.search',
  user_ask: 'user.ask',
  session_set_title: 'session.set_title',
};

interface DirectorControl {
  finishRequested: boolean;
  titleSet: boolean;
  warnings: string[];
}

interface AgentQuestionResult {
  questionId: string;
  kind: 'option' | 'text';
  answer: string;
  selectedOption: { label: string; description: string } | null;
}

interface PendingAgentQuestion {
  binding: AgentToolBinding;
  question: AgentQuestion;
  resolve: (result: AgentQuestionResult) => void;
  reject: (error: unknown) => void;
}

@Injectable()
export class AgentSessionsService {
  private readonly pendingQuestions = new Map<string, PendingAgentQuestion>();

  constructor(
    private readonly store: AgentSessionStore,
    private readonly runtime: CodexAgentRuntime,
    private readonly providers: CodexProviderService,
    private readonly textProviders: TextProviderConfigsService,
    private readonly prisma: PrismaService,
  ) {}

  async start(userId: string, projectId: string, input: CreateAgentSessionInput): Promise<AgentSessionDto> {
    const referencedNodes = await this.projectReferencedNodes(userId, projectId, input.referencedNodeIds);
    const selection = await this.resolveSelection(userId, input.brain);
    const session = await this.store.create(userId, projectId, {
      prompt: input.prompt,
      brainType: selection.brainType,
      textProviderConfigId: selection.textProviderConfigId,
      modelId: selection.modelId,
      reasoningEffort: selection.reasoningEffort,
    });
    queueMicrotask(() => { void this.execute(userId, session.id, selection, referencedNodes); });
    return session;
  }

  get(userId: string, sessionId: string): Promise<AgentSessionDto> {
    return this.store.get(userId, sessionId);
  }

  getActive(userId: string, projectId: string): Promise<AgentSessionDto | null> {
    return this.store.getActive(userId, projectId);
  }

  list(userId: string, projectId: string): Promise<AgentSessionDto[]> {
    return this.store.list(userId, projectId);
  }

  events(userId: string, sessionId: string, after = 0): Promise<AgentEventDto[]> {
    return this.store.listEvents(userId, sessionId, after);
  }

  undo(userId: string, sessionId: string) {
    return this.store.undo(userId, sessionId);
  }

  async stop(userId: string, sessionId: string): Promise<AgentSessionDto> {
    const stopping = await this.store.beginStop(userId, sessionId);
    if (stopping.session.status !== 'STOPPING') return stopping.session;
    this.cancelPendingQuestion(sessionId, 'Agent 已停止，待回答问题已取消');
    await Promise.allSettled(stopping.threadIds.map((threadId) => this.runtime.interrupt(userId, threadId)));
    const stopped = await this.store.finishStop(userId, sessionId);
    await Promise.allSettled(stopping.threadIds.map((threadId) => this.runtime.forgetThread(userId, threadId)));
    return stopped;
  }

  async message(userId: string, sessionId: string, input: AgentSessionMessageInput): Promise<void> {
    const session = await this.store.getRecord(userId, sessionId);
    if (!session.directorThreadId || !['RUNNING', 'REVIEWING'].includes(session.status)) {
      throw new DomainError('AGENT_SESSION_NOT_STEERABLE', 'Director 当前不可接收消息', HttpStatus.CONFLICT);
    }
    const referencedNodes = await this.sessionReferencedNodes(userId, sessionId, input.referencedNodeIds);
    const modelMessage = referencedNodes.length ? JSON.stringify({ message: input.message, referencedNodes }) : input.message;
    const steered = await this.runtime.steer(userId, session.directorThreadId, modelMessage);
    if (!steered) throw new DomainError('AGENT_SESSION_NOT_STEERABLE', 'Director 当前没有活动 Turn', HttpStatus.CONFLICT);
    await this.store.appendSessionEvent(userId, sessionId, session.lease, 'agent.message', {
      role: 'user',
      text: input.message,
      referencedNodeIds: input.referencedNodeIds,
      referencedNodes: referencedNodes.map(({ id, name, type }) => ({ id, name, type })),
    });
  }

  async answer(userId: string, sessionId: string, input: AgentSessionAnswerInput): Promise<void> {
    const pending = this.pendingQuestions.get(sessionId);
    if (!pending || pending.binding.userId !== userId || pending.question.id !== input.questionId) {
      throw new DomainError('AGENT_QUESTION_NOT_PENDING', '该问题已不在等待回答', HttpStatus.CONFLICT);
    }

    let result: AgentQuestionResult;
    if (input.kind === 'option') {
      const option = pending.question.options.find((candidate) => candidate.id === input.optionId);
      if (!option) throw new DomainError('AGENT_QUESTION_OPTION_INVALID', '所选选项不属于该问题', HttpStatus.UNPROCESSABLE_ENTITY);
      result = {
        questionId: pending.question.id,
        kind: 'option',
        answer: option.label,
        selectedOption: { label: option.label, description: option.description },
      };
    } else {
      result = { questionId: pending.question.id, kind: 'text', answer: input.text, selectedOption: null };
    }

    this.pendingQuestions.delete(sessionId);
    try {
      await this.store.appendSessionEvent(userId, sessionId, pending.binding.lease, 'user.answer', {
        questionId: result.questionId,
        kind: result.kind,
        answer: result.answer,
        ...(input.kind === 'option' ? { optionId: input.optionId } : {}),
      });
    } catch (error) {
      pending.reject(error);
      throw error;
    }
    pending.resolve(result);
  }

  private async execute(userId: string, sessionId: string, selection: AgentSelection, referencedNodes: AgentReferencedNode[]): Promise<void> {
    let directorThreadId = '';
    let lease = 1;
    try {
      const record = await this.store.getRecord(userId, sessionId);
      lease = record.lease;
      await this.store.transition(userId, sessionId, lease, ['QUEUED'], 'PLANNING');
      await this.store.appendSessionEvent(userId, sessionId, lease, 'agent.progress', {
        role: 'orchestrator', state: 'context', message: '正在读取画布、素材、Skills 与模型配置',
      });
      const context = await this.contextSnapshot(userId, sessionId);
      await this.store.appendSessionEvent(userId, sessionId, lease, 'agent.progress', {
        role: 'orchestrator', state: 'ready', message: '上下文快照已准备，正在启动 Director',
      });
      const control: DirectorControl = { finishRequested: false, titleSet: false, warnings: [] };
      const handler = (name: string, args: JsonValue, toolContext: CodexDynamicToolContext) => {
        if (!directorThreadId || toolContext.threadId !== directorThreadId) {
          throw new DomainError('AGENT_TOOL_FORBIDDEN', '动态工具线程未登记', HttpStatus.FORBIDDEN);
        }
        return this.handleDirectorTool(
          { userId, sessionId, threadId: directorThreadId, lease },
          responsesDirectorToolNames[name] ?? name,
          args,
          toolContext,
          control,
        );
      };
      directorThreadId = await this.runtime.startThread({
        userId,
        modelId: selection.modelId,
        reasoningEffort: selection.reasoningEffort,
        baseInstructions: this.directorInstructions(selection.runtimeProfile.type),
        runtimeProfile: selection.runtimeProfile,
        dynamicTools: this.directorTools(selection.runtimeProfile.type),
        toolHandler: handler,
        onCollaborationEvent: (event) => this.store.appendSessionEvent(
          userId,
          sessionId,
          lease,
          event.type as AgentEventType,
          this.toInputJson(event.payload),
        ),
      });
      await this.store.registerThread(userId, sessionId, lease, 'director', directorThreadId, {
        parentRole: 'orchestrator',
        task: '理解需求、按需委派只读子 Agent，并渐进修改画布',
        modelId: selection.modelId,
        reasoningEffort: selection.reasoningEffort,
        input: this.toInputJson({
          request: record.prompt,
          canvasRevision: context.canvas.revision,
          referencedNodes: referencedNodes.map(({ id, name, type }) => ({ id, name, type })),
        }),
      });
      await this.store.transition(userId, sessionId, lease, ['PLANNING'], 'RUNNING');
      await this.store.appendSessionEvent(userId, sessionId, lease, 'agent.progress', {
        role: 'director', state: 'starting', message: 'Director 已接管任务；它将自行决定是否委派子 Agent',
      });

      let nextMessage = this.directorPrompt(record.prompt, context, referencedNodes, selection.runtimeProfile.type);
      for (let attempt = 0; attempt < 3 && !control.finishRequested; attempt += 1) {
        const turn = await this.runAgentTurn(userId, sessionId, lease, 'director', directorThreadId, nextMessage);
        await this.runtime.flushCollaborationEvents(userId, directorThreadId);
        this.assertCompleted(turn, 'DIRECTOR_TURN_FAILED');
        nextMessage = `你尚未调用 ${this.finishToolName(selection.runtimeProfile.type)}。继续处理任务；如果需要专门分析，由你自行编写任务并委派只读子 Agent。画布结构完成后调用完成工具。`;
      }
      if (!control.finishRequested) throw new DomainError('DIRECTOR_DID_NOT_FINISH', 'Director 未调用 canvas.finish');
      await this.store.complete(userId, sessionId, lease, [...new Set(control.warnings)]);
    } catch (error) {
      const code = error instanceof DomainError ? error.code : 'AGENT_SESSION_FAILED';
      const message = error instanceof Error ? error.message : 'Agent Session 执行失败';
      await this.store.fail(userId, sessionId, lease, code, message).catch(() => undefined);
    } finally {
      this.cancelPendingQuestion(sessionId, 'Agent Session 已结束，待回答问题已取消');
      if (directorThreadId) await this.runtime.forgetThreadTree(userId, directorThreadId).catch(() => undefined);
    }
  }

  private async runAgentTurn(
    userId: string,
    sessionId: string,
    lease: number,
    role: 'director',
    threadId: string,
    message: string,
  ): Promise<CodexAgentTurnResult> {
    let eventQueue = Promise.resolve();
    let receivedFirstDelta = false;
    const startedAt = Date.now();
    await this.store.appendSessionEvent(userId, sessionId, lease, 'agent.progress', {
      role,
      state: 'thinking',
      message: this.agentProgressMessage(),
    });
    try {
      const turn = await this.runtime.runTurn({
        userId,
        threadId,
        message,
        firstActivityTimeoutMs: 90_000,
        timeoutMs: 15 * 60_000,
        onDelta: (delta, channel) => {
          const firstDelta = !receivedFirstDelta;
          receivedFirstDelta = true;
          eventQueue = eventQueue
            .then(() => firstDelta
              ? this.store.appendSessionEvent(userId, sessionId, lease, 'agent.progress', {
                role, state: 'streaming', message: `${this.roleDisplayName()} 已开始返回内容`,
              })
              : undefined)
            .then(() => this.store.appendSessionEvent(userId, sessionId, lease, 'agent.text.delta', { role, delta, channel }))
            .catch(() => undefined);
          return eventQueue;
        },
      });
      await eventQueue;
      await this.store.appendSessionEvent(userId, sessionId, lease, 'agent.completed', {
        role,
        status: turn.status,
        turnId: turn.turnId,
        durationMs: Date.now() - startedAt,
        outputFormat: 'markdown',
        output: turn.text,
      }).catch(() => undefined);
      return turn;
    } catch (error) {
      await eventQueue;
      await this.store.appendSessionEvent(userId, sessionId, lease, 'agent.failed', {
        role,
        durationMs: Date.now() - startedAt,
        message: error instanceof Error ? error.message.slice(0, 2_000) : 'Agent Turn 失败',
      }).catch(() => undefined);
      throw error;
    }
  }

  private async handleDirectorTool(
    binding: AgentToolBinding,
    name: string,
    args: JsonValue,
    toolContext: CodexDynamicToolContext,
    control: DirectorControl,
  ): Promise<unknown> {
    await this.store.appendSessionEvent(binding.userId, binding.sessionId, binding.lease, 'tool.started', {
      role: 'director', name, callId: toolContext.callId, arguments: args,
    });
    try {
      let result: unknown;
      if (name === 'canvas.inspect') {
        emptyToolInputSchema.parse(args);
        result = await this.store.inspectCanvas(binding.userId, binding.sessionId);
      } else if (name === 'assets.search') {
        result = await this.searchAssets(binding.userId, assetSearchInputSchema.parse(args));
      } else if (name === 'canvas.apply') {
        if (!control.titleSet) throw new DomainError('AGENT_SESSION_TITLE_REQUIRED', '先用 session.set_title 归纳本次对话名称', HttpStatus.CONFLICT);
        result = await this.store.applyOperations(binding, canvasOperationBatchSchema.parse(args));
      } else if (name === 'canvas.validate') {
        emptyToolInputSchema.parse(args);
        result = await this.validateCanvas(binding.userId, binding.sessionId);
      } else if (name === 'canvas.finish') {
        if (!control.titleSet) throw new DomainError('AGENT_SESSION_TITLE_REQUIRED', '先用 session.set_title 归纳本次对话名称', HttpStatus.CONFLICT);
        finishInputSchema.parse(args);
        result = await this.finishCanvas(binding, control);
      } else if (name === 'user.ask') {
        result = await this.askUser(binding, agentQuestionDraftSchema.parse(args));
      } else if (name === 'session.set_title') {
        const input = sessionTitleInputSchema.parse(args);
        result = await this.store.setTitle(binding, input.title);
        control.titleSet = true;
      } else {
        throw new DomainError('AGENT_TOOL_FORBIDDEN', `未授权的动态工具：${name}`, HttpStatus.FORBIDDEN);
      }
      const summary = name === 'canvas.apply' && result && typeof result === 'object'
        ? {
          role: 'director', name, callId: toolContext.callId,
          revision: (result as { revision?: unknown }).revision,
          operationCount: (result as { operations?: unknown[] }).operations?.length ?? 0,
          result: this.toolEventResult(name, result),
        }
        : { role: 'director', name, callId: toolContext.callId, result: this.toolEventResult(name, result) };
      await this.store.appendSessionEvent(binding.userId, binding.sessionId, binding.lease, 'tool.completed', summary as Prisma.InputJsonValue);
      return result;
    } catch (error) {
      await this.store.appendSessionEvent(binding.userId, binding.sessionId, binding.lease, 'tool.failed', {
        role: 'director', name, callId: toolContext.callId,
        message: error instanceof Error ? error.message.slice(0, 2_000) : '工具调用失败',
      }).catch(() => undefined);
      throw error;
    }
  }

  private async finishCanvas(
    binding: AgentToolBinding,
    control: DirectorControl,
  ): Promise<{ approved: boolean; warnings: string[]; corrections: string[] }> {
    const validation = await this.validateCanvas(binding.userId, binding.sessionId);
    if (!validation.valid) {
      return { approved: false, warnings: validation.warnings, corrections: ['先修复画布结构错误'] };
    }
    control.finishRequested = true;
    control.warnings.push(...validation.warnings);
    return { approved: true, warnings: [...new Set(validation.warnings)], corrections: [] };
  }

  private async validateCanvas(userId: string, sessionId: string): Promise<{ valid: boolean; warnings: string[] }> {
    const { graph } = await this.store.inspectCanvas(userId, sessionId);
    const parsed = canvasGraphSchema.safeParse(graph);
    if (!parsed.success) return { valid: false, warnings: parsed.error.issues.map((issue) => issue.message) };
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { generationDefaults: true } });
    const defaults = generationDefaultsSchema.safeParse(user?.generationDefaults).success
      ? generationDefaultsSchema.parse(user?.generationDefaults)
      : { text: null, image: null, video: null };
    const warnings: string[] = [];
    for (const node of graph.nodes) {
      if ((node.type === 'generate.text' || node.type === 'optimize.prompt' || node.type === 'skill.prompt')
        && !(node.config.textProviderConfigId && (node.config.textModelId || node.config.model)) && !defaults.text) {
        warnings.push(`${node.name}：未配置文本模型`);
      }
      if (node.type === 'generate.image' && !(node.config.imageProviderConfigId && node.config.imageModelId) && !defaults.image) {
        warnings.push(`${node.name}：未配置图像模型`);
      }
      if (node.type === 'generate.video' && node.config.provider === 'comfyui' && !node.config.comfyUiConfigId && defaults.video?.provider !== 'comfyui') {
        warnings.push(`${node.name}：未配置 ComfyUI`);
      }
      if (node.type === 'skill.prompt' && !systemSkillVersionById(node.config.skillVersionId)) {
        const count = await this.prisma.skillVersion.count({ where: { id: node.config.skillVersionId, skill: { userId, enabled: true } } });
        if (!count) warnings.push(`${node.name}：Skill 版本不可用`);
      }
    }
    return { valid: true, warnings: [...new Set(warnings)] };
  }

  private async searchAssets(userId: string, input: z.infer<typeof assetSearchInputSchema>) {
    const kind = input.kind ? ({ image: 'IMAGE', audio: 'AUDIO', video: 'VIDEO' } as const)[input.kind] : undefined;
    const assets = await this.prisma.asset.findMany({
      where: {
        userId,
        status: 'READY',
        deletedAt: null,
        ...(kind ? { kind } : {}),
        ...(input.query ? { originalName: { contains: input.query } } : {}),
      },
      select: { id: true, originalName: true, kind: true, mimeType: true, size: true, createdAt: true },
      orderBy: { createdAt: 'desc' },
      take: input.limit,
    });
    return assets.map((asset) => ({
      id: asset.id,
      name: asset.originalName,
      kind: asset.kind.toLowerCase(),
      mimeType: asset.mimeType,
      size: asset.size.toString(),
      createdAt: asset.createdAt.toISOString(),
    }));
  }

  private async askUser(binding: AgentToolBinding, draft: z.infer<typeof agentQuestionDraftSchema>): Promise<AgentQuestionResult> {
    if (this.pendingQuestions.has(binding.sessionId)) {
      throw new DomainError('AGENT_QUESTION_ALREADY_PENDING', '当前已有一个问题等待用户回答', HttpStatus.CONFLICT);
    }
    const question: AgentQuestion = {
      id: globalThis.crypto.randomUUID(),
      header: draft.header,
      question: draft.question,
      options: draft.options.map((option) => ({ id: globalThis.crypto.randomUUID(), ...option })),
    };
    let resolve!: (result: AgentQuestionResult) => void;
    let reject!: (error: unknown) => void;
    const answer = new Promise<AgentQuestionResult>((resolveQuestion, rejectQuestion) => {
      resolve = resolveQuestion;
      reject = rejectQuestion;
    });
    void answer.catch(() => undefined);
    this.pendingQuestions.set(binding.sessionId, { binding, question, resolve, reject });
    try {
      await this.store.appendSessionEvent(binding.userId, binding.sessionId, binding.lease, 'agent.question', question as Prisma.InputJsonValue);
    } catch (error) {
      this.pendingQuestions.delete(binding.sessionId);
      reject(error);
      throw error;
    }
    return answer;
  }

  private cancelPendingQuestion(sessionId: string, message: string): void {
    const pending = this.pendingQuestions.get(sessionId);
    if (!pending) return;
    this.pendingQuestions.delete(sessionId);
    pending.reject(new DomainError('AGENT_QUESTION_CANCELLED', message, HttpStatus.CONFLICT));
  }

  private async resolveSelection(userId: string, brain: AgentBrain): Promise<AgentSelection> {
    if (brain.type === 'text') {
      const efforts = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
      if (!efforts.includes(brain.reasoningEffort)) {
        throw new DomainError('AGENT_REASONING_EFFORT_UNAVAILABLE', '所选生文推理强度不可用', HttpStatus.UNPROCESSABLE_ENTITY);
      }
      const [{ connection, availableModels }, stored] = await Promise.all([
        this.textProviders.resolveAgentConnection(userId, brain.textProviderConfigId, brain.modelId),
        this.prisma.agentProviderSetting.findUnique({ where: { userId }, select: { proxyUrl: true } }),
      ]);
      return {
        brainType: 'text',
        textProviderConfigId: brain.textProviderConfigId,
        modelId: brain.modelId,
        reasoningEffort: brain.reasoningEffort,
        runtimeProfile: {
          type: 'responses',
          id: brain.textProviderConfigId,
          name: connection.name,
          baseUrl: connection.baseUrl,
          apiKey: connection.apiKey,
          proxyUrl: stored?.proxyUrl ?? null,
          models: availableModels.map((modelId) => ({
            id: modelId,
            displayName: modelId,
            efforts,
            contextWindow: 1_048_576,
          })),
        },
      };
    }
    const status = await this.providers.getStatus(userId);
    if (status.state !== 'CONNECTED') throw new DomainError('CODEX_NOT_CONNECTED', '请先在设置中连接 Codex', HttpStatus.CONFLICT);
    const models = await this.providers.models(userId);
    if (!models.length) throw new DomainError('CODEX_MODELS_UNAVAILABLE', 'Codex 未返回可用模型', HttpStatus.BAD_GATEWAY);
    const stored = await this.prisma.agentProviderSetting.findUnique({ where: { userId } });
    const model = models.find((candidate) => candidate.id === stored?.modelId)
      ?? models.find((candidate) => candidate.isDefault)
      ?? models[0]!;
    const effort = model.supportedReasoningEfforts.some((candidate) => candidate.effort === stored?.reasoningEffort)
      ? stored!.reasoningEffort!
      : model.defaultReasoningEffort;
    if (stored?.modelId !== model.id || stored.reasoningEffort !== effort) {
      await this.prisma.agentProviderSetting.upsert({
        where: { userId },
        update: { modelId: model.id, reasoningEffort: effort },
        create: { userId, modelId: model.id, reasoningEffort: effort },
      });
    }
    return {
      brainType: 'codex',
      textProviderConfigId: null,
      modelId: model.id,
      reasoningEffort: effort,
      runtimeProfile: { type: 'chatgpt', proxyUrl: status.proxyUrl ?? null },
    };
  }

  private async contextSnapshot(userId: string, sessionId: string): Promise<AgentContextSnapshot> {
    const [canvas, assets, skills, user, textProviders, comfyUiConfigs] = await Promise.all([
      this.store.inspectCanvas(userId, sessionId),
      this.prisma.asset.findMany({
        where: { userId, status: 'READY', deletedAt: null },
        select: { id: true, originalName: true, kind: true, mimeType: true },
        orderBy: { createdAt: 'desc' },
        take: 100,
      }),
      this.prisma.skill.findMany({
        where: { userId, enabled: true },
        select: { name: true, description: true, versions: { select: { id: true, version: true }, orderBy: { createdAt: 'desc' }, take: 1 } },
      }),
      this.prisma.user.findUnique({ where: { id: userId }, select: { generationDefaults: true } }),
      this.prisma.textProviderConfig.findMany({
        where: { userId },
        select: { id: true, name: true, kind: true, discoveredModels: true, manualModels: true },
      }),
      this.prisma.comfyUiConfig.findMany({ where: { userId }, select: { id: true, name: true } }),
    ]);
    const userSkills = skills.flatMap((skill) => skill.versions.map((version) => ({
      name: skill.name, description: skill.description, versionId: version.id, version: version.version,
    })));
    const systemSkills = SYSTEM_SKILLS.map((skill) => ({
      name: skill.name, description: skill.description, versionId: skill.version.id, version: skill.version.version,
    }));
    const stringArray = (value: Prisma.JsonValue): string[] => Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
    const parsedDefaults = generationDefaultsSchema.safeParse(user?.generationDefaults);
    return {
      canvas,
      assets: assets.map((asset) => ({ id: asset.id, name: asset.originalName, kind: asset.kind.toLowerCase(), mimeType: asset.mimeType })),
      skills: [...systemSkills, ...userSkills],
      generationDefaults: parsedDefaults.success ? parsedDefaults.data : { text: null, image: null, video: null },
      textProviders: textProviders.map((provider) => ({
        id: provider.id,
        name: provider.name,
        kind: provider.kind,
        models: [...new Set([...stringArray(provider.discoveredModels), ...stringArray(provider.manualModels)])],
      })),
      comfyUiConfigs,
    };
  }

  private async projectReferencedNodes(userId: string, projectId: string, nodeIds: string[]): Promise<AgentReferencedNode[]> {
    if (!nodeIds.length) return [];
    const project = await this.prisma.project.findFirst({
      where: { id: projectId, userId, deletedAt: null },
      select: { canvas: { select: { graph: true } } },
    });
    if (!project?.canvas) throw new DomainError('PROJECT_NOT_FOUND', '项目或画布不存在', HttpStatus.NOT_FOUND);
    return this.resolveReferencedNodes(canvasGraphSchema.parse(project.canvas.graph), nodeIds);
  }

  private async sessionReferencedNodes(userId: string, sessionId: string, nodeIds: string[]): Promise<AgentReferencedNode[]> {
    if (!nodeIds.length) return [];
    const { graph } = await this.store.inspectCanvas(userId, sessionId);
    return this.resolveReferencedNodes(graph, nodeIds);
  }

  private resolveReferencedNodes(graph: CanvasGraph, nodeIds: string[]): AgentReferencedNode[] {
    const byId = new Map(graph.nodes.map((node) => [node.id, node]));
    return [...new Set(nodeIds)].map((id) => {
      const node = byId.get(id);
      if (!node) throw new DomainError('AGENT_NODE_REFERENCE_NOT_FOUND', `引用的画布节点“${id}”不存在`, HttpStatus.UNPROCESSABLE_ENTITY);
      return { id: node.id, name: node.name, type: node.type, config: node.config, resultSnapshot: node.resultSnapshot ?? null };
    });
  }

  private directorTools(runtimeType: AgentSelection['runtimeProfile']['type']): DynamicToolSpec[] {
    if (runtimeType === 'responses') {
      return [
        { type: 'function', name: 'canvas_inspect', description: 'Read the latest canvas revision and graph.', inputSchema: this.jsonSchema(emptyToolInputSchema) },
        { type: 'function', name: 'canvas_apply', description: 'Atomically apply at most 12 typed canvas operations. IDs beginning with tmp are replaced by server IDs.', inputSchema: this.jsonSchema(canvasOperationBatchSchema) },
        { type: 'function', name: 'canvas_validate', description: 'Validate structure and report non-blocking run-readiness warnings.', inputSchema: this.jsonSchema(emptyToolInputSchema) },
        { type: 'function', name: 'canvas_finish', description: 'Validate and finalize the canvas after all progressive edits are complete.', inputSchema: this.jsonSchema(finishInputSchema) },
        { type: 'function', name: 'assets_search', description: 'Search ready assets by name and kind.', inputSchema: this.jsonSchema(assetSearchInputSchema) },
        { type: 'function', name: 'user_ask', description: 'Pause and ask the user one material clarification with 1 to 3 choices. The UI always also accepts a free-form answer.', inputSchema: this.jsonSchema(agentQuestionDraftSchema) },
        { type: 'function', name: 'session_set_title', description: 'Name this canvas conversation with a concise AI-authored Chinese title.', inputSchema: this.jsonSchema(sessionTitleInputSchema) },
      ];
    }
    return [
      {
        type: 'namespace',
        name: 'canvas',
        description: 'Inspect, modify, validate, and finish the bound project canvas.',
        tools: [
          { type: 'function', name: 'inspect', description: 'Read the latest canvas revision and graph.', inputSchema: this.jsonSchema(emptyToolInputSchema) },
          { type: 'function', name: 'apply', description: 'Atomically apply at most 12 typed canvas operations. IDs beginning with tmp are replaced by server IDs.', inputSchema: this.jsonSchema(canvasOperationBatchSchema) },
          { type: 'function', name: 'validate', description: 'Validate structure and report non-blocking run-readiness warnings.', inputSchema: this.jsonSchema(emptyToolInputSchema) },
          { type: 'function', name: 'finish', description: 'Validate and finalize the canvas after all progressive edits are complete.', inputSchema: this.jsonSchema(finishInputSchema) },
        ],
      },
      {
        type: 'namespace',
        name: 'assets',
        description: 'Search only the current user’s ready assets.',
        tools: [{ type: 'function', name: 'search', description: 'Search ready assets by name and kind.', inputSchema: this.jsonSchema(assetSearchInputSchema) }],
      },
      {
        type: 'namespace',
        name: 'user',
        description: 'Align a material ambiguity with the user before changing the canvas.',
        tools: [{ type: 'function', name: 'ask', description: 'Pause and ask one question with 1 to 3 choices; the UI also accepts a free-form answer.', inputSchema: this.jsonSchema(agentQuestionDraftSchema) }],
      },
      {
        type: 'namespace',
        name: 'session',
        description: 'Name the current canvas-bound conversation.',
        tools: [{ type: 'function', name: 'set_title', description: 'Set one concise AI-authored Chinese conversation title.', inputSchema: this.jsonSchema(sessionTitleInputSchema) }],
      },
    ];
  }

  private directorInstructions(runtimeType: AgentSelection['runtimeProfile']['type']): string {
    const toolNames = runtimeType === 'responses'
      ? 'canvas_inspect、assets_search、canvas_apply、canvas_validate、canvas_finish、user_ask、session_set_title'
      : 'canvas.inspect、assets.search、canvas.apply、canvas.validate、canvas.finish、user.ask、session.set_title';
    return [
      '你是唯一允许写画布的 Director。直接、渐进地通过动态工具修改画布，不要只给建议。',
      `画布业务工具只能使用 ${toolNames}。`,
      `开始处理后第一步必须调用 ${runtimeType === 'responses' ? 'session_set_title' : 'session.set_title'}，根据用户目标归纳一个简洁、可区分的中文对话名称；后端不会替你生成标题。命名前不能写画布或完成任务。`,
      '你自己决定是否以及何时委派子 Agent。后端不会预先替你创建、挑选或调度任何子 Agent。',
      '需要委派时，使用原生多 Agent 工具，并根据当前需求亲自编写具体任务提示词；只发送完成该子任务所需的上下文，不要机械转发原始用户提示词。',
      '子 Agent 仅提供只读分析。你要阅读它们的事实输出、综合判断，并由你自己决定下一步；只有你能调用画布写工具。',
      '每次调用工具或委派子 Agent 前，先输出 1–3 句简洁、用户可见的 Markdown，说明当前目标和即将做什么；收到结果后说明得到的事实和下一步。不要公开隐藏思维链，只输出可核查的计划、依据和结论。',
      '对于故事或视频编排，优先按“故事分析 → 剧本与分镜 → 静态画面提示词与参考图 → 动作与镜头提示词 → 输出”拆成可检查阶段；每个阶段只承担一个清晰职责。',
      '图片提示词只定义画面是什么（角色、场景、构图、风格、光线）；视频提示词只定义画面怎么动（动作、镜头、时序与连续性限制），不要混写。参考素材应连接到对应镜头以维持角色与风格连续。',
      '绝不运行节点、调用生成 Provider、Shell、文件、数据库、网络或审批工具。',
      `每次 ${runtimeType === 'responses' ? 'canvas_apply' : 'canvas.apply'} 最多 12 个严格类型操作，并使用唯一 requestId；读取服务端返回的真实 ID 后再继续引用。`,
      `如果缺失的信息会实质改变画布粒度、叙事方向或节点结构，不要猜；在写画布前调用 ${runtimeType === 'responses' ? 'user_ask' : 'user.ask'}，每次只问一个问题并提供 1–3 个精简选项。对可逆的小细节不要频繁打断用户。`,
      `保持 DAG、无悬空边；缺少模型配置属于警告，不要伪造凭据。你可以自行委派审查类子 Agent；确认完成后必须调用 ${this.finishToolName(runtimeType)}。`,
    ].join('\n');
  }

  private directorPrompt(prompt: string, context: AgentContextSnapshot, referencedNodes: AgentReferencedNode[], runtimeType: AgentSelection['runtimeProfile']['type']): string {
    return JSON.stringify({
      request: prompt,
      referencedNodes,
      snapshot: context,
      supportedNodeTypes: ['input.text', 'asset.reference', 'optimize.prompt', 'generate.text', 'generate.image', 'skill.prompt', 'generate.video', 'output'],
      instruction: `先用 ${runtimeType === 'responses' ? 'session_set_title' : 'session.set_title'} 归纳对话名称。先用简短 Markdown 告诉用户你的当前计划，再自行决定是否需要把具体分析任务委派给只读子 Agent，并亲自编写每个委派提示词。对故事或视频任务采用可检查的阶段化分工，分开静态画面与动作镜头提示词；随后一边播报一边渐进修改画布，不要运行节点。完成后总结结果并调用 ${this.finishToolName(runtimeType)}。`,
    });
  }

  private finishToolName(runtimeType: AgentSelection['runtimeProfile']['type']): string {
    return runtimeType === 'responses' ? 'canvas_finish' : 'canvas.finish';
  }

  private agentProgressMessage(): string {
    return 'Director 正在分析下一步画布修改';
  }

  private roleDisplayName(): string {
    return 'Director';
  }

  private toolEventResult(name: string, result: unknown): Prisma.InputJsonValue {
    if (name === 'canvas.inspect' && result && typeof result === 'object') {
      const canvas = result as { revision?: unknown; graph?: { nodes?: unknown[]; edges?: unknown[]; groups?: unknown[] } };
      const nodes = Array.isArray(canvas.graph?.nodes) ? canvas.graph.nodes : [];
      return {
        revision: typeof canvas.revision === 'number' ? canvas.revision : null,
        nodeCount: nodes.length,
        edgeCount: Array.isArray(canvas.graph?.edges) ? canvas.graph.edges.length : 0,
        groupCount: Array.isArray(canvas.graph?.groups) ? canvas.graph.groups.length : 0,
        nodes: nodes.flatMap((node) => {
          if (!node || typeof node !== 'object' || Array.isArray(node)) return [];
          const item = node as Record<string, unknown>;
          return [{
            id: typeof item.id === 'string' ? item.id : '',
            name: typeof item.name === 'string' ? item.name : '',
            type: typeof item.type === 'string' ? item.type : '',
          }];
        }),
      };
    }
    return this.toInputJson(result ?? null);
  }

  private toInputJson(value: unknown): Prisma.InputJsonValue {
    return JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
  }

  private assertCompleted(turn: CodexAgentTurnResult, code: string): void {
    if (turn.status === 'completed') return;
    throw new DomainError(code, turn.error ?? `Codex Turn ${turn.status}`, HttpStatus.BAD_GATEWAY);
  }

  private jsonSchema(schema: z.ZodType): JsonValue {
    return z.toJSONSchema(schema) as JsonValue;
  }
}
