import { HttpStatus, Injectable } from '@nestjs/common';
import { Prisma, type AgentArtifact, type AgentArtifactReview, type AgentProductionPlan, type AgentRoleAssignment } from '@prisma/client';
import {
  assetBibleV1Schema,
  editPlanV1Schema,
  imagePromptPackageV1Schema,
  issueDispositionSchema,
  promptPackageV1Schema,
  reviewReportSchema,
  roleAssignmentSchema,
  roleAssignmentPlanSchema,
  shotPlanV1Schema,
  storyPlanV1Schema,
  videoPromptPackageV1Schema,
  type IssueDisposition,
  type PlanApproval,
  type ProductionArtifactKind,
  type ProductionArtifactV1,
  type ProductionPlanState,
  type ProductionPlanV1,
  type ProductionRole,
  type ReviewReport,
  type RoleAssignment,
} from '@uvb/contracts';
import { nanoid } from 'nanoid';
import { DomainError } from '../common/domain-error.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { hashProductionValue } from './production-hash.js';

const contentSchemas = {
  STORY: storyPlanV1Schema,
  ASSET_BIBLE: assetBibleV1Schema,
  EDIT_PLAN: editPlanV1Schema,
  SHOT_PLAN: shotPlanV1Schema,
  PROMPT_PACKAGE: promptPackageV1Schema,
} as const;

const schemaVersions: Record<ProductionArtifactKind, string> = {
  STORY: 'story-plan.v1',
  ASSET_BIBLE: 'asset-bible.v1',
  EDIT_PLAN: 'edit-plan.v1',
  SHOT_PLAN: 'shot-plan.v1',
  PROMPT_PACKAGE: 'prompt-package.v1',
};

export interface CreateProductionPlanRevisionInput {
  state: ProductionPlanState;
  request: ProductionPlanV1['request'];
  baseline: ProductionPlanV1['baseline'];
  routing: ProductionPlanV1['routing'];
  artifacts?: ProductionPlanV1['artifacts'];
  approvalIds?: string[];
  reviewIds?: string[];
  issueDispositions?: IssueDisposition[];
}

export interface CreateRoleAssignmentInput extends Omit<RoleAssignment, 'id'> {
  taskPrompt: string;
}

export interface CreateArtifactInput {
  originPlanId: string;
  artifactKey: string;
  kind: ProductionArtifactKind;
  authorRole: ProductionRole;
  authorThreadId: string;
  assignmentId?: string;
  basedOn: Array<{ artifactId: string; contentHash: string }>;
  content: unknown;
}

export interface CreateReviewInput extends Omit<ReviewReport, 'id' | 'createdAt' | 'reviewerRole'> {
  assignmentId: string;
}

export interface CreateApprovalInput extends Omit<PlanApproval, 'id' | 'createdAt' | 'userId'> {}

@Injectable()
export class ProductionPlanRepository {
  constructor(private readonly prisma: PrismaService) {}

