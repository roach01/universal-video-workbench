import { PRODUCTION_SHOT_BATCH_SIZE, PRODUCTION_TASK_MAX_CHARS, selectAssignmentScope, scopeInputArtifacts, scopePromptAuthorInputs, scopedContinuityKeys, specialistArtifactView, specialistArtifactViews, specialistMusicEvidence, imageReferenceIndex, type AssignmentScope } from '../assignment-scope.js';
import { H3_REFERENCE_GUIDE, H3_GUIDE_REVISION } from '../../skills/h3-official-guide.js';
import { mvSpecialistInstructions } from '../../skills/mv-production-system-skill.js';
import { HttpStatus, Injectable } from '@nestjs/common';
import {
  assetBibleV1Schema,
  editPlanV1Schema,
  promptPackageV1Schema,
  imagePromptPackageV1Schema,
  videoPromptPackageV1Schema,
  minimaxH3SectionsSchema,
  serializeH3Sections,
  reviewIssueSchema,
  reviewTypeSchema,
  reviewVerdictSchema,
  shotPlanV1Schema,
  storyPlanV1Schema,
  type ProductionArtifactKind,
  type ProductionArtifactV1,
  type ProductionPlanV1,
  type ProductionProviderCapability,
  type ProductionRole,
} from '@uvb/contracts';
import { z } from 'zod';
import { DomainError } from '../../common/domain-error.js';
import { artifactReuseSchema } from '../artifact-reuse.js';
import { sceneLookBibleIssues } from '../production-scene-looks.js';
import { assertCreativeProductionContent, splitProductionDirectives, type ProductionDirectiveContext } from '../production-directives.js';

// Instructions evolve independently of persisted routing/schema versions.
export const PRODUCTION_ROLE_INSTRUCTIONS_REVISION = '2026-09-07-scene-looks-long-shots';

const normalizeProviderJsonSchema = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(normalizeProviderJsonSchema);
  if (!value || typeof value !== 'object') return value;
  const normalized = Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .filter(([key]) => key !== 'oneOf')
      .map(([key, child]) => [key, normalizeProviderJsonSchema(child)]),
  );
  const oneOf = (value as Record<string, unknown>).oneOf;
  if (Array.isArray(oneOf)) normalized.anyOf = oneOf.map(normalizeProviderJsonSchema);
  if (normalized.type === 'object'
    && normalized.properties
    && typeof normalized.properties === 'object'
    && !Array.isArray(normalized.properties)) {
    const required = new Set(Array.isArray(normalized.required)
      ? normalized.required.filter((key): key is string => typeof key === 'string')
      : []);
    normalized.properties = Object.fromEntries(
      Object.entries(normalized.properties as Record<string, unknown>).filter(([key]) => key !== 'targetToken').map(([key, child]) => [key, required.has(key) ? child : { anyOf: [child, { type: 'null' }] }]),
    );
    normalized.required = Object.keys(normalized.properties as object);
  }
  return normalized;
};

export interface ProductionGenerationTargets {
  image: {
    providerConfigId: string;
    modelId: string;
  } | null;
  video: {
    provider: ProductionProviderCapability['provider'];
    modelId: string;
    capability: ProductionProviderCapability | null;
  } | null;
  aspectRatio: ProductionPlanV1['request']['aspectRatio'];
}

const constrainPromptPackageJsonSchema = (
  value: unknown,
  targets: ProductionGenerationTargets,
): unknown => {
  if (Array.isArray(value)) return value.map((child) => constrainPromptPackageJsonSchema(child, targets));
  if (!value || typeof value !== 'object') return value;
  const constrained = Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .map(([key, child]) => [key, constrainPromptPackageJsonSchema(child, targets)]),
  );
  const properties = constrained.properties;
  if (!properties || typeof properties !== 'object' || Array.isArray(properties)) return constrained;
  const fields = properties as Record<string, unknown>;
  const mediaType = fields.mediaType;
  const mediaTypeValue = mediaType && typeof mediaType === 'object' && !Array.isArray(mediaType)
    ? (mediaType as Record<string, unknown>).const
    : null;
  const withConst = (field: string, expected: string): void => {
    const schema = fields[field];
    if (schema && typeof schema === 'object' && !Array.isArray(schema)) {
      fields[field] = { ...(schema as Record<string, unknown>), const: expected };
    }
  };
  if (mediaTypeValue === 'IMAGE') {
    if (targets.image) {
      withConst('providerConfigId', targets.image.providerConfigId);
      withConst('modelId', targets.image.modelId);
    }
    if (targets.aspectRatio) withConst('size', targets.aspectRatio);
  }
  if (mediaTypeValue === 'VIDEO') {
    if (targets.video) {
      withConst('provider', targets.video.provider);
      withConst('modelId', targets.video.modelId);
      const resolution = fields.resolution;
      if (targets.video.capability && resolution && typeof resolution === 'object' && !Array.isArray(resolution)) {
        fields.resolution = {
          ...(resolution as Record<string, unknown>),
          enum: targets.video.capability.resolutions,
        };
      }
    }
    if (targets.aspectRatio) withConst('aspectRatio', targets.aspectRatio);
  }
  return constrained;
};

const storyOutputSchema = z.object({
  artifacts: z.array(z.object({ content: storyPlanV1Schema }).strict()).length(1),
}).strict();

// Stored v1 artifacts remain readable. Newly authored bibles must explicitly
// distinguish actor identity from the looks designed for this production.
const authoredAssetBibleSchema = assetBibleV1Schema.safeExtend({
  sceneInstances: assetBibleV1Schema.shape.sceneInstances.unwrap(),
  costumes: z.array(assetBibleV1Schema.shape.costumes.element.safeExtend({
    designMode: assetBibleV1Schema.shape.costumes.element.shape.designMode.unwrap(),
    sceneInstanceIds: assetBibleV1Schema.shape.costumes.element.shape.sceneInstanceIds.unwrap(),
  })).max(96),
});
const assetBibleOutputSchema = z.object({
  artifacts: z.array(z.object({ content: authoredAssetBibleSchema }).strict()).length(1),
}).strict();

const editPlanOutputSchema = z.object({
  artifacts: z.array(z.object({ content: editPlanV1Schema }).strict()).length(1),
}).strict();

const shotPlanOutputSchema = z.object({
  artifacts: z.array(z.object({ content: shotPlanV1Schema }).strict()).min(1).max(256),
}).strict();

const promptPackageOutputSchema = z.object({
  artifacts: z.array(z.object({ content: promptPackageV1Schema }).strict()).min(1).max(512),
}).strict();

