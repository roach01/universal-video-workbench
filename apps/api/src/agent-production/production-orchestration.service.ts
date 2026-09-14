import { PRODUCTION_SHOT_BATCH_SIZE, adjacentShotIds, selectAssignmentScope, scopeInputArtifacts, scopePromptAuthorInputs, scopedContinuityKeys, type AssignmentScope } from './assignment-scope.js';
import { materializeArtifactReuse, reuseSourceCode, type RevisionSourceRef } from './artifact-reuse.js';
import { unchangedUpstreamRecovery } from './artifact-recovery.js';
import { splitProductionDirectives, type ProductionDirectiveContext } from './production-directives.js';
import { HttpStatus, Injectable } from '@nestjs/common';
import {
  productionGateResultSchema,
  productionHashSchema,
  productionRoleSchema,
  agentStoryProposalSchema,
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
  PRODUCTION_ROLE_INSTRUCTIONS_REVISION,
  ProductionRoleProfileRegistry,
  type ProductionGenerationTargets,
  type SpecialistOutput,
} from './roles/role-profile.registry.js';

const specialistRoleSchema = productionRoleSchema.exclude(['DIRECTOR']);

function latestSemanticArtifacts<T extends ProductionArtifactV1>(artifacts: T[]): T[] {
  const latest = new Map<string, T>();
  for (const artifact of artifacts) {
    const key = canonicalSpecialistArtifactKey(artifact.kind, artifact.content);
    const existing = latest.get(key);
    const active = (item: T) => item.status === 'DRAFT' || item.status === 'ACCEPTED';
    // A rejected/redundant newer candidate must not hide its accepted baseline.
    if (!existing || active(artifact) && !active(existing)
      || active(artifact) === active(existing) && (artifact.artifactVersion ?? 0) >= (existing.artifactVersion ?? 0)) latest.set(key, artifact);
  }
  return [...latest.values()];
}

export const prepareProductionAssignmentInputSchema = z.object({
  role: specialistRoleSchema,
  shotIds: z.array(z.string().min(1).max(128)).min(1).max(PRODUCTION_SHOT_BATCH_SIZE).optional()
    .describe('CINEMATOGRAPHER或PROMPT_AUTHOR的镜头范围；摄影修订只用此字段指定原镜头，不传revisionArtifactIds。'),
  reviewArtifactIds: z.array(z.string().min(1).max(128)).min(1).max(6).optional()
    .describe('仅CRITIC使用；当前已采纳的待审产物ID，每批最多6份，更多目标分批审核。'),
  revisionArtifactIds: z.array(z.string().min(1).max(128)).min(1).max(6).optional()
    .describe('仅PROMPT_AUTHOR定向修订提示词原稿时使用，并同时指定对应shotIds；不是摄影或其他角色的通用修订参数。'),
  promptTask: z.enum(['REFERENCE_IMAGES', 'VIDEO']).optional()
    .describe('仅PROMPT_AUTHOR使用；REFERENCE_IMAGES独立补图且不传revisionArtifactIds；VIDEO只写指定shotIds的视频，共享参考图只读，可修订对应视频原稿。并行作者必须显式VIDEO。'),
}).strict();

export const inspectProductionPlanInputSchema = z.object({
  artifactIds: z.array(z.string().trim().min(1).max(128)).min(1).max(3).optional(),
}).strict();