  async createPlanRevision(userId: string, sessionId: string, input: CreateProductionPlanRevisionInput): Promise<ProductionPlanV1> {
    const routing = roleAssignmentPlanSchema.parse(input.routing);
    const dispositions = input.issueDispositions?.map((entry) => issueDispositionSchema.parse(entry)) ?? [];
    return this.prisma.$transaction(async (transaction) => {
      const session = await transaction.agentSession.findFirst({
        where: { id: sessionId, userId },
        select: { id: true, projectId: true, canvasId: true },
      });
      if (!session) throw new DomainError('AGENT_SESSION_NOT_FOUND', 'Agent Session 不存在', HttpStatus.NOT_FOUND);
      const previous = await transaction.agentProductionPlan.findFirst({
        where: { sessionId }, orderBy: { revision: 'desc' }, select: { id: true, revision: true },
      });
      const id = nanoid(24);
      const candidate = {
        schemaVersion: 'production-plan.v1' as const,
        id,
        revision: (previous?.revision ?? 0) + 1,
        sessionId,
        projectId: session.projectId,
        canvasId: session.canvasId,
        state: input.state,
        request: input.request,
        baseline: input.baseline,
        routing,
        artifacts: input.artifacts ?? { storyId: null, assetBibleId: null, editPlanId: null, shotPlanIds: [], promptPackageIds: [] },
        approvalIds: input.approvalIds ?? [],
        reviewIds: input.reviewIds ?? [],
        issueDispositions: dispositions,
      };
      const plan = ProductionPlanRepository.withPlanHash(candidate);
      await transaction.agentProductionPlan.create({
        data: {
          id: plan.id,
          sessionId,
          userId,
          projectId: plan.projectId,
          canvasId: plan.canvasId,
          previousPlanId: previous?.id ?? null,
          schemaVersion: plan.schemaVersion,
          revision: plan.revision,
          state: plan.state,
          request: plan.request as Prisma.InputJsonValue,
          baseline: plan.baseline as Prisma.InputJsonValue,
          routing: plan.routing as Prisma.InputJsonValue,
          artifactRefs: plan.artifacts as Prisma.InputJsonValue,
          approvalIds: plan.approvalIds as Prisma.InputJsonValue,
          reviewIds: plan.reviewIds as Prisma.InputJsonValue,
          issueDispositions: plan.issueDispositions as Prisma.InputJsonValue,
          planHash: plan.planHash,
        },
      });
      await this.appendEvent(transaction, sessionId, 'production.routing.completed', {
        planId: plan.id, revision: plan.revision, profile: plan.routing.profile, assignments: plan.routing.assignments.map((assignment) => ({ role: assignment.role, required: assignment.required })),
      });
      return plan;
    });
  }

  async getLatestPlan(userId: string, sessionId: string): Promise<ProductionPlanV1 | null> {
    await this.requireSession(userId, sessionId);
    const record = await this.prisma.agentProductionPlan.findFirst({ where: { sessionId }, orderBy: { revision: 'desc' } });
    return record ? this.toPlan(record) : null;
  }

  async getPlan(userId: string, sessionId: string, planId: string): Promise<ProductionPlanV1> {
    const record = await this.prisma.agentProductionPlan.findFirst({ where: { id: planId, sessionId, userId } });
    if (!record) throw new DomainError('PRODUCTION_PLAN_NOT_FOUND', '制片计划不存在', HttpStatus.NOT_FOUND);
    return this.toPlan(record);
  }

  async createAssignment(userId: string, sessionId: string, planId: string, input: CreateRoleAssignmentInput): Promise<{ assignment: AgentRoleAssignment; taskPrompt: string }> {
    const { taskPrompt, ...assignmentInput } = input;
    if (!taskPrompt.trim() || taskPrompt.length > 40_000) throw new DomainError('PRODUCTION_ASSIGNMENT_PROMPT_INVALID', '角色任务提示词为空或过长', HttpStatus.UNPROCESSABLE_ENTITY);
    const parsed = roleAssignmentSchema.omit({ id: true }).parse(assignmentInput);
    const plan = await this.requirePlanRecord(userId, sessionId, planId);
    if (plan.state === 'COMMITTED' || plan.state === 'INVALIDATED' || plan.state === 'FAILED') {
      throw new DomainError('PRODUCTION_PLAN_NOT_ASSIGNABLE', '当前制片计划不能再分配角色', HttpStatus.CONFLICT);
    }
    const assignment = await this.prisma.agentRoleAssignment.create({
      data: {
        id: nanoid(24), sessionId, planId, role: parsed.role, required: parsed.required, status: 'PENDING',
        reasonCodes: parsed.reasonCodes, inputArtifactIds: parsed.inputArtifactIds,
        inputHash: hashProductionValue({ planHash: plan.planHash, role: parsed.role, inputArtifactIds: parsed.inputArtifactIds }),
        outputKind: parsed.outputKind, profileVersion: parsed.profileVersion,
        taskPromptHash: hashProductionValue(taskPrompt), attempt: 1,
      },
    });
    return { assignment, taskPrompt };
  }

