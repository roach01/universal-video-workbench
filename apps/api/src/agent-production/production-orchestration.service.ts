import { HttpStatus, Injectable } from '@nestjs/common';
import {
  productionGateResultSchema,
  productionHashSchema,
  productionRoleSchema,
  type GenerationDefaults,
  type AgentStoryProposal,
  type CanvasGraph,
  type CanvasMutationPlanV1,
  type PlanApproval,
  type ProductionArtifactV1,
  type ProductionGateResult,
  type ProductionPlanFeatureMode,
  type ProductionPlanV1,
  type ProductionRole,
  type ProjectProductionContext,
  type ReviewReport,
  type SceneProductionContext,
} from '@uvb/contracts';
import { nanoid } from 'nanoid';
import { z } from 'zod';
import type { CodexCollaborationEvent } from '../codex/codex-agent-runtime.js';
import { DomainError } from '../common/domain-error.js';
import { ServerConfigService } from '../server-config/server-config.service.js';
import { hashProductionValue } from './production-hash.js';
import { ProductionCompileError, ProductionPlanCompiler } from './compiler/production-plan.compiler.js';
import { ProductionGateEngine, type ProductionGateAssignment } from './gates/production-gate.engine.js';
import { ProductionCapabilityRegistry } from './production-capability.registry.js';
import { ProductionIntentClassifier } from './production-intent-classifier.js';
import { canonicalSpecialistArtifactKey, ProductionPlanRepository } from './production-plan.repository.js';
import {
  ProductionRoleProfileRegistry,
  type ProductionGenerationTargets,
} from './roles/role-profile.registry.js';

const specialistRoleSchema = productionRoleSchema.exclude(['DIRECTOR']);

function latestSemanticArtifacts<T extends ProductionArtifactV1>(artifacts: T[]): T[] {
  const latest = new Map<string, T>();
  for (const artifact of artifacts) {
    latest.set(canonicalSpecialistArtifactKey(artifact.kind, artifact.content), artifact);
  }
  return [...latest.values()];
}

