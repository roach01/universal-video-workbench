import { HttpStatus, Injectable } from '@nestjs/common';
import {
  productionRoleSchema,
  type AgentStoryProposal,
  type CanvasGraph,
  type ProductionArtifactV1,
  type ProductionPlanFeatureMode,
  type ProductionPlanV1,
  type ProductionRole,
} from '@uvb/contracts';
import { nanoid } from 'nanoid';
import { z } from 'zod';
import type { CodexCollaborationEvent } from '../codex/codex-agent-runtime.js';
import { DomainError } from '../common/domain-error.js';
import { ServerConfigService } from '../server-config/server-config.service.js';
import { hashProductionValue } from './production-hash.js';
import { ProductionCapabilityRegistry } from './production-capability.registry.js';
import { ProductionIntentClassifier } from './production-intent-classifier.js';
import { ProductionPlanRepository } from './production-plan.repository.js';
import { ProductionRoleProfileRegistry } from './roles/role-profile.registry.js';

const specialistRoleSchema = productionRoleSchema.exclude(['DIRECTOR']);
export const prepareProductionAssignmentInputSchema = z.object({
  role: specialistRoleSchema,
  inputArtifactIds: z.array(z.string().trim().min(1).max(128)).max(512).default([]),
}).strict();

export const acceptProductionArtifactInputSchema = z.object({
  artifactId: z.string().trim().min(1).max(128),
}).strict();

export const adoptProductionPlanInputSchema = z.object({
  artifactIds: z.array(z.string().trim().min(1).max(128)).max(1_000),
  issueDispositions: z.array(z.object({
    reviewId: z.string().trim().min(1).max(128),
    issueId: z.string().trim().min(1).max(128),
    decision: z.enum(['RESOLVED', 'ACCEPTED', 'WAIVED']),
    reason: z.string().trim().min(1).max(1_000),
    resolvedByArtifactId: z.string().trim().min(1).max(128).nullable().optional(),
  }).strict()).max(512).default([]),
}).strict();

export interface BeginProductionPlanInput {
  userId: string;
  sessionId: string;
  prompt: string;
  workflowKind: 'general' | 'story-video' | 'music-video';
  referencedNodeIds: string[];
  canvasRevision: number;
  settingsRevision: number;
  graph: CanvasGraph;
  invalidateExistingArtifacts?: boolean;
}

export interface ProductionScopedContext {
  focusedNodeIds: string[];
  availableAssetFacts: Array<{ id: string; name: string; kind: string; imageAnalysis?: string }>;
}

export interface ProductionCollaborationResult {
  handled: boolean;
  assignmentId?: string;
  status?: 'RUNNING' | 'SUCCEEDED' | 'FAILED' | 'INTERRUPTED';
  artifactIds?: string[];
  reviewIds?: string[];
  errorCode?: string;
  errorMessage?: string;
}

@Injectable()
export class ProductionOrchestrationService {
  constructor(
    private readonly serverConfig: ServerConfigService,
    private readonly plans: ProductionPlanRepository,
    private readonly classifier: ProductionIntentClassifier,
    private readonly roles: ProductionRoleProfileRegistry,
    private readonly capabilities: ProductionCapabilityRegistry,
  ) {}

  featureMode(): ProductionPlanFeatureMode {
    return this.serverConfig.getFeatureFlags().agentProductionPlanV1;
  }