  async bindAssignmentThread(userId: string, sessionId: string, assignmentId: string, childThreadId: string): Promise<AgentRoleAssignment> {
    return this.prisma.$transaction(async (transaction) => {
      await this.requireSessionInTransaction(transaction, userId, sessionId);
      const assignment = await transaction.agentRoleAssignment.findFirst({ where: { id: assignmentId, sessionId } });
      if (!assignment) throw new DomainError('PRODUCTION_ASSIGNMENT_NOT_FOUND', '角色任务不存在', HttpStatus.NOT_FOUND);
      if (assignment.status !== 'PENDING') throw new DomainError('PRODUCTION_ASSIGNMENT_ALREADY_BOUND', '角色任务已经绑定或结束', HttpStatus.CONFLICT);
      const updated = await transaction.agentRoleAssignment.update({
        where: { id: assignmentId }, data: { childThreadId, status: 'RUNNING', startedAt: new Date() },
      });
      await this.appendEvent(transaction, sessionId, 'production.role.started', { assignmentId, role: updated.role, childThreadId });
      return updated;
    });
  }

  async completeAssignment(
    userId: string,
    sessionId: string,
    assignmentId: string,
    outcome: { status: 'SUCCEEDED' } | { status: 'FAILED' | 'INTERRUPTED'; errorCode: string; errorMessage: string },
  ): Promise<AgentRoleAssignment> {
    return this.prisma.$transaction(async (transaction) => {
      await this.requireSessionInTransaction(transaction, userId, sessionId);
      const assignment = await transaction.agentRoleAssignment.findFirst({ where: { id: assignmentId, sessionId } });
      if (!assignment) throw new DomainError('PRODUCTION_ASSIGNMENT_NOT_FOUND', '角色任务不存在', HttpStatus.NOT_FOUND);
      if (assignment.status !== 'RUNNING') throw new DomainError('PRODUCTION_ASSIGNMENT_NOT_RUNNING', '角色任务不在运行中', HttpStatus.CONFLICT);
      const updated = await transaction.agentRoleAssignment.update({
        where: { id: assignmentId },
        data: outcome.status === 'SUCCEEDED'
          ? { status: 'SUCCEEDED', finishedAt: new Date(), errorCode: null, errorMessage: null }
          : { status: outcome.status, finishedAt: new Date(), errorCode: outcome.errorCode.slice(0, 100), errorMessage: outcome.errorMessage.slice(0, 2_000) },
      });
      const eventType = outcome.status === 'SUCCEEDED' ? 'production.role.completed' : 'production.role.failed';
      await this.appendEvent(transaction, sessionId, eventType, {
        assignmentId, role: updated.role, status: updated.status,
        ...(outcome.status === 'SUCCEEDED' ? {} : { errorCode: outcome.errorCode, errorMessage: outcome.errorMessage.slice(0, 2_000) }),
      });
      return updated;
    });
  }