export const prepareProductionAssignmentInputSchema = z.object({
  role: specialistRoleSchema,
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

const productionCommitToolBase = {
  requestId: z.string().trim().min(1).max(128),
  planId: z.string().trim().min(1).max(128),
  planHash: productionHashSchema,
  baseRevision: z.number().int().nonnegative(),
  lease: z.number().int().positive(),
} as const;

export const productionCommitToolInputSchema = z.discriminatedUnion('mode', [
  z.object({ ...productionCommitToolBase, mode: z.literal('preview') }).strict(),
  z.object({ ...productionCommitToolBase, mode: z.literal('commit'), compileHash: productionHashSchema }).strict(),
]);
export type ProductionCommitToolInput = z.infer<typeof productionCommitToolInputSchema>;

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
  renewExistingPlan?: boolean;
}

export interface ProductionScopedContext {
  focusedNodeIds: string[];
  availableAssetFacts: Array<{ id: string; name: string; kind: string; imageAnalysis?: string }>;
  generationDefaults: GenerationDefaults;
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

export interface PreparedProductionAssignment {
  assignmentId: string;
  role: Exclude<ProductionRole, 'DIRECTOR'>;
  visibleName: string;
  attempt: number;
  taskPrompt: string;
  outputJsonSchema: Record<string, unknown>;
  generationTargets: ProductionGenerationTargets;
  instruction: string;
}

export interface PrepareCanvasMutationInput {
  userId: string;
  sessionId: string;
  planId: string;
  planHash: string;
  graph: CanvasGraph;
  canvasRevision: number;
  settingsRevision: number;
  projectContext: ProjectProductionContext;
  sceneContext: SceneProductionContext;
}

export interface PreparedCanvasMutation {
  mutation: CanvasMutationPlanV1 | null;
  graph: CanvasGraph | null;
  gateResult: ProductionGateResult;
  approvals: PlanApproval[];
  reviews: ReviewReport[];
}

@Injectable()
export class ProductionOrchestrationService {
  constructor(
    private readonly serverConfig: ServerConfigService,
    private readonly plans: ProductionPlanRepository,
    private readonly classifier: ProductionIntentClassifier,
    private readonly roles: ProductionRoleProfileRegistry,
    private readonly capabilities: ProductionCapabilityRegistry,
    private readonly compiler: ProductionPlanCompiler = new ProductionPlanCompiler(),
    private readonly gates: ProductionGateEngine = new ProductionGateEngine(),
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
    if (existing && !input.invalidateExistingArtifacts && input.renewExistingPlan) {
      return this.plans.createPlanRevision(input.userId, input.sessionId, {
        state: 'ANALYZING',
        request: existing.request,
        baseline,
        routing: existing.routing,
        artifacts: existing.artifacts,
        approvalIds: existing.approvalIds,
        reviewIds: existing.reviewIds,
        issueDispositions: existing.issueDispositions,
      });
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
  ): Promise<PreparedProductionAssignment> {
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
    const [allArtifacts, reviews, failedGateIssues] = await Promise.all([
      this.plans.listArtifacts(userId, sessionId),
      this.plans.listReviews(userId, sessionId),
      this.plans.latestFailedGateIssues(userId, sessionId, planId),
    ]);
    const inputArtifacts = latestSemanticArtifacts(allArtifacts
      .filter((artifact) => artifact.status === 'ACCEPTED' && profile.inputKinds.includes(artifact.kind)));
    const inputArtifactIds = inputArtifacts.map((artifact) => artifact.id);
    if (input.role === 'CRITIC' && !inputArtifacts.length) {
      throw new DomainError('PRODUCTION_REVIEW_TARGET_REQUIRED', 'Critic 任务必须明确指定至少一个已采纳 Artifact', HttpStatus.UNPROCESSABLE_ENTITY);
    }
    if (input.role !== 'CRITIC') {
      const availableKinds = new Set(inputArtifacts.map((artifact) => artifact.kind));
      const routedOutputKinds = new Set(plan.routing.assignments.flatMap((assignment) => (
        assignment.outputKind ? [assignment.outputKind] : []
      )));
      const missingKinds = profile.inputKinds.filter((kind) => routedOutputKinds.has(kind) && !availableKinds.has(kind));
      if (missingKinds.length) {
        throw new DomainError(
          'PRODUCTION_ASSIGNMENT_INPUT_REQUIRED',
          `${input.role} 缺少已采纳的前置 Artifact：${missingKinds.join('、')}`,
          HttpStatus.CONFLICT,
        );
      }
    }
    const priorAssignments = await this.plans.listAssignments(userId, sessionId);
    const previousFailure = [...priorAssignments].reverse().find((assignment) => assignment.planId === planId
      && assignment.role === input.role
      && assignment.status === 'FAILED'
      && JSON.stringify(assignment.inputArtifactIds) === JSON.stringify(inputArtifactIds)
      && assignment.errorMessage);
    const currentRoleArtifacts = new Map(allArtifacts
      .filter((artifact) => artifact.authorRole === input.role && (
        artifact.status === 'ACCEPTED'
        || (artifact.status === 'INVALIDATED' && artifact.invalidationReason === 'UPSTREAM_SUPERSEDED')
      ))
      .map((artifact) => [artifact.id, artifact]));
    const revisionFeedback = reviews.flatMap((review) => {
      const target = currentRoleArtifacts.get(review.targetArtifactId);
      if (!target || target.contentHash !== review.targetContentHash || (!review.issues.length && review.verdict === 'PASS')) return [];
      return [{
        targetArtifactId: review.targetArtifactId,
        verdict: review.verdict,
        issues: review.issues.map((issue) => ({
          severity: issue.severity,
          code: issue.code,
          targetPath: issue.targetPath,
          message: issue.message,
          suggestedFix: issue.suggestedFix,
        })),
      }];
    });
    const artifactById = new Map(allArtifacts.map((artifact) => [artifact.id, artifact]));
    const gateFeedback = failedGateIssues.filter((issue) => (
      issue.artifactId && artifactById.get(issue.artifactId)?.authorRole === input.role
    ));
    const assignmentId = nanoid(24);
    const generationTargets = this.generationTargets(contextSummary.generationDefaults, plan.request.aspectRatio);
    const taskPrompt = this.roles.buildPrompt({
      assignmentId,
      role: input.role,
      plan,
      inputArtifacts,
      contextSummary,
      generationTargets,
      ...(previousFailure?.errorMessage ? { retryFeedback: previousFailure.errorMessage } : {}),
      ...(revisionFeedback.length ? { revisionFeedback } : {}),
      ...(gateFeedback.length ? { gateFeedback } : {}),
    });
    const created = await this.plans.createAssignment(userId, sessionId, planId, {
      id: assignmentId,
      role: input.role,
      required: route.required,
      reasonCodes: route.reasonCodes,
      inputArtifactIds,
      outputKind: route.outputKind,
      profileVersion: route.profileVersion,
      taskPrompt,
    });
    return {
      assignmentId: created.assignment.id,
      role: specialistRoleSchema.parse(created.assignment.role),
      visibleName: profile.visibleName,
      attempt: created.assignment.attempt,
      taskPrompt: created.taskPrompt,
      outputJsonSchema: this.roles.outputJsonSchema(input.role, generationTargets),
      generationTargets,
      instruction: '该任务由应用层启动隔离的只读专家线程并强制校验 JSON Schema；Root Director 不得再调用原生 spawnAgent。',
    };
  }

  assignmentOutputSchema(role: Exclude<ProductionRole, 'DIRECTOR'>): Record<string, unknown> {
    const converted = this.roles.outputJsonSchema(role);
    if (converted.type !== 'object') {
      throw new DomainError('PRODUCTION_ROLE_SCHEMA_INVALID', `${role} 输出 Schema 必须是根对象`, HttpStatus.INTERNAL_SERVER_ERROR);
    }
    return converted;
  }

  async bindAssignmentWorker(
    userId: string,
    sessionId: string,
    assignment: PreparedProductionAssignment,
    workerThreadId: string,
  ): Promise<void> {
    await this.plans.bindAssignmentThread(
      userId,
      sessionId,
      assignment.assignmentId,
      workerThreadId,
      assignment.taskPrompt,
    );
  }

  async completeAssignmentWorker(
    userId: string,
    sessionId: string,
    assignment: PreparedProductionAssignment,
    workerThreadId: string,
    output: string,
  ): Promise<ProductionCollaborationResult> {
    try {
      const parsed = this.roles.parseOutput(assignment.role, output, assignment.generationTargets);
      if ('findings' in parsed) {
        throw new DomainError('PRODUCTION_MEDIA_QC_NOT_IMPLEMENTED', '真实媒体质检写入属于 P1', HttpStatus.CONFLICT);
      }
      const ingested = await this.plans.ingestAssignmentOutput(
        userId,
        sessionId,
        assignment.assignmentId,
        workerThreadId,
        parsed,
      );
      return {
        handled: true,
        assignmentId: assignment.assignmentId,
        status: 'SUCCEEDED',
        artifactIds: ingested.artifacts.map((artifact) => artifact.id),
        reviewIds: ingested.reviews.map((review) => review.id),
      };
    } catch (error) {
      const code = error instanceof DomainError ? error.code : 'PRODUCTION_ROLE_OUTPUT_INVALID';
      const errorMessage = error instanceof Error ? error.message : '角色输出无法入库';
      await this.plans.completeAssignment(userId, sessionId, assignment.assignmentId, {
        status: 'FAILED', errorCode: code, errorMessage,
      }).catch(() => undefined);
      return {
        handled: true,
        assignmentId: assignment.assignmentId,
        status: 'FAILED',
        errorCode: code,
        errorMessage,
      };
    }
  }

  failAssignmentWorker(
    userId: string,
    sessionId: string,
    assignment: PreparedProductionAssignment,
    workerThreadId: string,
    error: string,
  ): Promise<ProductionCollaborationResult> {
    return this.handleCollaborationEvent(userId, sessionId, {
      type: 'agent.failed',
      payload: {
        threadId: workerThreadId,
        task: assignment.taskPrompt,
        input: { taskPrompt: assignment.taskPrompt },
        error,
      },
    });
  }

  async inspect(userId: string, sessionId: string) {
    const [plan, assignments, artifacts, reviews, approvals] = await Promise.all([
      this.plans.getLatestPlan(userId, sessionId),
      this.plans.listAssignments(userId, sessionId),
      this.plans.listArtifacts(userId, sessionId),
      this.plans.listReviews(userId, sessionId),
      this.plans.listApprovals(userId, sessionId),
    ]);
    const currentArtifacts = latestSemanticArtifacts(artifacts.filter((artifact) => artifact.status !== 'INVALIDATED'));
    const currentArtifactIds = new Set(currentArtifacts.map((artifact) => artifact.id));
    const currentAssignmentIds = new Set(currentArtifacts.flatMap((artifact) => artifact.assignmentId ? [artifact.assignmentId] : []));
    const currentReviews = [...reviews].reverse().filter((review, index, all) => (
      currentArtifactIds.has(review.targetArtifactId)
      && currentArtifacts.some((artifact) => artifact.id === review.targetArtifactId && artifact.contentHash === review.targetContentHash)
      && all.findIndex((candidate) => candidate.targetArtifactId === review.targetArtifactId
        && candidate.targetContentHash === review.targetContentHash) === index
    )).reverse();
    return {
      plan,
      assignments: assignments.filter((assignment) => assignment.planId === plan?.id || currentAssignmentIds.has(assignment.id)).map((assignment) => ({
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
      artifacts: currentArtifacts.map((artifact) => ({
        id: artifact.id,
        kind: artifact.kind,
        artifactVersion: artifact.artifactVersion,
        status: artifact.status,
        contentHash: artifact.contentHash,
        authorRole: artifact.authorRole,
        authorThreadId: artifact.authorThreadId,
        basedOn: artifact.basedOn,
        summary: this.artifactSummary(artifact),
      })),
      reviews: currentReviews,
      approvals,
    };
  }

  async acceptArtifact(userId: string, sessionId: string, artifactId: string, directorThreadId: string) {
    if (this.featureMode() !== 'on') {
      throw new DomainError('PRODUCTION_PLAN_NOT_ACTIVE', '类型化制片计划当前未启用写入模式', HttpStatus.CONFLICT);
    }
    const artifact = await this.plans.acceptArtifact(userId, sessionId, artifactId, directorThreadId);
    return {
      id: artifact.id,
      kind: artifact.kind,
      status: artifact.status,
      contentHash: artifact.contentHash,
      summary: this.artifactSummary(artifact),
    };
  }

  private artifactSummary(artifact: ProductionArtifactV1): Record<string, unknown> {
    if (artifact.kind === 'STORY') {
      return {
        title: artifact.content.title,
        logline: artifact.content.logline.slice(0, 500),
        durationMs: artifact.content.durationMs,
        aspectRatio: artifact.content.aspectRatio,
        characterNames: artifact.content.characters.map((character) => character.name),
        beats: artifact.content.beats.map((beat) => ({ id: beat.id, range: beat.range, purpose: beat.purpose })),
      };
    }
    if (artifact.kind === 'ASSET_BIBLE') {
      return {
        characters: artifact.content.characters.map((character) => ({ id: character.id, name: character.name, continuityKey: character.continuityKey })),
        costumes: artifact.content.costumes.map((costume) => ({ id: costume.id, continuityKey: costume.continuityKey })),
        locations: artifact.content.locations.map((location) => ({ id: location.id, name: location.name, continuityKey: location.continuityKey })),
        props: artifact.content.props.map((prop) => ({ id: prop.id, name: prop.name, continuityKey: prop.continuityKey })),
        continuityShotIds: artifact.content.continuityGraph.map((entry) => entry.shotId),
      };
    }
    if (artifact.kind === 'EDIT_PLAN') {
      return {
        totalDurationMs: artifact.content.totalDurationMs,
        beats: artifact.content.beats.map((beat) => ({ id: beat.id, range: beat.range, purpose: beat.narrativePurpose })),
        shots: artifact.content.shots.map((shot) => ({ shotId: shot.shotId, range: shot.range, durationReason: shot.durationReason })),
        rhythmNotes: artifact.content.rhythmNotes.slice(0, 500),
        masterMusicPolicy: artifact.content.masterMusicPolicy,
      };
    }
    if (artifact.kind === 'SHOT_PLAN') {
      return {
        shotId: artifact.content.shotId,
        order: artifact.content.order,
        editRange: artifact.content.editRange,
        editDurationMs: artifact.content.editDurationMs,
        generationDurationMs: artifact.content.generationDurationMs,
        sourceRange: artifact.content.sourceRange,
        narrativePurpose: artifact.content.narrativePurpose.slice(0, 500),
        camera: artifact.content.camera,
        stableEndingMs: artifact.content.stableEndingMs,
        referenceKeys: artifact.content.continuityKeys,
      };
    }
    return artifact.content.mediaType === 'IMAGE'
      ? {
        mediaType: artifact.content.mediaType,
        shotId: artifact.content.shotId,
        nodeStableKey: artifact.content.nodeStableKey,
        modelId: artifact.content.modelId,
        size: artifact.content.size,
        resolution: artifact.content.resolution,
        referenceRoles: artifact.content.references.map((reference) => reference.role),
      }
      : {
        mediaType: artifact.content.mediaType,
        shotId: artifact.content.shotId,
        nodeStableKey: artifact.content.nodeStableKey,
        provider: artifact.content.provider,
        modelId: artifact.content.modelId,
        generationDurationMs: artifact.content.generationDurationMs,
        aspectRatio: artifact.content.aspectRatio,
        resolution: artifact.content.resolution,
        referenceRoles: artifact.content.references.map((reference) => reference.role),
        h3Sections: Object.keys(artifact.content.sections),
      };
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

  async prepareCanvasMutation(input: PrepareCanvasMutationInput): Promise<PreparedCanvasMutation> {
    if (this.featureMode() !== 'on') {
      throw new DomainError('PRODUCTION_PLAN_NOT_ACTIVE', '类型化制片计划当前未启用写入模式', HttpStatus.CONFLICT);
    }
    const [plan, artifacts, reviews, approvals, assignmentRecords] = await Promise.all([
      this.plans.getPlan(input.userId, input.sessionId, input.planId),
      this.plans.listArtifacts(input.userId, input.sessionId),
      this.plans.listReviews(input.userId, input.sessionId),
      this.plans.listApprovals(input.userId, input.sessionId),
      this.plans.listAssignments(input.userId, input.sessionId),
    ]);
    if (plan.planHash !== input.planHash) {
      throw new DomainError('PRODUCTION_PLAN_HASH_MISMATCH', '工具参数 planHash 与已保存计划不一致', HttpStatus.CONFLICT);
    }
    const assignments = assignmentRecords.map((assignment) => ({
      id: assignment.id,
      planId: assignment.planId,
      role: productionRoleSchema.exclude(['DIRECTOR']).parse(assignment.role),
      required: assignment.required,
      status: assignment.status as ProductionGateAssignment['status'],
      childThreadId: assignment.childThreadId,
      outputKind: assignment.outputKind as ProductionGateAssignment['outputKind'],
    }));
    const gateInput = {
      plan,
      artifacts,
      reviews,
      approvals,
      assignments,
      graph: input.graph,
      canvasRevision: input.canvasRevision,
      settingsRevision: input.settingsRevision,
      capabilityRevision: this.capabilities.revision(),
      capabilities: this.capabilities.list(),
    };
    const preflight = this.gates.evaluate(gateInput);
    if (!preflight.valid) return { mutation: null, graph: null, gateResult: preflight, approvals, reviews };
    try {
      const compiled = this.compiler.compile({
        plan,
        graph: input.graph,
        artifacts,
        capabilities: this.capabilities.list(),
        projectContext: input.projectContext,
        sceneContext: input.sceneContext,
      });
      const gateResult = this.gates.evaluate({ ...gateInput, compiled });
      return { mutation: compiled.mutation, graph: compiled.graph, gateResult, approvals, reviews };
    } catch (error) {
      const issue = error instanceof ProductionCompileError
        ? {
          gate: 'COMPILE' as const,
          severity: 'BLOCKER' as const,
          code: error.code,
          message: error.message,
          artifactId: error.artifactId,
          targetPath: error.targetPath,
          suggestedFix: null,
        }
        : {
          gate: 'COMPILE' as const,
          severity: 'BLOCKER' as const,
          code: 'PRODUCTION_COMPILE_FAILED',
          message: error instanceof Error ? error.message : '制片计划编译失败',
          artifactId: null,
          targetPath: null,
          suggestedFix: null,
        };
      return {
        mutation: null,
        graph: null,
        gateResult: productionGateResultSchema.parse({ valid: false, issues: [...preflight.issues, issue] }),
        approvals,
        reviews,
      };
    }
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

  async recordDestructiveApproval(
    userId: string,
    sessionId: string,
    input: { planId: string; planHash: string; compileHash: string },
    decision: 'APPROVED' | 'REJECTED',
  ) {
    if (this.featureMode() !== 'on') {
      throw new DomainError('PRODUCTION_PLAN_NOT_ACTIVE', '类型化制片计划当前未启用写入模式', HttpStatus.CONFLICT);
    }
    const plan = await this.plans.getPlan(userId, sessionId, input.planId);
    if (plan.planHash !== input.planHash || plan.state !== 'READY_TO_COMMIT') {
      throw new DomainError('PRODUCTION_PREVIEW_STALE', '破坏性预览对应的计划已变化', HttpStatus.CONFLICT);
    }
    return this.plans.createApproval(userId, sessionId, {
      planId: plan.id,
      targetKind: 'DESTRUCTIVE_PREVIEW',
      targetId: plan.id,
      targetHash: input.compileHash,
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

  private generationTargets(
    defaults: GenerationDefaults,
    aspectRatio: ProductionPlanV1['request']['aspectRatio'],
  ): ProductionGenerationTargets {
    const video = defaults.video
      ? defaults.video.provider === 'autodl'
        ? {
          provider: defaults.video.provider,
          modelId: defaults.video.autoDlModel,
          capability: this.capabilities.find(defaults.video.provider, defaults.video.autoDlModel),
        }
        : defaults.video.provider === 'comfyui'
          ? {
            provider: defaults.video.provider,
            modelId: defaults.video.comfyUiConfigId,
            capability: this.capabilities.find(defaults.video.provider, defaults.video.comfyUiConfigId),
          }
          : {
            provider: defaults.video.provider,
            modelId: defaults.video.libtvModel,
            capability: this.capabilities.find(defaults.video.provider, defaults.video.libtvModel),
          }
      : null;
    return {
      image: defaults.image
        ? { providerConfigId: defaults.image.imageProviderConfigId, modelId: defaults.image.imageModelId }
        : null,
      video,
      aspectRatio,
    };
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
