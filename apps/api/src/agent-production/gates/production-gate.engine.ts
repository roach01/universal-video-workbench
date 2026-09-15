import { Injectable } from '@nestjs/common';
import {
  applyNormalizedCanvasOperations,
  canonicalJsonStringify,
  canvasGraphSchema,
  canvasMutationPlanV1Schema,
  productionArtifactV1Schema,
  productionGateResultSchema,
  productionPlanV1Schema,
  productionPilotShotIdsSchema,
  productionProviderCapabilitySchema,
  reviewReportSchema,
  type CanvasGraph,
  type CanvasMutationPlanV1,
  type IssueDisposition,
  type PlanApproval,
  type ProductionArtifactV1,
  type ProductionGateIssue,
  type ProductionGateResult,
  type ProductionPlanV1,
  type ProductionProviderCapability,
  type ProductionRole,
  type ReviewReport,
} from '@uvb/contracts';
import { hashProductionValue } from '../production-hash.js';
import { productionReferenceStableKey } from '../production-reference.js';
import { resolveSceneLooks, sceneLookBibleIssues } from '../production-scene-looks.js';

export interface ProductionGateAssignment {
  id: string;
  planId: string;
  role: Exclude<ProductionRole, 'DIRECTOR'>;
  required: boolean;
  status: 'PENDING' | 'RUNNING' | 'SUCCEEDED' | 'FAILED' | 'INTERRUPTED';
  childThreadId: string | null;
  outputKind: ProductionArtifactV1['kind'] | null;
}

export interface ProductionGateInput {
  plan: ProductionPlanV1;
  artifacts: ProductionArtifactV1[];
  reviews: ReviewReport[];
  approvals: PlanApproval[];
  assignments: ProductionGateAssignment[];
  graph: CanvasGraph;
  canvasRevision: number;
  settingsRevision: number;
  capabilityRevision: string;
  capabilities: ProductionProviderCapability[];
  compiled?: { mutation: CanvasMutationPlanV1; graph: CanvasGraph };
  requireDestructiveApproval?: boolean;
  pilotShotIds?: string[];
  referenceOnly?: boolean;
  manualMvReview?: boolean;
}

function storyApprovalRequired(plan: ProductionPlanV1): boolean {
  return plan.routing.profile === 'STORY_TO_PRODUCTION'
    && !/(?:无需|不需要|不用)(?:再)?确认|(?:直接|立即)(?:制作|生成|执行|落画布)/iu.test(plan.request.originalPrompt);
}

function selectedArtifactIds(plan: ProductionPlanV1): string[] {
  return [
    plan.artifacts.storyId,
    plan.artifacts.assetBibleId,
    plan.artifacts.editPlanId,
    ...plan.artifacts.shotPlanIds,
    ...plan.artifacts.promptPackageIds,
  ].filter((id): id is string => Boolean(id));
}

function stateMap<T extends { characterStates: Array<{ characterId: string; state: string }>; propStates: Array<{ continuityKey: string; state: string }> }>(state: T) {
  return new Map([
    ...state.characterStates.map((entry) => [`character:${entry.characterId}`, entry.state] as const),
    ...state.propStates.map((entry) => [`prop:${entry.continuityKey}`, entry.state] as const),
  ]);
}