  async createArtifact(userId: string, sessionId: string, input: CreateArtifactInput): Promise<ProductionArtifactV1> {
    const content = contentSchemas[input.kind].parse(input.content);
    const contentHash = hashProductionValue(content);
    return this.prisma.$transaction(async (transaction) => {
      const session = await this.requireSessionInTransaction(transaction, userId, sessionId);
      const plan = await transaction.agentProductionPlan.findFirst({ where: { id: input.originPlanId, sessionId, userId } });
      if (!plan) throw new DomainError('PRODUCTION_PLAN_NOT_FOUND', '制片计划不存在', HttpStatus.NOT_FOUND);
      if (input.authorRole !== 'DIRECTOR') {
        if (!input.assignmentId) throw new DomainError('PRODUCTION_ASSIGNMENT_REQUIRED', '专业 Artifact 必须绑定真实角色任务', HttpStatus.UNPROCESSABLE_ENTITY);
        const assignment = await transaction.agentRoleAssignment.findFirst({ where: { id: input.assignmentId, sessionId, planId: input.originPlanId } });
        if (!assignment || assignment.status !== 'SUCCEEDED' || assignment.role !== input.authorRole || assignment.childThreadId !== input.authorThreadId) {
          throw new DomainError('PRODUCTION_ARTIFACT_AUTHOR_INVALID', 'Artifact 作者与已完成角色任务不匹配', HttpStatus.FORBIDDEN);
        }
        if (assignment.outputKind && assignment.outputKind !== input.kind) {
          throw new DomainError('PRODUCTION_ARTIFACT_KIND_INVALID', 'Artifact 类型与角色任务约定不匹配', HttpStatus.UNPROCESSABLE_ENTITY);
        }
      } else if (session.directorThreadId !== input.authorThreadId) {
        throw new DomainError('PRODUCTION_ARTIFACT_AUTHOR_INVALID', 'Director Artifact 必须来自当前根线程', HttpStatus.FORBIDDEN);
      }
      const dependencies = input.basedOn.length
        ? await transaction.agentArtifact.findMany({ where: { sessionId, id: { in: input.basedOn.map((entry) => entry.artifactId) } }, select: { id: true, contentHash: true, status: true } })
        : [];
      for (const reference of input.basedOn) {
        const dependency = dependencies.find((entry) => entry.id === reference.artifactId);
        if (!dependency || dependency.status !== 'ACCEPTED' || dependency.contentHash !== reference.contentHash) {
          throw new DomainError('PRODUCTION_ARTIFACT_DEPENDENCY_STALE', 'Artifact 依赖不存在、未采纳或 Hash 已过期', HttpStatus.CONFLICT, reference);
        }
      }
      const latest = await transaction.agentArtifact.findFirst({
        where: { sessionId, artifactKey: input.artifactKey }, orderBy: { artifactVersion: 'desc' }, select: { artifactVersion: true },
      });
      const now = new Date();
      const stale = await transaction.agentArtifact.findMany({
        where: { sessionId, artifactKey: input.artifactKey, status: { in: ['DRAFT', 'ACCEPTED'] } }, select: { id: true, contentHash: true },
      });
      if (stale.length) {
        await transaction.agentArtifact.updateMany({
          where: { id: { in: stale.map((entry) => entry.id) } },
          data: { status: 'INVALIDATED', invalidatedAt: now, invalidationReason: 'SUPERSEDED_BY_NEW_VERSION' },
        });
      }
      const record = await transaction.agentArtifact.create({
        data: {
          id: nanoid(24), sessionId, originPlanId: input.originPlanId, artifactKey: input.artifactKey, kind: input.kind,
          schemaVersion: schemaVersions[input.kind], artifactVersion: (latest?.artifactVersion ?? 0) + 1,
          status: 'DRAFT', authorRole: input.authorRole, authorThreadId: input.authorThreadId,
          assignmentId: input.assignmentId ?? null, basedOn: input.basedOn as Prisma.InputJsonValue,
          content: content as Prisma.InputJsonValue, contentHash,
        },
      });
      if (stale.length) {
        const cascaded = await this.invalidateDependents(transaction, sessionId, stale.map((entry) => ({ id: entry.id, contentHash: entry.contentHash })), 'UPSTREAM_SUPERSEDED');
        await this.appendEvent(transaction, sessionId, 'production.artifact.invalidated', { artifactIds: [...stale.map((entry) => entry.id), ...cascaded], reason: 'SUPERSEDED_BY_NEW_VERSION' });
      }
      return this.toArtifact(record);
    });
  }

  async acceptArtifact(userId: string, sessionId: string, artifactId: string, directorThreadId: string): Promise<ProductionArtifactV1> {
    return this.prisma.$transaction(async (transaction) => {
      const session = await this.requireSessionInTransaction(transaction, userId, sessionId);
      if (session.directorThreadId !== directorThreadId) throw new DomainError('AGENT_TOOL_FORBIDDEN', '只有当前根 Director 可以采纳 Artifact', HttpStatus.FORBIDDEN);
      const artifact = await transaction.agentArtifact.findFirst({ where: { id: artifactId, sessionId } });
      if (!artifact) throw new DomainError('PRODUCTION_ARTIFACT_NOT_FOUND', 'Artifact 不存在', HttpStatus.NOT_FOUND);
      if (artifact.status !== 'DRAFT') throw new DomainError('PRODUCTION_ARTIFACT_NOT_DRAFT', '只有草稿 Artifact 可以采纳', HttpStatus.CONFLICT);
      const updated = await transaction.agentArtifact.update({ where: { id: artifactId }, data: { status: 'ACCEPTED', acceptedAt: new Date() } });
      await this.appendEvent(transaction, sessionId, 'production.artifact.accepted', {
        artifactId, kind: updated.kind, version: updated.artifactVersion, contentHash: updated.contentHash,
      });
      return this.toArtifact(updated);
    });
  }

