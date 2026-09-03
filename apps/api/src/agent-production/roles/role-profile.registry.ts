import { HttpStatus, Injectable } from '@nestjs/common';
import {
  assetBibleV1Schema,
  editPlanV1Schema,
  promptPackageV1Schema,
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
      Object.entries(normalized.properties as Record<string, unknown>)
        .filter(([key]) => required.has(key)),
    );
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

const assetBibleOutputSchema = z.object({
  artifacts: z.array(z.object({ content: assetBibleV1Schema }).strict()).length(1),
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
  assignmentId: string;
  role: Exclude<ProductionRole, 'DIRECTOR'>;
  plan: ProductionPlanV1;
  inputArtifacts: ProductionArtifactV1[];
  contextSummary: {
    focusedNodeIds: string[];
    availableAssetFacts: Array<{ id: string; name: string; kind: string; imageAnalysis?: string }>;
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
    forbidden: ['写画布或调用任何工具', '输出 StoryPlan 之外的制片资料', '把未确认假设写成用户事实'],
  },
  CONTINUITY_DESIGNER: {
    role: 'CONTINUITY_DESIGNER', visibleName: '连续性设计师', version: 'continuity-designer.v2', outputKind: 'ASSET_BIBLE', inputKinds: ['STORY', 'EDIT_PLAN'], maxAttempts: 2,
    outputSchema: assetBibleOutputSchema,
    goal: '在全片剪辑槽位确定后，建立人物、穿搭、地点、剧情道具、参考职责和逐镜连续性图，只规划真正会影响跨镜一致性的锚点。',
    checklist: ['continuityKey 全局唯一', 'continuityGraph[].shotId 必须逐一使用 EditPlan.shots[].shotId，不得自创缩写', 'costumes[].sceneIds 与 props[].sceneIds 必须逐字使用 locations[].sceneLocationId，不得使用自创的场景简称', '已有身份素材时不重复要求基础人物三视图', 'referenceAssignments 只绑定 availableAssetFacts 中真实素材或 focusedNodeIds 中现有节点；生成锚点不伪装成 ASSET', '状态道具具备状态 0/1、触发动作、固定结构和尺度', '每个镜头只引用实际消费的锚点'],
    forbidden: ['写画布或调用任何工具', '把纯布景物件全部升级为独立道具', '让非 style 参考改变画风'],
  },
  EDITOR: {
    role: 'EDITOR', visibleName: '剪辑与节奏设计师', version: 'editor-rhythm.v1', outputKind: 'EDIT_PLAN', inputKinds: ['STORY'], maxAttempts: 2,
    outputSchema: editPlanOutputSchema,
    goal: '把故事、平台和总时长转成精确覆盖全片的整数毫秒节拍图与镜头槽位。',
    checklist: ['beats 和成片 shots 都从 0 连续覆盖总时长', '无空档、重叠或浮点累积', '每个成片镜头时长有进入、退出与持续理由；允许短于 5 秒', '节奏有变化且不机械统一为 15 秒', '模型内声音与后期母版职责明确'],
    forbidden: ['写画布或调用任何工具', '改变已批准故事事实', '用浮点秒作为内部时间基准'],
  },
  CINEMATOGRAPHER: {
    role: 'CINEMATOGRAPHER', visibleName: '摄影与场面调度', version: 'cinematographer.v2', outputKind: 'SHOT_PLAN', inputKinds: ['STORY', 'ASSET_BIBLE', 'EDIT_PLAN'], maxAttempts: 2,
    outputSchema: shotPlanOutputSchema,
    goal: '逐镜把成片剪辑槽位映射为 5–15 秒生成母片，定义取用区间、0 秒调度、连续动作预算、单一主运镜、表演、声音和可衔接的稳定终态。',
    checklist: ['editRange/editDurationMs 精确匹配 EditPlan；成片镜头允许短于 5 秒', 'locationId、startState.locationId 与 endState.locationId 必须逐字使用 AssetBible.locations[].sceneLocationId，不得使用 locations[].id 或 continuityKey', 'generationDurationMs 为 5–15 秒整数秒，sourceRange 位于母片内且长度等于 editDurationMs', 'generationTiming 从 0 连续覆盖完整生成母片；未取用尾部保持可剪辑稳定状态', '一个主运镜或明确固定机位', 'START_STATE 的 characterStates、propStates 与 screenDirection 必须逐字复制上一枚相邻镜头 END_STATE，新动作从本镜 generationTiming 开始后发生', '成片取用区间末尾 400–1000ms 保持稳定终态', 'camera.preview 只在复杂运镜确有必要时启用'],
    forbidden: ['写画布或调用任何工具', '发明新故事事实', '为静态参考承诺严格首帧或尾帧能力'],
  },
  PROMPT_AUTHOR: {
    role: 'PROMPT_AUTHOR', visibleName: '生成提示词设计师', version: 'prompt-author.v2', outputKind: 'PROMPT_PACKAGE', inputKinds: ['STORY', 'ASSET_BIBLE', 'EDIT_PLAN', 'SHOT_PLAN'], maxAttempts: 2,
    outputSchema: promptPackageOutputSchema,
    goal: '把已批准制片事实转成结构化图片或视频 PromptPackage；只填写 authored 字段和引用职责，不手工决定最终媒体槽位。',
    checklist: ['图片描述画面、主体、构图、镜头、光色与约束，不发明视频动作', 'H3 视频严格包含六段；VIDEO content.authoredPrompt 与 content.sections 是同级字段，authoredPrompt 绝不能放进 sections', '视频 generationDurationMs 与 ShotPlan 生成母片精确一致，并覆盖完整 generationTiming；retention_analysis 区分成片时间与 sourceRange 对应的母片时间，不得把取用偏移写反', 'references 只列真正会成为媒体输入的来源；逻辑连续性事实写入 authored 字段，不伪装成素材', '真实素材仅使用 sourceKind=ASSET 且 sourceId 必须来自 availableAssetFacts.id；计划内锚点/关键帧使用 sourceKind=CANVAS_NODE 与稳定键', '视频关键帧引用固定为 CANVAS_NODE + shot:<shotId>:keyframe；生成锚点仅在 AssetBible 要求建立时使用 asset:character|costume|location|prop:<continuityKey>', 'nodeStableKey 使用 asset:<type>:<continuityKey> 或 shot:<shotId>:keyframe/video', 'Provider、模型、画幅、分辨率、生成时长与数量明确'],
    forbidden: ['写画布或调用任何工具', '改变故事、资产或镜头事实', '填写 targetToken、{{node:...}} 或 <Subject/Picture/Video/Audio N>；这些绑定由编译器生成', '把静态图声明成模型保证的首帧或尾帧', '伪造 Provider 能力'],
  },
  CRITIC: {
    role: 'CRITIC', visibleName: '独立制片质检', version: 'independent-critic.v1', outputKind: null, inputKinds: ['STORY', 'ASSET_BIBLE', 'EDIT_PLAN', 'SHOT_PLAN', 'PROMPT_PACKAGE'], maxAttempts: 2,
    outputSchema: criticOutputSchema,
    goal: '独立检查指定 Artifact 的故事、资产、节奏、镜头、提示词或最终预检质量，并把每个问题绑定到明确字段路径。',
    checklist: ['只评审 assignment 指定的 Artifact', '问题分级准确', 'AssetBible 的 costume/prop sceneIds 必须引用 locations[].sceneLocationId', 'Prompt references 必须是实际素材、现有/计划内节点或真实 Artifact，不能把 continuityKey 当作素材 ID', '视频 retention_analysis 必须正确表达 editRange 到 sourceRange 的时间偏移', 'CHANGES_REQUIRED 至少含一个 Blocker 或 Major', 'PASS 不带问题', '建议可由作者角色直接执行'],
    forbidden: ['写画布或调用任何工具', '修改或替代目标 Artifact', '评审自己创建的 Artifact', '用泛泛审美意见冒充结构问题'],
  },
  MEDIA_QC: {
    role: 'MEDIA_QC', visibleName: '真实产物质检', version: 'media-qc.v1', outputKind: null, inputKinds: ['PROMPT_PACKAGE'], maxAttempts: 2,
    outputSchema: mediaQcOutputSchema,
    goal: '只读检查已生成图片或视频的可见结果，区分通过、人工复核和建议重生。',
    checklist: ['观察必须来自实际可读媒体', '建议绑定具体节点', '涉及重生时明确范围但不直接执行'],
    forbidden: ['写画布或调用任何工具', '自动重新生成并产生费用', '把未实际读取的媒体声明为已检查'],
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
    if (generationTargets) this.assertGenerationTargets(role, parsed.data, generationTargets);
    return parsed.data;
  }

  outputJsonSchema(
    role: Exclude<ProductionRole, 'DIRECTOR'>,
    generationTargets?: ProductionGenerationTargets,
  ): Record<string, unknown> {
    const normalized = normalizeProviderJsonSchema(z.toJSONSchema(this.get(role).outputSchema));
    return (role === 'PROMPT_AUTHOR' && generationTargets
      ? constrainPromptPackageJsonSchema(normalized, generationTargets)
      : normalized) as Record<string, unknown>;
  }

  buildPrompt(context: RolePromptContext): string {
    const profile = this.get(context.role);
    const outputSchema = this.outputJsonSchema(context.role, context.generationTargets);
    const scopedContext = {
      userRequest: context.plan.request.originalPrompt,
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
      inputArtifacts: context.inputArtifacts.map((artifact) => ({
        id: artifact.id,
        kind: artifact.kind,
        contentHash: artifact.contentHash,
        content: artifact.content,
      })),
    };
    const prompt = [
      `[UVB_ASSIGNMENT:${context.assignmentId}]`,
      `你是${profile.visibleName}。${profile.goal}`,
      '这是只读任务。不得使用 Shell、文件、网络、数据库、Provider、画布工具或任何其他工具。',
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
        ? [`以下是独立 Critic 对你当前已采纳版本的定向修订反馈。必须逐条修复后输出完整替代版本，不得只解释或复述；没有把握时以 suggestedFix 和 targetPath 为准：${JSON.stringify(context.revisionFeedback).slice(0, 8_000)}`]
        : []),
      ...(context.gateFeedback?.length
        ? [`以下是确定性编译门禁对你当前已采纳版本的阻塞反馈。它是服务端事实，优先级高于自然语言推断；必须逐条修复后输出完整替代版本，不得只解释或复述。跨镜连续状态必须让后一镜 START_STATE 中对应 state 字符串与前一镜 END_STATE 完全一致：${JSON.stringify(context.gateFeedback).slice(0, 8_000)}`]
        : []),
      '只返回一个 JSON 对象。不要 Markdown 代码块，不要解释、前言、结尾或隐藏思维过程。字段必须严格匹配下面的 JSON Schema，未知字段会被拒绝。',
      `OUTPUT_JSON_SCHEMA=${JSON.stringify(outputSchema)}`,
      `SCOPED_CONTEXT=${JSON.stringify(scopedContext)}`,
    ].join('\n\n');
    if (prompt.length > 40_000) {
      throw new DomainError('PRODUCTION_ASSIGNMENT_CONTEXT_TOO_LARGE', `${profile.visibleName}的最小上下文仍超过 40000 字符`, HttpStatus.UNPROCESSABLE_ENTITY);
    }
    return prompt;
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
        if (!Object.hasOwn(sections, 'authoredPrompt')) return artifact;
        const { authoredPrompt: nestedAuthoredPrompt, ...normalizedSections } = sections;
        return {
          ...envelope,
          content: {
            ...prompt,
            ...(typeof prompt.authoredPrompt === 'string'
              ? {}
              : { authoredPrompt: nestedAuthoredPrompt }),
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
