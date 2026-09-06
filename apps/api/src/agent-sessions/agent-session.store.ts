import { HttpStatus, Injectable } from '@nestjs/common';
import { Prisma, type AgentProductionPlan, type AgentSession } from '@prisma/client';
import {
  activeAgentSessionStatuses,
  applyCanvasOperationBatch,
  applyNormalizedCanvasOperations,
  canonicalJsonStringify,
  canvasGraphSchema,
  canvasMutationPlanV1Schema,
  canvasNodeSchema,
  canvasOperationBatchSchema,
  canvasOperationSchema,
  compileCanvasProductionContext,
  normalizeSceneProductionContext,
  productionUpdateInputSchema,
  productionGateResultSchema,
  productionPlanV1Schema,
  productionPreviewReceiptV1Schema,
  productionPreviewResultSchema,
  productionVariablesSchema,
  projectProductionContextSchema,
  resolveNodeProductionContext,
  sceneProductionContextSchema,
  type AgentEventType,
  type AgentEventDto,
  type AgentSessionDto,
  type AgentSessionStatus,
  type CanvasGraph,
  type CanvasMutationPlanV1,
  type CanvasOperation,
  type CanvasOperationBatch,
  type ProductionInspectInput,
  type ProductionGateResult,
  type ProductionPlanV1,
  type ProductionPreviewReceiptV1,
  type ProductionUpdateInput,
} from '@uvb/contracts';
import { nanoid } from 'nanoid';
import { hashProductionValue } from '../agent-production/production-hash.js';
import { DomainError } from '../common/domain-error.js';
import { PrismaService } from '../prisma/prisma.service.js';

export interface CreateStoredAgentSession {
  prompt: string;
  brainType: 'codex' | 'text';
  textProviderConfigId: string | null;
  modelId: string;
  reasoningEffort: string;
}

export interface AgentToolBinding {
  userId: string;
  sessionId: string;
  threadId: string;
  lease: number;
}

export interface AppliedAgentCanvasOperations {
  applied: boolean;
  revision: number;
  operations: CanvasOperation[];
  idMap: Record<string, string>;
}

export interface UndoAgentSessionResult {
  session: AgentSessionDto;
  project: { settingsRevision: number; name: string; productionContext: ReturnType<typeof projectProductionContextSchema.parse> };
  canvas: { revision: number; name: string; productionContext: ReturnType<typeof sceneProductionContextSchema.parse>; graph: CanvasGraph };
}

export interface ProductionCompilationContext {
  canvasRevision: number;
  settingsRevision: number;
  graph: CanvasGraph;
  projectContext: ReturnType<typeof projectProductionContextSchema.parse>;
  sceneContext: ReturnType<typeof sceneProductionContextSchema.parse>;
}

export interface ProductionPreviewResult {
  receipt: ProductionPreviewReceiptV1;
  gateResult: ProductionGateResult;
  summary: CanvasMutationPlanV1['summary'];
  stableKeyMap: CanvasMutationPlanV1['stableKeyMap'];
  warnings: CanvasMutationPlanV1['warnings'];
  requiresApproval: boolean;
}

export interface ProductionCommitResult {
  applied: boolean;
  commitId: string;
  plan: ProductionPlanV1;
  revision: number;
  compileHash: string;
  operations: CanvasOperation[];
  idMap: Record<string, string>;
}

export type AgentThreadRole = 'director' | 'story' | 'architect' | 'reviewer';

export interface AgentThreadTraceMetadata {
  parentRole: 'orchestrator' | 'director';
  task: string;
  modelId: string;
  reasoningEffort: string;
  input: Prisma.InputJsonValue;
}

function agentSessionTitle(prompt: string): string {
  const normalized = prompt
    .replace(/@([^\s，。！？,!?]+)/gu, (_match, mention: string) => mention.replace(/\.[^.\\/\s]{1,8}$/u, ''))
    .replace(/(\d+(?:\.\d+)?)\s*(?:s|sec(?:ond)?s?)(?=\b|[^a-z])/giu, '$1秒')
    .replace(/\s+/gu, ' ')
    .trim()
    .replace(/^[，。！？；、,!?;:\s]+|[，。！？；、,!?;:\s]+$/gu, '');
  const characters = Array.from(normalized || '画布编排');
  return characters.length <= 32 ? characters.join('') : `${characters.slice(0, 31).join('')}…`;
}

@Injectable()
export class AgentSessionStore {
  constructor(private readonly prisma: PrismaService) {}