  async listArtifacts(userId: string, sessionId: string): Promise<ProductionArtifactV1[]> {
    await this.requireSession(userId, sessionId);
    const records = await this.prisma.agentArtifact.findMany({ where: { sessionId }, orderBy: [{ createdAt: 'asc' }, { artifactVersion: 'asc' }] });
    return records.map((record) => this.toArtifact(record));
  }

  async createReview(userId: string, sessionId: string, input: CreateReviewInput): Promise<ReviewReport> {
    const { assignmentId, ...reviewInput } = input;
    return this.prisma.$transaction(async (transaction) => {
      await this.requireSessionInTransaction(transaction, userId, sessionId);
      const target = await transaction.agentArtifact.findFirst({ where: { id: input.targetArtifactId, sessionId } });
      if (!target) throw new DomainError('PRODUCTION_ARTIFACT_NOT_FOUND', '被评审 Artifact 不存在', HttpStatus.NOT_FOUND);
      if (target.contentHash !== input.targetContentHash || target.status === 'INVALIDATED') {
        throw new DomainError('PRODUCTION_REVIEW_TARGET_STALE', '评审目标 Hash 已过期', HttpStatus.CONFLICT);
      }
      if (target.authorThreadId === input.reviewerThreadId) {
        throw new DomainError('REVIEWER_NOT_INDEPENDENT', '评审者不能评审自己创建的 Artifact', HttpStatus.UNPROCESSABLE_ENTITY);
      }
      const assignment = await transaction.agentRoleAssignment.findFirst({ where: { id: assignmentId, sessionId, planId: input.planId } });
      if (!assignment || assignment.role !== 'CRITIC' || assignment.status !== 'SUCCEEDED' || assignment.childThreadId !== input.reviewerThreadId) {
        throw new DomainError('PRODUCTION_REVIEWER_INVALID', 'Review 必须来自已完成的独立 Critic 任务', HttpStatus.FORBIDDEN);
      }
      const review = reviewReportSchema.parse({ ...reviewInput, id: nanoid(24), reviewerRole: 'CRITIC', createdAt: new Date().toISOString() });
      await transaction.agentArtifactReview.create({
        data: {
          id: review.id, sessionId, planId: review.planId, targetArtifactId: review.targetArtifactId,
          targetContentHash: review.targetContentHash, reviewType: review.reviewType,
          reviewerRole: review.reviewerRole, reviewerThreadId: review.reviewerThreadId,
          verdict: review.verdict, issues: review.issues as Prisma.InputJsonValue, createdAt: new Date(review.createdAt),
        },
      });
      await this.appendEvent(transaction, sessionId, 'production.review.completed', {
        reviewId: review.id, targetArtifactId: review.targetArtifactId, targetContentHash: review.targetContentHash,
        verdict: review.verdict, issueCount: review.issues.length,
      });
      return review;
    });
  }

  async listReviews(userId: string, sessionId: string): Promise<ReviewReport[]> {
    await this.requireSession(userId, sessionId);
    const reviews = await this.prisma.agentArtifactReview.findMany({ where: { sessionId }, orderBy: { createdAt: 'asc' } });
    return reviews.map((review) => this.toReview(review));
  }

  async createApproval(userId: string, sessionId: string, input: CreateApprovalInput): Promise<PlanApproval> {
    await this.requirePlanRecord(userId, sessionId, input.planId);
    const approval = {
      ...input,
      id: nanoid(24),
      userId,
      createdAt: new Date().toISOString(),
    } satisfies PlanApproval;
    await this.prisma.agentPlanApproval.create({
      data: {
        id: approval.id, sessionId, planId: approval.planId, userId,
        targetKind: approval.targetKind, targetId: approval.targetId, targetHash: approval.targetHash,
        decision: approval.decision, createdAt: new Date(approval.createdAt),
      },
    });
    return approval;
  }