@Injectable()
export class ProductionGateEngine {
  evaluate(input: ProductionGateInput): ProductionGateResult {
    const issues: ProductionGateIssue[] = [];
    const add = (
      gate: ProductionGateIssue['gate'],
      code: string,
      message: string,
      options: Partial<Pick<ProductionGateIssue, 'severity' | 'artifactId' | 'targetPath' | 'suggestedFix'>> = {},
    ) => issues.push({
      gate,
      severity: options.severity ?? 'BLOCKER',
      code,
      message,
      artifactId: options.artifactId ?? null,
      targetPath: options.targetPath ?? null,
      suggestedFix: options.suggestedFix ?? null,
    });

    const parsedPlan = productionPlanV1Schema.safeParse(input.plan);
    if (!parsedPlan.success) add('SCHEMA', 'PRODUCTION_PLAN_SCHEMA_INVALID', parsedPlan.error.issues[0]?.message ?? 'ProductionPlan Schema 不合法');
    const parsedArtifacts = productionArtifactV1Schema.array().safeParse(input.artifacts);
    if (!parsedArtifacts.success) add('SCHEMA', 'PRODUCTION_ARTIFACT_SCHEMA_INVALID', parsedArtifacts.error.issues[0]?.message ?? 'Artifact Schema 不合法');
    const parsedReviews = reviewReportSchema.array().safeParse(input.reviews);
    if (!parsedReviews.success) add('SCHEMA', 'PRODUCTION_REVIEW_SCHEMA_INVALID', parsedReviews.error.issues[0]?.message ?? 'Review Schema 不合法');
    const parsedCapabilities = productionProviderCapabilitySchema.array().safeParse(input.capabilities);
    if (!parsedCapabilities.success) add('SCHEMA', 'PRODUCTION_CAPABILITY_SCHEMA_INVALID', parsedCapabilities.error.issues[0]?.message ?? 'Provider 能力 Schema 不合法');
    if (!parsedPlan.success || !parsedArtifacts.success || !parsedReviews.success || !parsedCapabilities.success) {
      return productionGateResultSchema.parse({ valid: false, issues });
    }

    const plan = parsedPlan.data;
    const artifacts = parsedArtifacts.data;
    const reviews = parsedReviews.data;
    const capabilities = parsedCapabilities.data;
    const artifactById = new Map(artifacts.map((artifact) => [artifact.id, artifact]));
    const selectedIds = selectedArtifactIds(plan);
    if (new Set(selectedIds).size !== selectedIds.length) add('SCHEMA', 'PRODUCTION_ARTIFACT_REFERENCE_DUPLICATE', '计划不能重复引用同一个 Artifact');
    for (const artifactId of selectedIds) {
      const artifact = artifactById.get(artifactId);
      if (!artifact) add('SCHEMA', 'PRODUCTION_ARTIFACT_MISSING', `计划引用的 Artifact ${artifactId} 不存在`, { artifactId });
      else if (artifact.status !== 'ACCEPTED' || artifact.invalidatedAt) {
        add('SCHEMA', 'PRODUCTION_ARTIFACT_NOT_CURRENT', `Artifact ${artifactId} 未采纳或已经失效`, { artifactId });
      }
    }
    if (plan.state !== 'READY_TO_COMMIT') {
      add('ROLE_COMPLETION', 'PRODUCTION_PLAN_NOT_READY', '只有 READY_TO_COMMIT 的计划可以预览或提交', { suggestedFix: '先完成角色输出、评审和 production.adoptPlan。' });
    }

    const selected = selectedIds.flatMap((id) => artifactById.get(id) ?? []);
    const story = selected.find((artifact): artifact is Extract<ProductionArtifactV1, { kind: 'STORY' }> => artifact.kind === 'STORY');
    const bible = selected.find((artifact): artifact is Extract<ProductionArtifactV1, { kind: 'ASSET_BIBLE' }> => artifact.kind === 'ASSET_BIBLE');
    const edit = selected.find((artifact): artifact is Extract<ProductionArtifactV1, { kind: 'EDIT_PLAN' }> => artifact.kind === 'EDIT_PLAN');
    const shots = selected
      .filter((artifact): artifact is Extract<ProductionArtifactV1, { kind: 'SHOT_PLAN' }> => artifact.kind === 'SHOT_PLAN')
      .sort((left, right) => left.content.order - right.content.order || left.id.localeCompare(right.id));
    const prompts = selected.filter((artifact): artifact is Extract<ProductionArtifactV1, { kind: 'PROMPT_PACKAGE' }> => artifact.kind === 'PROMPT_PACKAGE');
    const pilot = input.pilotShotIds ? productionPilotShotIdsSchema.safeParse(input.pilotShotIds) : null;
    const pilotIds = new Set(pilot?.success ? pilot.data : []);
    const referenceOnly = input.referenceOnly === true;
    const musicVideo = plan.routing.reasonCodes.includes('MUSIC_VIDEO_WORKFLOW') || shots.some(shot => Boolean(shot.content.mv));
    if (referenceOnly && (!pilot?.success || !prompts.length || prompts.length > 6 || prompts.some(prompt => prompt.content.mediaType !== 'IMAGE' || prompt.content.shotId !== null || !prompt.content.nodeStableKey.startsWith('asset:')))) {
      add('PROMPT', 'PRODUCTION_REFERENCE_PHASE_INVALID', '参考图阶段须指定pilotShotIds，仅采纳1–6份asset:锚点IMAGE稿及已审核上游，不包含VIDEO或镜头关键帧稿');
    }
    if (pilot && (!pilot.success || shots.length !== pilotIds.size || shots.some(shot => !pilotIds.has(shot.content.shotId)))) {
      add('TEMPORAL', 'PRODUCTION_PILOT_SCOPE_INVALID', '试拍必须指定1–3个不同镜头，采纳计划仅包含这些镜头、所需提示词及全片Story/Edit/AssetBible；其他已接受产物保留。');
    }
    if (pilot && prompts.some(prompt => prompt.content.shotId && !pilotIds.has(prompt.content.shotId))) {
      add('PROMPT', 'PRODUCTION_PILOT_PROMPT_OUT_OF_SCOPE', '试拍计划包含范围外镜头的提示词');
    }
    const logicalContinuityKeys = new Set([
      ...(bible?.content.characters.map((entry) => entry.continuityKey) ?? []),
      ...(bible?.content.costumes.map((entry) => entry.continuityKey) ?? []),
      ...(bible?.content.locations.map((entry) => entry.continuityKey) ?? []),
      ...(bible?.content.props.map((entry) => entry.continuityKey) ?? []),
    ]);
    const plannedReferenceNodeKeys = new Set<string>([
      ...shots.flatMap((shot) => [
        `shot:${shot.content.shotId}:keyframe`,
        `shot:${shot.content.shotId}:video`,
        ...(shot.content.cameraPreview.required ? [`shot:${shot.content.shotId}:camera-preview`] : []),
      ]),
      ...(bible?.content.characters.flatMap((entry) => (
        entry.needsBaseTurnaround
          ? [`asset:character:${entry.continuityKey}`]
          : []
      )) ?? []),
      ...(bible?.content.costumes.flatMap((entry) => entry.turnaroundRequired
        ? [`asset:costume:${entry.continuityKey}`]
        : []) ?? []),
      ...(bible?.content.locations.map((entry) => `asset:location:${entry.continuityKey}`) ?? []),
      ...(bible?.content.props.flatMap((entry) => entry.crossShot || entry.interactive || entry.closeUp || entry.stateful
        ? [`asset:prop:${entry.continuityKey}`]
        : []) ?? []),
    ]);
    const existingReferenceNodeKeys = new Set(input.graph.nodes.flatMap((node) => [node.id, ...(node.stableKey ? [node.stableKey] : [])]));
    const selectedArtifactIdSet = new Set(selectedIds);

    if (storyApprovalRequired(plan)) {
      if (!story) add('APPROVAL', 'PRODUCTION_STORY_REQUIRED', '故事制片档位缺少 Story Artifact');
      else if (!input.approvals.some((approval) => approval.targetKind === 'STORY'
        && approval.targetId === story.id && approval.targetHash === story.contentHash && approval.decision === 'APPROVED')) {
        add('APPROVAL', 'PRODUCTION_STORY_APPROVAL_REQUIRED', '当前 Story contentHash 尚未获得用户批准', { artifactId: story.id });
      }
    }
    if (input.compiled?.mutation.summary.destructive && input.requireDestructiveApproval) {
      const mutation = input.compiled.mutation;
      if (!input.approvals.some((approval) => approval.targetKind === 'DESTRUCTIVE_PREVIEW'
        && approval.targetId === mutation.planId && approval.targetHash === mutation.compileHash && approval.decision === 'APPROVED')) {
        add('APPROVAL', 'PRODUCTION_DESTRUCTIVE_APPROVAL_REQUIRED', '预览包含删除节点或覆盖已有生成结果，必须先获得绑定 compileHash 的用户批准');
      }
    }

    for (const route of plan.routing.assignments.filter((assignment) => assignment.required && !(input.manualMvReview && ['CRITIC', 'MEDIA_QC'].includes(assignment.role)))) {
      const completed = route.outputKind
        ? selected.some((artifact) => artifact.kind === route.outputKind
          && Boolean(artifact.assignmentId)
          && input.assignments.some((assignment) => assignment.id === artifact.assignmentId
            && assignment.planId === artifact.planId
            && assignment.role === route.role
            && assignment.status === 'SUCCEEDED'
            && assignment.childThreadId === artifact.authorThreadId))
        : reviews.some((review) => plan.reviewIds.includes(review.id)
          && input.assignments.some((assignment) => assignment.planId === review.planId
            && assignment.role === route.role
            && assignment.status === 'SUCCEEDED'
            && assignment.childThreadId === review.reviewerThreadId));
      if (!completed) add('ROLE_COMPLETION', 'PRODUCTION_REQUIRED_ROLE_INCOMPLETE', `必需角色 ${route.role} 没有真实成功 assignment`);
      if (route.outputKind && !selected.some((artifact) => artifact.kind === route.outputKind)) {
        add('ROLE_COMPLETION', 'PRODUCTION_REQUIRED_ARTIFACT_MISSING', `必需角色 ${route.role} 缺少 ${route.outputKind} 输出`);
      }
    }

    if (!edit && plan.routing.profile !== 'SINGLE_SHOT') add('TEMPORAL', 'PRODUCTION_EDIT_PLAN_REQUIRED', '多镜头制片缺少 EditPlan');
    if (!shots.length) add('TEMPORAL', 'PRODUCTION_SHOT_PLAN_REQUIRED', '至少需要一个 ShotPlan');
    if (plan.routing.profile === 'SINGLE_SHOT' && shots.length !== 1) add('TEMPORAL', 'PRODUCTION_SINGLE_SHOT_CARDINALITY', 'SINGLE_SHOT 档位必须且只能选择一个 ShotPlan');
    if (edit) {
      if (story && story.content.durationMs !== edit.content.totalDurationMs) {
        add('TEMPORAL', 'PRODUCTION_STORY_EDIT_DURATION_MISMATCH', 'Story 与 EditPlan 总时长不一致', { artifactId: edit.id, targetPath: 'content.totalDurationMs' });
      }
      if (plan.request.targetDurationMs && plan.request.targetDurationMs !== edit.content.totalDurationMs) {
        add('TEMPORAL', 'PRODUCTION_REQUEST_DURATION_MISMATCH', 'EditPlan 总时长与用户请求不一致', { artifactId: edit.id, targetPath: 'content.totalDurationMs' });
      }
      const shotById = new Map(shots.map((shot) => [shot.content.shotId, shot]));
      if (!pilot && edit.content.shots.length !== shots.length) add('TEMPORAL', 'PRODUCTION_SHOT_COUNT_MISMATCH', 'EditPlan 镜头槽位与 ShotPlan 数量不一致', { artifactId: edit.id });
      for (const [index, slot] of edit.content.shots.entries()) {
        if (musicVideo && slot.range.endMs - slot.range.startMs < 5_000) add('TEMPORAL', 'PRODUCTION_MV_SHOT_TOO_SHORT', `镜头 ${slot.shotId} 的独立视频槽位不足5秒`, { artifactId: edit.id, targetPath: `content.shots[${index}].range`, suggestedFix: '合并短槽位或重新分配整片剪辑时间；镜头内部切点不必拆成独立生成节点。' });
        if (pilot && !pilotIds.has(slot.shotId)) continue;
        const shot = shotById.get(slot.shotId);
        if (!shot) add('TEMPORAL', 'PRODUCTION_SHOT_SLOT_MISSING', `EditPlan 的镜头 ${slot.shotId} 缺少 ShotPlan`, { artifactId: edit.id, targetPath: `content.shots[${index}]` });
        else if (slot.range.startMs !== shot.content.editRange.startMs || slot.range.endMs !== shot.content.editRange.endMs) {
          add('TEMPORAL', 'PRODUCTION_SHOT_RANGE_MISMATCH', `镜头 ${slot.shotId} 的成片时间范围与 EditPlan 不一致`, { artifactId: shot.id, targetPath: 'content.editRange' });
        }
      }
      if (pilot && [...pilotIds].some(id => !edit.content.shots.some(slot => slot.shotId === id))) add('TEMPORAL', 'PRODUCTION_PILOT_SHOT_UNKNOWN', '试拍镜头必须来自完整 EditPlan');
    }
    for (const shot of shots) {
      if (musicVideo && (shot.content.editDurationMs < 5_000 || shot.content.generationDurationMs < 5_000)) add('TEMPORAL', 'PRODUCTION_MV_SHOT_TOO_SHORT', `镜头 ${shot.content.shotId} 的独立剪辑槽位和生成母片均须至少5秒`, { artifactId: shot.id, targetPath: 'content.editDurationMs' });
      if (shot.content.generationDurationMs % 1_000 !== 0) {
        add('PROVIDER', 'PRODUCTION_DURATION_NOT_REPRESENTABLE', `镜头 ${shot.content.shotId} 的 ${shot.content.generationDurationMs}ms 生成母片时长无法映射到当前整数秒视频节点`, {
          artifactId: shot.id, targetPath: 'content.generationDurationMs', suggestedFix: '将生成母片时长调整为整秒；成片剪辑时长可通过 sourceRange 保持毫秒精度。',
        });
      }
    }

    if (bible) {
      for (const issue of sceneLookBibleIssues(bible.content)) add('CONTINUITY', issue.code, issue.message, { artifactId: bible.id, targetPath: issue.targetPath });
      const keys = new Set([
        ...bible.content.characters.map((entry) => entry.continuityKey),
        ...bible.content.costumes.map((entry) => entry.continuityKey),
        ...bible.content.locations.map((entry) => entry.continuityKey),
        ...bible.content.props.map((entry) => entry.continuityKey),
      ]);
      const locationIds = new Set(bible.content.locations.map((entry) => entry.sceneLocationId));
      const characterIds = new Set(bible.content.characters.map((entry) => entry.id));
      for (const [index, costume] of bible.content.costumes.entries()) {
        const character = bible.content.characters.find(entry => entry.id === costume.characterId);
        if (!character) add('CONTINUITY', 'PRODUCTION_COSTUME_CHARACTER_MISSING', `造型 ${costume.name ?? costume.id} 的人物不存在`, { artifactId: bible.id, targetPath: `content.costumes[${index}].characterId` });
        else if (costume.turnaroundRequired && !character.needsBaseTurnaround
          && (character.identitySource.sourceKind === 'GENERATED_ANCHOR' || !character.identitySource.sourceId)) {
          add('CONTINUITY', 'PRODUCTION_COSTUME_IDENTITY_REQUIRED', `造型 ${costume.name ?? costume.id} 缺少可用人物身份来源`, { artifactId: bible.id, targetPath: `content.costumes[${index}].source`, suggestedFix: '绑定人物的已验证身份素材，或先规划该人物的基础身份锚点。' });
        }
        for (const [sceneIndex, sceneId] of costume.sceneIds.entries()) {
          if (!locationIds.has(sceneId)) {
            add('CONTINUITY', 'PRODUCTION_COSTUME_SCENE_MISSING', `服装 ${costume.id} 引用了不存在的场景 ${sceneId}`, {
              artifactId: bible.id,
              targetPath: `content.costumes[${index}].sceneIds[${sceneIndex}]`,
              suggestedFix: '逐字使用 AssetBible.locations[].sceneLocationId。',
            });
          }
        }
      }
      for (const [index, prop] of bible.content.props.entries()) {
        for (const [sceneIndex, sceneId] of prop.sceneIds.entries()) {
          if (!locationIds.has(sceneId)) {
            add('CONTINUITY', 'PRODUCTION_PROP_SCENE_MISSING', `道具 ${prop.id} 引用了不存在的场景 ${sceneId}`, {
              artifactId: bible.id,
              targetPath: `content.props[${index}].sceneIds[${sceneIndex}]`,
              suggestedFix: '逐字使用 AssetBible.locations[].sceneLocationId。',
            });
          }
        }
      }
      for (const [referenceIndex, reference] of bible.content.referenceAssignments.entries()) {
        const targetPath = `content.referenceAssignments[${referenceIndex}].sourceId`;
        if (reference.sourceKind === 'ASSET'
          && (logicalContinuityKeys.has(reference.sourceId)
            || Boolean(reference.continuityKey && reference.sourceId === reference.continuityKey))) {
          add('CONTINUITY', 'PRODUCTION_LOGICAL_REFERENCE_IS_NOT_MEDIA', `AssetBible 把连续性键 ${reference.sourceId} 当成了真实素材 ID`, {
            artifactId: bible.id,
            targetPath,
            suggestedFix: '移除该 referenceAssignment；生成锚点由 continuityKey 和锚点策略创建。ASSET 只能引用真实素材 ID。',
          });
        } else if (reference.sourceKind === 'ARTIFACT' && !selectedArtifactIdSet.has(reference.sourceId)) {
          add('CONTINUITY', 'PRODUCTION_REFERENCE_ARTIFACT_MISSING', `AssetBible 引用了不在当前计划中的 Artifact ${reference.sourceId}`, {
            artifactId: bible.id,
            targetPath,
            suggestedFix: '改用当前计划中真实存在的 Artifact ID。',
          });
        } else if (reference.sourceKind === 'CANVAS_NODE' && !existingReferenceNodeKeys.has(reference.sourceId)) {
          add('CONTINUITY', 'PRODUCTION_REFERENCE_NODE_MISSING', `AssetBible 引用了不存在的现有画布节点 ${reference.sourceId}`, {
            artifactId: bible.id,
            targetPath,
            suggestedFix: 'AssetBible referenceAssignments 只能引用当前画布已有节点；计划内生成锚点无需在这里自我引用。',
          });
        }
      }
      if (edit) {
        const editShotIds = new Set(edit.content.shots.map((slot) => slot.shotId));
        const continuityShotIds = new Set<string>();
        for (const [index, entry] of bible.content.continuityGraph.entries()) {
          if (continuityShotIds.has(entry.shotId)) {
            add('CONTINUITY', 'PRODUCTION_CONTINUITY_GRAPH_SHOT_DUPLICATE', `AssetBible 重复定义镜头 ${entry.shotId} 的连续性覆盖`, {
              artifactId: bible.id, targetPath: `content.continuityGraph[${index}].shotId`, suggestedFix: '每个 EditPlan shotId 只保留一条 continuityGraph 记录。',
            });
          }
          continuityShotIds.add(entry.shotId);
          if (!editShotIds.has(entry.shotId)) {
            add('CONTINUITY', 'PRODUCTION_CONTINUITY_GRAPH_SHOT_UNKNOWN', `AssetBible 连续性图引用的镜头 ${entry.shotId} 不在 EditPlan`, {
              artifactId: bible.id, targetPath: `content.continuityGraph[${index}].shotId`, suggestedFix: '逐字使用 EditPlan.shots[].shotId，不得自创缩写。',
            });
          }
        }
        for (const [index, slot] of edit.content.shots.entries()) {
          if (!continuityShotIds.has(slot.shotId)) {
            add('CONTINUITY', 'PRODUCTION_CONTINUITY_GRAPH_SHOT_MISSING', `AssetBible 连续性图缺少 EditPlan 镜头 ${slot.shotId}`, {
              artifactId: bible.id, targetPath: 'content.continuityGraph', suggestedFix: `增加 shotId=${slot.shotId} 的连续性覆盖；对应 EditPlan 路径为 content.shots[${index}]。`,
            });
          }
        }
      }
      for (const shot of shots) {
        for (const issue of resolveSceneLooks(bible.content, shot.content).issues) add('CONTINUITY', issue.code, issue.message, { artifactId: shot.id, targetPath: issue.targetPath });
        for (const key of shot.content.continuityKeys) {
          if (!keys.has(key)) add('CONTINUITY', 'PRODUCTION_CONTINUITY_KEY_MISSING', `镜头 ${shot.content.shotId} 引用了不存在的 continuityKey ${key}`, { artifactId: shot.id, targetPath: 'content.continuityKeys' });
        }
        const locationPaths = [
          ['content.locationId', shot.content.locationId],
          ['content.startState.locationId', shot.content.startState.locationId],
          ['content.endState.locationId', shot.content.endState.locationId],
        ] as const;
        for (const [targetPath, locationId] of locationPaths) {
          if (!locationIds.has(locationId)) add('CONTINUITY', 'PRODUCTION_LOCATION_MISSING', `镜头 ${shot.content.shotId} 的地点 ${locationId} 不是 AssetBible.locations[].sceneLocationId`, {
            artifactId: shot.id,
            targetPath,
            suggestedFix: '逐字复制 AssetBible.locations[].sceneLocationId；不要使用 locations[].id 或 continuityKey。',
          });
        }
        for (const characterId of shot.content.characterIds) {
          if (!characterIds.has(characterId)) add('CONTINUITY', 'PRODUCTION_CHARACTER_MISSING', `镜头 ${shot.content.shotId} 的人物 ${characterId} 不在 AssetBible`, { artifactId: shot.id, targetPath: 'content.characterIds' });
        }
      }
      for (let index = 1; index < shots.length; index += 1) {
        const previous = shots[index - 1]!;
        const current = shots[index]!;
        if (previous.content.editRange.endMs !== current.content.editRange.startMs) continue;
        const mvTransition = current.content.mv?.transition;
        if (mvTransition === 'flashback' || mvTransition === 'montage') continue;
        if (current.content.mv && previous.content.mv && (
          current.content.mv.storyTime !== previous.content.mv.storyTime
          || current.content.locationId !== previous.content.locationId
        ) && mvTransition !== 'continuous') continue;
        const previousState = stateMap(previous.content.endState);
        const currentState = stateMap(current.content.startState);
        for (const [key, value] of previousState) {
          if (currentState.has(key) && currentState.get(key) !== value) {
            add('CONTINUITY', 'PRODUCTION_SHOT_STATE_DESCRIPTION_DIFFERS', `${previous.content.shotId} → ${current.content.shotId} 的 ${key} 状态描述不同，需要语义核对`, {
              severity: 'WARNING', artifactId: current.id, targetPath: 'content.startState', suggestedFix: '由独立 Critic 比较前镜 END_STATE 与本镜 START_STATE 的实际物理含义；同义改写无需重做，真实位置、归属或结构变化必须修正或建立可见转场。文本不完全相同本身不能证明穿帮。',
            });
          }
        }
      }
    }

    const videoPromptsByShot = new Map<string, typeof prompts>();
    const imagePromptsByShot = new Map<string, typeof prompts>();
    for (const prompt of prompts) {
      if (prompt.content.mediaType === 'VIDEO') videoPromptsByShot.set(prompt.content.shotId, [...(videoPromptsByShot.get(prompt.content.shotId) ?? []), prompt]);
      else if (prompt.content.shotId) imagePromptsByShot.set(prompt.content.shotId, [...(imagePromptsByShot.get(prompt.content.shotId) ?? []), prompt]);
    }
    for (const shot of shots) {
      const videoPrompts = videoPromptsByShot.get(shot.content.shotId) ?? [];
      const imagePrompts = imagePromptsByShot.get(shot.content.shotId) ?? [];
      if (!referenceOnly && videoPrompts.length !== 1) add('PROMPT', 'PRODUCTION_VIDEO_PROMPT_CARDINALITY', `镜头 ${shot.content.shotId} 必须且只能有一个 VIDEO PromptPackage`, { artifactId: shot.id });
      const needsKeyframe = shot.content.keyframe?.required ?? Boolean(imagePrompts.length || !shot.content.mv);
      if (!referenceOnly && needsKeyframe && !imagePrompts.length) add('PROMPT', 'PRODUCTION_KEYFRAME_PROMPT_REQUIRED', `镜头 ${shot.content.shotId} 缺少 IMAGE PromptPackage`, { artifactId: shot.id });
    }
    for (const prompt of prompts) {
      for (const [referenceIndex, reference] of prompt.content.references.entries()) {
        const targetPath = `content.references[${referenceIndex}].sourceId`;
        if (reference.sourceKind === 'ASSET'
          && (logicalContinuityKeys.has(reference.sourceId)
            || Boolean(reference.continuityKey && reference.sourceId === reference.continuityKey))) {
          add('PROMPT', 'PRODUCTION_LOGICAL_REFERENCE_IS_NOT_MEDIA', `PromptPackage 把连续性键 ${reference.sourceId} 当成了真实素材 ID`, {
            artifactId: prompt.id,
            targetPath,
            suggestedFix: '若 AssetBible 要求生成该锚点，改用 sourceKind=CANVAS_NODE 与 asset:<type>:<continuityKey>；否则移除 reference，并把连续性事实保留在 authored 字段。',
          });
        } else if (reference.sourceKind === 'ARTIFACT' && !selectedArtifactIdSet.has(reference.sourceId)) {
          add('PROMPT', 'PRODUCTION_REFERENCE_ARTIFACT_MISSING', `PromptPackage 引用了不在当前计划中的 Artifact ${reference.sourceId}`, {
            artifactId: prompt.id,
            targetPath,
            suggestedFix: reference.sourceId.startsWith('shot:')
              ? '计划内关键帧必须使用 sourceKind=CANVAS_NODE 与 shot:<shotId>:keyframe。'
              : '改用当前计划中真实存在的 Artifact ID。',
          });
        } else if (reference.sourceKind === 'CANVAS_NODE'
          && !existingReferenceNodeKeys.has(reference.sourceId)
          && !existingReferenceNodeKeys.has(productionReferenceStableKey(reference.sourceId) ?? '')
          && !plannedReferenceNodeKeys.has(reference.sourceId)) {
          add('PROMPT', 'PRODUCTION_REFERENCE_NODE_MISSING', `PromptPackage 引用了不存在且不会由本计划创建的节点 ${reference.sourceId}`, {
            artifactId: prompt.id,
            targetPath,
            suggestedFix: '使用现有节点 id/stableKey 或对应的 asset:<type>:<continuityKey> / shot:<shotId>:video/keyframe/camera-preview；前一批节点存在时可直接沿用，无需重写提示词或取消尾帧依赖。',
          });
        }
      }
      if (prompt.content.mediaType === 'IMAGE') {
        if (H3_TAG_OR_SECTION.test(prompt.content.authoredPrompt)) {
          add('PROMPT', 'PRODUCTION_IMAGE_PROMPT_CONTAINS_VIDEO_SYNTAX', '图片 PromptPackage 不能包含 H3 标签或六段字段', { artifactId: prompt.id, targetPath: 'content.authoredPrompt' });
        }
        continue;
      }
      const videoPrompt = prompt.content;
      if (musicVideo && videoPrompt.generationDurationMs < 5_000) add('TEMPORAL', 'PRODUCTION_MV_SHOT_TOO_SHORT', `镜头 ${videoPrompt.shotId} 的生成母片不足5秒`, { artifactId: prompt.id, targetPath: 'content.generationDurationMs' });
      const sourceShot = shots.find((shot) => shot.content.shotId === videoPrompt.shotId);
      if (sourceShot && videoPrompt.generationDurationMs !== sourceShot.content.generationDurationMs) {
        add('TEMPORAL', 'PRODUCTION_PROMPT_GENERATION_DURATION_MISMATCH', `镜头 ${videoPrompt.shotId} 的视频提示词生成时长与 ShotPlan 不一致`, {
          artifactId: prompt.id, targetPath: 'content.generationDurationMs', suggestedFix: '使用 ShotPlan.generationDurationMs；成片取用范围由 ShotPlan.sourceRange 决定。',
        });
      }
      const authoredFields = [videoPrompt.authoredPrompt, ...Object.values(videoPrompt.sections)];
      if (authoredFields.some((value) => /\{\{node:|<(?:Subject|Picture|Video|Audio)\s+\d+>/iu.test(value))) {
        add('PROMPT', 'PRODUCTION_PROMPT_BINDING_PRECOMPILED', 'Prompt Author 只能提交 authored fields；节点 mention 和 Provider 编号由编译器生成', {
          artifactId: prompt.id, targetPath: 'content.sections', suggestedFix: '将主体定义和动作中的 {{node:...}} 与 Subject/Picture/Video/Audio 编号替换为 references 对应的 {{ref:sourceId}}，保留动作的明确主语；实际媒体编号由编译器生成。',
        });
      }
      const capability = capabilities.find((candidate) => candidate.provider === videoPrompt.provider
        && (candidate.modelId === videoPrompt.modelId || candidate.modelId === 'configured-workflow'));
      if (!capability) {
        add('PROVIDER', 'PRODUCTION_PROVIDER_CAPABILITY_MISSING', `${videoPrompt.provider}/${videoPrompt.modelId} 没有已注册能力`, { artifactId: prompt.id, targetPath: 'content.modelId' });
        continue;
      }
      if (videoPrompt.generationDurationMs < capability.minDurationMs || videoPrompt.generationDurationMs > capability.maxDurationMs
        || (capability.supportedDurationMs && !capability.supportedDurationMs.includes(videoPrompt.generationDurationMs))) {
        add('PROVIDER', 'PRODUCTION_PROVIDER_DURATION_UNSUPPORTED', `Provider 不支持 ${videoPrompt.generationDurationMs}ms`, { artifactId: prompt.id, targetPath: 'content.generationDurationMs' });
      }
      if (!capability.aspectRatios.includes(videoPrompt.aspectRatio)) add('PROVIDER', 'PRODUCTION_PROVIDER_ASPECT_RATIO_UNSUPPORTED', `Provider 不支持 ${videoPrompt.aspectRatio}`, { artifactId: prompt.id, targetPath: 'content.aspectRatio' });
      if (!capability.resolutions.includes(videoPrompt.resolution)) add('PROVIDER', 'PRODUCTION_PROVIDER_RESOLUTION_UNSUPPORTED', `Provider 不支持 ${videoPrompt.resolution}`, { artifactId: prompt.id, targetPath: 'content.resolution' });
      const compiledVideoNode = input.compiled?.graph.nodes.find((node) => node.type === 'generate.video'
        && node.productionSource?.artifactRefs.some((reference) => reference.artifactId === prompt.id));
      const compiledEdges = compiledVideoNode
        ? input.compiled!.graph.edges.filter((edge) => edge.target === compiledVideoNode.id)
        : null;
      const imageCount = compiledEdges
        ? new Set(compiledEdges.filter((edge) => ['style', 'subject', 'scene', 'keyframe', 'first-frame'].includes(edge.referenceRole ?? '')).map((edge) => edge.source)).size
        : videoPrompt.references.filter((reference) => !['motion', 'audio'].includes(reference.role)).length;
      const videoCount = compiledEdges
        ? new Set(compiledEdges.filter((edge) => edge.referenceRole === 'motion').map((edge) => edge.source)).size
        : videoPrompt.references.filter((reference) => reference.role === 'motion').length;
      const audioCount = compiledEdges
        ? new Set(compiledEdges.filter((edge) => edge.referenceRole === 'audio').map((edge) => edge.source)).size
        : videoPrompt.references.filter((reference) => reference.role === 'audio').length;
      if (imageCount > capability.maxImages) add('PROVIDER', 'PRODUCTION_PROVIDER_IMAGE_LIMIT', `Provider 最多接收 ${capability.maxImages} 张图片，编译后需要 ${imageCount} 张`, { artifactId: prompt.id, targetPath: 'content.references' });
      if (videoCount > capability.maxVideos) add('PROVIDER', 'PRODUCTION_PROVIDER_VIDEO_LIMIT', `Provider 最多接收 ${capability.maxVideos} 段视频，当前需要 ${videoCount} 段`, { artifactId: prompt.id, targetPath: 'content.references' });
      if (audioCount > capability.maxAudio) add('PROVIDER', 'PRODUCTION_PROVIDER_AUDIO_LIMIT', `Provider 最多接收 ${capability.maxAudio} 段音频，当前需要 ${audioCount} 段`, { artifactId: prompt.id, targetPath: 'content.references' });
      if (capability.imageRequired && imageCount === 0) add('PROVIDER', 'PRODUCTION_PROVIDER_IMAGE_REQUIRED', '当前 Provider 至少需要一张图片输入', { artifactId: prompt.id });
      for (const reference of videoPrompt.references) {
        if (!capability.referenceRoles.includes(reference.role)) add('PROVIDER', 'PRODUCTION_PROVIDER_REFERENCE_ROLE_UNSUPPORTED', `Provider 不支持 ${reference.role} 引用`, { artifactId: prompt.id, targetPath: 'content.references' });
        if ((reference.role === 'motion' && !capability.motionReference) || (reference.role === 'audio' && !capability.maxAudio)) {
          add('PROVIDER', 'PRODUCTION_PROVIDER_REFERENCE_UNSUPPORTED', `Provider 不支持 ${reference.role} 输入`, { artifactId: prompt.id, targetPath: 'content.references' });
        }
      }
      if (plan.request.requestedProvider && videoPrompt.provider !== plan.request.requestedProvider) {
        add('PROVIDER', 'PRODUCTION_REQUESTED_PROVIDER_MISMATCH', `用户指定 ${plan.request.requestedProvider}，但 PromptPackage 使用 ${videoPrompt.provider}`, { artifactId: prompt.id, targetPath: 'content.provider' });
      }
    }

    for (const artifact of selected) {
      const currentReviews = reviews.filter((review) => review.targetArtifactId === artifact.id
        && review.targetContentHash === artifact.contentHash && (input.manualMvReview || plan.reviewIds.includes(review.id)));
      // Manual review avoids mandatory per-draft reviews, but cannot erase an
      // independent review that already found a problem in this exact version.
      if (!input.manualMvReview && !currentReviews.length) add('REVIEW', 'PRODUCTION_FRESH_REVIEW_REQUIRED', `Artifact ${artifact.id} 缺少当前 Hash 的采纳 Review`, { artifactId: artifact.id });
      for (const review of currentReviews) {
        if (review.reviewerThreadId === artifact.authorThreadId) add('REVIEW', 'PRODUCTION_REVIEWER_NOT_INDEPENDENT', 'Reviewer 不能评审自己创建的 Artifact', { artifactId: artifact.id });
        if (review.verdict === 'CHANGES_REQUIRED' || review.issues.some((issue) => issue.severity === 'BLOCKER' || issue.severity === 'MAJOR')) {
          add('REVIEW', 'PRODUCTION_REVIEW_BLOCKING', `Artifact ${artifact.id} 仍有阻塞评审`, { artifactId: artifact.id });
        }
        for (const issue of review.issues) {
          const disposition = plan.issueDispositions.find((candidate) => candidate.reviewId === review.id && candidate.issueId === issue.id);
          this.validateDisposition(disposition, issue.severity, artifactById, add, artifact.id);
        }
      }
    }

    if (plan.baseline.canvasRevision !== input.canvasRevision) add('COMMIT_SAFETY', 'PRODUCTION_STALE_CANVAS_REVISION', `计划基于 revision ${plan.baseline.canvasRevision}，当前为 ${input.canvasRevision}`);
    if (plan.baseline.settingsRevision !== input.settingsRevision) add('COMMIT_SAFETY', 'PRODUCTION_STALE_SETTINGS_REVISION', `计划基于 settings revision ${plan.baseline.settingsRevision}，当前为 ${input.settingsRevision}`);
    if (plan.baseline.graphHash !== hashProductionValue(input.graph)) add('COMMIT_SAFETY', 'PRODUCTION_BASELINE_GRAPH_MISMATCH', '当前画布 graphHash 与计划基线不一致');
    if (plan.baseline.capabilityRevision !== input.capabilityRevision) add('PROVIDER', 'PRODUCTION_CAPABILITY_REVISION_STALE', 'Provider 能力表已变化，必须重新规划或重新采纳');

    if (input.compiled) {
      const parsedMutation = canvasMutationPlanV1Schema.safeParse(input.compiled.mutation);
      const parsedGraph = canvasGraphSchema.safeParse(input.compiled.graph);
      if (!parsedMutation.success || !parsedGraph.success) add('COMPILE', 'PRODUCTION_COMPILE_SCHEMA_INVALID', '编译结果不符合 CanvasMutationPlan/CanvasGraph Schema');
      else {
        try {
          const replayed = applyNormalizedCanvasOperations(input.graph, parsedMutation.data.operations);
          if (canonicalJsonStringify(replayed) !== canonicalJsonStringify(parsedGraph.data)) add('COMPILE', 'PRODUCTION_COMPILE_REPLAY_MISMATCH', '编译操作重放结果与目标图不一致');
        } catch (error) {
          add('COMPILE', 'PRODUCTION_COMPILE_GRAPH_INVALID', error instanceof Error ? error.message : '编译图不合法');
        }
      }
    }
    return productionGateResultSchema.parse({ valid: !issues.some((issue) => issue.severity === 'BLOCKER'), issues });
  }

  private validateDisposition(
    disposition: IssueDisposition | undefined,
    severity: 'BLOCKER' | 'MAJOR' | 'MINOR',
    artifacts: Map<string, ProductionArtifactV1>,
    add: (gate: ProductionGateIssue['gate'], code: string, message: string, options?: Partial<Pick<ProductionGateIssue, 'severity' | 'artifactId' | 'targetPath' | 'suggestedFix'>>) => number,
    artifactId: string,
  ): void {
    if (!disposition) {
      add('REVIEW', 'PRODUCTION_ISSUE_DISPOSITION_REQUIRED', '每个当前 Review Issue 都必须有处置', { artifactId });
      return;
    }
    if (severity !== 'MINOR' && disposition.decision !== 'RESOLVED') add('REVIEW', 'PRODUCTION_BLOCKING_ISSUE_NOT_RESOLVED', 'Blocker/Major 问题只能通过新 Artifact 解决', { artifactId });
    if (disposition.decision === 'RESOLVED') {
      const resolved = disposition.resolvedByArtifactId ? artifacts.get(disposition.resolvedByArtifactId) : undefined;
      if (!resolved || resolved.contentHash !== disposition.resolvedByContentHash) add('REVIEW', 'PRODUCTION_ISSUE_RESOLUTION_STALE', '问题处置引用的新 Artifact/Hash 无效', { artifactId });
    }
  }
}

const H3_TAG_OR_SECTION = /<(?:Subject|Picture|Video|Audio)\s+\d+>|(?:^|\n)\s*(?:subject_definitions|summary|retention_analysis|detailed_description|overall_soundscape|non_diegetic_music)\s*:/iu;