const h3GenerationContentBoundary = [
  'H3生成正文与核验证据分离：SCOPED_CONTEXT.musicEvidence、上游备注和评审中的置信度、核验状态及分析局限是作者判断依据，不是待复制的生成指令。',
  'content.sections六段只保留生成视频所需的可见主体、场景、动作、镜头、声音、真实媒体引用及时间映射。retention_analysis描述引用内容如何保留、复制或参考，并准确表达editRange与sourceRange的对应；它不是证据审计报告。不得把LRC待核验、未听辨音频、PCM不等于节拍、未验证乐器或口型质量等元话语写进任一段。',
  '未经验证的歌词、乐器、BPM、主副歌或精确重拍不得猜测。完整复用原曲时，表达实际音频引用、复制关系和切片对应即可；对口型让指定人物的嘴部动作跟随该真实音频，不填猜测歌词，也不把核验状态伪装成<d>内容。没有证据的音乐属性直接不写。',
  '不确定性保留在已有musicEvidence及上游审计记录；本角色新发现的限制用production_progress简短报告。PromptPackage没有审计字段，不新增Schema字段，也不借references.description或六段容纳审计说明。Critic检查事实与引用是否成立，不要求把这些核验说明补回生成正文。',
].join('\n');

const criticOutputSchema = z.object({
  reviews: z.array(z.object({
    targetArtifactId: z.string().trim().min(1).max(128),
    reviewType: reviewTypeSchema,
    verdict: reviewVerdictSchema,
    issues: z.array(reviewIssueSchema).max(256),
  }).strict()).min(1).max(512),
}).strict();

const mediaQcOutputSchema = z.object({
  findings: z.array(z.object({
    targetNodeId: z.string().trim().min(1).max(128),
    verdict: z.enum(['PASS', 'REVIEW', 'REGENERATE']),
    observations: z.array(z.string().trim().min(1).max(1_000)).min(1).max(64),
    suggestedAction: z.string().trim().min(1).max(2_000),
  }).strict()).min(1).max(512),
}).strict();

export type SpecialistArtifactOutput = z.infer<typeof storyOutputSchema>
  | z.infer<typeof assetBibleOutputSchema>
  | z.infer<typeof editPlanOutputSchema>
  | z.infer<typeof shotPlanOutputSchema>
  | z.infer<typeof promptPackageOutputSchema>;
export type CriticOutput = z.infer<typeof criticOutputSchema>;
export type MediaQcOutput = z.infer<typeof mediaQcOutputSchema>;
export type SpecialistOutput = SpecialistArtifactOutput | CriticOutput | MediaQcOutput;

export interface RolePromptContext {
  /** Server-only sources for exact split estimates; never serialized to a model. */
  authorBatchArtifacts?: { accepted: ProductionArtifactV1[]; revisionSources: ProductionArtifactV1[] };
  assignmentId: string;
  scope?: AssignmentScope;
  role: Exclude<ProductionRole, 'DIRECTOR'>;
  plan: ProductionPlanV1;
  inputArtifacts: ProductionArtifactV1[];
  revisionSources?: ProductionArtifactV1[];
  contextSummary: ProductionDirectiveContext & {
    manualMvReview?: boolean;
    focusedNodeIds: string[];
    musicEvidence?: unknown;
    executionBudget?: { maxVideoSeconds: number; maxImageCount: number } | undefined;
    userFeedback?: string[] | undefined;
    mediaReviewEvidence?: unknown;
    availableAssetFacts: Array<{ id: string; name: string; kind: string; imageAnalysis?: string; mediaProbe?: { durationMs: number; sourceHash: string } }>;
  };
  generationTargets: ProductionGenerationTargets;
  retryFeedback?: string;
  revisionFeedback?: Array<{
    targetArtifactId: string;
    verdict: string;
    issues: Array<{
      severity: string;
      code: string;
      targetPath: string;
      message: string;
      suggestedFix: string | null;
    }>;
  }>;
  gateFeedback?: Array<{
    gate: string;
    severity: string;
    code: string;
    message: string;
    artifactId: string | null;
    targetPath: string | null;
    suggestedFix: string | null;
  }>;
}

export interface ProductionRoleProfile {
  role: Exclude<ProductionRole, 'DIRECTOR'>;
  visibleName: string;
  version: string;
  outputKind: ProductionArtifactKind | null;
  inputKinds: ProductionArtifactKind[];
  maxAttempts: 2;
  outputSchema: z.ZodType<SpecialistOutput>;
  goal: string;
  checklist: string[];
  forbidden: string[];
}