  async begin(input: BeginProductionPlanInput): Promise<ProductionPlanV1 | null> {
    if (this.featureMode() === 'off') return null;
    const targetDurationMs = this.classifier.targetDurationMs(input.prompt);
    const routing = this.classifier.classify({
      prompt: input.prompt,
      workflowKind: input.workflowKind,
      referencedNodeIds: input.referencedNodeIds,
      existingNodeTypes: input.graph.nodes.map((node) => node.type),
      targetDurationMs,
    });
    const request = {
      originalPrompt: input.prompt,
      userDirectiveHash: hashProductionValue({ prompt: input.prompt.normalize('NFKC'), referencedNodeIds: input.referencedNodeIds }),
      referencedNodeIds: input.referencedNodeIds,
      targetDurationMs,
      aspectRatio: this.aspectRatio(input.prompt),
      requestedProvider: this.provider(input.prompt),
    };
    const baseline = {
      canvasRevision: input.canvasRevision,
      settingsRevision: input.settingsRevision,
      graphHash: hashProductionValue(input.graph),
      capabilityRevision: this.capabilities.revision(),
    };
    const existing = await this.plans.getLatestPlan(input.userId, input.sessionId);
    if (existing
      && existing.request.userDirectiveHash === request.userDirectiveHash
      && existing.baseline.canvasRevision === baseline.canvasRevision
      && existing.baseline.settingsRevision === baseline.settingsRevision
      && existing.baseline.graphHash === baseline.graphHash
      && existing.baseline.capabilityRevision === baseline.capabilityRevision) {
      return existing;
    }
    if (existing && !input.invalidateExistingArtifacts) return existing;
    if (existing && input.invalidateExistingArtifacts) {
      await this.plans.invalidateActiveArtifacts(input.userId, input.sessionId, 'USER_DIRECTIVE_CHANGED');
    }
    return this.plans.createPlanRevision(input.userId, input.sessionId, {
      state: 'ANALYZING', request, baseline, routing,
    });
  }

  async prepareAssignment(
    userId: string,
    sessionId: string,
    planId: string,
    rawInput: unknown,
    contextSummary: ProductionScopedContext,
  ) {
    if (this.featureMode() !== 'on') {
      throw new DomainError('PRODUCTION_PLAN_NOT_ACTIVE', '类型化制片计划当前未启用写入模式', HttpStatus.CONFLICT);
    }
    const input = prepareProductionAssignmentInputSchema.parse(rawInput);
    if (input.role === 'MEDIA_QC' && !this.serverConfig.getFeatureFlags().agentProductionMediaQc) {
      throw new DomainError('PRODUCTION_MEDIA_QC_DISABLED', '真实媒体质检功能尚未启用', HttpStatus.CONFLICT);
    }
    const plan = await this.plans.getPlan(userId, sessionId, planId);
    const route = plan.routing.assignments.find((assignment) => assignment.role === input.role);
    if (!route) throw new DomainError('PRODUCTION_ROLE_NOT_ROUTED', `当前计划不需要 ${input.role}`, HttpStatus.FORBIDDEN);
    const profile = this.roles.get(input.role);
    if (route.profileVersion !== profile.version || route.outputKind !== profile.outputKind) {
      throw new DomainError('PRODUCTION_ROLE_PROFILE_STALE', '计划中的角色配置与当前注册表版本不一致', HttpStatus.CONFLICT);
    }
    const inputArtifacts = await this.plans.getAcceptedArtifacts(userId, sessionId, input.inputArtifactIds);
    this.assertScopedInputs(profile.inputKinds, inputArtifacts, input.role);
    if (input.role === 'CRITIC' && !inputArtifacts.length) {
      throw new DomainError('PRODUCTION_REVIEW_TARGET_REQUIRED', 'Critic 任务必须明确指定至少一个已采纳 Artifact', HttpStatus.UNPROCESSABLE_ENTITY);
    }
    const assignmentId = nanoid(24);
    const taskPrompt = this.roles.buildPrompt({
      assignmentId,
      role: input.role,
      plan,
      inputArtifacts,
      contextSummary,
    });
    const created = await this.plans.createAssignment(userId, sessionId, planId, {
      id: assignmentId,
      role: input.role,
      required: route.required,
      reasonCodes: route.reasonCodes,
      inputArtifactIds: input.inputArtifactIds,
      outputKind: route.outputKind,
      profileVersion: route.profileVersion,
      taskPrompt,
    });
    return {
      assignmentId: created.assignment.id,
      role: created.assignment.role,
      visibleName: profile.visibleName,
      attempt: created.assignment.attempt,
      taskPrompt: created.taskPrompt,
      instruction: '使用原生 spawnAgent 创建一个只读子 Agent，并把 taskPrompt 逐字作为完整任务传入；不要添加、删除或改写任何字符。',
    };
  }