  async create(userId: string, projectId: string, canvasId: string, input: CreateStoredAgentSession): Promise<AgentSessionDto> {
    try {
      const session = await this.prisma.$transaction(async (transaction) => {
        const canvas = await transaction.canvas.findFirst({
          where: { id: canvasId, projectId, deletedAt: null, project: { userId, deletedAt: null } },
          include: { project: true },
        });
        if (!canvas) throw new DomainError('PROJECT_NOT_FOUND', '项目或场景不存在', HttpStatus.NOT_FOUND);

        const created = await transaction.agentSession.create({
          data: {
            userId,
            projectId,
            canvasId,
            title: agentSessionTitle(input.prompt),
            prompt: input.prompt,
            brainType: input.brainType,
            textProviderConfigId: input.textProviderConfigId,
            modelId: input.modelId,
            reasoningEffort: input.reasoningEffort,
            snapshotGraph: canvas.graph as Prisma.InputJsonValue,
            snapshotProjectContext: { name: canvas.project.name, productionContext: canvas.project.productionContext ?? {} },
            snapshotSceneContext: { name: canvas.name, productionContext: canvas.productionContext ?? {} },
            startRevision: canvas.revision,
            startSettingsRevision: canvas.project.settingsRevision,
            lease: 1,
            nextEventSeq: 1,
            events: { create: { seq: 1, type: 'session.status', payload: { status: 'QUEUED' } } },
          },
        });
        await transaction.agentProjectLock.create({ data: { projectId, userId, sessionId: created.id, lease: 1 } });
        await transaction.auditLog.create({
          data: { userId, action: 'AGENT_SESSION_STARTED', entityType: 'AgentSession', entityId: created.id, data: { projectId, canvasId } },
        });
        return created;
      });
      return this.toDto(session);
    } catch (error) {
      if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'P2002') {
        throw new DomainError('AGENT_SESSION_ACTIVE', '该项目已有活动中的 Agent', HttpStatus.CONFLICT);
      }
      throw error;
    }
  }

  async get(userId: string, sessionId: string): Promise<AgentSessionDto> {
    const session = await this.prisma.agentSession.findFirst({ where: { id: sessionId, userId } });
    if (!session) throw new DomainError('AGENT_SESSION_NOT_FOUND', 'Agent Session 不存在', HttpStatus.NOT_FOUND);
    return this.toDto(session);
  }

  async list(userId: string, projectId: string, canvasId?: string): Promise<AgentSessionDto[]> {
    const sessions = await this.prisma.agentSession.findMany({
      where: { userId, projectId, ...(canvasId ? { canvasId } : {}) },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
    return sessions.map((session) => this.toDto(session));
  }

  async getRecord(userId: string, sessionId: string): Promise<AgentSession> {
    const session = await this.prisma.agentSession.findFirst({ where: { id: sessionId, userId } });
    if (!session) throw new DomainError('AGENT_SESSION_NOT_FOUND', 'Agent Session 不存在', HttpStatus.NOT_FOUND);
    return session;
  }

  async getActive(userId: string, projectId: string, canvasId?: string): Promise<AgentSessionDto | null> {
    const session = await this.prisma.agentSession.findFirst({
      where: { userId, projectId, ...(canvasId ? { canvasId } : {}), status: { in: [...activeAgentSessionStatuses] } },
      orderBy: { createdAt: 'desc' },
    });
    return session ? this.toDto(session) : null;
  }

  async resume(userId: string, sessionId: string): Promise<AgentSessionDto> {
    try {
      return await this.prisma.$transaction(async (transaction) => {
        const current = await transaction.agentSession.findFirst({ where: { id: sessionId, userId } });
        if (!current) throw new DomainError('AGENT_SESSION_NOT_FOUND', 'Agent Session 不存在', HttpStatus.NOT_FOUND);
        if (!['STOPPED', 'SUCCEEDED', 'FAILED'].includes(current.status) || current.finalRevision === null) {
          throw new DomainError('AGENT_SESSION_NOT_RESUMABLE', '当前 Agent 会话不能继续', HttpStatus.CONFLICT);
        }
        if (current.undoneAt) throw new DomainError('AGENT_SESSION_ALREADY_UNDONE', '已撤销的 Agent 会话不能继续', HttpStatus.CONFLICT);
        const canvas = await transaction.canvas.findUnique({ where: { id: current.canvasId }, include: { project: true } });
        if (!canvas) throw new DomainError('CANVAS_NOT_FOUND', '画布不存在', HttpStatus.NOT_FOUND);
        const nextLease = current.lease + 1;
        await transaction.agentProjectLock.create({
          data: { projectId: current.projectId, userId, sessionId, lease: nextLease },
        });
        const claimed = await transaction.agentSession.updateMany({
          where: {
            id: sessionId,
            userId,
            lease: current.lease,
            status: { in: ['STOPPED', 'SUCCEEDED', 'FAILED'] },
            undoneAt: null,
          },
          data: {
            status: 'QUEUED',
            startRevision: canvas.revision,
            snapshotGraph: canvas.graph as Prisma.InputJsonValue,
            snapshotProjectContext: { name: canvas.project.name, productionContext: canvas.project.productionContext ?? {} },
            snapshotSceneContext: { name: canvas.name, productionContext: canvas.productionContext ?? {} },
            startSettingsRevision: canvas.project.settingsRevision,
            lease: nextLease,
            finalRevision: null,
            finalSettingsRevision: null,
            warnings: Prisma.DbNull,
            errorCode: null,
            errorMessage: null,
            storyThreadId: null,
            architectThreadId: null,
            reviewerThreadId: null,
            startedAt: null,
            finishedAt: null,
          },
        });
        if (claimed.count !== 1) throw new DomainError('AGENT_SESSION_NOT_RESUMABLE', 'Agent 会话状态已变化，无法继续', HttpStatus.CONFLICT);
        const resumed = await transaction.agentSession.findUniqueOrThrow({ where: { id: sessionId } });
        await this.appendEvent(transaction, sessionId, 'session.status', { status: 'QUEUED', resumed: true, lease: nextLease });
        await transaction.auditLog.create({
          data: { userId, action: 'AGENT_SESSION_RESUMED', entityType: 'AgentSession', entityId: sessionId, data: { projectId: current.projectId, lease: nextLease } },
        });
        return this.toDto(resumed);
      });
    } catch (error) {
      if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'P2002') {
        throw new DomainError('AGENT_SESSION_ACTIVE', '该项目已有活动中的 Agent', HttpStatus.CONFLICT);
      }
      throw error;
    }
  }

  async listEvents(userId: string, sessionId: string, after = 0, limit = 500): Promise<AgentEventDto[]> {
    const session = await this.prisma.agentSession.findFirst({ where: { id: sessionId, userId }, select: { id: true } });
    if (!session) throw new DomainError('AGENT_SESSION_NOT_FOUND', 'Agent Session 不存在', HttpStatus.NOT_FOUND);
    const events = await this.prisma.agentEvent.findMany({
      where: { sessionId, seq: { gt: Math.max(0, after) } },
      orderBy: { seq: 'asc' },
      take: Math.min(Math.max(1, limit), 500),
    });
    return events.map((event) => ({ seq: event.seq, type: event.type as AgentEventType, payload: event.payload, createdAt: event.createdAt.toISOString() }));
  }

  async restoreDiscoveredAssetIds(userId: string, sessionId: string): Promise<Set<string>> {
    const session = await this.prisma.agentSession.findFirst({ where: { id: sessionId, userId }, select: { id: true } });
    if (!session) throw new DomainError('AGENT_SESSION_NOT_FOUND', 'Agent Session 不存在', HttpStatus.NOT_FOUND);
    const ids = new Set<string>();
    let after = 0;
    while (true) {
      const events = await this.prisma.agentEvent.findMany({
        where: { sessionId, type: { in: ['assets.discovered', 'agent.started'] }, seq: { gt: after } },
        orderBy: { seq: 'asc' }, take: 200, select: { seq: true, type: true, payload: true },
      });
      for (const event of events) {
        const payload = event.payload as { assetIds?: unknown; role?: unknown; input?: { availableAssetIds?: unknown } } | null;
        // Earlier sessions already recorded each specialist's authorized IDs.
        // Recover only that structured list, never IDs mentioned in prose.
        const values = event.type === 'assets.discovered' ? payload?.assetIds : payload?.role === 'subagent' ? payload.input?.availableAssetIds : undefined;
        if (Array.isArray(values)) for (const id of values) if (typeof id === 'string' && /^[\w-]{1,128}$/u.test(id)) ids.add(id);
      }
      if (events.length < 200) break;
      after = events.at(-1)!.seq;
    }
    // These IDs remain candidates: contextSnapshot rechecks current ownership,
    // READY status and deletion before exposing facts or granting any tool read.
    return ids;
  }

  async listWorkflowEvents(userId: string, sessionId: string): Promise<AgentEventDto[]> {
    const session = await this.prisma.agentSession.findFirst({ where: { id: sessionId, userId }, select: { id: true } });
    if (!session) throw new DomainError('AGENT_SESSION_NOT_FOUND', 'Agent Session 不存在', HttpStatus.NOT_FOUND);
    const events = await this.prisma.agentEvent.findMany({
      where: {
        sessionId,
        type: { in: ['agent.completed', 'agent.question', 'user.answer', 'agent.message'] },
      },
      orderBy: { seq: 'asc' },
    });
    return events.map((event) => ({
      seq: event.seq,
      type: event.type as AgentEventType,
      payload: event.payload,
      createdAt: event.createdAt.toISOString(),
    }));
  }

  async latestLyricsLookupEvidence(userId: string, sessionId: string): Promise<Prisma.JsonValue | null> {
    const session = await this.prisma.agentSession.findFirst({ where: { id: sessionId, userId }, select: { id: true } });
    if (!session) throw new DomainError('AGENT_SESSION_NOT_FOUND', 'Agent Session 不存在', HttpStatus.NOT_FOUND);
    let before: number | undefined;
    for (;;) {
      const events = await this.prisma.agentEvent.findMany({
        where: { sessionId, type: { in: ['tool.completed', 'agent.message'] }, ...(before === undefined ? {} : { seq: { lt: before } }) },
        orderBy: { seq: 'desc' }, select: { seq: true, type: true, payload: true }, take: 100,
      });
      for (const event of events) {
        const payload = event.payload as Record<string, unknown> | null;
        if (!payload || typeof payload !== 'object' || Array.isArray(payload)) continue;
        // Do not restore a prior song's checkpoint across an explicit replacement.
        if (event.type === 'agent.message' && payload.role === 'user' && typeof payload.text === 'string'
          && payload.text.split(/[。；;\n，,]/u).some(clause => !/^\s*(?:不要|无需|勿|不改|保留|沿用)/u.test(clause)
            && /(?:更换|替换|改用|换成|改成|换为|改为).{0,24}(?:原曲|歌曲|母版|音频|《)|(?:原曲|歌曲|母版|音频).{0,24}(?:更换|替换|改用|换成|改成|换为|改为)/u.test(clause))) return null;
        const result = payload.result as Record<string, unknown> | null;
        if (event.type === 'tool.completed' && payload.name === 'lyrics.lookup' && result
          && ['found', 'not_found', 'plain_only', 'instrumental'].includes(String(result.status))) {
          return { ...result, restoredFromHistory: true, sourceEventSeq: event.seq, lyricsTextAvailable: false,
            evidenceLimit: '恢复的是已完成检索的元数据摘要，未恢复歌词正文；候选与当前母版的同步、节拍和口型仍未验证。' } as Prisma.JsonValue;
        }
      }
      if (events.length < 100) return null;
      before = events[events.length - 1]!.seq;
    }
  }

  async latestContextUsage(
    userId: string,
    sessionId: string,
  ): Promise<{ totalTokens: number; modelContextWindow: number } | null> {
    const session = await this.prisma.agentSession.findFirst({ where: { id: sessionId, userId }, select: { id: true } });
    if (!session) throw new DomainError('AGENT_SESSION_NOT_FOUND', 'Agent Session 不存在', HttpStatus.NOT_FOUND);
    const events = await this.prisma.agentEvent.findMany({
      where: { sessionId, type: 'agent.usage' },
      orderBy: { seq: 'desc' },
      select: { payload: true },
      take: 20,
    });
    for (const event of events) {
      if (!event.payload || typeof event.payload !== 'object' || Array.isArray(event.payload)) continue;
      const payload = event.payload as Record<string, unknown>;
      if (payload.role !== 'director'
        || typeof payload.totalTokens !== 'number'
        || typeof payload.modelContextWindow !== 'number') continue;
      return { totalTokens: payload.totalTokens, modelContextWindow: payload.modelContextWindow };
    }
    return null;
  }

  async inspectCanvas(userId: string, sessionId: string): Promise<{ canvasId: string; revision: number; graph: CanvasGraph }> {
    const session = await this.prisma.agentSession.findFirst({ where: { id: sessionId, userId }, select: { canvasId: true } });
    if (!session) throw new DomainError('AGENT_SESSION_NOT_FOUND', 'Agent Session 不存在', HttpStatus.NOT_FOUND);
    const canvas = await this.prisma.canvas.findUnique({ where: { id: session.canvasId }, select: { revision: true, graph: true } });
    if (!canvas) throw new DomainError('CANVAS_NOT_FOUND', '画布不存在', HttpStatus.NOT_FOUND);
    return { canvasId: session.canvasId, revision: canvas.revision, graph: canvasGraphSchema.parse(canvas.graph) };
  }

  async inspectProductionCompilation(binding: AgentToolBinding): Promise<ProductionCompilationContext> {
    const session = await this.prisma.agentSession.findFirst({ where: { id: binding.sessionId, userId: binding.userId } });
    if (!session) throw new DomainError('AGENT_SESSION_NOT_FOUND', 'Agent Session 不存在', HttpStatus.NOT_FOUND);
    if (session.directorThreadId !== binding.threadId) {
      throw new DomainError('AGENT_TOOL_FORBIDDEN', '只有当前根 Director 可以预览或提交制片计划', HttpStatus.FORBIDDEN);
    }
    if (session.lease !== binding.lease || session.status !== 'RUNNING') {
      throw new DomainError('AGENT_TOOL_LEASE_EXPIRED', 'Agent 写入租约已失效', HttpStatus.CONFLICT);
    }
    const canvas = await this.prisma.canvas.findUnique({ where: { id: session.canvasId }, include: { project: true } });
    if (!canvas) throw new DomainError('CANVAS_NOT_FOUND', '画布不存在', HttpStatus.NOT_FOUND);
    return {
      canvasRevision: canvas.revision,
      settingsRevision: canvas.project.settingsRevision,
      graph: canvasGraphSchema.parse(canvas.graph),
      projectContext: projectProductionContextSchema.parse(canvas.project.productionContext ?? {}),
      sceneContext: normalizeSceneProductionContext(sceneProductionContextSchema.parse(canvas.productionContext ?? {})),
    };
  }

  async saveProductionPreview(
    binding: AgentToolBinding,
    input: { requestId: string; planId: string; planHash: string; baseRevision: number; lease: number },
    mutation: CanvasMutationPlanV1,
    gateResult: ProductionGateResult,
  ): Promise<ProductionPreviewResult> {
    if (!gateResult.valid) throw new DomainError('PRODUCTION_GATE_FAILED', '制片门禁未通过，不能生成成功预览', HttpStatus.CONFLICT, gateResult);
    return this.prisma.$transaction(async (transaction) => {
      const { session, canvas, plan } = await this.requireProductionCommitSafety(transaction, binding, input);
      if (mutation.planId !== plan.id || mutation.planHash !== plan.planHash || mutation.baseRevision !== canvas.revision) {
        throw new DomainError('PRODUCTION_PREVIEW_INPUT_MISMATCH', '编译结果与当前计划或画布 revision 不一致', HttpStatus.CONFLICT);
      }
      const receipt = productionPreviewReceiptV1Schema.parse({
        schemaVersion: 'production-preview-receipt.v1',
        requestId: input.requestId,
        sessionId: session.id,
        planId: plan.id,
        planHash: plan.planHash,
        compileHash: mutation.compileHash,
        baseRevision: canvas.revision,
        expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
      });
      const result: ProductionPreviewResult = {
        receipt,
        gateResult: productionGateResultSchema.parse(gateResult),
        summary: mutation.summary,
        stableKeyMap: mutation.stableKeyMap,
        warnings: mutation.warnings,
        requiresApproval: mutation.summary.destructive,
      };
      await this.appendEvent(transaction, session.id, 'production.gate.passed', {
        phase: 'COMPILE_PREVIEW', planId: plan.id, planHash: plan.planHash, compileHash: mutation.compileHash,
      });
      await this.appendEvent(transaction, session.id, 'production.preview.ready', result as unknown as Prisma.InputJsonValue);
      return result;
    });
  }

  async latestProductionPreview(userId: string, sessionId: string): Promise<ProductionPreviewResult | null> {
    const session = await this.prisma.agentSession.findFirst({ where: { id: sessionId, userId }, select: { id: true } });
    if (!session) throw new DomainError('AGENT_SESSION_NOT_FOUND', 'Agent Session 不存在', HttpStatus.NOT_FOUND);
    const events = await this.prisma.agentEvent.findMany({
      where: { sessionId, type: 'production.preview.ready' },
      orderBy: { seq: 'desc' },
      take: 20,
      select: { payload: true },
    });
    for (const event of events) {
      const parsed = this.productionPreviewResult(event.payload);
      if (parsed) return parsed;
    }
    return null;
  }

  async commitProductionPlan(
    binding: AgentToolBinding,
    input: { requestId: string; planId: string; planHash: string; compileHash: string; baseRevision: number; lease: number },
    mutation: CanvasMutationPlanV1,
    compiledGraph: CanvasGraph,
    gateResult: ProductionGateResult,
  ): Promise<ProductionCommitResult> {
    if (!gateResult.valid) throw new DomainError('PRODUCTION_GATE_FAILED', '制片门禁未通过，不能提交画布', HttpStatus.CONFLICT, gateResult);
    return this.prisma.$transaction(async (transaction) => {
      if (input.lease !== binding.lease) {
        throw new DomainError('PRODUCTION_SESSION_LEASE_MISMATCH', '工具参数 lease 与当前 Director 绑定不一致', HttpStatus.CONFLICT);
      }
      const authorizedSession = await transaction.agentSession.findFirst({
        where: { id: binding.sessionId, userId: binding.userId },
        select: { directorThreadId: true },
      });
      if (!authorizedSession) throw new DomainError('AGENT_SESSION_NOT_FOUND', 'Agent Session 不存在', HttpStatus.NOT_FOUND);
      if (authorizedSession.directorThreadId !== binding.threadId) {
        throw new DomainError('AGENT_TOOL_FORBIDDEN', '只有当前根 Director 可以重试或提交制片计划', HttpStatus.FORBIDDEN);
      }
      const previousCommit = await transaction.agentPlanCommit.findUnique({
        where: { sessionId_requestId: { sessionId: binding.sessionId, requestId: input.requestId } },
      });
      if (previousCommit) {
        if (previousCommit.planHash !== input.planHash || previousCommit.compileHash !== input.compileHash
          || previousCommit.baseRevision !== input.baseRevision || previousCommit.planId !== input.planId) {
          throw new DomainError('PRODUCTION_IDEMPOTENCY_CONFLICT', 'requestId 已被另一份制片提交使用', HttpStatus.CONFLICT);
        }
        const committedRecord = await transaction.agentProductionPlan.findFirst({
          where: { sessionId: binding.sessionId, state: 'COMMITTED' },
          orderBy: { revision: 'desc' },
        });
        if (!committedRecord) throw new DomainError('PRODUCTION_COMMIT_RECORD_CORRUPT', '提交记录缺少 COMMITTED 计划 revision', HttpStatus.INTERNAL_SERVER_ERROR);
        return {
          applied: false,
          commitId: previousCommit.id,
          plan: this.productionPlanRecord(committedRecord),
          revision: previousCommit.resultRevision,
          compileHash: previousCommit.compileHash,
          operations: canvasOperationSchema.array().parse(previousCommit.operations),
          idMap: this.stringRecord(previousCommit.idMap),
        };
      }

      const { session, canvas, plan } = await this.requireProductionCommitSafety(transaction, binding, input);
      if (input.compileHash !== mutation.compileHash || mutation.planId !== plan.id || mutation.planHash !== plan.planHash
        || mutation.baseRevision !== canvas.revision) {
        throw new DomainError('PRODUCTION_COMPILE_HASH_MISMATCH', '提交参数与服务端重新编译结果不一致', HttpStatus.CONFLICT);
      }
      const previewEvents = await transaction.agentEvent.findMany({
        where: { sessionId: session.id, type: 'production.preview.ready' },
        orderBy: { seq: 'desc' }, take: 50, select: { payload: true },
      });
      const preview = previewEvents.map((event) => this.productionPreviewResult(event.payload)).find((candidate) => (
        candidate?.receipt.requestId === input.requestId
        && candidate.receipt.planId === input.planId
        && candidate.receipt.planHash === input.planHash
        && candidate.receipt.compileHash === input.compileHash
        && candidate.receipt.baseRevision === input.baseRevision
      ));
      if (!preview) throw new DomainError('PRODUCTION_PREVIEW_REQUIRED', '提交前必须先生成匹配的成功预览', HttpStatus.CONFLICT);
      if (Date.parse(preview.receipt.expiresAt) <= Date.now()) {
        throw new DomainError('PRODUCTION_PREVIEW_EXPIRED', '制片预览已过期，请重新预览', HttpStatus.CONFLICT);
      }
      if (preview.requiresApproval) {
        const approval = await transaction.agentPlanApproval.findFirst({
          where: {
            sessionId: session.id,
            targetKind: 'DESTRUCTIVE_PREVIEW',
            targetId: plan.id,
            targetHash: mutation.compileHash,
            decision: 'APPROVED',
          },
          orderBy: { createdAt: 'desc' },
        });
        if (!approval) throw new DomainError('PRODUCTION_DESTRUCTIVE_APPROVAL_REQUIRED', '该预览会删除或覆盖已有结果，必须先获得用户确认', HttpStatus.CONFLICT);
      }

      const baseGraph = canvasGraphSchema.parse(canvas.graph);
      const replayedGraph = applyNormalizedCanvasOperations(baseGraph, mutation.operations);
      const parsedCompiledGraph = canvasGraphSchema.parse(compiledGraph);
      if (canonicalJsonStringify(replayedGraph) !== canonicalJsonStringify(parsedCompiledGraph)) {
        throw new DomainError('PRODUCTION_COMPILE_REPLAY_MISMATCH', '事务内重放结果与预览编译图不一致', HttpStatus.CONFLICT);
      }
      const references = this.assetReferences(parsedCompiledGraph);
      const assetIds = [...new Set(references.map((reference) => reference.assetId))];
      if (assetIds.length) {
        const assets = await transaction.asset.findMany({
          where: { id: { in: assetIds }, userId: binding.userId, status: 'READY', deletedAt: null },
          select: { id: true, kind: true },
        });
        if (assets.length !== assetIds.length) throw new DomainError('INVALID_ASSET_REFERENCE', '编译画布引用了不存在或未就绪的素材');
        const imageAssetIds = new Set(parsedCompiledGraph.nodes.filter((node) => node.type === 'generate.image').flatMap((node) => node.config.imageAssetIds));
        if (assets.some((asset) => imageAssetIds.has(asset.id) && asset.kind !== 'IMAGE')) {
          throw new DomainError('INVALID_IMAGE_REFERENCE', '生图节点只能引用图片素材');
        }
      }

      await this.appendEvent(transaction, session.id, 'production.commit.started', {
        requestId: input.requestId, planId: plan.id, planHash: plan.planHash, compileHash: mutation.compileHash,
        baseRevision: canvas.revision,
      });
      const claimed = await transaction.canvas.updateMany({
        where: { id: canvas.id, revision: canvas.revision },
        data: { graph: parsedCompiledGraph as Prisma.InputJsonValue, revision: { increment: 1 } },
      });
      if (claimed.count !== 1) throw new DomainError('PRODUCTION_STALE_CANVAS_REVISION', '画布在预览后已变化，请重新预览', HttpStatus.CONFLICT);
      const resultRevision = canvas.revision + 1;
      await transaction.assetReference.deleteMany({ where: { canvasId: canvas.id } });
      if (references.length) await transaction.assetReference.createMany({ data: references.map((reference) => ({ ...reference, canvasId: canvas.id })) });
      await transaction.canvasVersion.create({
        data: { canvasId: canvas.id, version: resultRevision, graph: parsedCompiledGraph as Prisma.InputJsonValue, productionContext: canvas.productionContext ?? Prisma.DbNull },
      });
      await transaction.agentOperation.create({
        data: {
          sessionId: session.id, userId: binding.userId, projectId: session.projectId, canvasId: session.canvasId,
          requestId: input.requestId, lease: binding.lease, baseRevision: canvas.revision, resultRevision,
          operations: mutation.operations as Prisma.InputJsonValue, idMap: mutation.stableKeyMap as Prisma.InputJsonValue,
        },
      });
      const commit = await transaction.agentPlanCommit.create({
        data: {
          sessionId: session.id, planId: plan.id, userId: binding.userId, projectId: session.projectId, canvasId: session.canvasId,
          requestId: input.requestId, lease: binding.lease, planHash: plan.planHash, compileHash: mutation.compileHash,
          baseRevision: canvas.revision, resultRevision, operations: mutation.operations as Prisma.InputJsonValue,
          idMap: mutation.stableKeyMap as Prisma.InputJsonValue, preview: preview as unknown as Prisma.InputJsonValue,
        },
      });
      const committedCandidate = {
        schemaVersion: 'production-plan.v1' as const,
        id: nanoid(24), revision: plan.revision + 1, sessionId: plan.sessionId, projectId: plan.projectId, canvasId: plan.canvasId,
        state: 'COMMITTED' as const, request: plan.request,
        baseline: { ...plan.baseline, canvasRevision: resultRevision, graphHash: hashProductionValue(parsedCompiledGraph) },
        routing: plan.routing, artifacts: plan.artifacts, approvalIds: plan.approvalIds,
        reviewIds: plan.reviewIds, issueDispositions: plan.issueDispositions,
      };
      const committedPlan = productionPlanV1Schema.parse({ ...committedCandidate, planHash: hashProductionValue(committedCandidate) });
      await transaction.agentProductionPlan.create({
        data: {
          id: committedPlan.id, sessionId: committedPlan.sessionId, userId: binding.userId,
          projectId: committedPlan.projectId, canvasId: committedPlan.canvasId, previousPlanId: plan.id,
          schemaVersion: committedPlan.schemaVersion, revision: committedPlan.revision, state: committedPlan.state,
          request: committedPlan.request as Prisma.InputJsonValue, baseline: committedPlan.baseline as Prisma.InputJsonValue,
          routing: committedPlan.routing as Prisma.InputJsonValue, artifactRefs: committedPlan.artifacts as Prisma.InputJsonValue,
          approvalIds: committedPlan.approvalIds as Prisma.InputJsonValue, reviewIds: committedPlan.reviewIds as Prisma.InputJsonValue,
          issueDispositions: committedPlan.issueDispositions as Prisma.InputJsonValue, planHash: committedPlan.planHash,
        },
      });
      await this.appendEvent(transaction, session.id, 'canvas.operations', {
        requestId: input.requestId, revision: resultRevision, operations: mutation.operations, idMap: mutation.stableKeyMap,
      } as Prisma.InputJsonValue);
      await this.appendEvent(transaction, session.id, 'production.commit.completed', {
        commitId: commit.id, requestId: input.requestId, planId: plan.id, committedPlanId: committedPlan.id,
        planHash: plan.planHash, compileHash: mutation.compileHash, resultRevision,
      });
      await transaction.auditLog.create({
        data: {
          userId: binding.userId, action: 'AGENT_PRODUCTION_PLAN_COMMITTED', entityType: 'AgentPlanCommit', entityId: commit.id,
          data: { sessionId: session.id, projectId: session.projectId, canvasId: session.canvasId, planId: plan.id, planHash: plan.planHash, compileHash: mutation.compileHash, baseRevision: canvas.revision, resultRevision },
        },
      });
      return {
        applied: true, commitId: commit.id, plan: committedPlan, revision: resultRevision,
        compileHash: mutation.compileHash, operations: mutation.operations, idMap: mutation.stableKeyMap,
      };
    });
  }

  async inspectProduction(binding: AgentToolBinding, input: ProductionInspectInput): Promise<Record<string, unknown>> {
    const session = await this.prisma.agentSession.findFirst({ where: { id: binding.sessionId, userId: binding.userId } });
    if (!session) throw new DomainError('AGENT_SESSION_NOT_FOUND', 'Agent Session 不存在', HttpStatus.NOT_FOUND);
    if (session.directorThreadId !== binding.threadId) throw new DomainError('AGENT_TOOL_FORBIDDEN', '只有已登记的 Director 可以读取制作设置', HttpStatus.FORBIDDEN);
    if (session.lease !== binding.lease || !['RUNNING', 'REVIEWING'].includes(session.status)) {
      throw new DomainError('AGENT_TOOL_LEASE_EXPIRED', 'Agent 工具租约已失效', HttpStatus.CONFLICT);
    }
    const canvas = await this.prisma.canvas.findUnique({ where: { id: session.canvasId }, include: { project: true } });
    if (!canvas) throw new DomainError('CANVAS_NOT_FOUND', '场景不存在', HttpStatus.NOT_FOUND);
    const graph = canvasGraphSchema.parse(canvas.graph);
    const project = projectProductionContextSchema.parse(canvas.project.productionContext ?? {});
    const scene = normalizeSceneProductionContext(sceneProductionContextSchema.parse(canvas.productionContext ?? {}));
    const compiled = compileCanvasProductionContext({ graph, project, scene });
    const sceneResolved = resolveNodeProductionContext({ project, scene });
    const base = {
      project: { id: canvas.project.id, name: canvas.project.name, settingsRevision: canvas.project.settingsRevision, raw: project },
      scene: { id: canvas.id, name: canvas.name, revision: canvas.revision, raw: scene },
    };
    if (input.scope === 'project') {
      return {
        scope: 'project',
        ...base.project,
        effective: project,
        sources: Object.fromEntries(Object.entries(sceneResolved.sources).filter(([field]) => field.startsWith('project.') || field.startsWith('characters.'))),
      };
    }
    if (input.scope === 'scene') {
      return { scope: 'scene', ...base, effective: sceneResolved.effective, sources: sceneResolved.sources };
    }
    if (input.scope === 'group') {
      const group = (graph.groups ?? []).find((candidate) => candidate.id === input.targetId);
      if (!group) throw new DomainError('GROUP_NOT_FOUND', '分组不存在', HttpStatus.NOT_FOUND);
      const resolved = resolveNodeProductionContext({ project, scene, ...(group.productionContext ? { group: group.productionContext } : {}) });
      return {
        scope: 'group',
        ...base,
        target: { id: group.id, name: group.name, raw: group.productionContext ?? productionVariablesSchema.parse({}), ...resolved },
      };
    }
    const node = graph.nodes.find((candidate) => candidate.id === input.targetId);
    if (!node) throw new DomainError('NODE_NOT_FOUND', '节点不存在', HttpStatus.NOT_FOUND);
    const group = node.groupId ? (graph.groups ?? []).find((candidate) => candidate.id === node.groupId) : undefined;
    const resolved = resolveNodeProductionContext({
      project,
      scene,
      ...(group?.productionContext ? { group: group.productionContext } : {}),
      ...(node.productionContext ? { node: node.productionContext } : {}),
    });
    return {
      scope: 'node',
      ...base,
      target: {
        id: node.id,
        name: node.name,
        groupId: node.groupId ?? null,
        raw: node.productionContext ?? productionVariablesSchema.parse({}),
        ...resolved,
        compilation: compiled.nodes[node.id] ?? null,
      },
    };
  }

  async updateProduction(binding: AgentToolBinding, input: ProductionUpdateInput): Promise<Record<string, unknown>> {
    return this.prisma.$transaction(async (transaction) => {
      const session = await transaction.agentSession.findFirst({ where: { id: binding.sessionId, userId: binding.userId } });
      if (!session) throw new DomainError('AGENT_SESSION_NOT_FOUND', 'Agent Session 不存在', HttpStatus.NOT_FOUND);
      if (session.directorThreadId !== binding.threadId) throw new DomainError('AGENT_TOOL_FORBIDDEN', '只有已登记的 Director 可以修改制作设置', HttpStatus.FORBIDDEN);
      if (session.status !== 'RUNNING' || session.lease !== binding.lease) throw new DomainError('AGENT_TOOL_LEASE_EXPIRED', 'Agent 写入租约已失效', HttpStatus.CONFLICT);
      const lock = await transaction.agentProjectLock.updateMany({
        where: { projectId: session.projectId, sessionId: session.id, lease: binding.lease },
        data: { updatedAt: new Date() },
      });
      if (lock.count !== 1) throw new DomainError('AGENT_TOOL_LEASE_EXPIRED', 'Agent 写入租约已失效', HttpStatus.CONFLICT);

      const previous = await transaction.agentOperation.findUnique({ where: { sessionId_requestId: { sessionId: session.id, requestId: input.requestId } } });
      if (previous) {
        const storedInput = Array.isArray(previous.operations) && previous.operations.length === 1
          ? productionUpdateInputSchema.safeParse(previous.operations[0])
          : null;
        if (!storedInput?.success) {
          throw new DomainError('AGENT_REQUEST_ID_CONFLICT', 'requestId 已被其他类型的 Agent 操作使用', HttpStatus.CONFLICT);
        }
        return { ...this.jsonRecord(previous.idMap), applied: false };
      }

      const canvas = await transaction.canvas.findUnique({ where: { id: session.canvasId }, include: { project: true } });
      if (!canvas) throw new DomainError('CANVAS_NOT_FOUND', '场景不存在', HttpStatus.NOT_FOUND);
      let graph = canvasGraphSchema.parse(canvas.graph);
      let projectName = canvas.project.name;
      let sceneName = canvas.name;
      let projectContext = projectProductionContextSchema.parse(canvas.project.productionContext ?? {});
      let sceneContext = normalizeSceneProductionContext(sceneProductionContextSchema.parse(canvas.productionContext ?? {}));
      let settingsRevision = canvas.project.settingsRevision;

      if (input.scope === 'project') {
        if (input.name !== undefined) projectName = input.name;
        if (input.productionContext !== undefined) projectContext = projectProductionContextSchema.parse({ ...projectContext, ...input.productionContext });
        const claimed = await transaction.project.updateMany({
          where: { id: canvas.projectId, settingsRevision: canvas.project.settingsRevision },
          data: { name: projectName, productionContext: projectContext as Prisma.InputJsonValue, settingsRevision: { increment: 1 } },
        });
        if (claimed.count !== 1) throw new DomainError('PROJECT_SETTINGS_REVISION_CONFLICT', '项目设置已被其他修改更新', HttpStatus.CONFLICT);
        settingsRevision += 1;
      } else if (input.scope === 'scene') {
        if (input.name !== undefined) sceneName = input.name;
        if (input.productionContext !== undefined) sceneContext = normalizeSceneProductionContext(sceneProductionContextSchema.parse({ ...sceneContext, ...input.productionContext }));
      } else if (input.scope === 'group') {
        const index = (graph.groups ?? []).findIndex((group) => group.id === input.targetId);
        if (index < 0) throw new DomainError('GROUP_NOT_FOUND', '分组不存在', HttpStatus.NOT_FOUND);
        const current = graph.groups![index]!;
        graph.groups![index] = {
          ...current,
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(input.productionContext !== undefined
            ? { productionContext: productionVariablesSchema.parse({ ...(current.productionContext ?? {}), ...input.productionContext }) }
            : {}),
        };
      } else {
        const index = graph.nodes.findIndex((node) => node.id === input.targetId);
        if (index < 0) throw new DomainError('NODE_NOT_FOUND', '节点不存在', HttpStatus.NOT_FOUND);
        const current = graph.nodes[index]!;
        graph.nodes[index] = canvasNodeSchema.parse({
          ...current,
          ...(input.name !== undefined ? { name: input.name, nameMode: 'manual' } : {}),
          ...(input.productionContext !== undefined
            ? { productionContext: productionVariablesSchema.parse({ ...(current.productionContext ?? {}), ...input.productionContext }) }
            : {}),
        });
      }

      const claimedCanvas = await transaction.canvas.updateMany({
        where: { id: canvas.id, revision: canvas.revision },
        data: {
          graph: graph as Prisma.InputJsonValue,
          name: sceneName,
          productionContext: sceneContext as Prisma.InputJsonValue,
          revision: { increment: 1 },
        },
      });
      if (claimedCanvas.count !== 1) throw new DomainError('CANVAS_REVISION_CONFLICT', '场景已被其他修改更新', HttpStatus.CONFLICT);
      const revision = canvas.revision + 1;
      const result = {
        applied: true,
        scope: input.scope,
        targetId: 'targetId' in input ? input.targetId : input.scope === 'scene' ? canvas.id : canvas.projectId,
        revision,
        settingsRevision,
        project: { name: projectName, productionContext: projectContext },
        scene: { name: sceneName, productionContext: sceneContext },
        graph,
      };
      await transaction.agentOperation.create({
        data: {
          sessionId: session.id,
          userId: binding.userId,
          projectId: session.projectId,
          canvasId: session.canvasId,
          requestId: input.requestId,
          lease: binding.lease,
          baseRevision: canvas.revision,
          resultRevision: revision,
          operations: [input] as Prisma.InputJsonValue,
          idMap: result as Prisma.InputJsonValue,
        },
      });
      await transaction.auditLog.create({
        data: { userId: binding.userId, action: 'AGENT_PRODUCTION_UPDATED', entityType: input.scope, entityId: result.targetId, data: { sessionId: session.id, canvasId: canvas.id, requestId: input.requestId, revision, settingsRevision } },
      });
      await this.appendEvent(transaction, session.id, 'production.updated', result as Prisma.InputJsonValue);
      return result;
    });
  }

  async transition(
    userId: string,
    sessionId: string,
    lease: number,
    from: AgentSessionStatus[],
    status: AgentSessionStatus,
  ): Promise<AgentSessionDto> {
    return this.prisma.$transaction(async (transaction) => {
      const data: Prisma.AgentSessionUpdateManyMutationInput = { status };
      if (status === 'PLANNING') data.startedAt = new Date();
      const changed = await transaction.agentSession.updateMany({
        where: { id: sessionId, userId, lease, status: { in: from } },
        data,
      });
      if (changed.count !== 1) throw new DomainError('AGENT_TOOL_LEASE_EXPIRED', 'Agent 工作流租约已失效', HttpStatus.CONFLICT);
      const session = await transaction.agentSession.findUniqueOrThrow({ where: { id: sessionId } });
      await this.appendEvent(transaction, sessionId, 'session.status', { status });
      return this.toDto(session);
    });
  }

  async registerThread(
    userId: string,
    sessionId: string,
    lease: number,
    role: AgentThreadRole,
    threadId: string,
    metadata?: AgentThreadTraceMetadata,
  ): Promise<void> {
    await this.prisma.$transaction(async (transaction) => {
      const field = role === 'director' ? { directorThreadId: threadId }
        : role === 'story' ? { storyThreadId: threadId }
          : role === 'architect' ? { architectThreadId: threadId }
            : { reviewerThreadId: threadId };
      const changed = await transaction.agentSession.updateMany({
        where: { id: sessionId, userId, lease, status: { in: ['QUEUED', 'PLANNING', 'RUNNING', 'REVIEWING'] } },
        data: field,
      });
      if (changed.count !== 1) throw new DomainError('AGENT_TOOL_LEASE_EXPIRED', 'Agent 工作流租约已失效', HttpStatus.CONFLICT);
      await this.appendEvent(transaction, sessionId, 'agent.started', { role, threadId, ...(metadata ?? {}) });
    });
  }

  async appendSessionEvent(
    userId: string,
    sessionId: string,
    lease: number,
    type: AgentEventType,
    payload: Prisma.InputJsonValue,
  ): Promise<void> {
    await this.prisma.$transaction(async (transaction) => {
      const session = await transaction.agentSession.findFirst({
        where: { id: sessionId, userId, lease, status: { in: ['QUEUED', 'PLANNING', 'RUNNING', 'REVIEWING'] } },
        select: { id: true },
      });
      if (!session) throw new DomainError('AGENT_TOOL_LEASE_EXPIRED', 'Agent 工作流租约已失效', HttpStatus.CONFLICT);
      await this.appendEvent(transaction, sessionId, type, payload);
    });
  }

  async complete(userId: string, sessionId: string, lease: number, warnings: string[]): Promise<AgentSessionDto> {
    return this.prisma.$transaction(async (transaction) => {
      const current = await transaction.agentSession.findFirst({ where: { id: sessionId, userId, lease } });
      if (!current || !['RUNNING', 'REVIEWING'].includes(current.status)) {
        throw new DomainError('AGENT_TOOL_LEASE_EXPIRED', 'Agent 工作流租约已失效', HttpStatus.CONFLICT);
      }
      const canvas = await transaction.canvas.findUnique({ where: { id: current.canvasId }, include: { project: true } });
      if (!canvas) throw new DomainError('CANVAS_NOT_FOUND', '画布不存在', HttpStatus.NOT_FOUND);
      const claimed = await transaction.agentSession.updateMany({
        where: { id: sessionId, userId, lease, status: { in: ['RUNNING', 'REVIEWING'] } },
        data: { status: 'SUCCEEDED', finalRevision: canvas.revision, finalSettingsRevision: canvas.project.settingsRevision, warnings, finishedAt: new Date() },
      });
      if (claimed.count !== 1) throw new DomainError('AGENT_TOOL_LEASE_EXPIRED', 'Agent 工作流租约已失效', HttpStatus.CONFLICT);
      const finished = await transaction.agentSession.findUniqueOrThrow({ where: { id: sessionId } });
      await transaction.agentProjectLock.deleteMany({ where: { sessionId, lease } });
      await this.appendEvent(transaction, sessionId, 'session.status', { status: 'SUCCEEDED', finalRevision: canvas.revision, finalSettingsRevision: canvas.project.settingsRevision, warnings });
      await transaction.auditLog.create({
        data: { userId, action: 'AGENT_SESSION_SUCCEEDED', entityType: 'AgentSession', entityId: sessionId, data: { projectId: current.projectId, finalRevision: canvas.revision, warningCount: warnings.length } },
      });
      return this.toDto(finished);
    });
  }

  async fail(userId: string, sessionId: string, lease: number, errorCode: string, errorMessage: string): Promise<AgentSessionDto> {
    return this.prisma.$transaction(async (transaction) => {
      const current = await transaction.agentSession.findFirst({ where: { id: sessionId, userId } });
      if (!current) throw new DomainError('AGENT_SESSION_NOT_FOUND', 'Agent Session 不存在', HttpStatus.NOT_FOUND);
      if (!['QUEUED', 'PLANNING', 'RUNNING', 'REVIEWING'].includes(current.status) || current.lease !== lease) return this.toDto(current);
      const canvas = await transaction.canvas.findUnique({ where: { id: current.canvasId }, include: { project: true } });
      const claimed = await transaction.agentSession.updateMany({
        where: { id: sessionId, userId, lease, status: { in: ['QUEUED', 'PLANNING', 'RUNNING', 'REVIEWING'] } },
        data: {
          status: 'FAILED', lease: { increment: 1 }, finalRevision: canvas?.revision ?? current.startRevision,
          finalSettingsRevision: canvas?.project.settingsRevision ?? current.startSettingsRevision,
          errorCode: errorCode.slice(0, 100), errorMessage: errorMessage.slice(0, 2_000), finishedAt: new Date(),
        },
      });
      if (claimed.count !== 1) {
        const latest = await transaction.agentSession.findFirst({ where: { id: sessionId, userId } });
        if (!latest) throw new DomainError('AGENT_SESSION_NOT_FOUND', 'Agent Session 不存在', HttpStatus.NOT_FOUND);
        return this.toDto(latest);
      }
      const failed = await transaction.agentSession.findUniqueOrThrow({ where: { id: sessionId } });
      await transaction.agentProjectLock.deleteMany({ where: { sessionId } });
      await this.appendEvent(transaction, sessionId, 'error', { code: errorCode.slice(0, 100), message: errorMessage.slice(0, 2_000) });
      await this.appendEvent(transaction, sessionId, 'session.status', { status: 'FAILED', finalRevision: failed.finalRevision, finalSettingsRevision: failed.finalSettingsRevision });
      await transaction.auditLog.create({
        data: { userId, action: 'AGENT_SESSION_FAILED', entityType: 'AgentSession', entityId: sessionId, data: { projectId: current.projectId, errorCode: errorCode.slice(0, 100) } },
      });
      return this.toDto(failed);
    });
  }

  async recoverInterruptedSessions(): Promise<number> {
    const sessions = await this.prisma.agentSession.findMany({ where: { status: { in: [...activeAgentSessionStatuses] } } });
    for (const session of sessions) {
      await this.prisma.$transaction(async (transaction) => {
        const canvas = await transaction.canvas.findUnique({ where: { id: session.canvasId }, include: { project: true } });
        await transaction.agentSession.update({
          where: { id: session.id },
          data: {
            status: 'FAILED', lease: { increment: 1 }, finalRevision: canvas?.revision ?? session.startRevision,
            finalSettingsRevision: canvas?.project.settingsRevision ?? session.startSettingsRevision,
            errorCode: 'API_RESTARTED', errorMessage: 'API 重启，活动 Agent Session 已结束', finishedAt: new Date(),
          },
        });
        await transaction.agentProjectLock.deleteMany({ where: { sessionId: session.id } });
        await this.appendEvent(transaction, session.id, 'error', { code: 'API_RESTARTED', message: 'API 重启，活动 Agent Session 已结束' });
        await this.appendEvent(transaction, session.id, 'session.status', { status: 'FAILED', finalRevision: canvas?.revision ?? session.startRevision, finalSettingsRevision: canvas?.project.settingsRevision ?? session.startSettingsRevision });
        await transaction.auditLog.create({
          data: { userId: session.userId, action: 'AGENT_SESSION_FAILED', entityType: 'AgentSession', entityId: session.id, data: { projectId: session.projectId, errorCode: 'API_RESTARTED' } },
        });
      });
    }
    await this.prisma.agentRoleAssignment.updateMany({
      where: { status: { in: ['PENDING', 'RUNNING'] }, session: { status: { in: ['STOPPED', 'FAILED', 'SUCCEEDED'] } } },
      data: { status: 'INTERRUPTED', errorCode: 'SESSION_ENDED', errorMessage: '所属会话已结束，专业任务没有返回可保存结果', finishedAt: new Date() },
    });
    return sessions.length;
  }

  async beginStop(userId: string, sessionId: string): Promise<{ session: AgentSessionDto; threadIds: string[] }> {
    return this.prisma.$transaction(async (transaction) => {
      const current = await transaction.agentSession.findFirst({ where: { id: sessionId, userId } });
      if (!current) throw new DomainError('AGENT_SESSION_NOT_FOUND', 'Agent Session 不存在', HttpStatus.NOT_FOUND);
      const threadIds = this.threadIds(current);
      if (!['QUEUED', 'PLANNING', 'RUNNING', 'REVIEWING'].includes(current.status)) {
        return { session: this.toDto(current), threadIds };
      }

      const claimed = await transaction.agentSession.updateMany({
        where: { id: sessionId, userId, status: { in: activeAgentSessionStatuses.filter((status) => status !== 'STOPPING') } },
        data: { status: 'STOPPING', lease: { increment: 1 } },
      });
      const stopping = await transaction.agentSession.findUniqueOrThrow({ where: { id: sessionId } });
      if (claimed.count !== 1) return { session: this.toDto(stopping), threadIds: this.threadIds(stopping) };

      // Close prepared workers as well as active ones in the same transaction as
      // lease invalidation. A resumed session must not inherit orphaned PENDING
      // tasks or accept output from the old worker generation.
      await transaction.agentRoleAssignment.updateMany({
        where: { sessionId, status: { in: ['PENDING', 'RUNNING'] } },
        data: { status: 'INTERRUPTED', errorCode: 'SESSION_STOPPED', errorMessage: '用户已停止本轮专业任务', finishedAt: new Date() },
      });

      await transaction.agentProjectLock.updateMany({
        where: { sessionId, lease: current.lease },
        data: { lease: stopping.lease },
      });
      await this.appendEvent(transaction, sessionId, 'session.status', { status: 'STOPPING' });
      await transaction.auditLog.create({
        data: { userId, action: 'AGENT_SESSION_STOPPING', entityType: 'AgentSession', entityId: sessionId, data: { projectId: current.projectId } },
      });
      return { session: this.toDto(stopping), threadIds: this.threadIds(stopping) };
    });
  }

  async finishStop(userId: string, sessionId: string): Promise<AgentSessionDto> {
    return this.prisma.$transaction(async (transaction) => {
      const current = await transaction.agentSession.findFirst({ where: { id: sessionId, userId } });
      if (!current) throw new DomainError('AGENT_SESSION_NOT_FOUND', 'Agent Session 不存在', HttpStatus.NOT_FOUND);
      if (current.status !== 'STOPPING') return this.toDto(current);
      const canvas = await transaction.canvas.findUnique({ where: { id: current.canvasId }, include: { project: true } });
      if (!canvas) throw new DomainError('CANVAS_NOT_FOUND', '画布不存在', HttpStatus.NOT_FOUND);
      const claimed = await transaction.agentSession.updateMany({
        where: { id: sessionId, userId, status: 'STOPPING', lease: current.lease },
        data: { status: 'STOPPED', finalRevision: canvas.revision, finalSettingsRevision: canvas.project.settingsRevision, finishedAt: new Date() },
      });
      if (claimed.count !== 1) {
        const latest = await transaction.agentSession.findFirst({ where: { id: sessionId, userId } });
        if (!latest) throw new DomainError('AGENT_SESSION_NOT_FOUND', 'Agent Session 不存在', HttpStatus.NOT_FOUND);
        return this.toDto(latest);
      }
      const stopped = await transaction.agentSession.findUniqueOrThrow({ where: { id: sessionId } });
      await transaction.agentProjectLock.deleteMany({ where: { sessionId, lease: current.lease } });
      await this.appendEvent(transaction, sessionId, 'session.status', { status: 'STOPPED', finalRevision: canvas.revision, finalSettingsRevision: canvas.project.settingsRevision });
      await transaction.auditLog.create({
        data: { userId, action: 'AGENT_SESSION_STOPPED', entityType: 'AgentSession', entityId: sessionId, data: { projectId: current.projectId, finalRevision: canvas.revision } },
      });
      return this.toDto(stopped);
    });
  }

  async applyOperations(binding: AgentToolBinding, input: CanvasOperationBatch): Promise<AppliedAgentCanvasOperations> {
    return this.prisma.$transaction(async (transaction) => {
      const session = await transaction.agentSession.findFirst({ where: { id: binding.sessionId, userId: binding.userId } });
      if (!session) throw new DomainError('AGENT_SESSION_NOT_FOUND', 'Agent Session 不存在', HttpStatus.NOT_FOUND);
      if (session.directorThreadId !== binding.threadId) {
        throw new DomainError('AGENT_TOOL_FORBIDDEN', '只有已登记的 Director 可以修改画布', HttpStatus.FORBIDDEN);
      }
      if (session.status !== 'RUNNING' || session.lease !== binding.lease) {
        throw new DomainError('AGENT_TOOL_LEASE_EXPIRED', 'Agent 写入租约已失效', HttpStatus.CONFLICT);
      }
      const lock = await transaction.agentProjectLock.updateMany({
        where: { projectId: session.projectId, sessionId: session.id, lease: binding.lease },
        data: { updatedAt: new Date() },
      });
      if (lock.count !== 1) {
        throw new DomainError('AGENT_TOOL_LEASE_EXPIRED', 'Agent 写入租约已失效', HttpStatus.CONFLICT);
      }

      const batch = canvasOperationBatchSchema.parse(input);
      const previous = await transaction.agentOperation.findUnique({
        where: { sessionId_requestId: { sessionId: session.id, requestId: batch.requestId } },
      });
      if (previous) {
        const previousOperations = canvasOperationSchema.array().safeParse(previous.operations);
        if (!previousOperations.success) {
          throw new DomainError('AGENT_REQUEST_ID_CONFLICT', 'requestId 已被其他类型的 Agent 操作使用', HttpStatus.CONFLICT);
        }
        return {
          applied: false,
          revision: previous.resultRevision,
          operations: previousOperations.data,
          idMap: this.stringRecord(previous.idMap),
        };
      }

      const canvas = await transaction.canvas.findUnique({ where: { id: session.canvasId } });
      if (!canvas) throw new DomainError('CANVAS_NOT_FOUND', '画布不存在', HttpStatus.NOT_FOUND);
      const graph = canvasGraphSchema.parse(canvas.graph);
      const reduced = applyCanvasOperationBatch(graph, batch, {
        createId: () => globalThis.crypto.randomUUID(),
        autoConnectReferences: true,
      });
      const references = this.assetReferences(reduced.graph);
      const assetIds = [...new Set(references.map((reference) => reference.assetId))];
      if (assetIds.length) {
        const assets = await transaction.asset.findMany({
          where: { id: { in: assetIds }, userId: binding.userId, status: 'READY', deletedAt: null },
          select: { id: true, kind: true },
        });
        if (assets.length !== assetIds.length) throw new DomainError('INVALID_ASSET_REFERENCE', '画布引用了不存在或未就绪的素材');
        const imageAssetIds = new Set(reduced.graph.nodes.filter((node) => node.type === 'generate.image').flatMap((node) => node.config.imageAssetIds));
        if (assets.some((asset) => imageAssetIds.has(asset.id) && asset.kind !== 'IMAGE')) {
          throw new DomainError('INVALID_IMAGE_REFERENCE', '生图节点只能引用图片素材');
        }
      }

      const claimed = await transaction.canvas.updateMany({
        where: { id: canvas.id, revision: canvas.revision },
        data: { graph: reduced.graph as Prisma.InputJsonValue, revision: { increment: 1 } },
      });
      if (claimed.count !== 1) {
        throw new DomainError('CANVAS_REVISION_CONFLICT', '画布已被其他修改更新，请重试', HttpStatus.CONFLICT);
      }
      const resultRevision = canvas.revision + 1;
      await transaction.assetReference.deleteMany({ where: { canvasId: canvas.id } });
      if (references.length) {
        await transaction.assetReference.createMany({ data: references.map((reference) => ({ ...reference, canvasId: canvas.id })) });
      }
      await transaction.agentOperation.create({
        data: {
          sessionId: session.id,
          userId: binding.userId,
          projectId: session.projectId,
          canvasId: session.canvasId,
          requestId: batch.requestId,
          lease: binding.lease,
          baseRevision: canvas.revision,
          resultRevision,
          operations: reduced.operations as Prisma.InputJsonValue,
          idMap: reduced.idMap as Prisma.InputJsonValue,
        },
      });
      await this.appendEvent(transaction, session.id, 'canvas.operations', {
        requestId: batch.requestId,
        revision: resultRevision,
        operations: reduced.operations,
        idMap: reduced.idMap,
      } as Prisma.InputJsonValue);
      return { applied: true, revision: resultRevision, operations: reduced.operations, idMap: reduced.idMap };
    });
  }

  async undo(userId: string, sessionId: string): Promise<UndoAgentSessionResult> {
    return this.prisma.$transaction(async (transaction) => {
      const session = await transaction.agentSession.findFirst({ where: { id: sessionId, userId } });
      if (!session) throw new DomainError('AGENT_SESSION_NOT_FOUND', 'Agent Session 不存在', HttpStatus.NOT_FOUND);
      if (!['STOPPED', 'FAILED', 'SUCCEEDED'].includes(session.status) || session.finalRevision === null) {
        throw new DomainError('AGENT_SESSION_NOT_FINISHED', 'Agent Session 尚未结束', HttpStatus.CONFLICT);
      }
      if (session.undoneAt) throw new DomainError('AGENT_SESSION_ALREADY_UNDONE', '本次 Agent 修改已经撤销', HttpStatus.CONFLICT);

      const canvas = await transaction.canvas.findUnique({ where: { id: session.canvasId }, include: { project: true } });
      if (!canvas) throw new DomainError('CANVAS_NOT_FOUND', '画布不存在', HttpStatus.NOT_FOUND);
      if (canvas.revision !== session.finalRevision) {
        throw new DomainError('AGENT_UNDO_REVISION_CONFLICT', '画布在本轮 Agent 结束后已被修改，无法撤销本轮修改', HttpStatus.CONFLICT, {
          expectedRevision: session.finalRevision,
          currentRevision: canvas.revision,
        });
      }
      const finalSettingsRevision = session.finalSettingsRevision ?? session.startSettingsRevision;
      if (canvas.project.settingsRevision !== finalSettingsRevision) {
        throw new DomainError('AGENT_UNDO_SETTINGS_REVISION_CONFLICT', '项目设置在本轮 Agent 结束后已被修改，无法撤销本轮修改', HttpStatus.CONFLICT, {
          expectedRevision: finalSettingsRevision,
          currentRevision: canvas.project.settingsRevision,
        });
      }
      const graph = canvasGraphSchema.parse(session.snapshotGraph);
      const projectSnapshot = this.jsonRecord(session.snapshotProjectContext);
      const sceneSnapshot = this.jsonRecord(session.snapshotSceneContext);
      const projectName = typeof projectSnapshot.name === 'string' ? projectSnapshot.name : canvas.project.name;
      const sceneName = typeof sceneSnapshot.name === 'string' ? sceneSnapshot.name : canvas.name;
      const projectContext = projectProductionContextSchema.parse(projectSnapshot.productionContext ?? {});
      const sceneContext = sceneProductionContextSchema.parse(sceneSnapshot.productionContext ?? {});
      const references = this.assetReferences(graph);
      const assetIds = [...new Set(references.map((reference) => reference.assetId))];
      if (assetIds.length) {
        const assets = await transaction.asset.findMany({
          where: { id: { in: assetIds }, userId, status: 'READY', deletedAt: null },
          select: { id: true },
        });
        if (assets.length !== assetIds.length) throw new DomainError('AGENT_UNDO_ASSET_CONFLICT', '启动快照引用的素材已不可用', HttpStatus.CONFLICT);
      }
      const claimed = await transaction.canvas.updateMany({
        where: { id: canvas.id, revision: session.finalRevision },
        data: {
          graph: graph as Prisma.InputJsonValue,
          name: sceneName,
          productionContext: sceneContext as Prisma.InputJsonValue,
          revision: { increment: 1 },
        },
      });
      if (claimed.count !== 1) throw new DomainError('AGENT_UNDO_REVISION_CONFLICT', '画布已被其他修改更新，无法撤销本轮修改', HttpStatus.CONFLICT);
      const claimedProject = await transaction.project.updateMany({
        where: { id: session.projectId, settingsRevision: finalSettingsRevision },
        data: {
          name: projectName,
          productionContext: projectContext as Prisma.InputJsonValue,
          settingsRevision: { increment: 1 },
        },
      });
      if (claimedProject.count !== 1) throw new DomainError('AGENT_UNDO_SETTINGS_REVISION_CONFLICT', '项目设置已变化，无法撤销本轮修改', HttpStatus.CONFLICT);
      await transaction.assetReference.deleteMany({ where: { canvasId: canvas.id } });
      if (references.length) {
        await transaction.assetReference.createMany({ data: references.map((reference) => ({ ...reference, canvasId: canvas.id })) });
      }
      await transaction.agentPlanCommit?.updateMany({
        where: { sessionId: session.id, resultRevision: session.finalRevision, undoneAt: null },
        data: { undoneAt: new Date() },
      });
      const updated = await transaction.agentSession.update({ where: { id: session.id }, data: { undoneAt: new Date() } });
      const revision = canvas.revision + 1;
      const settingsRevision = finalSettingsRevision + 1;
      await this.appendEvent(transaction, session.id, 'session.status', { status: session.status, undone: true, revision, settingsRevision });
      await transaction.auditLog.create({
        data: { userId, action: 'AGENT_SESSION_UNDONE', entityType: 'AgentSession', entityId: session.id, data: { projectId: session.projectId, revision } },
      });
      return {
        session: this.toDto(updated),
        project: { settingsRevision, name: projectName, productionContext: projectContext },
        canvas: { revision, name: sceneName, productionContext: sceneContext, graph },
      };
    });
  }

  private async requireProductionCommitSafety(
    transaction: Prisma.TransactionClient,
    binding: AgentToolBinding,
    input: { planId: string; planHash: string; baseRevision: number; lease: number },
  ) {
    if (input.lease !== binding.lease) {
      throw new DomainError('PRODUCTION_SESSION_LEASE_MISMATCH', '工具参数 lease 与当前 Director 绑定不一致', HttpStatus.CONFLICT);
    }
    const session = await transaction.agentSession.findFirst({ where: { id: binding.sessionId, userId: binding.userId } });
    if (!session) throw new DomainError('AGENT_SESSION_NOT_FOUND', 'Agent Session 不存在', HttpStatus.NOT_FOUND);
    if (session.directorThreadId !== binding.threadId) {
      throw new DomainError('AGENT_TOOL_FORBIDDEN', '只有当前根 Director 可以预览或提交制片计划', HttpStatus.FORBIDDEN);
    }
    if (session.status !== 'RUNNING' || session.lease !== binding.lease) {
      throw new DomainError('PRODUCTION_SESSION_LEASE_EXPIRED', 'Agent Session 已停止或写入租约已失效', HttpStatus.CONFLICT);
    }
    const lock = await transaction.agentProjectLock.updateMany({
      where: { projectId: session.projectId, sessionId: session.id, lease: binding.lease },
      data: { updatedAt: new Date() },
    });
    if (lock.count !== 1) throw new DomainError('PRODUCTION_PROJECT_LOCK_LOST', '项目写入锁已经失效', HttpStatus.CONFLICT);
    const latestRecord = await transaction.agentProductionPlan.findFirst({ where: { sessionId: session.id }, orderBy: { revision: 'desc' } });
    if (!latestRecord || latestRecord.id !== input.planId) {
      throw new DomainError('PRODUCTION_PLAN_STALE', '只能预览或提交当前最新计划 revision', HttpStatus.CONFLICT);
    }
    const plan = this.productionPlanRecord(latestRecord);
    if (plan.planHash !== input.planHash) throw new DomainError('PRODUCTION_PLAN_HASH_MISMATCH', 'planHash 与数据库当前计划不一致', HttpStatus.CONFLICT);
    if (plan.state !== 'READY_TO_COMMIT') throw new DomainError('PRODUCTION_PLAN_NOT_READY', '当前计划尚未达到 READY_TO_COMMIT', HttpStatus.CONFLICT);
    if (plan.projectId !== session.projectId || plan.canvasId !== session.canvasId) {
      throw new DomainError('PRODUCTION_PLAN_SCOPE_MISMATCH', '计划绑定的项目或画布与当前 Session 不一致', HttpStatus.FORBIDDEN);
    }
    const canvas = await transaction.canvas.findUnique({ where: { id: session.canvasId }, include: { project: true } });
    if (!canvas) throw new DomainError('CANVAS_NOT_FOUND', '画布不存在', HttpStatus.NOT_FOUND);
    if (input.baseRevision !== plan.baseline.canvasRevision || canvas.revision !== input.baseRevision) {
      throw new DomainError('PRODUCTION_STALE_CANVAS_REVISION', `计划/预览基于 revision ${input.baseRevision}，当前画布为 ${canvas.revision}`, HttpStatus.CONFLICT);
    }
    if (canvas.project.settingsRevision !== plan.baseline.settingsRevision) {
      throw new DomainError('PRODUCTION_STALE_SETTINGS_REVISION', '项目制作设置在计划创建后已经变化', HttpStatus.CONFLICT);
    }
    if (hashProductionValue(canvasGraphSchema.parse(canvas.graph)) !== plan.baseline.graphHash) {
      throw new DomainError('PRODUCTION_BASELINE_GRAPH_MISMATCH', '画布内容与计划冻结的 graphHash 不一致', HttpStatus.CONFLICT);
    }
    return { session, canvas, plan };
  }

  private productionPreviewResult(value: Prisma.JsonValue): ProductionPreviewResult | null {
    const parsed = productionPreviewResultSchema.safeParse(value);
    return parsed.success ? parsed.data : null;
  }

  private productionPlanRecord(record: AgentProductionPlan): ProductionPlanV1 {
    const candidate = {
      schemaVersion: 'production-plan.v1' as const,
      id: record.id,
      revision: record.revision,
      sessionId: record.sessionId,
      projectId: record.projectId,
      canvasId: record.canvasId,
      state: record.state as ProductionPlanV1['state'],
      request: record.request as ProductionPlanV1['request'],
      baseline: record.baseline as ProductionPlanV1['baseline'],
      routing: record.routing as ProductionPlanV1['routing'],
      artifacts: record.artifactRefs as ProductionPlanV1['artifacts'],
      approvalIds: record.approvalIds as string[],
      reviewIds: record.reviewIds as string[],
      issueDispositions: record.issueDispositions as ProductionPlanV1['issueDispositions'],
    };
    const plan = productionPlanV1Schema.parse({ ...candidate, planHash: hashProductionValue(candidate) });
    if (plan.planHash !== record.planHash) {
      throw new DomainError('PRODUCTION_PLAN_HASH_MISMATCH', '数据库中的制片计划 Hash 校验失败', HttpStatus.INTERNAL_SERVER_ERROR);
    }
    return plan;
  }

  toDto(session: Pick<AgentSession,
    'id' | 'projectId' | 'canvasId' | 'title' | 'status' | 'prompt' | 'startRevision' | 'startSettingsRevision' | 'finalRevision' | 'finalSettingsRevision' | 'lease' | 'brainType' | 'textProviderConfigId' | 'modelId' | 'reasoningEffort'
    | 'warnings' | 'errorCode' | 'errorMessage' | 'startedAt' | 'finishedAt' | 'undoneAt' | 'createdAt' | 'updatedAt'>): AgentSessionDto {
    return {
      id: session.id,
      projectId: session.projectId,
      canvasId: session.canvasId,
      title: session.title,
      status: session.status,
      prompt: session.prompt,
      startRevision: session.startRevision,
      startSettingsRevision: session.startSettingsRevision,
      finalRevision: session.finalRevision,
      finalSettingsRevision: session.finalSettingsRevision,
      lease: session.lease,
      brainType: session.brainType === 'text' ? 'text' : 'codex',
      textProviderConfigId: session.textProviderConfigId,
      modelId: session.modelId,
      reasoningEffort: session.reasoningEffort,
      warnings: Array.isArray(session.warnings) ? session.warnings.filter((warning): warning is string => typeof warning === 'string') : [],
      errorCode: session.errorCode,
      errorMessage: session.errorMessage,
      startedAt: session.startedAt?.toISOString() ?? null,
      finishedAt: session.finishedAt?.toISOString() ?? null,
      undoneAt: session.undoneAt?.toISOString() ?? null,
      createdAt: session.createdAt.toISOString(),
      updatedAt: session.updatedAt.toISOString(),
    };
  }

  private threadIds(session: Pick<AgentSession, 'directorThreadId' | 'storyThreadId' | 'architectThreadId' | 'reviewerThreadId'>): string[] {
    return [session.directorThreadId, session.storyThreadId, session.architectThreadId, session.reviewerThreadId]
      .filter((threadId): threadId is string => Boolean(threadId));
  }

  private assetReferences(graph: CanvasGraph): Array<{ assetId: string; nodeId: string }> {
    return graph.nodes.flatMap((node) => {
      const configured = node.type === 'asset.reference' ? node.config.assetIds
        : node.type === 'generate.image' ? node.config.imageAssetIds
          : [];
      const results = node.resultSnapshot?.artifacts.flatMap((artifact) => artifact.assetId ? [artifact.assetId] : []) ?? [];
      return [...new Set([...configured, ...results])].map((assetId) => ({ assetId, nodeId: node.id }));
    });
  }

  private stringRecord(value: Prisma.JsonValue): Record<string, string> {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
    return Object.fromEntries(Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
  }

  private jsonRecord(value: Prisma.JsonValue | null): Record<string, unknown> {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
    return value as Record<string, unknown>;
  }

  private async appendEvent(transaction: Prisma.TransactionClient, sessionId: string, type: AgentEventType, payload: Prisma.InputJsonValue): Promise<void> {
    const counter = await transaction.agentSession.update({
      where: { id: sessionId },
      data: { nextEventSeq: { increment: 1 } },
      select: { nextEventSeq: true },
    });
    await transaction.agentEvent.create({ data: { sessionId, seq: counter.nextEventSeq, type, payload } });
  }
}
