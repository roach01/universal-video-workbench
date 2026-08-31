import { HttpStatus, Injectable } from '@nestjs/common';
import { Prisma, type AgentSession } from '@prisma/client';
import {
  activeAgentSessionStatuses,
  applyCanvasOperationBatch,
  canvasGraphSchema,
  canvasOperationBatchSchema,
  canvasOperationSchema,
  type AgentEventType,
  type AgentEventDto,
  type AgentSessionDto,
  type AgentSessionStatus,
  type CanvasGraph,
  type CanvasOperation,
  type CanvasOperationBatch,
} from '@uvb/contracts';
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
  canvas: { revision: number; graph: CanvasGraph };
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

  async create(userId: string, projectId: string, input: CreateStoredAgentSession): Promise<AgentSessionDto> {
    try {
      const session = await this.prisma.$transaction(async (transaction) => {
        const project = await transaction.project.findFirst({
          where: { id: projectId, userId, deletedAt: null },
          select: { id: true, canvas: { select: { revision: true, graph: true } } },
        });
        if (!project?.canvas) throw new DomainError('PROJECT_NOT_FOUND', '项目或画布不存在', HttpStatus.NOT_FOUND);

        const created = await transaction.agentSession.create({
          data: {
            userId,
            projectId,
            title: agentSessionTitle(input.prompt),
            prompt: input.prompt,
            brainType: input.brainType,
            textProviderConfigId: input.textProviderConfigId,
            modelId: input.modelId,
            reasoningEffort: input.reasoningEffort,
            snapshotGraph: project.canvas.graph as Prisma.InputJsonValue,
            startRevision: project.canvas.revision,
            lease: 1,
            nextEventSeq: 1,
            events: { create: { seq: 1, type: 'session.status', payload: { status: 'QUEUED' } } },
          },
        });
        await transaction.agentProjectLock.create({ data: { projectId, userId, sessionId: created.id, lease: 1 } });
        await transaction.auditLog.create({
          data: { userId, action: 'AGENT_SESSION_STARTED', entityType: 'AgentSession', entityId: created.id, data: { projectId } },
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

  async list(userId: string, projectId: string): Promise<AgentSessionDto[]> {
    const sessions = await this.prisma.agentSession.findMany({
      where: { userId, projectId },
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

  async getActive(userId: string, projectId: string): Promise<AgentSessionDto | null> {
    const session = await this.prisma.agentSession.findFirst({
      where: { userId, projectId, status: { in: [...activeAgentSessionStatuses] } },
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
        const canvas = await transaction.canvas.findUnique({ where: { projectId: current.projectId }, select: { revision: true } });
        if (!canvas) throw new DomainError('CANVAS_NOT_FOUND', '画布不存在', HttpStatus.NOT_FOUND);
        if (canvas.revision !== current.finalRevision) {
          throw new DomainError(
            'AGENT_RESUME_REVISION_CONFLICT',
            '画布在本轮 Agent 结束后已被修改；请新建对话，避免继续时覆盖后续修改',
            HttpStatus.CONFLICT,
            { expectedRevision: current.finalRevision, currentRevision: canvas.revision },
          );
        }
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
            lease: nextLease,
            finalRevision: null,
            warnings: Prisma.DbNull,
            errorCode: null,
            errorMessage: null,
            directorThreadId: null,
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

  async inspectCanvas(userId: string, sessionId: string): Promise<{ revision: number; graph: CanvasGraph }> {
    const session = await this.prisma.agentSession.findFirst({ where: { id: sessionId, userId }, select: { projectId: true } });
    if (!session) throw new DomainError('AGENT_SESSION_NOT_FOUND', 'Agent Session 不存在', HttpStatus.NOT_FOUND);
    const canvas = await this.prisma.canvas.findUnique({ where: { projectId: session.projectId }, select: { revision: true, graph: true } });
    if (!canvas) throw new DomainError('CANVAS_NOT_FOUND', '画布不存在', HttpStatus.NOT_FOUND);
    return { revision: canvas.revision, graph: canvasGraphSchema.parse(canvas.graph) };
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
      const canvas = await transaction.canvas.findUnique({ where: { projectId: current.projectId }, select: { revision: true } });
      if (!canvas) throw new DomainError('CANVAS_NOT_FOUND', '画布不存在', HttpStatus.NOT_FOUND);
      const claimed = await transaction.agentSession.updateMany({
        where: { id: sessionId, userId, lease, status: { in: ['RUNNING', 'REVIEWING'] } },
        data: { status: 'SUCCEEDED', finalRevision: canvas.revision, warnings, finishedAt: new Date() },
      });
      if (claimed.count !== 1) throw new DomainError('AGENT_TOOL_LEASE_EXPIRED', 'Agent 工作流租约已失效', HttpStatus.CONFLICT);
      const finished = await transaction.agentSession.findUniqueOrThrow({ where: { id: sessionId } });
      await transaction.agentProjectLock.deleteMany({ where: { sessionId, lease } });
      await this.appendEvent(transaction, sessionId, 'session.status', { status: 'SUCCEEDED', finalRevision: canvas.revision, warnings });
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
      const canvas = await transaction.canvas.findUnique({ where: { projectId: current.projectId }, select: { revision: true } });
      const claimed = await transaction.agentSession.updateMany({
        where: { id: sessionId, userId, lease, status: { in: ['QUEUED', 'PLANNING', 'RUNNING', 'REVIEWING'] } },
        data: {
          status: 'FAILED', lease: { increment: 1 }, finalRevision: canvas?.revision ?? current.startRevision,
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
      await this.appendEvent(transaction, sessionId, 'session.status', { status: 'FAILED', finalRevision: failed.finalRevision });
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
        const canvas = await transaction.canvas.findUnique({ where: { projectId: session.projectId }, select: { revision: true } });
        await transaction.agentSession.update({
          where: { id: session.id },
          data: {
            status: 'FAILED', lease: { increment: 1 }, finalRevision: canvas?.revision ?? session.startRevision,
            errorCode: 'API_RESTARTED', errorMessage: 'API 重启，活动 Agent Session 已结束', finishedAt: new Date(),
          },
        });
        await transaction.agentProjectLock.deleteMany({ where: { sessionId: session.id } });
        await this.appendEvent(transaction, session.id, 'error', { code: 'API_RESTARTED', message: 'API 重启，活动 Agent Session 已结束' });
        await this.appendEvent(transaction, session.id, 'session.status', { status: 'FAILED', finalRevision: canvas?.revision ?? session.startRevision });
        await transaction.auditLog.create({
          data: { userId: session.userId, action: 'AGENT_SESSION_FAILED', entityType: 'AgentSession', entityId: session.id, data: { projectId: session.projectId, errorCode: 'API_RESTARTED' } },
        });
      });
    }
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
      const canvas = await transaction.canvas.findUnique({ where: { projectId: current.projectId }, select: { revision: true } });
      if (!canvas) throw new DomainError('CANVAS_NOT_FOUND', '画布不存在', HttpStatus.NOT_FOUND);
      const claimed = await transaction.agentSession.updateMany({
        where: { id: sessionId, userId, status: 'STOPPING', lease: current.lease },
        data: { status: 'STOPPED', finalRevision: canvas.revision, finishedAt: new Date() },
      });
      if (claimed.count !== 1) {
        const latest = await transaction.agentSession.findFirst({ where: { id: sessionId, userId } });
        if (!latest) throw new DomainError('AGENT_SESSION_NOT_FOUND', 'Agent Session 不存在', HttpStatus.NOT_FOUND);
        return this.toDto(latest);
      }
      const stopped = await transaction.agentSession.findUniqueOrThrow({ where: { id: sessionId } });
      await transaction.agentProjectLock.deleteMany({ where: { sessionId, lease: current.lease } });
      await this.appendEvent(transaction, sessionId, 'session.status', { status: 'STOPPED', finalRevision: canvas.revision });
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
        return {
          applied: false,
          revision: previous.resultRevision,
          operations: canvasOperationSchema.array().parse(previous.operations),
          idMap: this.stringRecord(previous.idMap),
        };
      }

      const canvas = await transaction.canvas.findUnique({ where: { projectId: session.projectId } });
      if (!canvas) throw new DomainError('CANVAS_NOT_FOUND', '画布不存在', HttpStatus.NOT_FOUND);
      const graph = canvasGraphSchema.parse(canvas.graph);
      const reduced = applyCanvasOperationBatch(graph, batch, { createId: () => globalThis.crypto.randomUUID() });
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

      const canvas = await transaction.canvas.findUnique({ where: { projectId: session.projectId } });
      if (!canvas) throw new DomainError('CANVAS_NOT_FOUND', '画布不存在', HttpStatus.NOT_FOUND);
      if (canvas.revision !== session.finalRevision) {
        throw new DomainError('AGENT_UNDO_REVISION_CONFLICT', '画布在 Agent 结束后已被修改，无法整次撤销', HttpStatus.CONFLICT, {
          expectedRevision: session.finalRevision,
          currentRevision: canvas.revision,
        });
      }
      const graph = canvasGraphSchema.parse(session.snapshotGraph);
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
        data: { graph: graph as Prisma.InputJsonValue, revision: { increment: 1 } },
      });
      if (claimed.count !== 1) throw new DomainError('AGENT_UNDO_REVISION_CONFLICT', '画布已被其他修改更新，无法整次撤销', HttpStatus.CONFLICT);
      await transaction.assetReference.deleteMany({ where: { canvasId: canvas.id } });
      if (references.length) {
        await transaction.assetReference.createMany({ data: references.map((reference) => ({ ...reference, canvasId: canvas.id })) });
      }
      const updated = await transaction.agentSession.update({ where: { id: session.id }, data: { undoneAt: new Date() } });
      const revision = canvas.revision + 1;
      await this.appendEvent(transaction, session.id, 'session.status', { status: session.status, undone: true, revision });
      await transaction.auditLog.create({
        data: { userId, action: 'AGENT_SESSION_UNDONE', entityType: 'AgentSession', entityId: session.id, data: { projectId: session.projectId, revision } },
      });
      return { session: this.toDto(updated), canvas: { revision, graph } };
    });
  }

  toDto(session: Pick<AgentSession,
    'id' | 'projectId' | 'title' | 'status' | 'prompt' | 'startRevision' | 'finalRevision' | 'lease' | 'brainType' | 'textProviderConfigId' | 'modelId' | 'reasoningEffort'
    | 'warnings' | 'errorCode' | 'errorMessage' | 'startedAt' | 'finishedAt' | 'undoneAt' | 'createdAt' | 'updatedAt'>): AgentSessionDto {
    return {
      id: session.id,
      projectId: session.projectId,
      title: session.title,
      status: session.status,
      prompt: session.prompt,
      startRevision: session.startRevision,
      finalRevision: session.finalRevision,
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

  private async appendEvent(transaction: Prisma.TransactionClient, sessionId: string, type: AgentEventType, payload: Prisma.InputJsonValue): Promise<void> {
    const counter = await transaction.agentSession.update({
      where: { id: sessionId },
      data: { nextEventSeq: { increment: 1 } },
      select: { nextEventSeq: true },
    });
    await transaction.agentEvent.create({ data: { sessionId, seq: counter.nextEventSeq, type, payload } });
  }
}