  async inspect(userId: string, sessionId: string) {
    const [plan, assignments, artifacts, reviews, approvals] = await Promise.all([
      this.plans.getLatestPlan(userId, sessionId),
      this.plans.listAssignments(userId, sessionId),
      this.plans.listArtifacts(userId, sessionId),
      this.plans.listReviews(userId, sessionId),
      this.plans.listApprovals(userId, sessionId),
    ]);
    return {
      plan,
      assignments: assignments.map((assignment) => ({
        id: assignment.id,
        planId: assignment.planId,
        role: assignment.role,
        required: assignment.required,
        status: assignment.status,
        outputKind: assignment.outputKind,
        profileVersion: assignment.profileVersion,
        inputArtifactIds: assignment.inputArtifactIds,
        inputHash: assignment.inputHash,
        attempt: assignment.attempt,
        childThreadId: assignment.childThreadId,
        errorCode: assignment.errorCode,
        errorMessage: assignment.errorMessage,
      })),
      artifacts: artifacts.map((artifact) => ({
        id: artifact.id,
        kind: artifact.kind,
        artifactVersion: artifact.artifactVersion,
        status: artifact.status,
        contentHash: artifact.contentHash,
        authorRole: artifact.authorRole,
        authorThreadId: artifact.authorThreadId,
        basedOn: artifact.basedOn,
      })),
      reviews,
      approvals,
    };
  }

  acceptArtifact(userId: string, sessionId: string, artifactId: string, directorThreadId: string) {
    if (this.featureMode() !== 'on') {
      throw new DomainError('PRODUCTION_PLAN_NOT_ACTIVE', '类型化制片计划当前未启用写入模式', HttpStatus.CONFLICT);
    }
    return this.plans.acceptArtifact(userId, sessionId, artifactId, directorThreadId);
  }

  adoptPlan(userId: string, sessionId: string, planId: string, directorThreadId: string, rawInput: unknown) {
    if (this.featureMode() !== 'on') {
      throw new DomainError('PRODUCTION_PLAN_NOT_ACTIVE', '类型化制片计划当前未启用写入模式', HttpStatus.CONFLICT);
    }
    return this.plans.adoptPlan(
      userId,
      sessionId,
      planId,
      directorThreadId,
      adoptProductionPlanInputSchema.parse(rawInput),
    );
  }

  async assertStoryApprovalReady(
    userId: string,
    sessionId: string,
    proposal: AgentStoryProposal | undefined,
  ): Promise<ProductionArtifactV1> {
    if (this.featureMode() !== 'on') {
      throw new DomainError('PRODUCTION_PLAN_NOT_ACTIVE', '类型化制片计划当前未启用写入模式', HttpStatus.CONFLICT);
    }
    if (!proposal) throw new DomainError('PRODUCTION_STORY_PROPOSAL_REQUIRED', '故事确认缺少可读 proposal', HttpStatus.UNPROCESSABLE_ENTITY);
    const artifacts = await this.plans.listArtifacts(userId, sessionId);
    const story = [...artifacts].reverse().find((artifact) => artifact.kind === 'STORY' && artifact.status === 'ACCEPTED');
    if (!story || story.kind !== 'STORY') {
      throw new DomainError('PRODUCTION_STORY_ARTIFACT_REQUIRED', '故事确认前必须先采纳 StoryPlan Artifact', HttpStatus.CONFLICT);
    }
    const mismatches = [
      story.content.title === proposal.title ? null : 'title',
      story.content.logline === proposal.logline ? null : 'logline',
      story.content.durationMs === proposal.durationSeconds * 1_000 ? null : 'durationSeconds',
      story.content.aspectRatio === proposal.aspectRatio ? null : 'aspectRatio',
      story.content.conflict === proposal.conflict ? null : 'conflict',
      story.content.stakes === proposal.stakes ? null : 'stakes',
      story.content.ending === proposal.ending ? null : 'ending',
      story.content.characters.length === proposal.characters.length
        && story.content.characters.every((character, index) => {
          const candidate = proposal.characters[index];
          return candidate?.name === character.name && candidate.role === character.role && candidate.goal === character.goal;
        }) ? null : 'characters',
      story.content.beats.length === proposal.beats.length
        && story.content.beats.every((beat, index) => {
          const candidate = proposal.beats[index];
          return candidate?.action === beat.action && candidate.purpose === beat.purpose;
        }) ? null : 'beats',
    ].filter((field): field is string => Boolean(field));
    if (mismatches.length) {
      throw new DomainError(
        'PRODUCTION_STORY_PROPOSAL_MISMATCH',
        `用户看到的故事方案与已采纳 StoryPlan 不一致：${mismatches.join('、')}`,
        HttpStatus.CONFLICT,
      );
    }
    return story;
  }