  async listApprovals(userId: string, sessionId: string): Promise<PlanApproval[]> {
    await this.requireSession(userId, sessionId);
    const approvals = await this.prisma.agentPlanApproval.findMany({ where: { sessionId }, orderBy: { createdAt: 'asc' } });
    return approvals.map((approval) => ({
      id: approval.id, planId: approval.planId, targetKind: approval.targetKind as PlanApproval['targetKind'],
      targetId: approval.targetId, targetHash: approval.targetHash, decision: approval.decision as PlanApproval['decision'],
      userId: approval.userId, createdAt: approval.createdAt.toISOString(),
    }));
  }

  private static withPlanHash(candidate: Omit<ProductionPlanV1, 'planHash'>): ProductionPlanV1 {
    return { ...candidate, planHash: hashProductionValue(candidate) };
  }

  private toPlan(record: AgentProductionPlan): ProductionPlanV1 {
    const plan = ProductionPlanRepository.withPlanHash({
      schemaVersion: 'production-plan.v1', id: record.id, revision: record.revision,
      sessionId: record.sessionId, projectId: record.projectId, canvasId: record.canvasId,
      state: record.state as ProductionPlanState,
      request: record.request as ProductionPlanV1['request'], baseline: record.baseline as ProductionPlanV1['baseline'],
      routing: record.routing as ProductionPlanV1['routing'], artifacts: record.artifactRefs as ProductionPlanV1['artifacts'],
      approvalIds: record.approvalIds as string[], reviewIds: record.reviewIds as string[],
      issueDispositions: record.issueDispositions as IssueDisposition[],
    });
    if (plan.planHash !== record.planHash) {
      throw new DomainError('PRODUCTION_PLAN_HASH_MISMATCH', '制片计划内容与保存的 Hash 不一致', HttpStatus.INTERNAL_SERVER_ERROR, { planId: record.id });
    }
    return plan;
  }

  private toArtifact(record: AgentArtifact): ProductionArtifactV1 {
    const common = {
      id: record.id, planId: record.originPlanId, sessionId: record.sessionId,
      artifactVersion: record.artifactVersion, status: record.status,
      authorRole: record.authorRole, authorThreadId: record.authorThreadId,
      basedOn: record.basedOn, contentHash: record.contentHash, createdAt: record.createdAt.toISOString(),
      acceptedAt: record.acceptedAt?.toISOString() ?? null, invalidatedAt: record.invalidatedAt?.toISOString() ?? null,
      invalidationReason: record.invalidationReason,
    };
    switch (record.kind) {
      case 'STORY': return { ...common, kind: 'STORY', schemaVersion: 'story-plan.v1', content: storyPlanV1Schema.parse(record.content) } as ProductionArtifactV1;
      case 'ASSET_BIBLE': return { ...common, kind: 'ASSET_BIBLE', schemaVersion: 'asset-bible.v1', content: assetBibleV1Schema.parse(record.content) } as ProductionArtifactV1;
      case 'EDIT_PLAN': return { ...common, kind: 'EDIT_PLAN', schemaVersion: 'edit-plan.v1', content: editPlanV1Schema.parse(record.content) } as ProductionArtifactV1;
      case 'SHOT_PLAN': return { ...common, kind: 'SHOT_PLAN', schemaVersion: 'shot-plan.v1', content: shotPlanV1Schema.parse(record.content) } as ProductionArtifactV1;
      case 'PROMPT_PACKAGE': {
        const content = record.content && typeof record.content === 'object' && !Array.isArray(record.content) && (record.content as Record<string, unknown>).mediaType === 'IMAGE'
          ? imagePromptPackageV1Schema.parse(record.content)
          : videoPromptPackageV1Schema.parse(record.content);
        return { ...common, kind: 'PROMPT_PACKAGE', schemaVersion: 'prompt-package.v1', content } as ProductionArtifactV1;
      }
      default: throw new DomainError('PRODUCTION_ARTIFACT_KIND_UNSUPPORTED', `不支持的 Artifact 类型：${record.kind}`, HttpStatus.INTERNAL_SERVER_ERROR);
    }
  }