export const acceptProductionArtifactInputSchema = z.object({
  artifactId: z.string().trim().min(1).max(128),
  restoreInvalidated: z.boolean().optional().describe('明确恢复原稿。支持用户保留的USER_DIRECTIVE_CHANGED；曾采纳原稿可取代同类未采纳草稿（保留草稿记录），已有同类已采纳稿仍拒绝。UPSTREAM_SUPERSEDED仅在上游已采纳且内容哈希完全一致时恢复。先恢复依赖，不改正文或作者。'),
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
  pilotShotIds: z.array(z.string().trim().min(1).max(128)).min(1).max(3).optional(),
  referenceOnly: z.boolean().optional(),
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

export interface ProductionScopedContext extends ProductionDirectiveContext {
  manualMvReview?: boolean;
  focusedNodeIds: string[];
  musicEvidence?: unknown;
  executionBudget?: { maxVideoSeconds: number; maxImageCount: number } | undefined;
  userFeedback?: string[] | undefined;
  mediaReviewEvidence?: Array<{ nodeId: string; artifactIds: string[]; assetId: string; status: string; findings: unknown; note: string }>;
  availableAssetFacts: Array<{ id: string; name: string; kind: string; imageAnalysis?: string; mediaProbe?: { durationMs: number; sourceHash: string } }>;
  generationDefaults: GenerationDefaults;
}

export interface ProductionCollaborationResult {
  handled: boolean;
  assignmentId?: string;
  status?: 'RUNNING' | 'SUCCEEDED' | 'FAILED' | 'INTERRUPTED';
  artifactIds?: string[];
  scope?: AssignmentScope;
  reviewIds?: string[];
  revalidatedSourceIds?: string[];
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
  taskSummary?: string;
  inputArtifactIds?: string[];
  availableAssetIds?: string[];
  minimumSegmentDurationMs?: number;
  scope?: AssignmentScope;
  revisionSourceRefs?: RevisionSourceRef[];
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
  pilotShotIds?: string[];
  referenceOnly?: boolean;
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
    if (existing && !input.invalidateExistingArtifacts) {
      const parsedDuration = this.classifier.targetDurationMs(existing.request.originalPrompt);
      const parsedRouting = existing.routing.profile === 'MEDIA_REVIEW' ? this.classifier.classify({
        prompt: existing.request.originalPrompt,
        workflowKind: input.workflowKind,
        referencedNodeIds: existing.request.referencedNodeIds,
        existingNodeTypes: input.graph.nodes.map(node => node.type),
        targetDurationMs: parsedDuration,
      }) : existing.routing;
      const repairedRouting = parsedRouting.profile !== 'MEDIA_REVIEW' ? parsedRouting : existing.routing;
      if (parsedDuration !== existing.request.targetDurationMs || repairedRouting !== existing.routing) {
        // Repair old parser metadata from the original instruction. Preserve the
        // actual creative work and its reviews; this is not a new creative brief.
        return this.plans.createPlanRevision(input.userId, input.sessionId, {
          state: 'ANALYZING', request: { ...existing.request, targetDurationMs: parsedDuration },
          baseline, routing: repairedRouting, artifacts: existing.artifacts,
          approvalIds: existing.approvalIds, reviewIds: existing.reviewIds,
          issueDispositions: existing.issueDispositions,
        });
      }
    }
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
    // Follow-up wording may revise the brief, but cannot revoke already
    // accepted creative work. Explicit artifact acceptance owns replacement.
    return this.plans.createPlanRevision(input.userId, input.sessionId, {
      state: 'ANALYZING', request, baseline, routing,
      ...(existing ? { artifacts: existing.artifacts, approvalIds: existing.approvalIds, reviewIds: existing.reviewIds, issueDispositions: existing.issueDispositions } : {}),
    });
  }

  async prepareAssignment(
    userId: string,
    sessionId: string,
    planId: string,
    rawInput: unknown,
    contextSummary: ProductionScopedContext,
  ): Promise<PreparedProductionAssignment> {
    const directives = splitProductionDirectives(contextSummary.creativeDirectives ?? contextSummary.userFeedback ?? []);
    contextSummary = { ...contextSummary, creativeDirectives: directives.creativeDirectives, userFeedback: directives.creativeDirectives,
      executionControl: { instructions: [...(contextSummary.executionControl?.instructions ?? []), ...directives.executionControl.instructions].slice(-12) } };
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
    const acceptedArtifacts = latestSemanticArtifacts(allArtifacts.filter((artifact) => artifact.status === 'ACCEPTED'));
    const scope = selectAssignmentScope(input.role, acceptedArtifacts, contextSummary.manualMvReview ? [] : reviews, input);
    if (input.promptTask) {
      if (input.role !== 'PROMPT_AUTHOR' || !input.shotIds?.length || !scope || input.promptTask === 'REFERENCE_IMAGES' && input.revisionArtifactIds) {
        throw new DomainError('PRODUCTION_SCOPE_INVALID', 'promptTask 须使用 PROMPT_AUTHOR 和明确 shotIds；REFERENCE_IMAGES 不指定 revisionArtifactIds，VIDEO 只能修订对应视频');
      }
      scope.promptTask = input.promptTask;
    }
    if (input.revisionArtifactIds) {
      if (input.role !== 'PROMPT_AUTHOR' || !input.shotIds?.length || !scope) throw new DomainError('PRODUCTION_SCOPE_INVALID', '指定提示词原稿修订须使用PROMPT_AUTHOR及对应shotIds');
      const latest = latestSemanticArtifacts(allArtifacts);
      if (new Set(input.revisionArtifactIds).size !== input.revisionArtifactIds.length || input.revisionArtifactIds.some(id => !latest.some(artifact => artifact.id === id && artifact.kind === 'PROMPT_PACKAGE'
        && (scope.promptTask !== 'VIDEO' || artifact.content.mediaType === 'VIDEO')
        && (artifact.content.shotId === null || scope.shotIds.includes(artifact.content.shotId))))) throw new DomainError('PRODUCTION_SCOPE_INVALID', '修订目标必须是本范围内的最新提示词原稿；VIDEO 任务不能修订共享参考图');
      scope.revisionArtifactIds = input.revisionArtifactIds;
    }
    const inputArtifacts = input.role === 'PROMPT_AUTHOR' && scope ? scopePromptAuthorInputs(acceptedArtifacts, scope)
      : scopeInputArtifacts(acceptedArtifacts.filter((artifact) => profile.inputKinds.includes(artifact.kind)), scope);
    if (input.role === 'CINEMATOGRAPHER' && scope) {
      const boundary = adjacentShotIds(acceptedArtifacts, new Set(scope.shotIds));
      inputArtifacts.push(...acceptedArtifacts.filter((artifact) => artifact.kind === 'SHOT_PLAN' && boundary.has(artifact.content.shotId)));
    }
    const continuityKeys = scopedContinuityKeys(inputArtifacts, scope?.shotIds ?? []);
    const revisionSources = latestSemanticArtifacts(allArtifacts).filter(artifact => artifact.kind === route.outputKind
      && (scope?.promptTask !== 'REFERENCE_IMAGES' || artifact.kind === 'PROMPT_PACKAGE' && artifact.content.mediaType === 'IMAGE')
      && (scope?.promptTask !== 'VIDEO' || artifact.kind === 'PROMPT_PACKAGE' && artifact.content.mediaType === 'VIDEO')
      && (artifact.status === 'ACCEPTED' || artifact.status === 'DRAFT' || (artifact.status === 'INVALIDATED' && artifact.invalidationReason === 'UPSTREAM_SUPERSEDED'))
      && (scope?.revisionArtifactIds ? scope.revisionArtifactIds.includes(artifact.id) : (!scope?.shotIds.length || ('shotId' in artifact.content && artifact.content.shotId && scope.shotIds.includes(artifact.content.shotId))
        || (input.role === 'PROMPT_AUTHOR' && artifact.kind === 'PROMPT_PACKAGE' && artifact.content.mediaType === 'IMAGE' && artifact.content.shotId === null
          && !inputArtifacts.some(inputArtifact => inputArtifact.id === artifact.id)
          && [...continuityKeys].some(key => artifact.content.nodeStableKey.endsWith(`:${key}`))))));
    if (scope?.revisionArtifactIds) {
      if (revisionSources.length !== scope.revisionArtifactIds.length) throw new DomainError('PRODUCTION_SCOPE_INVALID', '该原稿状态不可用于修订');
      for (let i = inputArtifacts.length - 1; i >= 0; i--) if (scope.revisionArtifactIds.includes(inputArtifacts[i]!.id)) inputArtifacts.splice(i, 1);
    }
    if (scope?.promptTask === 'VIDEO' && revisionSources.some(artifact => artifact.kind === 'PROMPT_PACKAGE' && artifact.content.nodeStableKey !== `shot:${artifact.content.shotId}:video`)) {
      throw new DomainError('PRODUCTION_SCOPE_INVALID', '该镜头的历史视频稿使用自定义稳定键。请单独 prepareAssignment 并省略 promptTask 修订原稿，保留其引用关系；不能纳入 VIDEO 并行任务');
    }
    const revisionSourceRefs = revisionSources.map(artifact => ({ sourceArtifactId: artifact.id, sourceContentHash: artifact.contentHash }));
    const batchReason = scope ? `BATCH:${hashProductionValue({ shotIds: scope.shotIds, reviewArtifactIds: scope.reviewArtifactIds, ...(scope.revisionArtifactIds ? { revisionArtifactIds: scope.revisionArtifactIds } : {}), ...(scope.promptTask ? { promptTask: scope.promptTask } : {}) })}` : undefined;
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
      && (!batchReason || Array.isArray(assignment.reasonCodes) && assignment.reasonCodes.includes(batchReason))
      && JSON.stringify(assignment.inputArtifactIds) === JSON.stringify(inputArtifactIds)
      && assignment.errorMessage);
    // Revision feedback belongs to the exact originals being replaced, not every
    // historic version by this role (nor another media type sharing the shot).
    const currentRoleArtifacts = new Map(revisionSources.map(artifact => [artifact.id, artifact]));
    const latestReviews = new Map<string, (typeof reviews)[number]>();
    for (const review of reviews) {
      const target = currentRoleArtifacts.get(review.targetArtifactId);
      if (target?.contentHash === review.targetContentHash) latestReviews.set(review.targetArtifactId, review);
    }
    const revisionFeedback = [...latestReviews.values()].flatMap((review) => {
      const target = currentRoleArtifacts.get(review.targetArtifactId);
      if (scope?.promptTask === 'REFERENCE_IMAGES' && (target?.kind !== 'PROMPT_PACKAGE' || target.content.mediaType !== 'IMAGE')) return [];
      if (!target || target.contentHash !== review.targetContentHash || (!review.issues.length && review.verdict === 'PASS')) return [];
      if (scope?.shotIds.length && 'shotId' in target.content && target.content.shotId && !scope.shotIds.includes(target.content.shotId)) return [];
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
    const gateFeedback = failedGateIssues.filter((issue) => (
      issue.artifactId && currentRoleArtifacts.has(issue.artifactId)
    ));
    const assignmentId = nanoid(24);
    const generationTargets = this.generationTargets(contextSummary.generationDefaults, plan.request.aspectRatio);
    if (plan.routing.reasonCodes?.includes('MUSIC_VIDEO_WORKFLOW') && generationTargets.video?.provider === 'autodl') {
      const modelId = 'minimax_h3_image_audio_to_video_v2_15s';
      const capability = this.capabilities.find('autodl', modelId);
      generationTargets.video = { provider: 'autodl', modelId, capability: capability ? { ...capability, resolutions: ['768p'] } : null };
    }
    const scopedPrompts = [...inputArtifacts, ...revisionSources].filter(artifact => artifact.kind === 'PROMPT_PACKAGE');
    const directlyReferencedAssets = new Set(scopedPrompts.flatMap(artifact => artifact.content.references?.filter(reference => reference.sourceKind === 'ASSET').map(reference => reference.sourceId) ?? []));
    const mediaReviewEvidence = contextSummary.mediaReviewEvidence?.filter(evidence => directlyReferencedAssets.has(evidence.assetId)
      || allArtifacts.some(source => source.kind === 'PROMPT_PACKAGE' && evidence.artifactIds.includes(source.id)
        && scopedPrompts.some(artifact => artifact.content.nodeStableKey === source.content.nodeStableKey)));
    const taskPrompt = this.roles.buildPrompt({
      assignmentId,
      role: input.role,
      plan,
      ...(scope ? { scope } : {}),
      inputArtifacts,
      ...(input.role === 'PROMPT_AUTHOR' ? { authorBatchArtifacts: { accepted: acceptedArtifacts,
        revisionSources: latestSemanticArtifacts(allArtifacts).filter(artifact => artifact.kind === route.outputKind
          && (artifact.status === 'ACCEPTED' || artifact.status === 'DRAFT' || artifact.status === 'INVALIDATED' && artifact.invalidationReason === 'UPSTREAM_SUPERSEDED')) } } : {}),
      ...(revisionSources.length ? { revisionSources } : {}),
      contextSummary: { ...contextSummary, mediaReviewEvidence },
      generationTargets,
      ...(previousFailure?.errorMessage ? { retryFeedback: previousFailure.errorMessage } : {}),
      ...(revisionFeedback.length ? { revisionFeedback } : {}),
      ...(gateFeedback.length ? { gateFeedback } : {}),
    });
    const created = await this.plans.createAssignment(userId, sessionId, planId, {
      id: assignmentId,
      role: input.role,
      required: route.required,
      reasonCodes: [...route.reasonCodes, ...(batchReason ? [batchReason] : []), ...revisionSourceRefs.map(reuseSourceCode), `CONTEXT:${hashProductionValue({
        instructionsRevision: PRODUCTION_ROLE_INSTRUCTIONS_REVISION,
        executionBudget: contextSummary.executionBudget ?? null,
        userFeedback: contextSummary.userFeedback ?? [],
        revisionFeedback, gateFeedback, generationTargets, revisionSourceRefs, mediaReviewEvidence: mediaReviewEvidence ?? [],
      })}`],
      inputArtifactIds,
      outputKind: route.outputKind,
      profileVersion: route.profileVersion,
      taskPrompt,
    });
    return {
      ...(scope ? { scope } : {}),
      assignmentId: created.assignment.id,
      role: specialistRoleSchema.parse(created.assignment.role),
      visibleName: profile.visibleName,
      attempt: created.assignment.attempt,
      taskPrompt: created.taskPrompt,
      taskSummary: scope?.promptTask === 'REFERENCE_IMAGES' ? '仅为本批镜头补齐实际需要的服装、场景和道具参考图提示词，复用已有身份素材；不改写视频。'
        : scope?.promptTask === 'VIDEO' ? '仅完成指定镜头的视频提示词，复用已采纳的摄影稿和参考图规划；不写入共享参考图或其他镜头。' : profile.goal,
      ...(plan.routing.reasonCodes?.includes('MUSIC_VIDEO_WORKFLOW') ? { minimumSegmentDurationMs: 5_000 } : {}),
      inputArtifactIds: [...new Set([...inputArtifactIds, ...revisionSources.map(artifact => artifact.id)])],
      availableAssetIds: contextSummary.availableAssetFacts.map(asset => asset.id),
      outputJsonSchema: this.roles.outputJsonSchema(input.role, generationTargets, revisionSources.length > 0, scope?.promptTask),
      ...(revisionSourceRefs.length ? { revisionSourceRefs } : {}),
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

  private assertAssignmentMinimumDuration(assignment: PreparedProductionAssignment, output: SpecialistOutput) {
    if (!assignment.minimumSegmentDurationMs || !('artifacts' in output)) return;
    for (const artifact of output.artifacts) {
      const content = artifact.content;
      if ('shots' in content && content.shots.some(shot => shot.range.endMs - shot.range.startMs < assignment.minimumSegmentDurationMs!)) {
        throw new DomainError('MV_SEGMENT_TOO_SHORT', `EDIT_PLAN 中每个独立视频槽位至少 ${assignment.minimumSegmentDurationMs}ms；请合并短段后重新校验时间轴`);
      }
      if ('editDurationMs' in content && content.editDurationMs < assignment.minimumSegmentDurationMs) {
        throw new DomainError('MV_SEGMENT_TOO_SHORT', `SHOT_PLAN 的独立取用段至少 ${assignment.minimumSegmentDurationMs}ms`);
      }
    }
  }

  private assertPromptTask(assignment: PreparedProductionAssignment, parsed: SpecialistOutput): void {
    if (assignment.scope?.promptTask === 'VIDEO') {
      if (!('artifacts' in parsed) || parsed.artifacts.some(({ content }) => !('mediaType' in content) || content.mediaType !== 'VIDEO'
        || !assignment.scope!.shotIds.includes(content.shotId) || content.nodeStableKey !== `shot:${content.shotId}:video`)) {
        throw new DomainError('PRODUCTION_OUTPUT_OUT_OF_SCOPE', 'VIDEO 任务只能提交指定镜头的 VIDEO PromptPackage，nodeStableKey 必须为 shot:<shotId>:video；共享 IMAGE 仅作只读输入');
      }
      return;
    }
    if (assignment.scope?.promptTask !== 'REFERENCE_IMAGES') return;
    if (!('artifacts' in parsed) || parsed.artifacts.length > 6 || parsed.artifacts.some(({ content }) => !('mediaType' in content) || content.mediaType !== 'IMAGE')) {
      throw new DomainError('PRODUCTION_OUTPUT_OUT_OF_SCOPE', '参考图任务只能提交本批需要的 1–6 份 IMAGE PromptPackage，不能用 VIDEO 稿替代或重写已有视频');
    }
  }

  /** Run the same completeness checks before issuing a draft receipt and before
   * ingestion, so a leaf can repair omissions without another Director round. */
  private assertAssignmentOutputScope(assignment: PreparedProductionAssignment, parsed: SpecialistOutput, originals: ProductionArtifactV1[]): void {
    this.assertAssignmentMinimumDuration(assignment, parsed);
    this.assertPromptTask(assignment, parsed);
    const scope = assignment.scope;
    if ('artifacts' in parsed) {
      const kind = this.roles.get(assignment.role).outputKind;
      const keys = parsed.artifacts.map(item => canonicalSpecialistArtifactKey(kind!, item.content));
      if (new Set(keys).size !== keys.length) throw new DomainError('PRODUCTION_OUTPUT_DUPLICATE', '同批只能提交或复用同一产物的一个版本');
      if (!scope) return;
      if (parsed.artifacts.some(({ content }) => 'shotId' in content && content.shotId && !scope.shotIds.includes(content.shotId))) {
        throw new DomainError('PRODUCTION_OUTPUT_OUT_OF_SCOPE', '输出含有未分配的镜头');
      }
      if (scope.revisionArtifactIds) {
        const expectedKeys = new Set(originals.filter(artifact => scope.revisionArtifactIds!.includes(artifact.id)).map(artifact => canonicalSpecialistArtifactKey(artifact.kind, artifact.content)));
        if (expectedKeys.size !== scope.revisionArtifactIds.length || keys.length !== expectedKeys.size || keys.some(key => !expectedKeys.has(key))) {
          throw new DomainError('PRODUCTION_OUTPUT_OUT_OF_SCOPE', '定向原稿修订必须且只能提交指定提示词，不重写其他视频或共享锚点');
        }
      } else if (scope.shotIds.length && scope.promptTask !== 'REFERENCE_IMAGES' && ['CINEMATOGRAPHER', 'PROMPT_AUTHOR'].includes(assignment.role)) {
        const completed = new Set(parsed.artifacts.flatMap(({ content }) => 'shotId' in content && content.shotId
          && (assignment.role === 'CINEMATOGRAPHER' || 'mediaType' in content && content.mediaType === 'VIDEO') ? [content.shotId] : []));
        const missing = scope.shotIds.filter(id => !completed.has(id));
        if (missing.length) throw new DomainError('PRODUCTION_OUTPUT_INCOMPLETE', `本批还缺少${assignment.role === 'CINEMATOGRAPHER' ? '摄影稿' : '视频提示词'}：${missing.join('、')}。请在当前线程补齐后再次校验，同一份输出须覆盖全部已分配镜头。`);
      }
    } else if ('reviews' in parsed && scope) {
      const reviewed = parsed.reviews.map(review => review.targetArtifactId);
      if (reviewed.some(id => !scope.reviewArtifactIds.includes(id))) throw new DomainError('PRODUCTION_OUTPUT_OUT_OF_SCOPE', '输出含有未分配的审核目标');
      if (new Set(reviewed).size !== reviewed.length) throw new DomainError('PRODUCTION_OUTPUT_DUPLICATE', '同批不能重复审核同一目标');
      const missing = scope.reviewArtifactIds.filter(id => !reviewed.includes(id));
      if (missing.length) throw new DomainError('PRODUCTION_OUTPUT_INCOMPLETE', `本批尚未完成这些产物的审核：${missing.join('、')}。请在当前线程补齐后再次校验。`);
    }
  }

  async validateAssignmentDraft(userId: string, sessionId: string, assignment: PreparedProductionAssignment, output: string) {
    try {
      const originals = assignment.revisionSourceRefs?.length || assignment.scope?.revisionArtifactIds?.length
        ? await this.plans.listArtifacts(userId, sessionId) : [];
      const materialized = materializeArtifactReuse(output, assignment.revisionSourceRefs ?? [], originals, this.roles.get(assignment.role).outputKind);
      const parsed = this.roles.parseOutput(assignment.role, materialized.raw, assignment.generationTargets);
      this.assertAssignmentOutputScope(assignment, parsed, originals);
      return { valid: true, instruction: '结构校验通过；最终返回同一份 JSON。保存时仍检查完整范围、依赖和独立审核。' };
    } catch (error) {
      return { valid: false, code: error instanceof DomainError ? error.code : 'PRODUCTION_ROLE_OUTPUT_INVALID', message: error instanceof Error ? error.message : 'JSON 校验失败' };
    }
  }

  async completeAssignmentWorker(
    userId: string,
    sessionId: string,
    assignment: PreparedProductionAssignment,
    workerThreadId: string,
    output: string,
  ): Promise<ProductionCollaborationResult> {
    try {
      const originals = assignment.revisionSourceRefs?.length || assignment.scope?.revisionArtifactIds?.length
        ? await this.plans.listArtifacts(userId, sessionId) : [];
      const materialized = materializeArtifactReuse(output, assignment.revisionSourceRefs ?? [], originals, this.roles.get(assignment.role).outputKind);
      const parsed = this.roles.parseOutput(assignment.role, materialized.raw, assignment.generationTargets);
      this.assertAssignmentOutputScope(assignment, parsed, originals);
      if ('findings' in parsed) {
        throw new DomainError('PRODUCTION_MEDIA_QC_NOT_IMPLEMENTED', '真实媒体质检写入属于 P1', HttpStatus.CONFLICT);
      }
      const ingested = await this.plans.ingestAssignmentOutput(
        userId,
        sessionId,
        assignment.assignmentId,
        workerThreadId,
        parsed,
        ...(materialized.reused.length ? [materialized.reused] : []),
      );
      return {
        handled: true,
        assignmentId: assignment.assignmentId,
        status: 'SUCCEEDED',
        ...(assignment.scope ? { scope: assignment.scope } : {}),
        artifactIds: ingested.artifacts.map((artifact) => artifact.id),
        reviewIds: ingested.reviews.map((review) => review.id),
        ...(materialized.reused.length ? { revalidatedSourceIds: materialized.reused.map(item => item.sourceArtifactId) } : {}),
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

  async inspect(userId: string, sessionId: string, rawInput: unknown = {}, compact = false) {
    const input = inspectProductionPlanInputSchema.parse(rawInput);
    const [plan, assignments, artifacts, reviews, approvals] = await Promise.all([
      this.plans.getLatestPlan(userId, sessionId),
      this.plans.listAssignments(userId, sessionId),
      this.plans.listArtifacts(userId, sessionId),
      this.plans.listReviews(userId, sessionId),
      this.plans.listApprovals(userId, sessionId),
    ]);
    const currentArtifacts = latestSemanticArtifacts(artifacts.filter((artifact) => artifact.status !== 'INVALIDATED'));
    const accepted = currentArtifacts.filter(artifact => artifact.status === 'ACCEPTED');
    const currentReview = (artifact: ProductionArtifactV1) => [...reviews].reverse().find(review => review.targetArtifactId === artifact.id && review.targetContentHash === artifact.contentHash);
    const awaitingReview = accepted.filter(artifact => !currentReview(artifact));
    const chunks = <T>(items: T[], size: number) => Array.from({ length: Math.ceil(items.length / size) }, (_, index) => items.slice(index * size, (index + 1) * size));
    const pendingReviewBatches = chunks(awaitingReview.map(artifact => artifact.id), 6).map(reviewArtifactIds => ({ role: 'CRITIC' as const, reviewArtifactIds }));
    const workQueue = {
      awaitingAdoptionArtifactIds: currentArtifacts.filter(artifact => artifact.status === 'DRAFT').map(artifact => artifact.id),
      unreviewedArtifactIds: awaitingReview.map(artifact => artifact.id),
      reviewedWithIssues: accepted.flatMap(artifact => {
        const review = currentReview(artifact);
        return review && review.verdict !== 'PASS' ? [{ artifactId: artifact.id, role: artifact.authorRole, reviewId: review.id, verdict: review.verdict,
          ...('shotId' in artifact.content && artifact.content.shotId ? { shotId: artifact.content.shotId } : {}),
          nextStep: review.verdict === 'CHANGES_REQUIRED' ? '按当前项目质量模式处理作者修订，使用明确范围；不要再次首审同一原稿。' : '按当前项目质量模式处理这些问题；智能体审核模式由导演明确处置警告，勿重复首审。' }] : [];
      }),
      ...(pendingReviewBatches.length > 1 ? { parallelReview: {
        tool: 'production.prepareAssignments', assignments: pendingReviewBatches.slice(0, 3),
        remainingBatchCount: Math.max(0, pendingReviewBatches.length - 3),
        instruction: '仅当当前质量流程要求独立审核时使用；同一批次的审核目标互不重叠，可一起提交以减少导演往返。用户初审模式不因此追加智能体审核。',
      } } : {}),
    };
    const requestedArtifacts = (input.artifactIds ?? []).map(id => {
      const artifact = artifacts.find(candidate => candidate.id === id);
      if (!artifact) throw new DomainError('PRODUCTION_ARTIFACT_NOT_FOUND', '指定产物不属于当前会话', HttpStatus.NOT_FOUND);
      return { id: artifact.id, kind: artifact.kind, status: artifact.status, contentHash: artifact.contentHash, content: artifact.content };
    });
    const currentArtifactIds = new Set(currentArtifacts.map((artifact) => artifact.id));
    const currentAssignmentIds = new Set(currentArtifacts.flatMap((artifact) => artifact.assignmentId ? [artifact.assignmentId] : []));
    const currentReviews = [...reviews].reverse().filter((review, index, all) => (
      currentArtifactIds.has(review.targetArtifactId)
      && currentArtifacts.some((artifact) => artifact.id === review.targetArtifactId && artifact.contentHash === review.targetContentHash)
      && all.findIndex((candidate) => candidate.targetArtifactId === review.targetArtifactId
        && candidate.targetContentHash === review.targetContentHash) === index
    )).reverse();
    // Exact reads should not repeat the entire catalog alongside the requested
    // scripts. Hashes and dependency records remain authoritative in storage.
    const visibleArtifacts = compact && input.artifactIds ? currentArtifacts.filter(artifact => input.artifactIds!.includes(artifact.id)) : currentArtifacts;
    const visibleReviews = compact && input.artifactIds ? currentReviews.filter(review => input.artifactIds!.includes(review.targetArtifactId)) : currentReviews;
    const recoveryRecords = artifacts.map(artifact => ({ ...artifact, artifactKey: canonicalSpecialistArtifactKey(artifact.kind, artifact.content) }));
    const upstreamRecovery = input.artifactIds ? [] : latestSemanticArtifacts(artifacts)
      .filter(artifact => artifact.status === 'INVALIDATED' && artifact.invalidationReason === 'UPSTREAM_SUPERSEDED' && artifact.acceptedAt)
      .map(artifact => {
        const proof = unchangedUpstreamRecovery(recoveryRecords.find(record => record.id === artifact.id)!, recoveryRecords);
        return { artifactId: artifact.id, kind: artifact.kind, contentHash: artifact.contentHash,
          summary: this.artifactSummary(artifact), ready: proof.ready,
          ...(proof.ready ? { dependencyReplacements: proof.replacements, restore: { artifactId: artifact.id, restoreInvalidated: true } }
            : { code: proof.code, dependencyIds: proof.dependencyIds }) };
      });
    return {
      plan,
      snapshotScope: compact && input.artifactIds ? 'partial' as const : 'full' as const,
      ...(!(compact && input.artifactIds) ? { workQueue } : {}),
      ...(input.artifactIds ? { requestedArtifacts } : {}),
      ...(upstreamRecovery.length ? { upstreamRecovery } : {}),
      assignments: assignments.filter((assignment) => !(compact && input.artifactIds) && (assignment.planId === plan?.id || currentAssignmentIds.has(assignment.id))).map((assignment) => ({
        id: assignment.id,
        planId: assignment.planId,
        role: assignment.role,
        required: assignment.required,
        status: assignment.status,
        outputKind: assignment.outputKind,
        ...(!compact ? { profileVersion: assignment.profileVersion, inputArtifactIds: assignment.inputArtifactIds, inputHash: assignment.inputHash } : {}),
        attempt: assignment.attempt,
        ...(!compact ? { childThreadId: assignment.childThreadId } : {}),
        errorCode: assignment.errorCode,
        errorMessage: assignment.errorMessage,
      })),
      artifacts: visibleArtifacts.map((artifact) => ({
        id: artifact.id,
        kind: artifact.kind,
        artifactVersion: artifact.artifactVersion,
        status: artifact.status,
        contentHash: artifact.contentHash,
        authorRole: artifact.authorRole,
        ...(!compact ? { authorThreadId: artifact.authorThreadId, basedOn: artifact.basedOn } : {}),
        summary: this.artifactSummary(artifact),
      })),
      reviews: visibleReviews,
      approvals,
    };
  }

  async acceptArtifact(userId: string, sessionId: string, artifactId: string, directorThreadId: string, restoreInvalidated = false) {
    if (this.featureMode() !== 'on') {
      throw new DomainError('PRODUCTION_PLAN_NOT_ACTIVE', '类型化制片计划当前未启用写入模式', HttpStatus.CONFLICT);
    }
    const artifact = await this.plans.acceptArtifact(userId, sessionId, artifactId, directorThreadId, restoreInvalidated);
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
        durationMs: artifact.content.durationMs,
        aspectRatio: artifact.content.aspectRatio,
        characterNames: artifact.content.characters.map((character) => character.name),
        beatCount: artifact.content.beats.length,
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
        beatCount: artifact.content.beats.length,
        shots: artifact.content.shots.map((shot) => ({ shotId: shot.shotId, range: shot.range })),
        minGenerationDurationMs: 5000,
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

  async reopenCommittedPlan(userId: string, sessionId: string, plan: ProductionPlanV1, context: { canvasRevision: number; settingsRevision: number; graph: CanvasGraph }) {
    if (plan.state !== 'COMMITTED') return plan;
    const latest = await this.plans.getLatestPlan(userId, sessionId);
    if (latest?.id !== plan.id) throw new DomainError('PRODUCTION_PLAN_STALE', '修订前请读取最新制片计划');
    return this.plans.createPlanRevision(userId, sessionId, {
      state: 'ANALYZING', request: plan.request, routing: plan.routing, artifacts: plan.artifacts,
      approvalIds: plan.approvalIds, reviewIds: plan.reviewIds, issueDispositions: plan.issueDispositions,
      baseline: { canvasRevision: context.canvasRevision, settingsRevision: context.settingsRevision, graphHash: hashProductionValue(context.graph), capabilityRevision: this.capabilities.revision() },
    });
  }

  adoptPlan(userId: string, sessionId: string, planId: string, directorThreadId: string, rawInput: unknown, context?: { canvasRevision: number; settingsRevision: number; graph: CanvasGraph }) {
    if (this.featureMode() !== 'on') {
      throw new DomainError('PRODUCTION_PLAN_NOT_ACTIVE', '类型化制片计划当前未启用写入模式', HttpStatus.CONFLICT);
    }
    return this.plans.adoptPlan(
      userId,
      sessionId,
      planId,
      directorThreadId,
      adoptProductionPlanInputSchema.parse(rawInput),
      ...(context ? [{ canvasRevision: context.canvasRevision, settingsRevision: context.settingsRevision, graphHash: hashProductionValue(context.graph), capabilityRevision: this.capabilities.revision() }] : []),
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
      manualMvReview: plan.routing.reasonCodes.includes('MUSIC_VIDEO_WORKFLOW') && input.projectContext.mvReviewMode !== 'agent',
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
      ...(input.pilotShotIds ? { pilotShotIds: input.pilotShotIds } : {}),
      ...(input.referenceOnly ? { referenceOnly: true } : {}),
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
        ...(input.pilotShotIds ? { pilotShotIds: input.pilotShotIds } : {}),
        ...(input.referenceOnly ? { referenceOnly: true } : {}),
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

  async storyApprovalProposal(userId: string, sessionId: string, artifactId: string): Promise<AgentStoryProposal> {
    if (this.featureMode() !== 'on') throw new DomainError('PRODUCTION_PLAN_NOT_ACTIVE', '类型化制片计划当前未启用写入模式', HttpStatus.CONFLICT);
    const artifacts = await this.plans.listArtifacts(userId, sessionId);
    const story = [...artifacts].reverse().find((artifact) => artifact.kind === 'STORY' && artifact.status === 'ACCEPTED');
    if (!story || story.kind !== 'STORY' || story.id !== artifactId) {
      throw new DomainError('PRODUCTION_STORY_ARTIFACT_REQUIRED', '确认必须引用当前会话最新采纳的 StoryPlan 原稿', HttpStatus.CONFLICT);
    }
    const content = story.content;
    return agentStoryProposalSchema.parse({
      title: content.title, logline: content.logline, durationSeconds: content.durationMs / 1_000,
      aspectRatio: content.aspectRatio,
      characters: content.characters.map(({ name, role, goal }) => ({ name, role, goal })),
      conflict: content.conflict, stakes: content.stakes, ending: content.ending,
      beats: content.beats.map(({ range, action, purpose }) => ({ timecode: `${range.startMs / 1_000}s–${range.endMs / 1_000}s`, action, purpose })),
      dialogueNotes: content.dialogueNotes,
      productionNotes: [...content.productionNotes, `视觉风格基线：${content.visualStyleBaseline}`, `镜头语言基线：${content.cameraLanguageBaseline}`, ...(content.audioBaseline ? [`声音基线：${content.audioBaseline}`] : [])],
    });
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
      story.content.durationMs === Math.round(proposal.durationSeconds * 1_000) ? null : 'durationSeconds',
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
            modelId: defaults.video.provider === 'libtv' ? defaults.video.libtvModel : defaults.video.integration?.model ?? defaults.video.provider,
            capability: this.capabilities.find(defaults.video.provider, defaults.video.provider === 'libtv' ? defaults.video.libtvModel : defaults.video.integration?.model ?? defaults.video.provider),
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