  async recordStoryApproval(
    userId: string,
    sessionId: string,
    proposal: AgentStoryProposal | undefined,
    decision: 'APPROVED' | 'REJECTED',
  ) {
    const story = await this.assertStoryApprovalReady(userId, sessionId, proposal);
    return this.plans.createApproval(userId, sessionId, {
      planId: story.planId,
      targetKind: 'STORY',
      targetId: story.id,
      targetHash: story.contentHash,
      decision,
    });
  }

  async handleCollaborationEvent(
    userId: string,
    sessionId: string,
    event: CodexCollaborationEvent,
  ): Promise<ProductionCollaborationResult> {
    if (this.featureMode() !== 'on') return { handled: false };
    if (event.type === 'tool.completed' && event.payload.name === 'agent.spawn') {
      const taskPrompt = this.taskPrompt(event.payload);
      const assignmentId = taskPrompt ? this.assignmentId(taskPrompt) : null;
      const childThreadIds = Array.isArray(event.payload.receiverAgentIds)
        ? event.payload.receiverAgentIds.filter((id): id is string => typeof id === 'string')
        : [];
      if (!assignmentId || !taskPrompt) return { handled: false };
      if (childThreadIds.length !== 1) {
        throw new DomainError('PRODUCTION_ASSIGNMENT_CHILD_COUNT_INVALID', '每个类型化角色任务必须且只能启动一个子 Agent', HttpStatus.CONFLICT);
      }
      await this.plans.bindAssignmentThread(userId, sessionId, assignmentId, childThreadIds[0]!, taskPrompt);
      return { handled: true, assignmentId, status: 'RUNNING' };
    }

    if (event.type !== 'agent.completed' && event.type !== 'agent.failed') return { handled: false };
    const childThreadId = this.childThreadId(event.payload);
    if (!childThreadId) return { handled: false };
    let assignment = await this.plans.findAssignmentByChildThread(userId, sessionId, childThreadId);
    const taskPrompt = this.taskPrompt(event.payload);
    const assignmentId = taskPrompt ? this.assignmentId(taskPrompt) : null;
    if (!assignment && assignmentId && taskPrompt) {
      assignment = await this.plans.bindAssignmentThread(userId, sessionId, assignmentId, childThreadId, taskPrompt);
    }
    if (!assignment) return { handled: false };

    if (event.type === 'agent.failed') {
      const errorMessage = typeof event.payload.error === 'string' ? event.payload.error : '子 Agent 执行失败';
      await this.plans.completeAssignment(userId, sessionId, assignment.id, {
        status: errorMessage.includes('中断') ? 'INTERRUPTED' : 'FAILED',
        errorCode: errorMessage.includes('中断') ? 'PRODUCTION_ROLE_INTERRUPTED' : 'PRODUCTION_ROLE_RUNTIME_FAILED',
        errorMessage,
      });
      return {
        handled: true,
        assignmentId: assignment.id,
        status: errorMessage.includes('中断') ? 'INTERRUPTED' : 'FAILED',
        errorCode: errorMessage.includes('中断') ? 'PRODUCTION_ROLE_INTERRUPTED' : 'PRODUCTION_ROLE_RUNTIME_FAILED',
        errorMessage,
      };
    }

    const rawOutput = typeof event.payload.output === 'string' ? event.payload.output : '';
    try {
      const output = this.roles.parseOutput(assignment.role as Exclude<ProductionRole, 'DIRECTOR'>, rawOutput);
      if ('findings' in output) {
        throw new DomainError('PRODUCTION_MEDIA_QC_NOT_IMPLEMENTED', '真实媒体质检写入属于 P1', HttpStatus.CONFLICT);
      }
      const ingested = await this.plans.ingestAssignmentOutput(userId, sessionId, assignment.id, childThreadId, output);
      return {
        handled: true,
        assignmentId: assignment.id,
        status: 'SUCCEEDED',
        artifactIds: ingested.artifacts.map((artifact) => artifact.id),
        reviewIds: ingested.reviews.map((review) => review.id),
      };
    } catch (error) {
      const code = error instanceof DomainError ? error.code : 'PRODUCTION_ROLE_OUTPUT_INVALID';
      const message = error instanceof Error ? error.message : '角色输出无法入库';
      await this.plans.completeAssignment(userId, sessionId, assignment.id, {
        status: 'FAILED', errorCode: code, errorMessage: message,
      }).catch(() => undefined);
      return { handled: true, assignmentId: assignment.id, status: 'FAILED', errorCode: code, errorMessage: message };
    }
  }

