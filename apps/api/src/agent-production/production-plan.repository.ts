import { PRODUCTION_TASK_MAX_CHARS } from './assignment-scope.js';
import { reuseSourceCode, type ArtifactReuse } from './artifact-reuse.js';
import { unchangedUpstreamRecovery } from './artifact-recovery.js';
import { assertCreativeProductionContent } from './production-directives.js';
import { projectProductionVideoSlots } from './production-video-projection.js';
import { HttpStatus, Injectable } from '@nestjs/common';
import { Prisma, type AgentArtifact, type AgentArtifactReview, type AgentProductionPlan, type AgentRoleAssignment, type AgentSession } from '@prisma/client';
import {
  assetBibleV1Schema,
  canvasGraphSchema,
  type CanvasOperation,
  editPlanV1Schema,
  imagePromptPackageV1Schema,
  issueDispositionSchema,
  promptPackageV1Schema,
  productionGateIssueSchema,
  reviewReportSchema,
  roleAssignmentSchema,
  roleAssignmentPlanSchema,
  shotPlanV1Schema,
  storyPlanV1Schema,
  summarizeProductionScript,
  videoPromptPackageV1Schema,
  type IssueDisposition,
  type PlanApproval,
  type ProductionArtifactKind,
  type ProductionArtifactV1,
  type ProductionGateIssue,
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
import type { CriticOutput, SpecialistArtifactOutput } from './roles/role-profile.registry.js';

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

function boundedArtifactKey(prefix: string, semanticId: string): string {
  const raw = `${prefix}:${semanticId}`;
  if (raw.length <= 128) return raw;
  return `${prefix}:${semanticId.slice(0, 88)}:${hashProductionValue(raw).slice(0, 16)}`;
}

export function canonicalSpecialistArtifactKey(kind: ProductionArtifactKind, content: unknown): string {
  const record = content && typeof content === 'object' && !Array.isArray(content)
    ? content as Record<string, unknown>
    : {};
  switch (kind) {
    case 'STORY': return 'story:main';
    case 'ASSET_BIBLE': return 'asset-bible:main';
    case 'EDIT_PLAN': return 'edit-plan:main';
    case 'SHOT_PLAN': return boundedArtifactKey('shot', String(record.shotId ?? 'unknown'));
    case 'PROMPT_PACKAGE': return boundedArtifactKey('prompt', String(record.nodeStableKey ?? 'unknown'));
  }
}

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
  id?: string;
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

export type AssignmentIngestionOutput = SpecialistArtifactOutput | CriticOutput;

export interface AdoptProductionPlanInput {
  artifactIds: string[];
  issueDispositions: Array<{
    reviewId: string;
    issueId: string;
    decision: 'RESOLVED' | 'ACCEPTED' | 'WAIVED';
    reason: string;
    resolvedByArtifactId?: string | null | undefined;
  }>;
}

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
    const { id: requestedId, taskPrompt, ...assignmentInput } = input;
    if (!taskPrompt.trim() || taskPrompt.length > PRODUCTION_TASK_MAX_CHARS) throw new DomainError('PRODUCTION_ASSIGNMENT_PROMPT_INVALID', '角色任务提示词为空或过长', HttpStatus.UNPROCESSABLE_ENTITY);
    const parsed = roleAssignmentSchema.omit({ id: true }).parse(assignmentInput);
    return this.prisma.$transaction(async (transaction) => {
      // Serialize only the short allocation transaction, not worker execution.
      // A portable row write protects the check/create pair on all supported
      // databases when two tool calls request the same input concurrently.
      await this.requireActiveSessionInTransaction(transaction, userId, sessionId);
      const planRecord = await transaction.agentProductionPlan.findFirst({ where: { id: planId, sessionId, userId } });
      if (!planRecord) throw new DomainError('PRODUCTION_PLAN_NOT_FOUND', '制片计划不存在', HttpStatus.NOT_FOUND);
      const plan = this.toPlan(planRecord);
      if (plan.state === 'COMMITTED' || plan.state === 'INVALIDATED' || plan.state === 'FAILED') {
        throw new DomainError('PRODUCTION_PLAN_NOT_ASSIGNABLE', '当前制片计划不能再分配角色', HttpStatus.CONFLICT);
      }
      const route = plan.routing.assignments.find((entry) => entry.role === parsed.role);
      if (!route
        || route.required !== parsed.required
        || route.outputKind !== parsed.outputKind
        || route.profileVersion !== parsed.profileVersion) {
        throw new DomainError('PRODUCTION_ASSIGNMENT_NOT_ROUTED', '角色任务与当前计划的服务端路由不匹配', HttpStatus.FORBIDDEN);
      }
      const inputArtifacts = parsed.inputArtifactIds.length
        ? await transaction.agentArtifact.findMany({
          where: { sessionId, id: { in: parsed.inputArtifactIds } },
          select: { id: true, contentHash: true, status: true },
        })
        : [];
      if (inputArtifacts.length !== new Set(parsed.inputArtifactIds).size
        || inputArtifacts.some((artifact) => artifact.status !== 'ACCEPTED')) {
        throw new DomainError('PRODUCTION_ASSIGNMENT_INPUT_STALE', '角色任务输入必须是当前会话内已采纳的 Artifact', HttpStatus.CONFLICT);
      }
      const inputRefs = parsed.inputArtifactIds.map((id) => {
        const artifact = inputArtifacts.find((entry) => entry.id === id)!;
        return { id, contentHash: artifact.contentHash };
      });
      const inputHash = hashProductionValue({ planHash: plan.planHash, role: parsed.role, inputArtifacts: inputRefs, ...(parsed.reasonCodes.some((code) => code.startsWith('BATCH:')) ? { batch: parsed.reasonCodes.filter((code) => code.startsWith('BATCH:')) } : {}), ...(parsed.reasonCodes.some((code) => code.startsWith('CONTEXT:')) ? { context: parsed.reasonCodes.filter((code) => code.startsWith('CONTEXT:')) } : {}) });
      const existing = await transaction.agentRoleAssignment.findFirst({
        where: { sessionId, planId, role: parsed.role, inputHash, status: { in: ['PENDING', 'RUNNING', 'SUCCEEDED'] } },
        orderBy: { createdAt: 'desc' },
        select: { id: true, status: true },
      });
      if (existing) {
        const completed = existing.status === 'SUCCEEDED';
        throw new DomainError(completed ? 'PRODUCTION_ASSIGNMENT_ALREADY_COMPLETED' : 'PRODUCTION_ASSIGNMENT_IN_PROGRESS',
          completed ? `${parsed.role} 对相同输入已完成。请读取并采纳已有产物；只有输入或具体修订反馈改变后才需要重新分配。`
            : `${parsed.role} 对相同输入的任务仍在执行，请等待已有任务完成，不重复派发。`,
          HttpStatus.CONFLICT, { assignmentId: existing.id, status: existing.status });
      }
      const priorAttempts = await transaction.agentRoleAssignment.count({ where: { sessionId, planId, role: parsed.role, inputHash, status: { not: 'INTERRUPTED' } } });
      if (priorAttempts >= 2) {
        throw new DomainError('PRODUCTION_ROLE_RETRY_EXHAUSTED', `${parsed.role} 对同一输入最多尝试两次`, HttpStatus.CONFLICT);
      }
      const assignment = await transaction.agentRoleAssignment.create({
        data: {
          id: requestedId ?? nanoid(24), sessionId, planId, role: parsed.role, required: parsed.required, status: 'PENDING',
          reasonCodes: parsed.reasonCodes, inputArtifactIds: parsed.inputArtifactIds,
          inputHash,
          outputKind: parsed.outputKind, profileVersion: parsed.profileVersion,
          taskPromptHash: hashProductionValue(taskPrompt), attempt: priorAttempts + 1,
        },
      });
      return { assignment, taskPrompt };
    });
  }

  async bindAssignmentThread(
    userId: string,
    sessionId: string,
    assignmentId: string,
    childThreadId: string,
    taskPrompt: string,
  ): Promise<AgentRoleAssignment> {
    return this.prisma.$transaction(async (transaction) => {
      await this.requireActiveSessionInTransaction(transaction, userId, sessionId);
      const assignment = await transaction.agentRoleAssignment.findFirst({ where: { id: assignmentId, sessionId } });
      if (!assignment) throw new DomainError('PRODUCTION_ASSIGNMENT_NOT_FOUND', '角色任务不存在', HttpStatus.NOT_FOUND);
      if (assignment.taskPromptHash !== hashProductionValue(taskPrompt)) {
        throw new DomainError('PRODUCTION_ASSIGNMENT_PROMPT_TAMPERED', '子 Agent 启动提示词与服务端签发版本不一致', HttpStatus.FORBIDDEN);
      }
      if (assignment.status === 'RUNNING' && assignment.childThreadId === childThreadId) return assignment;
      if (assignment.status !== 'PENDING') throw new DomainError('PRODUCTION_ASSIGNMENT_ALREADY_BOUND', '角色任务已经绑定或结束', HttpStatus.CONFLICT);
      const updated = await transaction.agentRoleAssignment.update({
        where: { id: assignmentId }, data: { childThreadId, status: 'RUNNING', startedAt: new Date() },
      });
      await this.appendEvent(transaction, sessionId, 'production.role.started', { assignmentId, role: updated.role, childThreadId });
      return updated;
    });
  }

  async findAssignmentByChildThread(userId: string, sessionId: string, childThreadId: string): Promise<AgentRoleAssignment | null> {
    await this.requireSession(userId, sessionId);
    return this.prisma.agentRoleAssignment.findFirst({ where: { sessionId, childThreadId } });
  }

  async listAssignments(userId: string, sessionId: string): Promise<AgentRoleAssignment[]> {
    await this.requireSession(userId, sessionId);
    return this.prisma.agentRoleAssignment.findMany({ where: { sessionId }, orderBy: { createdAt: 'asc' } });
  }

  async getAcceptedArtifacts(userId: string, sessionId: string, artifactIds: string[]): Promise<ProductionArtifactV1[]> {
    await this.requireSession(userId, sessionId);
    if (!artifactIds.length) return [];
    const records = await this.prisma.agentArtifact.findMany({ where: { sessionId, id: { in: artifactIds }, status: 'ACCEPTED' } });
    if (records.length !== new Set(artifactIds).size) {
      throw new DomainError('PRODUCTION_ARTIFACT_DEPENDENCY_STALE', '输入 Artifact 不存在、未采纳或已经失效', HttpStatus.CONFLICT);
    }
    const byId = new Map(records.map((record) => [record.id, record]));
    return artifactIds.map((id) => this.toArtifact(byId.get(id)!));
  }

  async completeAssignment(
    userId: string,
    sessionId: string,
    assignmentId: string,
    outcome: { status: 'SUCCEEDED' } | { status: 'FAILED' | 'INTERRUPTED'; errorCode: string; errorMessage: string },
  ): Promise<AgentRoleAssignment> {
    return this.prisma.$transaction(async (transaction) => {
      await this.requireActiveSessionInTransaction(transaction, userId, sessionId);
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

  async ingestAssignmentOutput(
    userId: string,
    sessionId: string,
    assignmentId: string,
    childThreadId: string,
    output: AssignmentIngestionOutput,
    reused: ArtifactReuse[] = [],
  ): Promise<{ assignment: AgentRoleAssignment; artifacts: ProductionArtifactV1[]; reviews: ReviewReport[] }> {
    return this.prisma.$transaction(async (transaction) => {
      await this.requireActiveSessionInTransaction(transaction, userId, sessionId);
      const assignment = await transaction.agentRoleAssignment.findFirst({ where: { id: assignmentId, sessionId } });
      if (!assignment) throw new DomainError('PRODUCTION_ASSIGNMENT_NOT_FOUND', '角色任务不存在', HttpStatus.NOT_FOUND);
      if (assignment.status !== 'RUNNING' || assignment.childThreadId !== childThreadId) {
        throw new DomainError('PRODUCTION_ASSIGNMENT_THREAD_MISMATCH', '角色输出与正在运行的真实子线程不匹配', HttpStatus.FORBIDDEN);
      }
      const inputArtifactIds = Array.isArray(assignment.inputArtifactIds)
        ? assignment.inputArtifactIds.filter((id): id is string => typeof id === 'string')
        : [];
      const inputRecords = inputArtifactIds.length
        ? await transaction.agentArtifact.findMany({ where: { sessionId, id: { in: inputArtifactIds }, status: 'ACCEPTED' } })
        : [];
      if (inputRecords.length !== new Set(inputArtifactIds).size) {
        throw new DomainError('PRODUCTION_ASSIGNMENT_INPUT_STALE', '角色任务完成时，上游 Artifact 已经失效', HttpStatus.CONFLICT);
      }
      const basedOn = inputArtifactIds.map((artifactId) => ({
        artifactId,
        contentHash: inputRecords.find((record) => record.id === artifactId)!.contentHash,
      }));
      const artifacts: ProductionArtifactV1[] = [];
      const reviews: ReviewReport[] = [];

      if ('artifacts' in output) {
        if (!assignment.outputKind || assignment.role === 'CRITIC' || assignment.role === 'MEDIA_QC') {
          throw new DomainError('PRODUCTION_ASSIGNMENT_OUTPUT_KIND_INVALID', '该角色任务不能提交 Artifact', HttpStatus.UNPROCESSABLE_ENTITY);
        }
        const contents = output.artifacts.map(item => contentSchemas[assignment.outputKind as ProductionArtifactKind].parse(item.content));
        const keys = contents.map(content => canonicalSpecialistArtifactKey(assignment.outputKind as ProductionArtifactKind, content));
        if (new Set(keys).size !== keys.length) throw new DomainError('PRODUCTION_OUTPUT_DUPLICATE', '同批不能提交或复用相同产物的多个版本', HttpStatus.CONFLICT);
        if (new Set(reused.map(item => item.sourceArtifactId)).size !== reused.length) throw new DomainError('PRODUCTION_REUSE_DUPLICATE', '同批不能重复复用原稿', HttpStatus.CONFLICT);
        const reuseByKey = new Map<string, ArtifactReuse>();
        for (const reuse of reused) {
          if (!Array.isArray(assignment.reasonCodes) || !assignment.reasonCodes.includes(reuseSourceCode(reuse))) throw new DomainError('PRODUCTION_REUSE_NOT_ASSIGNED', '原稿未绑定到该专家任务', HttpStatus.FORBIDDEN);
          const source = await transaction.agentArtifact.findFirst({ where: { id: reuse.sourceArtifactId, sessionId } });
          if (!source || source.kind !== assignment.outputKind || source.authorRole !== assignment.role || source.contentHash !== reuse.sourceContentHash
            || !(source.status === 'ACCEPTED' || source.status === 'DRAFT' || (source.status === 'INVALIDATED' && source.invalidationReason === 'UPSTREAM_SUPERSEDED'))) {
            throw new DomainError('PRODUCTION_REUSE_SOURCE_STALE', '原稿版本或状态已变化', HttpStatus.CONFLICT);
          }
          const latest = await transaction.agentArtifact.findFirst({ where: { sessionId, artifactKey: source.artifactKey,
            OR: [{ status: { in: ['ACCEPTED', 'DRAFT'] } }, { status: 'INVALIDATED', invalidationReason: 'UPSTREAM_SUPERSEDED' }] }, orderBy: { artifactVersion: 'desc' } });
          if (latest?.id !== source.id) throw new DomainError('PRODUCTION_REUSE_SOURCE_STALE', '已有更新的原稿，不能复用旧版本', HttpStatus.CONFLICT);
          const content = contents[keys.indexOf(source.artifactKey)];
          if (!content || hashProductionValue(content) !== source.contentHash) throw new DomainError('PRODUCTION_REUSE_CONTENT_CHANGED', '重新核验必须逐字保留原稿；有改动须提交完整新稿', HttpStatus.CONFLICT);
          reuseByKey.set(source.artifactKey, reuse);
        }
        for (const content of contents) {
          const artifactKey = canonicalSpecialistArtifactKey(assignment.outputKind as ProductionArtifactKind, content);
          // An image backed only by immutable assets does not depend on peer
          // prompt packages supplied for context. Otherwise replacing one peer
          // can invalidate another input halfway through this atomic batch.
          const assetOnlyImage = assignment.outputKind === 'PROMPT_PACKAGE'
            && 'mediaType' in content && content.mediaType === 'IMAGE'
            && content.references.every(reference => reference.sourceKind === 'ASSET');
          const sharedImage = assignment.outputKind === 'PROMPT_PACKAGE'
            && 'mediaType' in content && content.mediaType === 'IMAGE' && content.shotId === null;
          const outputBasedOn = basedOn.filter(reference => {
            const record = inputRecords.find(record => record.id === reference.artifactId)!;
            if (assetOnlyImage && record.kind === 'PROMPT_PACKAGE') return false;
            // Shot drafts help select a shared scene/costume/prop, but do not
            // define that asset. Keep actual shot references and keyframe
            // dependencies; unrelated shot revisions must not invalidate it.
            if (sharedImage && record.kind === 'SHOT_PLAN') {
              const shotId = (record.content as { shotId?: string }).shotId;
              return content.references.some(source => source.sourceKind === 'ARTIFACT' && source.sourceId === record.id
                || source.sourceKind === 'CANVAS_NODE' && Boolean(shotId) && source.sourceId.startsWith(`shot:${shotId}:`));
            }
            return true;
          });
          const record = await this.createArtifactRecord(transaction, {
            sessionId,
            originPlanId: assignment.planId,
            artifactKey,
            kind: assignment.outputKind as ProductionArtifactKind,
            authorRole: assignment.role as ProductionRole,
            authorThreadId: childThreadId,
            assignmentId,
            basedOn: outputBasedOn,
            content,
          });
          artifacts.push(this.toArtifact(record));
          const reuse = reuseByKey.get(artifactKey);
          if (reuse) await this.appendEvent(transaction, sessionId, 'production.artifact.revalidated', {
            artifactId: record.id, sourceArtifactId: reuse.sourceArtifactId, contentHash: record.contentHash,
            assignmentId, authorThreadId: childThreadId, reason: reuse.reason, basedOn: outputBasedOn,
          });
        }
      } else if ('reviews' in output) {
        if (assignment.role !== 'CRITIC') {
          throw new DomainError('PRODUCTION_ASSIGNMENT_OUTPUT_KIND_INVALID', '只有 Critic 角色可以提交 Review', HttpStatus.FORBIDDEN);
        }
        for (const item of output.reviews) {
          if (!inputArtifactIds.includes(item.targetArtifactId)) {
            throw new DomainError('PRODUCTION_REVIEW_TARGET_NOT_ASSIGNED', 'Critic 只能评审 assignment 明确指定的 Artifact', HttpStatus.FORBIDDEN);
          }
          const target = inputRecords.find((record) => record.id === item.targetArtifactId)!;
          if (target.authorThreadId === childThreadId) {
            throw new DomainError('REVIEWER_NOT_INDEPENDENT', '评审者不能评审自己创建的 Artifact', HttpStatus.UNPROCESSABLE_ENTITY);
          }
          const review = reviewReportSchema.parse({
            ...item,
            id: nanoid(24),
            planId: assignment.planId,
            targetContentHash: target.contentHash,
            reviewerRole: 'CRITIC',
            reviewerThreadId: childThreadId,
            createdAt: new Date().toISOString(),
          });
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
          reviews.push(review);
        }
      } else {
        throw new DomainError('PRODUCTION_MEDIA_QC_NOT_IMPLEMENTED', '真实媒体质检属于 P1，当前不能写入 P0 制片计划', HttpStatus.CONFLICT);
      }

      const updated = await transaction.agentRoleAssignment.update({
        where: { id: assignmentId },
        data: { status: 'SUCCEEDED', finishedAt: new Date(), errorCode: null, errorMessage: null },
      });
      await this.appendEvent(transaction, sessionId, 'production.role.completed', {
        assignmentId,
        role: updated.role,
        status: updated.status,
        artifactIds: artifacts.map((artifact) => artifact.id),
        reviewIds: reviews.map((review) => review.id),
      });
      return { assignment: updated, artifacts, reviews };
    });
  }

  async createArtifact(userId: string, sessionId: string, input: CreateArtifactInput): Promise<ProductionArtifactV1> {
    const content = contentSchemas[input.kind].parse(input.content);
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
      const record = await this.createArtifactRecord(transaction, { ...input, sessionId, content });
      return this.toArtifact(record);
    });
  }

  async acceptArtifact(userId: string, sessionId: string, artifactId: string, directorThreadId: string, restoreInvalidated = false): Promise<ProductionArtifactV1> {
    return this.prisma.$transaction(async (transaction) => {
      const session = await this.requireSessionInTransaction(transaction, userId, sessionId);
      if (session.directorThreadId !== directorThreadId) throw new DomainError('AGENT_TOOL_FORBIDDEN', '只有当前根 Director 可以采纳 Artifact', HttpStatus.FORBIDDEN);
      // Serialize competing acceptances before reading their shared baseline.
      await transaction.agentSession.update({ where: { id: sessionId }, data: { nextEventSeq: { increment: 0 } } });
      const artifact = await transaction.agentArtifact.findFirst({ where: { id: artifactId, sessionId } });
      if (!artifact) throw new DomainError('PRODUCTION_ARTIFACT_NOT_FOUND', 'Artifact 不存在', HttpStatus.NOT_FOUND);
      const restoreUpstream = restoreInvalidated && artifact.status === 'INVALIDATED' && artifact.invalidationReason === 'UPSTREAM_SUPERSEDED';
      const restoring = restoreUpstream || restoreInvalidated && artifact.status === 'INVALIDATED' && artifact.invalidationReason === 'USER_DIRECTIVE_CHANGED';
      if (artifact.status !== 'DRAFT' && !restoring) throw new DomainError('PRODUCTION_ARTIFACT_NOT_DRAFT', '只有草稿可以采纳；明确保留的指令变更失效稿或上游同内容换版失效稿可用 restoreInvalidated 恢复', HttpStatus.CONFLICT);
      let recovery: Extract<ReturnType<typeof unchangedUpstreamRecovery>, { ready: true }> | undefined;
      let replacedDraftIds: string[] = [];
      if (restoreUpstream) {
        const records = await transaction.agentArtifact.findMany({ where: { sessionId } });
        const proof = unchangedUpstreamRecovery(artifact, records);
        if (!proof.ready) throw new DomainError(proof.code, '无法原样恢复：须无同类新稿，且所有上游均为已采纳的相同内容；先恢复所列上游。正文直接引用旧 Artifact ID 时须正式修订。', HttpStatus.CONFLICT, { dependencyIds: proof.dependencyIds });
        recovery = proof;
      } else if (restoring) {
        const competing = await transaction.agentArtifact.findFirst({ where: { sessionId, artifactKey: artifact.artifactKey, id: { not: artifact.id }, status: 'ACCEPTED' } });
        if (competing) throw new DomainError('PRODUCTION_RESTORE_VERSION_CONFLICT', '已有同类已采纳版本，不能恢复旧版本', HttpStatus.CONFLICT);
        const drafts = await transaction.agentArtifact.findMany({ where: { sessionId, artifactKey: artifact.artifactKey, id: { not: artifact.id }, status: 'DRAFT' } });
        if (drafts.length && !artifact.acceptedAt) throw new DomainError('PRODUCTION_RESTORE_VERSION_CONFLICT', '只有曾经采纳的原稿可以替换未采纳草稿', HttpStatus.CONFLICT);
        replacedDraftIds = drafts.map(draft => draft.id);
        const basedOn = Array.isArray(artifact.basedOn) ? artifact.basedOn as Array<{ artifactId: string; contentHash: string }> : [];
        const dependencies = basedOn.length ? await transaction.agentArtifact.findMany({ where: { sessionId, id: { in: basedOn.map(ref => ref.artifactId) }, status: 'ACCEPTED' } }) : [];
        if (basedOn.some(ref => !dependencies.some(dependency => dependency.id === ref.artifactId && dependency.contentHash === ref.contentHash))) {
          throw new DomainError('PRODUCTION_RESTORE_DEPENDENCY_STALE', '请先恢复相同内容版本的上游产物', HttpStatus.CONFLICT);
        }
      }
      if (replacedDraftIds.length) {
        // Explicitly restoring an accepted baseline rejects competing drafts,
        // but keeps their text and author history and never replaces accepted work.
        await transaction.agentArtifact.updateMany({ where: { sessionId, id: { in: replacedDraftIds }, status: 'DRAFT' }, data: { status: 'INVALIDATED', invalidatedAt: new Date(), invalidationReason: 'DIRECTOR_RESTORED_PRIOR_VERSION' } });
        await this.appendEvent(transaction, sessionId, 'production.artifact.invalidated', { artifactIds: replacedDraftIds, reason: 'DIRECTOR_RESTORED_PRIOR_VERSION', restoredArtifactId: artifact.id });
      }
      if (!restoring) {
        // Authoring a candidate never revokes the accepted baseline. Only the
        // Director's explicit acceptance may replace it, atomically with the
        // dependency check and downstream invalidation.
        const basedOn = Array.isArray(artifact.basedOn) ? artifact.basedOn as Array<{ artifactId: string; contentHash: string }> : [];
        const dependencies = basedOn.length ? await transaction.agentArtifact.findMany({ where: { sessionId, id: { in: basedOn.map(ref => ref.artifactId) }, status: 'ACCEPTED' } }) : [];
        if (basedOn.some(ref => !dependencies.some(source => source.id === ref.artifactId && source.contentHash === ref.contentHash))) {
          throw new DomainError('PRODUCTION_ARTIFACT_DEPENDENCY_STALE', '采纳前上游稿件已变化，请按当前已采纳版本定向修订', HttpStatus.CONFLICT);
        }
        const accepted = await transaction.agentArtifact.findMany({ where: { sessionId, artifactKey: artifact.artifactKey, status: 'ACCEPTED' } });
        const identical = accepted.find(source => source.contentHash === artifact.contentHash);
        if (identical) {
          // Retain the canonical ID as well as its hash. Explicit ARTIFACT refs,
          // in-flight assignments, reviews and paid canvas outputs stay valid.
          await transaction.agentArtifact.update({ where: { id: artifact.id }, data: { status: 'INVALIDATED', invalidatedAt: new Date(), invalidationReason: 'IDENTICAL_ACCEPTED_CONTENT' } });
          await this.appendEvent(transaction, sessionId, 'production.artifact.revalidated', { artifactId: identical.id, sourceArtifactId: artifact.id, contentHash: identical.contentHash, reason: 'IDENTICAL_ACCEPTED_CONTENT', directorThreadId });
          await this.projectAcceptedVideoSlots(transaction, session, identical);
          return this.toArtifact(identical);
        }
        if (accepted.length) {
          await transaction.agentArtifact.updateMany({ where: { sessionId, id: { in: accepted.map(source => source.id) }, status: 'ACCEPTED' }, data: { status: 'INVALIDATED', invalidatedAt: new Date(), invalidationReason: 'SUPERSEDED_BY_NEW_VERSION' } });
          const cascaded = await this.invalidateDependents(transaction, sessionId, accepted.map(source => ({ id: source.id, contentHash: source.contentHash })), 'UPSTREAM_SUPERSEDED');
          await this.appendEvent(transaction, sessionId, 'production.artifact.invalidated', { artifactIds: [...accepted.map(source => source.id), ...cascaded], reason: 'SUPERSEDED_BY_NEW_VERSION', replacementArtifactId: artifact.id });
        }
      }
      const updated = await transaction.agentArtifact.update({ where: { id: artifactId }, data: { status: 'ACCEPTED', acceptedAt: new Date(), invalidatedAt: null, invalidationReason: null, ...(recovery ? { basedOn: recovery.basedOn as Prisma.InputJsonValue } : {}) } });
      await this.projectAcceptedVideoSlots(transaction, session, updated);
      await this.appendEvent(transaction, sessionId, 'production.artifact.accepted', {
        artifactId, kind: updated.kind, version: updated.artifactVersion, contentHash: updated.contentHash, ...(restoring ? { restored: true } : {}),
        ...(recovery ? { recoveryReason: 'IDENTICAL_UPSTREAM_CONTENT', dependencyReplacements: recovery.replacements } : {}),
      });
      return this.toArtifact(updated);
    });
  }

  async listArtifacts(userId: string, sessionId: string): Promise<ProductionArtifactV1[]> {
    await this.requireSession(userId, sessionId);
    const records = await this.prisma.agentArtifact.findMany({ where: { sessionId }, orderBy: [{ createdAt: 'asc' }, { artifactVersion: 'asc' }] });
    return records.map((record) => this.toArtifact(record));
  }

  private async projectAcceptedVideoSlots(transaction: Prisma.TransactionClient, session: AgentSession, artifact: AgentArtifact): Promise<void> {
    if (!['EDIT_PLAN', 'SHOT_PLAN'].includes(artifact.kind)) return;
    const planRecord = await transaction.agentProductionPlan.findFirst({ where: { sessionId: session.id }, orderBy: { revision: 'desc' } });
    if (!planRecord) throw new DomainError('PRODUCTION_PLAN_NOT_FOUND', '采纳镜头前制片计划已不存在', HttpStatus.CONFLICT);
    const plan = this.toPlan(planRecord);
    if (!plan.routing.reasonCodes.includes('MUSIC_VIDEO_WORKFLOW')) return;
    const accepted = (await transaction.agentArtifact.findMany({ where: { sessionId: session.id, status: 'ACCEPTED', kind: { in: ['EDIT_PLAN', 'SHOT_PLAN'] } } })).map(record => this.toArtifact(record));
    const edit = accepted.find((item): item is Extract<ProductionArtifactV1, { kind: 'EDIT_PLAN' }> => item.kind === 'EDIT_PLAN');
    if (!edit) return;
    const canvas = await transaction.canvas.findUnique({ where: { id: session.canvasId } });
    if (!canvas) throw new DomainError('CANVAS_NOT_FOUND', '项目画布不存在', HttpStatus.NOT_FOUND);
    const graph = canvasGraphSchema.parse(canvas.graph);
    const projected = projectProductionVideoSlots({ graph, plan, edit, shots: accepted.filter((item): item is Extract<ProductionArtifactV1, { kind: 'SHOT_PLAN' }> => item.kind === 'SHOT_PLAN') });
    const operations: CanvasOperation[] = projected.nodes.flatMap<CanvasOperation>(node => {
      const previous = graph.nodes.find(item => item.id === node.id);
      return !previous ? [{ type: 'node.add' as const, node }] : hashProductionValue(previous) !== hashProductionValue(node) ? [{ type: 'node.update' as const, node }] : [];
    });
    if (!operations.length) return;
    const claimed = await transaction.canvas.updateMany({ where: { id: canvas.id, revision: canvas.revision }, data: { graph: projected as Prisma.InputJsonValue, revision: { increment: 1 } } });
    if (claimed.count !== 1) throw new DomainError('PRODUCTION_STALE_CANVAS_REVISION', '画布在展示制作槽位前已变化，请重试采纳', HttpStatus.CONFLICT);
    const resultRevision = canvas.revision + 1;
    const requestId = `projection:${artifact.id}`;
    await transaction.canvasVersion.create({ data: { canvasId: canvas.id, version: resultRevision, graph: projected as Prisma.InputJsonValue, productionContext: canvas.productionContext ?? Prisma.DbNull } });
    await transaction.agentOperation.create({ data: { sessionId: session.id, userId: session.userId, projectId: session.projectId, canvasId: canvas.id,
      requestId, lease: session.lease, baseRevision: canvas.revision, resultRevision, operations: operations as Prisma.InputJsonValue, idMap: {} } });
    await this.appendEvent(transaction, session.id, 'canvas.operations', { requestId, revision: resultRevision, operations: operations as Prisma.InputJsonValue, idMap: {}, reason: 'PRODUCTION_PLAN_VISIBILITY' });
  }

  async scriptSummary(userId: string, sessionId: string) {
    return summarizeProductionScript(await this.listArtifacts(userId, sessionId));
  }

  async invalidateActiveArtifacts(userId: string, sessionId: string, reason: string): Promise<string[]> {
    return this.prisma.$transaction(async (transaction) => {
      await this.requireSessionInTransaction(transaction, userId, sessionId);
      const active = await transaction.agentArtifact.findMany({
        where: { sessionId, status: { in: ['DRAFT', 'ACCEPTED'] } },
        select: { id: true },
      });
      if (!active.length) return [];
      await transaction.agentArtifact.updateMany({
        where: { id: { in: active.map((artifact) => artifact.id) } },
        data: { status: 'INVALIDATED', invalidatedAt: new Date(), invalidationReason: reason.slice(0, 1_000) },
      });
      await this.appendEvent(transaction, sessionId, 'production.artifact.invalidated', {
        artifactIds: active.map((artifact) => artifact.id), reason: reason.slice(0, 1_000),
      });
      return active.map((artifact) => artifact.id);
    });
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

  async latestFailedGateIssues(userId: string, sessionId: string, planId: string): Promise<ProductionGateIssue[]> {
    await this.requireSession(userId, sessionId);
    const [planRecords, events] = await Promise.all([
      this.prisma.agentProductionPlan.findMany({
        where: { sessionId },
        select: { id: true, previousPlanId: true },
      }),
      this.prisma.agentEvent.findMany({
        where: { sessionId, type: { in: ['production.gate.failed', 'production.gate.passed'] } },
        orderBy: { seq: 'desc' },
        take: 50,
        select: { type: true, payload: true },
      }),
    ]);
    const previousPlanById = new Map(planRecords.map((plan) => [plan.id, plan.previousPlanId]));
    const lineagePlanIds = new Set<string>();
    let currentPlanId: string | null = planId;
    while (currentPlanId && !lineagePlanIds.has(currentPlanId)) {
      lineagePlanIds.add(currentPlanId);
      currentPlanId = previousPlanById.get(currentPlanId) ?? null;
    }
    for (const event of events) {
      if (!event.payload || typeof event.payload !== 'object' || Array.isArray(event.payload)) continue;
      const payload = event.payload as Record<string, unknown>;
      if (typeof payload.planId !== 'string' || !lineagePlanIds.has(payload.planId)) continue;
      if (event.type === 'production.gate.passed' && payload.phase === 'COMPILE_PREVIEW') return [];
      if (event.type !== 'production.gate.failed' || !Array.isArray(payload.issues)) continue;
      const parsed = productionGateIssueSchema.array().safeParse(payload.issues);
      return parsed.success ? parsed.data : [];
    }
    return [];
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

  async adoptPlan(
    userId: string,
    sessionId: string,
    planId: string,
    directorThreadId: string,
    input: AdoptProductionPlanInput,
    baseline?: ProductionPlanV1['baseline'],
  ): Promise<ProductionPlanV1> {
    return this.prisma.$transaction(async (transaction) => {
      const session = await this.requireSessionInTransaction(transaction, userId, sessionId);
      if (session.directorThreadId !== directorThreadId) {
        throw new DomainError('AGENT_TOOL_FORBIDDEN', '只有当前根 Director 可以采纳制片计划', HttpStatus.FORBIDDEN);
      }
      const latestRecord = await transaction.agentProductionPlan.findFirst({ where: { sessionId }, orderBy: { revision: 'desc' } });
      if (!latestRecord || latestRecord.id !== planId) {
        throw new DomainError('PRODUCTION_PLAN_STALE', '只能采纳当前最新制片计划 revision', HttpStatus.CONFLICT);
      }
      const basePlan = this.toPlan(latestRecord);
      const artifactIds = [...new Set(input.artifactIds)];
      const artifactRecords = artifactIds.length
        ? await transaction.agentArtifact.findMany({ where: { sessionId, id: { in: artifactIds } } })
        : [];
      if (artifactRecords.length !== artifactIds.length || artifactRecords.some((artifact) => artifact.status !== 'ACCEPTED')) {
        throw new DomainError('PRODUCTION_PLAN_ARTIFACT_STALE', '制片计划只能采纳当前会话内已接受且未失效的 Artifact', HttpStatus.CONFLICT);
      }
      const artifacts = artifactRecords.map((record) => this.toArtifact(record));
      const projectPolicy = basePlan.routing.reasonCodes.includes('MUSIC_VIDEO_WORKFLOW')
        ? await transaction.project.findUniqueOrThrow({ where: { id: session.projectId }, select: { productionContext: true } }) : null;
      const manualMvReview = Boolean(projectPolicy) && (projectPolicy!.productionContext as { mvReviewMode?: string } | null)?.mvReviewMode !== 'agent';
      const requiredRoutes = basePlan.routing.assignments.filter((route) => route.required && !(manualMvReview && ['CRITIC', 'MEDIA_QC'].includes(route.role)));
      const assignments = await transaction.agentRoleAssignment.findMany({ where: { sessionId } });
      const reviewRecords = artifactIds.length
        ? await transaction.agentArtifactReview.findMany({
          where: { sessionId, targetArtifactId: { in: artifactIds } },
          orderBy: { createdAt: 'desc' },
        })
        : [];
      const currentReviews = artifacts.flatMap((artifact) => {
        const record = reviewRecords.find((review) => review.targetArtifactId === artifact.id && review.targetContentHash === artifact.contentHash);
        return record ? [this.toReview(record)] : [];
      });
      const criticRequired = requiredRoutes.some((route) => route.role === 'CRITIC');
      if (criticRequired && currentReviews.length !== artifacts.length) {
        throw new DomainError('PRODUCTION_FRESH_REVIEW_REQUIRED', '每个最终 Artifact 都必须有绑定当前 contentHash 的独立 Critic Review', HttpStatus.CONFLICT);
      }
      for (const route of requiredRoutes) {
        const completed = route.outputKind
          ? artifacts.some((artifact) => artifact.kind === route.outputKind
            && Boolean(artifact.assignmentId)
            && assignments.some((assignment) => assignment.id === artifact.assignmentId
              && assignment.planId === artifact.planId
              && assignment.role === route.role
              && assignment.status === 'SUCCEEDED'
              && assignment.childThreadId === artifact.authorThreadId))
          : currentReviews.some((review) => assignments.some((assignment) => assignment.planId === review.planId
            && assignment.role === route.role
            && assignment.status === 'SUCCEEDED'
            && assignment.childThreadId === review.reviewerThreadId));
        if (!completed) {
          throw new DomainError('PRODUCTION_REQUIRED_ROLE_INCOMPLETE', `必需角色 ${route.role} 尚未成功完成`, HttpStatus.CONFLICT, { role: route.role });
        }
        if (route.outputKind && !artifacts.some((artifact) => artifact.kind === route.outputKind)) {
          throw new DomainError('PRODUCTION_REQUIRED_ARTIFACT_MISSING', `缺少 ${route.outputKind} Artifact`, HttpStatus.CONFLICT, { kind: route.outputKind });
        }
      }
      this.assertSingularArtifact(artifacts, 'STORY');
      this.assertSingularArtifact(artifacts, 'ASSET_BIBLE');
      this.assertSingularArtifact(artifacts, 'EDIT_PLAN');

      if (!manualMvReview && currentReviews.some((review) => review.verdict === 'CHANGES_REQUIRED'
        || review.issues.some((issue) => issue.severity === 'BLOCKER' || issue.severity === 'MAJOR'))) {
        throw new DomainError('PRODUCTION_REVIEW_BLOCKING', '最终 Artifact 仍有 Blocker、Major 或 CHANGES_REQUIRED 评审结论', HttpStatus.CONFLICT);
      }
      const dispositions = manualMvReview ? [] : this.resolveIssueDispositions(
        input.issueDispositions,
        currentReviews,
        artifacts,
        directorThreadId,
      );

      const approvalRecords = await transaction.agentPlanApproval.findMany({
        where: { sessionId, targetKind: 'STORY', decision: 'APPROVED' },
        orderBy: { createdAt: 'asc' },
      });
      const storyArtifact = artifacts.find((artifact) => artifact.kind === 'STORY');
      const storyApprovalRequired = basePlan.routing.profile === 'STORY_TO_PRODUCTION'
        && !/(?:无需|不需要|不用)(?:再)?确认|(?:直接|立即)(?:制作|生成|执行|落画布)/iu.test(basePlan.request.originalPrompt);
      if (storyApprovalRequired && storyArtifact && !approvalRecords.some((approval) => (
        approval.targetId === storyArtifact.id && approval.targetHash === storyArtifact.contentHash
      ))) {
        throw new DomainError('PRODUCTION_STORY_APPROVAL_REQUIRED', '当前 Story Artifact 尚未获得绑定 contentHash 的用户确认', HttpStatus.CONFLICT);
      }

      const previous = latestRecord;
      const id = nanoid(24);
      const artifactRefs = this.artifactReferences(artifacts);
      const candidate = {
        schemaVersion: 'production-plan.v1' as const,
        id,
        revision: previous.revision + 1,
        sessionId,
        projectId: previous.projectId,
        canvasId: previous.canvasId,
        state: 'READY_TO_COMMIT' as const,
        request: basePlan.request,
        baseline: baseline ?? basePlan.baseline,
        routing: manualMvReview ? { ...basePlan.routing, assignments: basePlan.routing.assignments.map(route => ['CRITIC', 'MEDIA_QC'].includes(route.role) ? { ...route, required: false } : route) } : basePlan.routing,
        artifacts: artifactRefs,
        approvalIds: approvalRecords
          .filter((approval) => !storyArtifact || (approval.targetId === storyArtifact.id && approval.targetHash === storyArtifact.contentHash))
          .map((approval) => approval.id),
        reviewIds: currentReviews.map((review) => review.id),
        issueDispositions: dispositions,
      };
      const plan = ProductionPlanRepository.withPlanHash(candidate);
      await transaction.agentProductionPlan.create({
        data: {
          id: plan.id, sessionId, userId, projectId: plan.projectId, canvasId: plan.canvasId,
          previousPlanId: previous.id, schemaVersion: plan.schemaVersion, revision: plan.revision, state: plan.state,
          request: plan.request as Prisma.InputJsonValue, baseline: plan.baseline as Prisma.InputJsonValue,
          routing: plan.routing as Prisma.InputJsonValue, artifactRefs: plan.artifacts as Prisma.InputJsonValue,
          approvalIds: plan.approvalIds as Prisma.InputJsonValue, reviewIds: plan.reviewIds as Prisma.InputJsonValue,
          issueDispositions: plan.issueDispositions as Prisma.InputJsonValue, planHash: plan.planHash,
        },
      });
      await this.appendEvent(transaction, sessionId, 'production.gate.passed', {
        phase: 'REVIEW_ADOPTION', planId: plan.id, planHash: plan.planHash,
        artifactCount: artifactIds.length, reviewCount: currentReviews.length,
      });
      return plan;
    });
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
      assignmentId: record.assignmentId,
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

  private async requireActiveSessionInTransaction(transaction: Prisma.TransactionClient, userId: string, sessionId: string) {
    await this.requireSessionInTransaction(transaction, userId, sessionId);
    // Take the same session row lock used by stop before inspecting its state.
    // Late worker completions cannot bind or save after a stop has committed.
    const session = await transaction.agentSession.update({ where: { id: sessionId }, data: { updatedAt: new Date() } });
    if (!['QUEUED', 'PLANNING', 'RUNNING', 'REVIEWING'].includes(session.status)) {
      throw new DomainError('AGENT_TOOL_LEASE_EXPIRED', 'Agent 会话已停止，不能启动或保存专业任务', HttpStatus.CONFLICT);
    }
    return session;
  }

  private async requirePlanRecord(userId: string, sessionId: string, planId: string) {
    const plan = await this.prisma.agentProductionPlan.findFirst({ where: { id: planId, sessionId, userId } });
    if (!plan) throw new DomainError('PRODUCTION_PLAN_NOT_FOUND', '制片计划不存在', HttpStatus.NOT_FOUND);
    return plan;
  }

  private assertSingularArtifact(artifacts: ProductionArtifactV1[], kind: ProductionArtifactKind): void {
    if (artifacts.filter((artifact) => artifact.kind === kind).length <= 1) return;
    throw new DomainError(
      'PRODUCTION_ARTIFACT_SELECTION_AMBIGUOUS',
      `${kind} 最终只能选择一个 Artifact`,
      HttpStatus.UNPROCESSABLE_ENTITY,
      { kind },
    );
  }

  private artifactReferences(artifacts: ProductionArtifactV1[]): ProductionPlanV1['artifacts'] {
    const story = artifacts.find((artifact) => artifact.kind === 'STORY');
    const assetBible = artifacts.find((artifact) => artifact.kind === 'ASSET_BIBLE');
    const editPlan = artifacts.find((artifact) => artifact.kind === 'EDIT_PLAN');
    const shots = artifacts
      .filter((artifact): artifact is Extract<ProductionArtifactV1, { kind: 'SHOT_PLAN' }> => artifact.kind === 'SHOT_PLAN')
      .sort((left, right) => left.content.order - right.content.order || left.id.localeCompare(right.id));
    const prompts = artifacts
      .filter((artifact): artifact is Extract<ProductionArtifactV1, { kind: 'PROMPT_PACKAGE' }> => artifact.kind === 'PROMPT_PACKAGE')
      .sort((left, right) => {
        const leftShot = left.content.shotId ?? '';
        const rightShot = right.content.shotId ?? '';
        return leftShot.localeCompare(rightShot)
          || left.content.mediaType.localeCompare(right.content.mediaType)
          || left.content.nodeStableKey.localeCompare(right.content.nodeStableKey)
          || left.id.localeCompare(right.id);
      });
    return {
      storyId: story?.id ?? null,
      assetBibleId: assetBible?.id ?? null,
      editPlanId: editPlan?.id ?? null,
      shotPlanIds: shots.map((artifact) => artifact.id),
      promptPackageIds: prompts.map((artifact) => artifact.id),
    };
  }

  private resolveIssueDispositions(
    inputs: AdoptProductionPlanInput['issueDispositions'],
    reviews: ReviewReport[],
    artifacts: ProductionArtifactV1[],
    directorThreadId: string,
  ): IssueDisposition[] {
    const byKey = new Map<string, AdoptProductionPlanInput['issueDispositions'][number]>();
    for (const input of inputs) {
      const key = `${input.reviewId}:${input.issueId}`;
      if (byKey.has(key)) {
        throw new DomainError('PRODUCTION_ISSUE_DISPOSITION_DUPLICATE', '同一个 Review Issue 只能处置一次', HttpStatus.UNPROCESSABLE_ENTITY);
      }
      byKey.set(key, input);
    }
    const issues = reviews.flatMap((review) => review.issues.map((issue) => ({ review, issue })));
    if (byKey.size !== issues.length) {
      throw new DomainError('PRODUCTION_ISSUE_DISPOSITION_INCOMPLETE', '每个当前 Review Issue 都必须有明确处置，且不能包含无关处置', HttpStatus.CONFLICT);
    }
    return issues.map(({ review, issue }) => {
      const input = byKey.get(`${review.id}:${issue.id}`);
      if (!input) throw new DomainError('PRODUCTION_ISSUE_DISPOSITION_INCOMPLETE', `问题 ${issue.id} 尚未处置`, HttpStatus.CONFLICT);
      if (!input.reason.trim()) {
        throw new DomainError('PRODUCTION_ISSUE_DISPOSITION_REASON_REQUIRED', '问题处置必须说明理由', HttpStatus.UNPROCESSABLE_ENTITY);
      }
      if ((input.decision === 'ACCEPTED' || input.decision === 'WAIVED') && issue.severity !== 'MINOR') {
        throw new DomainError('PRODUCTION_ISSUE_DISPOSITION_FORBIDDEN', 'Blocker 或 Major 问题不能接受或豁免', HttpStatus.CONFLICT);
      }
      const structural = /(?:SCHEMA|PERMISSION|AUTH|TEMPORAL|TIME|PROVIDER|REFERENCE|HASH|REVISION|LEASE)/iu.test(issue.code);
      if (input.decision === 'WAIVED' && structural) {
        throw new DomainError('PRODUCTION_ISSUE_WAIVER_FORBIDDEN', 'Schema、权限、时间、Provider、引用或并发安全问题不能豁免', HttpStatus.CONFLICT);
      }
      const resolvedArtifact = input.resolvedByArtifactId
        ? artifacts.find((artifact) => artifact.id === input.resolvedByArtifactId)
        : undefined;
      if (input.decision === 'RESOLVED' && !resolvedArtifact) {
        throw new DomainError('PRODUCTION_ISSUE_RESOLUTION_ARTIFACT_REQUIRED', 'RESOLVED 必须绑定本次采纳的修订 Artifact', HttpStatus.CONFLICT);
      }
      return issueDispositionSchema.parse({
        reviewId: review.id,
        issueId: issue.id,
        decision: input.decision,
        reason: input.reason,
        resolvedByArtifactId: resolvedArtifact?.id ?? null,
        resolvedByContentHash: resolvedArtifact?.contentHash ?? null,
        decidedByThreadId: directorThreadId,
        decidedAt: new Date().toISOString(),
      });
    });
  }

  private async createArtifactRecord(
    transaction: Prisma.TransactionClient,
    input: CreateArtifactInput & { sessionId: string; content: unknown },
  ): Promise<AgentArtifact> {
    const content = contentSchemas[input.kind].parse(input.content);
    assertCreativeProductionContent(content);
    const contentHash = hashProductionValue(content);
    const dependencies = input.basedOn.length
      ? await transaction.agentArtifact.findMany({
        where: { sessionId: input.sessionId, id: { in: input.basedOn.map((entry) => entry.artifactId) } },
        select: { id: true, contentHash: true, status: true },
      })
      : [];
    for (const reference of input.basedOn) {
      const dependency = dependencies.find((entry) => entry.id === reference.artifactId);
      if (!dependency || dependency.status !== 'ACCEPTED' || dependency.contentHash !== reference.contentHash) {
        throw new DomainError('PRODUCTION_ARTIFACT_DEPENDENCY_STALE', 'Artifact 依赖不存在、未采纳或 Hash 已过期', HttpStatus.CONFLICT, reference);
      }
    }
    const latest = await transaction.agentArtifact.findFirst({
      where: { sessionId: input.sessionId, artifactKey: input.artifactKey },
      orderBy: { artifactVersion: 'desc' },
      select: { artifactVersion: true },
    });
    const now = new Date();
    const stale = await transaction.agentArtifact.findMany({
      where: { sessionId: input.sessionId, artifactKey: input.artifactKey, status: 'DRAFT' },
      select: { id: true, contentHash: true },
    });
    if (stale.length) {
      await transaction.agentArtifact.updateMany({
        where: { id: { in: stale.map((entry) => entry.id) } },
        data: { status: 'INVALIDATED', invalidatedAt: now, invalidationReason: 'SUPERSEDED_BY_NEW_VERSION' },
      });
    }
    const record = await transaction.agentArtifact.create({
      data: {
        id: nanoid(24), sessionId: input.sessionId, originPlanId: input.originPlanId,
        artifactKey: input.artifactKey, kind: input.kind, schemaVersion: schemaVersions[input.kind],
        artifactVersion: (latest?.artifactVersion ?? 0) + 1,
        status: 'DRAFT', authorRole: input.authorRole, authorThreadId: input.authorThreadId,
        assignmentId: input.assignmentId ?? null, basedOn: input.basedOn as Prisma.InputJsonValue,
        content: content as Prisma.InputJsonValue, contentHash,
      },
    });
    if (stale.length) {
      await this.appendEvent(transaction, input.sessionId, 'production.artifact.invalidated', {
        artifactIds: stale.map((entry) => entry.id),
        reason: 'SUPERSEDED_BY_NEW_VERSION',
      });
    }
    return record;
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