const profiles: Record<Exclude<ProductionRole, 'DIRECTOR'>, ProductionRoleProfile> = {
  STORY_EDITOR: {
    role: 'STORY_EDITOR', visibleName: '剧本编辑', version: 'story-editor.v1', outputKind: 'STORY', inputKinds: [], maxAttempts: 2,
    outputSchema: storyOutputSchema,
    goal: '把用户意图整理成时间化、可确认、可生产的 StoryPlan；用户已给完整剧本时只结构化和指出假设，不擅自改写事实。',
    checklist: ['至少三个连续叙事 beat', '人物目标、阻碍、风险、冲突、反转和结局齐全', '事实与 Agent 假设分离', '视觉、镜头和声音基线具体且不互相冲突'],
    forbidden: ['写画布、运行生成或调用未授权工具', '输出 StoryPlan 之外的制片资料', '把未确认假设写成用户事实'],
  },
  CONTINUITY_DESIGNER: {
    role: 'CONTINUITY_DESIGNER', visibleName: '连续性设计师', version: 'continuity-designer.v2', outputKind: 'ASSET_BIBLE', inputKinds: ['STORY', 'EDIT_PLAN'], maxAttempts: 2,
    outputSchema: assetBibleOutputSchema,
    goal: '在全片剪辑槽位确定后，建立人物、穿搭、地点、剧情道具、参考职责和逐镜连续性图，只规划真正会影响跨镜一致性的锚点。',
    checklist: ['continuityKey 全局唯一', 'continuityGraph[].shotId 必须逐一使用 EditPlan.shots[].shotId，不得自创缩写', 'costumes[].sceneIds 与 props[].sceneIds 指 locations[].sceneLocationId；新稿用sceneInstances区分同地点不同时期/事件，costumes用sceneInstanceIds限定适用场次', '每套costume填写designMode：scene-designed生成场景造型，preserve-source必须有记录用户要求的retentionReason', '已有身份素材时复用脸与体型；按实际场次设计服装妆发并生成场景造型三视图，只有用户明确要求时保留原穿搭', 'referenceAssignments 只绑定 availableAssetFacts 中真实素材或 focusedNodeIds 中现有节点；生成锚点不伪装成 ASSET', '状态道具具备状态 0/1、触发动作、固定结构和尺度', '每个镜头只引用实际消费的锚点'],
    forbidden: ['写画布、运行生成或调用未授权工具', '把纯布景物件全部升级为独立道具', '让非 style 参考改变画风'],
  },
  EDITOR: {
    role: 'EDITOR', visibleName: '剪辑与节奏设计师', version: 'editor-rhythm.v1', outputKind: 'EDIT_PLAN', inputKinds: ['STORY'], maxAttempts: 2,
    outputSchema: editPlanOutputSchema,
    goal: '把故事、平台和总时长转成精确覆盖全片的整数毫秒节拍图与镜头槽位。',
    checklist: ['beats 和成片 shots 都从 0 连续覆盖总时长', '无空档、重叠或浮点累积', '每个成片槽位时长有进入、退出与持续理由，遵守当前工作流及用户规定的最短时长；内部切点不等于独立生产槽位', '时长按行动需要决定，连续行动可直接用10–15秒，不设置长镜头占比限制或额外自动剪辑任务', '模型内声音与后期母版职责明确'],
    forbidden: ['写画布、运行生成或调用未授权工具', '改变已批准故事事实', '用浮点秒作为内部时间基准'],
  },
  CINEMATOGRAPHER: {
    role: 'CINEMATOGRAPHER', visibleName: '摄影与场面调度', version: 'cinematographer.v2', outputKind: 'SHOT_PLAN', inputKinds: ['STORY', 'ASSET_BIBLE', 'EDIT_PLAN'], maxAttempts: 2,
    outputSchema: shotPlanOutputSchema,
    goal: '一段生成视频对应一个镜头；需要连续行动时直接选择10–15秒，定义0秒调度、动作推进、人物反应、连续运镜和可衔接的终态。sourceRange只用于必要的边界与原曲对齐。',
    checklist: ['editRange/editDurationMs 精确匹配 EditPlan，遵守当前工作流及用户规定的最短时长；内部切点不等于独立生产槽位', 'locationId、startState.locationId 与 endState.locationId 必须逐字使用 AssetBible.locations[].sceneLocationId，不得使用 locations[].id 或 continuityKey', 'generationDurationMs 为 5–15 秒整数秒，sourceRange 位于母片内且长度等于 editDurationMs', 'generationTiming从0连续覆盖完整时长，明确行动→反应→结果；连续长镜头不强制切镜', '新稿sceneInstanceId与characterLooks明确每位出镜人物的costumeId；同一连续场次沿用同套造型', '一个主运镜或明确固定机位', '同地点同时间且连续动作的镜头必须衔接状态；回忆、跳时与蒙太奇须明确转场意图', '终态按剪辑需要设置，不强制静止', 'keyframe.required 只在精确构图、遮挡或匹配剪辑确有需要时为 true，并写明 reason；动作或运镜主导默认 false', 'cameraPreview只在复杂运镜确有必要时启用'],
    forbidden: ['写画布、运行生成或调用未授权工具', '发明新故事事实', '把首尾帧提示词约束宣称为未经审片的像素级硬锁'],
  },
  PROMPT_AUTHOR: {
    role: 'PROMPT_AUTHOR', visibleName: '生成提示词设计师', version: 'prompt-author.v2', outputKind: 'PROMPT_PACKAGE', inputKinds: ['STORY', 'ASSET_BIBLE', 'EDIT_PLAN', 'SHOT_PLAN'], maxAttempts: 2,
    outputSchema: promptPackageOutputSchema,
    goal: '把已批准制片事实转成结构化图片或视频 PromptPackage。正文使用 {{ref:sourceId}} 指向 references 中真实的 sourceId，编译器分配 Subject/Picture/Audio 编号；动作正文必须引用对应主体。',
    checklist: ['图片描述画面、主体、构图、镜头、光色与约束，不发明视频动作', 'H3 视频只创作 content.sections 的完整六段，服务端确定性生成 authoredPrompt；不要重复创作正文副本，也不要把 authoredPrompt 放进 sections', '视频 generationDurationMs 与 ShotPlan 生成母片精确一致，并覆盖完整 generationTiming；retention_analysis 区分成片时间与 sourceRange 对应的母片时间，不得把取用偏移写反', 'references 只列真正会成为媒体输入的来源；逻辑连续性事实写入 authored 字段，不伪装成素材', '真实素材仅使用 sourceKind=ASSET 且 sourceId 必须来自 availableAssetFacts.id；计划内锚点/关键帧使用 sourceKind=CANVAS_NODE 与稳定键', '仅当 ShotPlan.keyframe.required=true 时写镜头关键帧 IMAGE 包及 CANVAS_NODE + shot:<shotId>:keyframe 引用；否则直接引用人物、场景等必要素材，不重复接入关键帧已承载的锚点。生成锚点使用 asset:character|costume|location|prop:<continuityKey>', '人物视频直接绑定所选asset:costume:<continuityKey>；原身份图用于造型图。视频确需身份辅助时标appearanceScope=identity-only，只保留脸/体态，同时保留所选造型输入，不继承原服装', 'nodeStableKey 使用 asset:<type>:<continuityKey> 或 shot:<shotId>:keyframe/video', 'Provider、模型、画幅、分辨率、生成时长与数量明确'],
    forbidden: ['写画布、运行生成或调用未授权工具', '改变故事、资产或镜头事实', '填写 targetToken、{{node:...}} 或 <Subject/Picture/Video/Audio N>；这些绑定由编译器生成', '抹除实际首尾帧引用的时间语义，或把提示词约束冒充像素级硬锁', '伪造 Provider 能力'],
  },
  CRITIC: {
    role: 'CRITIC', visibleName: '独立制片质检', version: 'independent-critic.v1', outputKind: null, inputKinds: ['STORY', 'ASSET_BIBLE', 'EDIT_PLAN', 'SHOT_PLAN', 'PROMPT_PACKAGE'], maxAttempts: 2,
    outputSchema: criticOutputSchema,
    goal: '独立检查指定 Artifact 的故事、资产、节奏、镜头、提示词或最终预检质量，并把每个问题绑定到明确字段路径。',
    checklist: ['只评审 assignment 指定的 Artifact', '问题分级准确：观众无法理解人物目标、关键险情缺失却继续救援、已成立反转被无故撤销属于Major；画面漂亮不能抵消因果错误', 'AssetBible 的 costume/prop sceneIds 必须引用 locations[].sceneLocationId', 'Prompt references 必须是实际素材、现有/计划内节点或真实 Artifact，不能把 continuityKey 当作素材 ID', '视频 retention_analysis 必须正确表达 editRange 到 sourceRange 的时间偏移', 'CHANGES_REQUIRED 至少含一个 Blocker 或 Major', 'PASS 不带问题', '建议可由作者角色直接执行'],
    forbidden: ['写画布、运行生成或调用未授权工具', '修改或替代目标 Artifact', '评审自己创建的 Artifact', '用泛泛审美意见冒充结构问题'],
  },
  MEDIA_QC: {
    role: 'MEDIA_QC', visibleName: '真实产物质检', version: 'media-qc.v1', outputKind: null, inputKinds: ['PROMPT_PACKAGE'], maxAttempts: 2,
    outputSchema: mediaQcOutputSchema,
    goal: '只读检查已生成图片或视频的可见结果，区分通过、人工复核和建议重生。',
    checklist: ['观察必须来自实际可读媒体', '建议绑定具体节点', '涉及重生时明确范围但不直接执行'],
    forbidden: ['写画布、运行生成或调用未授权工具', '自动重新生成并产生费用', '把未实际读取的媒体声明为已检查'],
  },
};