  publicEventPayload(event: CodexCollaborationEvent): Record<string, unknown> {
    const taskPrompt = this.taskPrompt(event.payload);
    const assignmentId = taskPrompt ? this.assignmentId(taskPrompt) : null;
    if (!assignmentId) return event.payload;
    const { task: _task, input: _input, output: _output, delta: _delta, ...safe } = event.payload;
    return {
      ...safe,
      assignmentId,
      task: `[UVB_ASSIGNMENT:${assignmentId}]`,
      input: { assignmentId },
      ...(typeof event.payload.output === 'string' ? { outputCaptured: true } : {}),
      ...(typeof event.payload.delta === 'string' ? { deltaCaptured: event.payload.delta.length } : {}),
    };
  }

  private assignmentId(taskPrompt: string): string | null {
    return taskPrompt.match(/^\[UVB_ASSIGNMENT:([A-Za-z0-9_-]{1,128})\](?:\r?\n|$)/u)?.[1] ?? null;
  }

  private taskPrompt(payload: Record<string, unknown>): string | null {
    if (typeof payload.task === 'string') return payload.task;
    if (payload.input && typeof payload.input === 'object' && !Array.isArray(payload.input)) {
      const taskPrompt = (payload.input as Record<string, unknown>).taskPrompt;
      if (typeof taskPrompt === 'string') return taskPrompt;
    }
    return null;
  }

  private childThreadId(payload: Record<string, unknown>): string | null {
    return typeof payload.threadId === 'string'
      ? payload.threadId
      : typeof payload.agentId === 'string' ? payload.agentId : null;
  }

  private assertScopedInputs(
    allowedKinds: ProductionArtifactV1['kind'][],
    artifacts: ProductionArtifactV1[],
    role: Exclude<ProductionRole, 'DIRECTOR'>,
  ): void {
    const disallowed = artifacts.find((artifact) => !allowedKinds.includes(artifact.kind));
    if (disallowed) {
      throw new DomainError(
        'PRODUCTION_ASSIGNMENT_INPUT_KIND_INVALID',
        `${role} 不应读取 ${disallowed.kind} Artifact`,
        HttpStatus.UNPROCESSABLE_ENTITY,
      );
    }
  }

  private aspectRatio(prompt: string): ProductionPlanV1['request']['aspectRatio'] {
    const match = prompt.normalize('NFKC').match(/(?:^|[^\d])(21:9|16:9|9:16|4:3|3:4|3:2|2:3|1:1)(?!\d)/u);
    if (match) return match[1] as ProductionPlanV1['request']['aspectRatio'];
    if (/竖屏|vertical|portrait/iu.test(prompt)) return '9:16';
    if (/横屏|landscape|widescreen/iu.test(prompt)) return '16:9';
    return null;
  }

  private provider(prompt: string): ProductionPlanV1['request']['requestedProvider'] {
    if (/AutoDL/iu.test(prompt)) return 'autodl';
    if (/ComfyUI/iu.test(prompt)) return 'comfyui';
    if (/LibTV|Seedance|Wan\s*3/iu.test(prompt)) return 'libtv';
    return null;
  }
}