  private toReview(record: AgentArtifactReview): ReviewReport {
    return reviewReportSchema.parse({
      id: record.id, planId: record.planId, targetArtifactId: record.targetArtifactId,
      targetContentHash: record.targetContentHash, reviewType: record.reviewType,
      reviewerRole: record.reviewerRole, reviewerThreadId: record.reviewerThreadId,
      verdict: record.verdict, issues: record.issues, createdAt: record.createdAt.toISOString(),
    });
  }

  private async requireSession(userId: string, sessionId: string) {
    const session = await this.prisma.agentSession.findFirst({ where: { id: sessionId, userId } });
    if (!session) throw new DomainError('AGENT_SESSION_NOT_FOUND', 'Agent Session 不存在', HttpStatus.NOT_FOUND);
    return session;
  }

  private async requireSessionInTransaction(transaction: Prisma.TransactionClient, userId: string, sessionId: string) {
    const session = await transaction.agentSession.findFirst({ where: { id: sessionId, userId } });
    if (!session) throw new DomainError('AGENT_SESSION_NOT_FOUND', 'Agent Session 不存在', HttpStatus.NOT_FOUND);
    return session;
  }

  private async requirePlanRecord(userId: string, sessionId: string, planId: string) {
    const plan = await this.prisma.agentProductionPlan.findFirst({ where: { id: planId, sessionId, userId } });
    if (!plan) throw new DomainError('PRODUCTION_PLAN_NOT_FOUND', '制片计划不存在', HttpStatus.NOT_FOUND);
    return plan;
  }

  private async invalidateDependents(
    transaction: Prisma.TransactionClient,
    sessionId: string,
    roots: Array<{ id: string; contentHash: string }>,
    reason: string,
  ): Promise<string[]> {
    const candidates = await transaction.agentArtifact.findMany({ where: { sessionId, status: { in: ['DRAFT', 'ACCEPTED'] } } });
    const staleIds = new Set(roots.map((entry) => entry.id));
    const staleHashes = new Map(roots.map((entry) => [entry.id, entry.contentHash]));
    let changed = true;
    while (changed) {
      changed = false;
      for (const candidate of candidates) {
        if (staleIds.has(candidate.id)) continue;
        const dependencies = Array.isArray(candidate.basedOn) ? candidate.basedOn : [];
        const dependsOnStale = dependencies.some((entry) => {
          if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return false;
          const artifactId = (entry as Record<string, unknown>).artifactId;
          const contentHash = (entry as Record<string, unknown>).contentHash;
          return typeof artifactId === 'string' && staleIds.has(artifactId)
            && (typeof contentHash !== 'string' || contentHash === staleHashes.get(artifactId));
        });
        if (!dependsOnStale) continue;
        staleIds.add(candidate.id);
        staleHashes.set(candidate.id, candidate.contentHash);
        changed = true;
      }
    }
    const rootIds = new Set(roots.map((entry) => entry.id));
    const dependentIds = [...staleIds].filter((id) => !rootIds.has(id));
    if (dependentIds.length) {
      await transaction.agentArtifact.updateMany({
        where: { id: { in: dependentIds } },
        data: { status: 'INVALIDATED', invalidatedAt: new Date(), invalidationReason: reason },
      });
    }
    return dependentIds;
  }

  private async appendEvent(transaction: Prisma.TransactionClient, sessionId: string, type: string, payload: Prisma.InputJsonValue): Promise<void> {
    const counter = await transaction.agentSession.update({
      where: { id: sessionId }, data: { nextEventSeq: { increment: 1 } }, select: { nextEventSeq: true },
    });
    await transaction.agentEvent.create({ data: { sessionId, seq: counter.nextEventSeq, type, payload } });
  }
}