@Injectable()
export class ProductionRoleProfileRegistry {
  get(role: Exclude<ProductionRole, 'DIRECTOR'>): ProductionRoleProfile {
    const profile = profiles[role];
    if (!profile) throw new DomainError('PRODUCTION_ROLE_PROFILE_NOT_FOUND', `没有角色配置：${role}`, HttpStatus.UNPROCESSABLE_ENTITY);
    return profile;
  }

  parseOutput(
    role: Exclude<ProductionRole, 'DIRECTOR'>,
    rawOutput: string,
    generationTargets?: ProductionGenerationTargets,
  ): SpecialistOutput {
    const profile = this.get(role);
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(this.extractJson(rawOutput));
    } catch (error) {
      throw new DomainError(
        'PRODUCTION_ROLE_OUTPUT_NOT_JSON',
        `${profile.visibleName}没有返回可解析的单一 JSON 对象：${error instanceof Error ? error.message : 'JSON 解析失败'}`,
        HttpStatus.UNPROCESSABLE_ENTITY,
      );
    }
    const omitNullOptionals = (value: unknown, shape: Record<string, unknown>): unknown => {
      if (Array.isArray(value)) return value.map((item) => omitNullOptionals(item, (shape.items ?? {}) as Record<string, unknown>));
      if (!value || typeof value !== 'object') return value;
      const union = (shape.oneOf ?? shape.anyOf) as Array<Record<string, unknown>> | undefined;
      if (union) {
        const branch = union.find((candidate) => candidate.properties && Object.entries(candidate.properties as Record<string, { const?: unknown }>).every(([key, child]) => child.const === undefined || (value as Record<string, unknown>)[key] === child.const));
        if (branch) return omitNullOptionals(value, branch);
      }
      const properties = (shape.properties ?? {}) as Record<string, Record<string, unknown>>;
      const required = new Set((shape.required ?? []) as string[]);
      return Object.fromEntries(Object.entries(value).filter(([key, child]) => child !== null || required.has(key)).map(([key, child]) => [key, omitNullOptionals(child, properties[key] ?? {})]));
    };
    parsedJson = omitNullOptionals(parsedJson, z.toJSONSchema(profile.outputSchema));
    const normalizedJson = role === 'PROMPT_AUTHOR'
      ? this.normalizePromptAuthorShape(parsedJson)
      : parsedJson;
    const parsed = profile.outputSchema.safeParse(normalizedJson);
    if (!parsed.success) {
      const details = parsed.error.issues.slice(0, 12)
        .map((issue) => `${issue.path.join('.') || 'output'}: ${issue.message}`)
        .join('；');
      throw new DomainError('PRODUCTION_ROLE_OUTPUT_INVALID', `${profile.visibleName}输出不符合 ${profile.version}：${details}`, HttpStatus.UNPROCESSABLE_ENTITY);
    }
    if ('artifacts' in parsed.data) for (const [index, artifact] of parsed.data.artifacts.entries()) {
      assertCreativeProductionContent(artifact.content, `artifacts.${index}.content`);
      if (role === 'CONTINUITY_DESIGNER' && artifact.content.schemaVersion === 'asset-bible.v1') {
        const issues = sceneLookBibleIssues(artifact.content);
        if (issues.length) throw new DomainError('PRODUCTION_SCENE_LOOKS_INVALID',
          issues.slice(0, 8).map(issue => `${issue.targetPath}: ${issue.message}`).join('；'), HttpStatus.UNPROCESSABLE_ENTITY);
      }
    }
    if (role === 'PROMPT_AUTHOR' && 'artifacts' in parsed.data) {
      for (const [index, artifact] of parsed.data.artifacts.entries()) {
        if (!('mediaType' in artifact.content) || artifact.content.mediaType !== 'VIDEO') continue;
        for (const [section, value] of Object.entries(artifact.content.sections)) {
          if (/\{\{node:|<(?:Subject|Picture|Video|Audio)\s*\d+>/iu.test(value)) {
            throw new DomainError('PRODUCTION_PROMPT_BINDING_PRECOMPILED',
              `artifacts.${index}.content.sections.${section} 含有编译器专属编号。请将主体和动作中的编号替换为 references 对应的 {{ref:sourceId}}，保留其余创作内容；编译器会按实际媒体顺序生成 Subject/Picture/Video/Audio 定义。`,
              HttpStatus.UNPROCESSABLE_ENTITY);
          }
        }
      }
    }
    if (generationTargets) this.assertGenerationTargets(role, parsed.data, generationTargets);
    return parsed.data;
  }

  outputJsonSchema(
    role: Exclude<ProductionRole, 'DIRECTOR'>,
    generationTargets?: ProductionGenerationTargets,
    allowReuse = false,
    promptTask?: AssignmentScope['promptTask'],
  ): Record<string, unknown> {
    const sourceSchema = role === 'PROMPT_AUTHOR' && promptTask === 'REFERENCE_IMAGES'
      ? z.object({ artifacts: z.array(z.object({ content: imagePromptPackageV1Schema }).strict()).min(1).max(6) }).strict()
      : role === 'PROMPT_AUTHOR' && promptTask === 'VIDEO'
        ? z.object({ artifacts: z.array(z.object({ content: videoPromptPackageV1Schema }).strict()).min(1).max(PRODUCTION_SHOT_BATCH_SIZE) }).strict()
        : this.get(role).outputSchema;
    const normalized = normalizeProviderJsonSchema(z.toJSONSchema(sourceSchema));
    if (role === 'PROMPT_AUTHOR') {
      const omitDerivedVideoText = (value: unknown): void => {
        if (Array.isArray(value)) { value.forEach(omitDerivedVideoText); return; }
        if (!value || typeof value !== 'object') return;
        const shape = value as Record<string, unknown>;
        const properties = shape.properties as Record<string, Record<string, unknown>> | undefined;
        if (properties?.mediaType?.const === 'VIDEO') {
          delete properties.authoredPrompt;
          if (Array.isArray(shape.required)) shape.required = shape.required.filter(key => key !== 'authoredPrompt');
        }
        Object.values(shape).forEach(omitDerivedVideoText);
      };
      omitDerivedVideoText(normalized);
    }
    const schema = (role === 'PROMPT_AUTHOR' && generationTargets
      ? constrainPromptPackageJsonSchema(normalized, generationTargets)
      : normalized) as Record<string, unknown>;
    if (allowReuse && role !== 'CRITIC' && role !== 'MEDIA_QC') {
      const properties = schema.properties as Record<string, unknown>;
      properties.artifacts = { anyOf: [properties.artifacts, { type: 'null' }] };
      properties.reuseArtifacts = { anyOf: [{ type: 'array', minItems: 1, maxItems: 6, items: normalizeProviderJsonSchema(z.toJSONSchema(artifactReuseSchema)) }, { type: 'null' }] };
      schema.required = ['artifacts', 'reuseArtifacts'];
    }
    return schema;
  }

  buildPrompt(context: RolePromptContext, includeRecovery = true): string {
    const profile = this.get(context.role);
    // Revisions often point to the current accepted input. Keep that full draft
    // once in revisionSources instead of sending it twice to the same worker.
    const inputArtifacts = context.inputArtifacts.filter(artifact => !context.revisionSources?.some(source => (
      source.id === artifact.id && source.kind === artifact.kind && source.contentHash === artifact.contentHash
      && JSON.stringify(source.content) === JSON.stringify(artifact.content)
    )));
    const videoAuthor = context.role === 'PROMPT_AUTHOR' && context.scope?.promptTask !== 'REFERENCE_IMAGES'
      && !context.scope?.revisionArtifactIds?.some(id => context.revisionSources?.some(source => source.id === id && source.kind === 'PROMPT_PACKAGE' && source.content.mediaType === 'IMAGE'));
    const artifactViews = specialistArtifactViews(context.role, inputArtifacts, context.scope, context.revisionSources);
    const scopedContext = {
      scope: context.scope,
      userRequest: splitProductionDirectives([context.plan.request.originalPrompt]).creativeDirectives.join('\n'),
      plan: {
        id: context.plan.id,
        revision: context.plan.revision,
        planHash: context.plan.planHash,
        profile: context.plan.routing.profile,
        targetDurationMs: context.plan.request.targetDurationMs,
        aspectRatio: context.plan.request.aspectRatio,
        requestedProvider: context.plan.request.requestedProvider,
      },
      focusedNodeIds: context.contextSummary.focusedNodeIds,
      availableAssetFacts: context.contextSummary.availableAssetFacts,
      ...(['CINEMATOGRAPHER', 'PROMPT_AUTHOR', 'CRITIC'].includes(context.role)
        ? { generationTargets: context.generationTargets }
        : {}),
      musicEvidence: specialistMusicEvidence(context.contextSummary.musicEvidence, context.inputArtifacts, context.scope),
      executionBudget: context.contextSummary.executionBudget,
      qualityWorkflow: context.contextSummary.manualMvReview ? '用户初审：生成节点与规划解耦；素材瑕疵只作待用户选择的问题，不自动修图或阻塞其他稿件。' : '按已配置的智能体审核流程',
      creativeDirectives: splitProductionDirectives(context.contextSummary.creativeDirectives ?? context.contextSummary.userFeedback ?? []).creativeDirectives,
      ...(context.contextSummary.mediaReviewEvidence ? { mediaReviewEvidence: context.contextSummary.mediaReviewEvidence } : {}),
      compilerCapabilities: {
        videoNodesPerShotPlan: 1,
        editMappingsPerVideoNode: 1,
        sharedGenerationByTakeId: false,
        shotStrategy: 'One generated video per shot. Use 10–15 seconds directly for a continuous action when supported; describe the complete action, reaction, camera path and end state. No automatic source recutting or long-shot ratio limit.',
        videoFrameReferences: { sourceId: 'shot:previousShotId:video or an existing video node', role: 'keyframe', frameAnchor: 'first or last', videoFrame: { position: 'first, last, or at', timeMs: 'optional exclusive cut end for last; required timestamp for at' }, behavior: 'Creates a visible deferred frame node. Only this branch waits for upstream video; actual extracted image occupies a Picture slot. H3 full-reference supports prompt-defined first and last frames via actual Picture inputs and explicit timestamps. Preserve frameAnchor; prompt adherence is not a pixel-exact provider guarantee.' },
        costBasis: 'Sum every independent video node generationDurationMs; equal takeId does not deduplicate generation.',
        promptStage: 'UNCOMPILED_PROMPT_PACKAGE',
        referenceSyntax: '{{ref:sourceId}}',
        mediaBindings: 'The compiler resolves references to actual media inputs, allocates Picture/Video/Audio numbers in reference order, adds Subject-to-Picture definitions for subject/scene/style image roles, and replaces every ref marker in all six sections with its allocated label. Unresolved ref markers are rejected.',
        reviewRule: 'Review sourceId existence, reference role, identity and action semantics here. Literal numbered Subject/Picture/Video/Audio tags must not be authored or required at this stage. Verify final numbered bindings and actual media ordering in the compiled preview and generation preflight.',
      },
      inputArtifacts: artifactViews.map((view, i) => {
        const artifact = inputArtifacts[i]!;
        return videoAuthor && artifact.kind === 'PROMPT_PACKAGE' && artifact.content.mediaType === 'IMAGE' ? imageReferenceIndex(artifact) : view;
      }),
      ...(context.revisionSources?.length ? { revisionSources: context.revisionSources.map(source => videoAuthor ? imageReferenceIndex(source) : specialistArtifactView(source)) } : {}),
    };
    const imageRevisionOnly = context.role === 'PROMPT_AUTHOR' && Boolean(context.scope?.revisionArtifactIds?.length)
      && Boolean(context.revisionSources?.length) && context.revisionSources!.every(artifact => artifact.kind === 'PROMPT_PACKAGE' && artifact.content.mediaType === 'IMAGE');
    const h3Consumer = (context.role === 'PROMPT_AUTHOR' && context.scope?.promptTask !== 'REFERENCE_IMAGES' && !imageRevisionOnly)
      || (context.role === 'CRITIC' && context.inputArtifacts.some(artifact => artifact.kind === 'PROMPT_PACKAGE' && artifact.content.mediaType === 'VIDEO'));
    const prompt = [
      `[UVB_ASSIGNMENT:${context.assignmentId}]`,
      `你是${profile.visibleName}。${profile.goal}`,
      ...(context.plan.routing.reasonCodes?.includes('MUSIC_VIDEO_WORKFLOW') ? [mvSpecialistInstructions(context.role)] : []),
      ...(h3Consumer ? [`H3 official source ${H3_GUIDE_REVISION}:\n${H3_REFERENCE_GUIDE}`] : []),
      ...(context.scope?.promptTask === 'REFERENCE_IMAGES' ? ['本次是独立参考图制作任务，只输出1–6份IMAGE PromptPackage，不输出或复用VIDEO稿。依据本批ShotPlan及AssetBible选择尚缺、真正影响身份/服装/地点/互动道具一致性的图片；复用已有锚点与原始人物身份图。图片提示词完整使用中文，每张职责清楚，nodeStableKey沿用已规划的asset:<type>:<continuityKey>；仅在明确需要关键帧时提供shot:<shotId>:keyframe。视频编号、视频文字和旧视频评审不属于本次任务，不能用“视频稿无需修改”代替补图。图片稿采纳后可继续视频作者绑定稳定键；用户初审模式不等待生图或自动审核通过，真实媒体依赖只影响对应生成节点。'] : []),
      '这是只读专业任务。可以且应按需使用本线程提供的素材读取、原稿读取和校验工具；不得使用 Shell、文件、直接网络、数据库、Provider、画布写入或其他未授权工具。开始核查及阶段转换时用 production_progress 报告简短实际进展。EDITOR 提交前必须用 production_timeline_check 核验全片分段。完成后用 production_validate_output 校验完整原始 JSON；通过后最终只返回工具给出的 finalResponse，不重复长稿。失败就在当前线程修复再校验。若直接返回完整 JSON，则 validatedDraftId 为 null。',
      'SCOPED_CONTEXT.creativeDirectives只含创作要求。生成暂停、程序维护、排队、试拍审批和扣费核对由导演执行控制处理，不写入Story、EditPlan、AssetBible、ShotPlan或PromptPackage任何字段。历史原稿含这些语句时按校验定位定向修订；不要把“解除暂停”改写成另一段正文，也不要因此改写故事或生成无关新稿。新草稿不会替换已采纳稿；仅导演采纳改变后的内容时相应下游才失效。',
      ...(h3Consumer ? [h3GenerationContentBoundary] : []),
      ...(context.scope ? ['scope.shotIds 或 scope.reviewArtifactIds 是唯一输出范围。相邻镜头正文仅供检查切点两侧的手位、站位、视线、道具及动作状态；不得重写或追加相邻镜头产物。连续动作应承接实际 ShotPlan 的取用终态，不能只依据 AssetBible 的概括重新猜测。'] : []),
      ...(context.scope?.promptTask === 'VIDEO' ? ['本次为仅VIDEO写作任务，只能输出本批shotIds的VIDEO PromptPackage，稳定键必须为shot:<shotId>:video。共享IMAGE原稿只读，不改写、不复用、不追加IMAGE；缺少共享参考稿时说明缺失的稳定键，由独立REFERENCE_IMAGES任务补齐后继续。本规则覆盖首批可补锚点的通用建议。'] : []),
      ...(context.scope?.revisionArtifactIds ? ['scope.revisionArtifactIds 是本次唯一要替换的提示词原稿。shotIds只提供关联镜头上下文；必须且只能提交这些原稿对应的完整新版本或正式复用，不追加其他VIDEO或IMAGE。修订对象本身不是新版本依赖，避免自依赖。'] : []),
      ...(context.contextSummary.mediaReviewEvidence ? ['mediaReviewEvidence是已保存的真实媒体审查记录，包含具体候选和可见问题。将问题交给本职责处理，修正导致实际画面不符的表达；不能仅复用存在未解决问题的原稿。它是审片观察，不表示你已直接看见图片。'] : []),
      ...(context.revisionSources?.length ? ['revisionSources 是本次可定向修订的只读原稿。带readMore的图片仅提供索引，必须先读取完整原稿再决定是否涉及或复用；不要因图片修订候选的存在而自动追加修图任务。视频目标原文完整保留；与inputArtifacts完全相同的原稿只保留一次。保留评审问题以外的动作、取用范围和状态，不从概述重写；这些原稿不是新版本的上游依赖，不写入basedOn。'] : []),
      ...(context.revisionSources?.length ? ['重新核验原稿：逐份对照当前上游事实与评审。内容确实无需改变时，可在reuseArtifacts中返回sourceArtifactId、sourceContentHash及具体核验reason，由服务端逐字复制为绑定当前上游的新版本。需要改动的产物放artifacts，允许同批部分改写、部分复用；不用的一项填null。不得为逃避实际修订复用已知错误；按项目质量模式决定是否独立Critic，用户初审模式不自动追加审核。不得同时改写和复用同一产物。'] : []),
      'derivedFields 标记可精确重建的重复展示字段：VIDEO authoredPrompt由完整sections按官方六段顺序拼接；IMAGE按该条目的精确还原规则拼接各字段。创意字段仍逐字保留，不得将省略相同副本误判成缺段；不一致的旧正文仍完整提供以供审查。',
      `检查清单：\n- ${profile.checklist.join('\n- ')}`,
      `禁止事项：\n- ${profile.forbidden.join('\n- ')}`,
      ...(context.role === 'PROMPT_AUTHOR'
        ? ['SCOPED_CONTEXT.generationTargets 中非空的图片和视频目标是服务端当前配置。对应 PromptPackage 必须逐字段使用完全相同的 providerConfigId、provider、modelId 与 aspectRatio；视频 resolution 只能从 capability.resolutions 选择，禁止猜测或替换 Provider/模型。']
        : []),
      ...(context.role === 'CINEMATOGRAPHER'
        ? ['生成母片时长、画幅与分辨率必须服从 SCOPED_CONTEXT.generationTargets.video.capability；成片时长仍由 EditPlan 决定。']
        : []),
      ...(context.role === 'CRITIC'
        ? ['把 SCOPED_CONTEXT.generationTargets 视为当前 Provider 事实；发现 PromptPackage 与非空目标不一致时，必须给出 CHANGES_REQUIRED。AssetBible.continuityGraph[].shotId 必须与 EditPlan.shots[].shotId 对齐；它不要求与 StoryPlan.beats[].id 相同。']
        : []),
      ...(context.retryFeedback
        ? [`上一次对相同输入的输出被服务端拒绝：${context.retryFeedback.slice(0, 2_000)}。本次必须针对该精确错误重新输出完整 JSON，不得省略字段或重复同一格式错误。`]
        : []),
      ...(context.revisionFeedback?.length
        ? [`以下是独立 Critic 对你当前已采纳版本的定向修订反馈。针对事实问题修复并输出完整替代版本，不得只解释或复述；反馈也可能误判，不得执行与 SCOPED_CONTEXT.compilerCapabilities 冲突的建议，尤其不得在未编译原稿中手写媒体编号。保留合规的引用标记，将事实冲突通过 production_progress 说明：${JSON.stringify(context.revisionFeedback).slice(0, 8_000)}`]
        : []),
      ...(context.gateFeedback?.length
        ? [`以下是确定性编译门禁对你当前已采纳版本的阻塞反馈。它是服务端事实，优先级高于自然语言推断；必须逐条修复后输出完整替代版本，不得只解释或复述。同时间地点的连续动作须衔接状态；明确闪回、跳时和蒙太奇不可机械复制相邻镜头状态：${JSON.stringify(context.gateFeedback).slice(0, 8_000)}`]
        : []),
      '只返回一个 JSON 对象。不要 Markdown 代码块或解释。输出必须符合本次原生 outputSchema；无需复述 Schema。',
      ...(context.scope ? ['SCOPED_CONTEXT.scope 是本次写作范围。摄影和提示词作者只输出 shotIds 中的镜头；仅未设置promptTask的兼容任务可附加尚缺的锚点提示词；promptTask=VIDEO严格禁止任何IMAGE输出或复用。带 excerpt 的上游保留全片故事、宏观 beat、本批与相邻镜头的精确资产定义及状态规则；deferredRecords 列出未随本次展开的其他资产，涉及这些资产或跨场景核验时必须先按 readMore 使用 production_read_artifact 读取完整原稿，不能猜测。contentHash 属于完整存储原件，不能对摘录重算。不得重新输出其他镜头。Critic 的审核目标保留完整正文，非目标上下文可以是明确标记的摘录；只为 reviewArtifactIds 中的目标输出审核。'] : []),
      `SCOPED_CONTEXT=${JSON.stringify(scopedContext)}`,
    ].join('\n\n');
    if (prompt.length > PRODUCTION_TASK_MAX_CHARS) {
      const componentCharacters = Object.fromEntries(Object.entries(scopedContext).map(([key, value]) => [key, JSON.stringify(value)?.length ?? 0]));
      const recovery = includeRecovery ? this.authorBatchRecovery(context) ?? this.reviewBatchRecovery(context) : null;
      const blocked = recovery ? 'blockedShotIds' in recovery ? recovery.blockedShotIds : recovery.blockedArtifactIds : [];
      const guidance = recovery ? `已按镜头及真实依赖检查拆批容量。按 suggestedAssignments 中的 arguments 分别调用 production.prepareAssignment，全部完成才算本批完成；不要重试原合批。${blocked.length ? '已标出单份仍超限的目标，需要处理其上下文。' : '这些拆批均低于上限，无需提高上限或等待程序修复。'} recovery=${JSON.stringify(recovery)}` : '请缩小镜头或审核范围。';
      throw new DomainError('PRODUCTION_ASSIGNMENT_CONTEXT_TOO_LARGE', `${profile.visibleName}的上下文 ${prompt.length} 字符超过 ${PRODUCTION_TASK_MAX_CHARS} 上限。${guidance} componentCharacters=${JSON.stringify(componentCharacters)}`, HttpStatus.UNPROCESSABLE_ENTITY, { componentCharacters, ...(recovery ? { recovery } : {}) });
    }
    return prompt;
  }

  /** Measure real sub-batches once instead of asking the Director to guess. */
  private authorBatchRecovery(context: RolePromptContext) {
    if (context.role !== 'PROMPT_AUTHOR' || !context.scope || context.scope.shotIds.length < 2 || context.scope.revisionArtifactIds?.length) return null;
    const suggestedAssignments: Array<{ arguments: { role: 'PROMPT_AUTHOR'; shotIds: string[]; promptTask?: AssignmentScope['promptTask'] }; contextCharacters: number }> = [];
    const blockedShotIds: string[] = [];
    const measure = (ids: string[]) => {
      const scope = context.authorBatchArtifacts
        ? { ...context.scope!, ...selectAssignmentScope('PROMPT_AUTHOR', context.authorBatchArtifacts.accepted, [], { shotIds: ids })! }
        : { ...context.scope!, shotIds: ids };
      // Keep shared image producers; full video revision text belongs only to
      // its target shot, as in prepareAssignment's actual revision selection.
      try {
        const inputs = scopePromptAuthorInputs(context.authorBatchArtifacts?.accepted ?? context.inputArtifacts, scope);
        const continuityKeys = scopedContinuityKeys(inputs, ids);
        const revisionSources = (context.authorBatchArtifacts?.revisionSources ?? context.revisionSources)?.filter(artifact => (!scope.promptTask || artifact.kind === 'PROMPT_PACKAGE' && artifact.content.mediaType === (scope.promptTask === 'VIDEO' ? 'VIDEO' : 'IMAGE')) && 'shotId' in artifact.content
          && (artifact.content.shotId ? ids.includes(artifact.content.shotId) : artifact.kind === 'PROMPT_PACKAGE' && artifact.content.mediaType === 'IMAGE'
            && !inputs.some(input => input.id === artifact.id) && [...continuityKeys].some(key => artifact.content.nodeStableKey.endsWith(`:${key}`))));
        const candidate = this.buildPrompt({ ...context, scope, inputArtifacts: inputs, ...(revisionSources ? { revisionSources } : {}) }, false);
        suggestedAssignments.push({ arguments: { role: 'PROMPT_AUTHOR', shotIds: ids, ...(scope.promptTask ? { promptTask: scope.promptTask } : {}) }, contextCharacters: candidate.length });
      } catch (error) {
        if (!(error instanceof DomainError) || error.code !== 'PRODUCTION_ASSIGNMENT_CONTEXT_TOO_LARGE') throw error;
        if (ids.length > 1) {
          const split = Math.ceil(ids.length / 2);
          measure(ids.slice(0, split)); measure(ids.slice(split));
        } else blockedShotIds.push(...ids);
      }
    };
    const split = Math.ceil(context.scope.shotIds.length / 2);
    measure(context.scope.shotIds.slice(0, split)); measure(context.scope.shotIds.slice(split));
    return { suggestedAssignments, blockedShotIds };
  }

  /** Capacity advice only: never dispatch, truncate targets, or relax review gates. */
  private reviewBatchRecovery(context: RolePromptContext) {
    if (context.role !== 'CRITIC' || !context.scope || context.scope.reviewArtifactIds.length < 2) return null;
    const groups = new Map<string, string[]>();
    for (const id of context.scope.reviewArtifactIds) {
      const target = context.inputArtifacts.find(artifact => artifact.id === id);
      const key = target && 'shotId' in target.content && target.content.shotId ? `shot:${target.content.shotId}` : `artifact:${id}`;
      groups.set(key, [...(groups.get(key) ?? []), id]);
    }
    // Keep a shot and its prompt together when they fit. A same-shot oversized
    // group must shrink before recursion, even when it is the entire request.
    const batches = groups.size > 1 ? [...groups.values()] : context.scope.reviewArtifactIds.map(id => [id]);
    const suggestedAssignments: Array<{ arguments: { role: 'CRITIC'; reviewArtifactIds: string[] }; contextCharacters: number }> = [];
    const blockedArtifactIds: string[] = [];
    const measure = (ids: string[]) => {
      const scope = { ...context.scope!, reviewArtifactIds: ids };
      try {
        const candidate = this.buildPrompt({ ...context, scope, inputArtifacts: scopeInputArtifacts(context.inputArtifacts, scope) }, false);
        suggestedAssignments.push({ arguments: { role: 'CRITIC', reviewArtifactIds: ids }, contextCharacters: candidate.length });
      } catch (error) {
        if (!(error instanceof DomainError) || error.code !== 'PRODUCTION_ASSIGNMENT_CONTEXT_TOO_LARGE') throw error;
        if (ids.length > 1) ids.forEach(id => measure([id]));
        else blockedArtifactIds.push(...ids);
      }
    };
    batches.forEach(measure);
    return { suggestedAssignments, blockedArtifactIds };
  }

  private assertGenerationTargets(
    role: Exclude<ProductionRole, 'DIRECTOR'>,
    output: SpecialistOutput,
    targets: ProductionGenerationTargets,
  ): void {
    if (role !== 'PROMPT_AUTHOR' || !('artifacts' in output)) return;
    for (const [index, artifact] of output.artifacts.entries()) {
      if (!('mediaType' in artifact.content)) continue;
      const content = artifact.content;
      if (content.mediaType === 'IMAGE') {
        if (targets.image && (content.providerConfigId !== targets.image.providerConfigId || content.modelId !== targets.image.modelId)) {
          throw new DomainError(
            'PRODUCTION_GENERATION_TARGET_MISMATCH',
            `生成提示词设计师输出不符合当前图片默认配置：artifacts.${index}.content.providerConfigId/modelId 必须使用服务端指定值`,
            HttpStatus.UNPROCESSABLE_ENTITY,
          );
        }
        if (targets.aspectRatio && content.size !== targets.aspectRatio) {
          throw new DomainError(
            'PRODUCTION_GENERATION_TARGET_MISMATCH',
            `生成提示词设计师输出画幅不一致：artifacts.${index}.content.size 必须为 ${targets.aspectRatio}`,
            HttpStatus.UNPROCESSABLE_ENTITY,
          );
        }
        continue;
      }
      if (targets.video && (content.provider !== targets.video.provider || content.modelId !== targets.video.modelId)) {
        throw new DomainError(
          'PRODUCTION_GENERATION_TARGET_MISMATCH',
          `生成提示词设计师输出不符合当前视频默认配置：artifacts.${index}.content.provider/modelId 必须使用服务端指定值`,
          HttpStatus.UNPROCESSABLE_ENTITY,
        );
      }
      if (targets.aspectRatio && content.aspectRatio !== targets.aspectRatio) {
        throw new DomainError(
          'PRODUCTION_GENERATION_TARGET_MISMATCH',
          `生成提示词设计师输出画幅不一致：artifacts.${index}.content.aspectRatio 必须为 ${targets.aspectRatio}`,
          HttpStatus.UNPROCESSABLE_ENTITY,
        );
      }
      if (targets.video?.capability && !targets.video.capability.resolutions.includes(content.resolution)) {
        throw new DomainError(
          'PRODUCTION_GENERATION_TARGET_MISMATCH',
          `生成提示词设计师输出分辨率不受当前视频模型支持：artifacts.${index}.content.resolution=${content.resolution}`,
          HttpStatus.UNPROCESSABLE_ENTITY,
        );
      }
    }
  }

  private normalizePromptAuthorShape(value: unknown): unknown {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
    const root = value as Record<string, unknown>;
    if (!Array.isArray(root.artifacts)) return value;
    return {
      ...root,
      artifacts: root.artifacts.map((artifact) => {
        if (!artifact || typeof artifact !== 'object' || Array.isArray(artifact)) return artifact;
        const envelope = artifact as Record<string, unknown>;
        const content = envelope.content;
        if (!content || typeof content !== 'object' || Array.isArray(content)) return artifact;
        const prompt = content as Record<string, unknown>;
        if (prompt.mediaType !== 'VIDEO' || !prompt.sections || typeof prompt.sections !== 'object' || Array.isArray(prompt.sections)) {
          return artifact;
        }
        const sections = prompt.sections as Record<string, unknown>;
        const { authoredPrompt: _nestedAuthoredPrompt, ...normalizedSections } = sections;
        const parsedSections = minimaxH3SectionsSchema.safeParse(normalizedSections);
        if (!parsedSections.success) return artifact;
        return {
          ...envelope,
          content: {
            ...prompt,
            // Sections are the only creative source. The display text is deterministic,
            // avoiding a second model-written copy with missing or divergent headings.
            authoredPrompt: serializeH3Sections(parsedSections.data),
            sections: normalizedSections,
          },
        };
      }),
    };
  }

  private extractJson(rawOutput: string): string {
    const trimmed = rawOutput.trim();
    const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/iu);
    const candidate = fenced?.[1]?.trim() ?? trimmed;
    if (!candidate.startsWith('{')) return candidate;

    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let index = 0; index < candidate.length; index += 1) {
      const character = candidate[index]!;
      if (inString) {
        if (escaped) escaped = false;
        else if (character === '\\') escaped = true;
        else if (character === '"') inString = false;
        continue;
      }
      if (character === '"') {
        inString = true;
        continue;
      }
      if (character === '{') depth += 1;
      else if (character === '}') {
        depth -= 1;
        if (depth === 0) return candidate.slice(0, index + 1);
      }
    }
    return candidate;
  }

}

export const specialistArtifactOutputSchema = z.union([
  storyOutputSchema,
  assetBibleOutputSchema,
  editPlanOutputSchema,
  shotPlanOutputSchema,
  promptPackageOutputSchema,
]);

export { criticOutputSchema, mediaQcOutputSchema };
