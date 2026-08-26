import { z } from 'zod';

export const deepseekModelSchema = z.enum(['deepseek-v4-flash', 'deepseek-v4-pro']);
export type DeepseekModel = z.infer<typeof deepseekModelSchema>;

export const videoProviderSchema = z.enum(['comfyui', 'libtv']);
export type VideoProvider = z.infer<typeof videoProviderSchema>;
export const libTvModelSchema = z.enum(['seedance-2.5', 'wan-3.0']);
export type LibTvModel = z.infer<typeof libTvModelSchema>;

export const assetKindSchema = z.enum(['image', 'audio', 'video']);
export type AssetKind = z.infer<typeof assetKindSchema>;

export const idSchema = z.string().min(1).max(128);
export const emailSchema = z.string().trim().toLowerCase().email().max(191);

export const apiErrorSchema = z.object({
  code: z.string(),
  message: z.string(),
  details: z.unknown().optional(),
  requestId: z.string(),
});
export type ApiError = z.infer<typeof apiErrorSchema>;

export const registerInputSchema = z.object({
  email: emailSchema,
  displayName: z.string().trim().min(1).max(100),
  password: z.string().min(8).max(128),
});
export type RegisterInput = z.infer<typeof registerInputSchema>;

export const loginInputSchema = z.object({
  email: emailSchema,
  password: z.string().min(1).max(128),
});
export type LoginInput = z.infer<typeof loginInputSchema>;

export const userSchema = z.object({
  id: idSchema,
  email: emailSchema,
  displayName: z.string(),
  createdAt: z.string(),
});
export type CurrentUser = z.infer<typeof userSchema>;

export const authResponseSchema = z.object({
  accessToken: z.string(),
  user: userSchema,
});
export type AuthResponse = z.infer<typeof authResponseSchema>;

const positionSchema = z.object({ x: z.number(), y: z.number() });
export const richTextContentSchema = z.object({
  html: z.string().max(80_000),
  template: z.string().max(20_000),
  mentions: z.array(idSchema).max(100),
});
export type RichTextContent = z.infer<typeof richTextContentSchema>;

const baseNode = {
  id: z.string().min(1).max(128),
  name: z.string().min(1).max(120),
  position: positionSchema,
  groupId: idSchema.optional(),
  disabled: z.boolean().optional(),
};

export const canvasNodeSchema = z.discriminatedUnion('type', [
  z.object({ ...baseNode, type: z.literal('input.text'), config: z.object({ text: z.string().max(20_000), content: richTextContentSchema.optional() }) }),
  z.object({ ...baseNode, type: z.literal('asset.reference'), config: z.object({ assetIds: z.array(z.string()).max(16), content: richTextContentSchema.optional() }) }),
  z.object({
    ...baseNode,
    type: z.literal('generate.text'),
    config: z.object({
      model: deepseekModelSchema,
      prompt: z.string().max(20_000),
      systemPrompt: z.string().max(20_000).optional(),
      content: richTextContentSchema.optional(),
    }),
  }),
  z.object({
    ...baseNode,
    type: z.literal('generate.image'),
    config: z.object({
      prompt: z.string().max(20_000),
      size: z.enum(['auto', '1:1', '3:2', '2:3', '4:3', '3:4', '5:4', '4:5', '16:9', '9:16', '2:1', '1:2', '21:9', '9:21']).default('1:1'),
      resolution: z.enum(['1k', '2k', '4k']).default('1k'),
      imageAssetIds: z.array(z.string()).max(16).default([]),
      content: richTextContentSchema.optional(),
    }),
  }),
  z.object({
    ...baseNode,
    type: z.literal('skill.prompt'),
    config: z.object({ skillVersionId: z.string().min(1), input: z.string().max(20_000).default(''), content: richTextContentSchema.optional() }),
  }),
  z.object({ ...baseNode, type: z.literal('output'), config: z.object({ content: richTextContentSchema.optional() }) }),
  z.object({
    ...baseNode,
    type: z.literal('generate.video'),
    config: z.object({
      prompt: z.string().max(20_000).default(''),
      content: richTextContentSchema.optional(),
      provider: videoProviderSchema.default('libtv'),
      comfyUiConfigId: idSchema.optional(),
      libtvModel: libTvModelSchema.default('seedance-2.5'),
    }),
  }),
]);
export type CanvasNode = z.infer<typeof canvasNodeSchema>;

export const canvasEdgeSchema = z.object({
  id: z.string().min(1).max(128),
  source: z.string().min(1).max(128),
  target: z.string().min(1).max(128),
});
export type CanvasEdge = z.infer<typeof canvasEdgeSchema>;

export const canvasGroupSchema = z.object({
  id: idSchema,
  name: z.string().trim().min(1).max(120),
  position: positionSchema,
  width: z.number().min(240).max(8_000),
  height: z.number().min(140).max(8_000),
});
export type CanvasGroup = z.infer<typeof canvasGroupSchema>;

export const canvasGraphSchema = z.object({
  nodes: z.array(canvasNodeSchema).max(500),
  edges: z.array(canvasEdgeSchema).max(2_000),
  groups: z.array(canvasGroupSchema).max(100).optional(),
  viewport: z.object({ x: z.number(), y: z.number(), zoom: z.number().min(0.1).max(4) }),
}).superRefine((graph, context) => {
  const groupIds = new Set<string>();
  for (const [index, group] of (graph.groups ?? []).entries()) {
    if (groupIds.has(group.id)) {
      context.addIssue({ code: 'custom', message: '分组 ID 不能重复', path: ['groups', index, 'id'] });
    }
    groupIds.add(group.id);
  }
  for (const [index, node] of graph.nodes.entries()) {
    if (node.groupId && !groupIds.has(node.groupId)) {
      context.addIssue({ code: 'custom', message: '节点引用了不存在的分组', path: ['nodes', index, 'groupId'] });
    }
  }
});
export type CanvasGraph = z.infer<typeof canvasGraphSchema>;

export const projectSchema = z.object({
  id: idSchema,
  name: z.string(),
  deletedAt: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type ProjectDto = z.infer<typeof projectSchema>;

export const createProjectInputSchema = z.object({ name: z.string().trim().min(1).max(120) });
export const renameProjectInputSchema = createProjectInputSchema;
export type CreateProjectInput = z.infer<typeof createProjectInputSchema>;

export const canvasSchema = z.object({
  id: idSchema,
  projectId: idSchema,
  revision: z.number().int().nonnegative(),
  graph: canvasGraphSchema,
  updatedAt: z.string(),
});
export type CanvasDto = z.infer<typeof canvasSchema>;

export const saveCanvasInputSchema = z.object({
  revision: z.number().int().nonnegative(),
  graph: canvasGraphSchema,
});
export type SaveCanvasInput = z.infer<typeof saveCanvasInputSchema>;

export const assetStatusSchema = z.enum(['UPLOADING', 'VERIFYING', 'READY', 'FAILED']);
export const assetSchema = z.object({
  id: idSchema,
  kind: assetKindSchema,
  status: assetStatusSchema,
  originalName: z.string(),
  mimeType: z.string(),
  size: z.string(),
  folderId: idSchema.nullable(),
  sourceProjectId: idSchema.nullable(),
  sourceType: z.enum(['UPLOAD', 'GENERATED']),
  createdAt: z.string(),
  accessUrl: z.string().url().optional(),
});
export type AssetDto = z.infer<typeof assetSchema>;

export const assetFolderSchema = z.object({
  id: idSchema,
  kind: assetKindSchema,
  name: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type AssetFolderDto = z.infer<typeof assetFolderSchema>;

export const createAssetFolderInputSchema = z.object({
  kind: assetKindSchema,
  name: z.string().trim().min(1).max(120),
});
export const updateAssetFolderInputSchema = z.object({ name: z.string().trim().min(1).max(120) });
export type CreateAssetFolderInput = z.infer<typeof createAssetFolderInputSchema>;
export type UpdateAssetFolderInput = z.infer<typeof updateAssetFolderInputSchema>;

export const createAssetUploadInputSchema = z.object({
  projectId: idSchema.optional(),
  folderId: idSchema.optional(),
  kind: assetKindSchema,
  fileName: z.string().trim().min(1).max(255),
  mimeType: z.string().trim().min(1).max(127),
  size: z.number().int().positive(),
});
export type CreateAssetUploadInput = z.infer<typeof createAssetUploadInputSchema>;

export const completeAssetUploadInputSchema = z.object({ etag: z.string().max(255).optional() });
export const updateAssetInputSchema = z.object({
  name: z.string().trim().min(1).max(255).optional(),
  folderId: idSchema.nullable().optional(),
}).refine((value) => value.name !== undefined || value.folderId !== undefined, { message: '至少提供一个素材更新字段' });
export type UpdateAssetInput = z.infer<typeof updateAssetInputSchema>;

export const runModeSchema = z.enum(['NODE', 'THROUGH', 'ALL', 'BATCH']);
export const runStatusSchema = z.enum(['QUEUED', 'RUNNING', 'PAUSED', 'SUCCEEDED', 'FAILED', 'CANCELLED', 'NEEDS_REVIEW']);
export const nodeRunStatusSchema = z.enum(['WAITING', 'SUBMITTING', 'RUNNING', 'SUCCEEDED', 'FAILED', 'BLOCKED', 'NEEDS_REVIEW', 'CANCELLED']);
export const artifactKindSchema = z.enum(['TEXT', 'JSON', 'IMAGE', 'AUDIO', 'VIDEO']);

export const runDiagnosticSchema = z.object({
  reason: z.string(),
  suggestion: z.string(),
  retryable: z.boolean(),
});
export type RunDiagnostic = z.infer<typeof runDiagnosticSchema>;

export function resolveRunDiagnostic(category: string | null, message: string | null): RunDiagnostic | null {
  if (!category && !message) return null;
  const reason = message || '节点执行失败';
  const guidance: Record<string, Omit<RunDiagnostic, 'reason'>> = {
    UPSTREAM_OUTPUT_REQUIRED: { suggestion: '先连接并运行所需上游，或改用“运行到此节点”。', retryable: true },
    APIMART_NOT_CONFIGURED: { suggestion: '配置 APIMART_API_KEY 后重启 Worker，再重试本次运行。', retryable: true },
    DEEPSEEK_NOT_CONFIGURED: { suggestion: '配置 DEEPSEEK_API_KEY 后重启 Worker，再重试本次运行。', retryable: true },
    APIMART_SUBMISSION_REJECTED: { suggestion: '检查 APIMart 密钥、账户额度、提示词和图片参数后重试。', retryable: true },
    DEEPSEEK_REQUEST_FAILED: { suggestion: '检查 DeepSeek 密钥、账户状态和网络连接后重试。', retryable: true },
    APIMART_TASK_FAILED: { suggestion: '在 APIMart 控制台查看任务原因，调整提示词或参考图后重试。', retryable: true },
    APIMART_TASK_TIMEOUT: { suggestion: '先在 APIMart 控制台确认原任务状态，避免重复提交付费任务。', retryable: false },
    COMFYUI_REQUEST_FAILED: { suggestion: '检查系统设置中的 ComfyUI Proxy 地址、服务状态和网络可达性后重试。', retryable: true },
    COMFYUI_TASK_FAILED: { suggestion: '在 ComfyUI 中检查失败节点、模型和自定义节点依赖，修正工作流后重试。', retryable: true },
    COMFYUI_TASK_TIMEOUT: { suggestion: '先在 ComfyUI 队列中确认原任务状态；任务仍在运行时不要重复提交。', retryable: false },
    COMFYUI_VIDEO_OUTPUT_MISSING: { suggestion: '确认工作流使用视频保存节点，并以 API Format 重新导出工作流。', retryable: true },
    COMFYUI_CONFIG_SNAPSHOT_MISSING: { suggestion: '重新保存画布并创建一次新运行，以冻结当前 ComfyUI 配置。', retryable: true },
    LIBTV_PROVIDER_DISABLED: { suggestion: 'LibTV 当前只保存配置；请切换到 ComfyUI 后运行。', retryable: false },
    AMBIGUOUS_SUBMISSION: { suggestion: '前往 Provider 控制台核对任务与扣费状态，确认后再手动处理。', retryable: false },
    R2_NOT_CONFIGURED: { suggestion: '补齐 R2 环境变量并重启 API 与 Worker。', retryable: true },
    PROVIDER_RESULT_INVALID: { suggestion: '检查 Provider 返回内容和 R2 存储状态后重试。', retryable: true },
  };
  return { reason, ...(guidance[category ?? ''] ?? { suggestion: '查看下方节点日志，检查错误码和本次输入后再重试。', retryable: true }) };
}

export const createRunInputSchema = z.object({
  projectId: idSchema,
  mode: runModeSchema.default('ALL'),
  targetNodeId: idSchema.optional(),
  variables: z.record(z.string(), z.unknown()).optional(),
});
export type CreateRunInput = z.infer<typeof createRunInputSchema>;

export const runSchema = z.object({
  id: idSchema,
  projectId: idSchema,
  mode: runModeSchema,
  targetNodeId: idSchema.nullable(),
  status: runStatusSchema,
  progress: z.number().int(),
  attempt: z.number().int(),
  errorCategory: z.string().nullable(),
  errorMessage: z.string().nullable(),
  diagnostic: runDiagnosticSchema.nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type RunDto = z.infer<typeof runSchema>;

export const nodeRunSchema = z.object({
  id: idSchema,
  nodeId: idSchema,
  nodeType: z.string(),
  status: nodeRunStatusSchema,
  attempt: z.number().int(),
  provider: z.string().nullable(),
  input: z.unknown().nullable(),
  output: z.unknown().nullable(),
  errorCategory: z.string().nullable(),
  errorMessage: z.string().nullable(),
  diagnostic: runDiagnosticSchema.nullable(),
  startedAt: z.string().nullable(),
  finishedAt: z.string().nullable(),
  updatedAt: z.string(),
});
export type NodeRunDto = z.infer<typeof nodeRunSchema>;

export const runArtifactSchema = z.object({
  id: idSchema,
  nodeRunId: idSchema.nullable(),
  assetId: idSchema.nullable(),
  kind: artifactKindSchema,
  name: z.string(),
  mimeType: z.string(),
  textContent: z.string().nullable(),
  jsonContent: z.unknown().nullable(),
  url: z.string().optional(),
  createdAt: z.string(),
});
export type RunArtifactDto = z.infer<typeof runArtifactSchema>;

export const runDetailSchema = runSchema.extend({
  nodeRuns: z.array(nodeRunSchema),
  artifacts: z.array(runArtifactSchema),
});
export type RunDetailDto = z.infer<typeof runDetailSchema>;

export const installGitSkillInputSchema = z.object({
  url: z.string().url().max(1_000),
  ref: z.string().max(255).optional(),
});
export type InstallGitSkillInput = z.infer<typeof installGitSkillInputSchema>;

export const comfyUiWorkflowSchema = z.record(z.string(), z.unknown())
  .refine((workflow) => Object.keys(workflow).length > 0, '工作流 JSON 不能为空')
  .refine((workflow) => !('nodes' in workflow && 'links' in workflow), '请使用 ComfyUI 的 API Format 工作流，而不是界面格式')
  .refine((workflow) => JSON.stringify(workflow).length <= 1_000_000, '工作流 JSON 不能超过 1 MB');

const comfyUiServerUrlSchema = z.string().trim().url().max(1_000).superRefine((value, context) => {
  const url = new URL(value);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    context.addIssue({ code: 'custom', message: '服务器地址必须是无凭据、无查询参数的 HTTP(S) URL' });
  }
});

export const createComfyUiConfigInputSchema = z.object({
  name: z.string().trim().min(1).max(120),
  serverUrl: comfyUiServerUrlSchema,
  workflow: comfyUiWorkflowSchema,
});
export type CreateComfyUiConfigInput = z.infer<typeof createComfyUiConfigInputSchema>;
export const updateComfyUiConfigInputSchema = createComfyUiConfigInputSchema;
export type UpdateComfyUiConfigInput = z.infer<typeof updateComfyUiConfigInputSchema>;

export const comfyUiConfigSchema = createComfyUiConfigInputSchema.extend({
  id: idSchema,
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type ComfyUiConfigDto = z.infer<typeof comfyUiConfigSchema>;

export const capabilitiesSchema = z.object({
  textModels: z.array(deepseekModelSchema),
  image: z.object({ model: z.literal('gpt-image-2'), maxReferenceImages: z.literal(16), enabled: z.boolean() }),
  video: z.object({
    comfyui: z.object({ enabled: z.boolean(), reason: z.string().nullable() }),
    libtv: z.object({ enabled: z.literal(false), reason: z.string(), models: z.array(libTvModelSchema) }),
  }),
});
export type Capabilities = z.infer<typeof capabilitiesSchema>;

export interface GraphValidationResult {
  valid: boolean;
  errors: string[];
  order: string[];
}

export function validateRunnableGraph(graph: CanvasGraph): GraphValidationResult {
  const nodeIds = new Set(graph.nodes.map((node) => node.id));
  const indegree = new Map(graph.nodes.map((node) => [node.id, 0]));
  const targets = new Map(graph.nodes.map((node) => [node.id, [] as string[]]));
  const incoming = new Map(graph.nodes.map((node) => [node.id, [] as string[]]));
  const errors: string[] = [];

  if (graph.nodes.some((node) => node.type === 'generate.video' && !node.disabled && node.config.provider === 'comfyui' && (!node.config.comfyUiConfigId || node.config.comfyUiConfigId === 'unconfigured'))) errors.push('ComfyUI 视频节点尚未选择配置');
  if (graph.nodes.some((node) => node.type === 'skill.prompt' && !node.disabled && node.config.skillVersionId === 'unconfigured')) {
    errors.push('Skill 节点尚未选择版本');
  }
  if (graph.nodes.some((node) => (node.type === 'generate.text' || node.type === 'generate.image') && !node.disabled && !(node.config.content?.template ?? node.config.prompt).trim())) {
    errors.push('生成节点内容不能为空');
  }
  if (graph.nodes.some((node) => node.type === 'generate.image' && node.config.imageAssetIds.length > 0)) {
    errors.push('生图节点的参考图片必须来自上游素材节点');
  }

  for (const edge of graph.edges) {
    if (!nodeIds.has(edge.source) || !nodeIds.has(edge.target)) {
      errors.push(`连线 ${edge.id} 引用了不存在的节点`);
      continue;
    }
    targets.get(edge.source)?.push(edge.target);
    incoming.get(edge.target)?.push(edge.source);
    indegree.set(edge.target, (indegree.get(edge.target) ?? 0) + 1);
  }

  const ancestorCache = new Map<string, Set<string>>();
  const ancestorsOf = (nodeId: string, visiting = new Set<string>()): Set<string> => {
    const cached = ancestorCache.get(nodeId);
    if (cached) return cached;
    if (visiting.has(nodeId)) return new Set();
    const nextVisiting = new Set(visiting).add(nodeId);
    const ancestors = new Set<string>();
    for (const sourceId of incoming.get(nodeId) ?? []) {
      ancestors.add(sourceId);
      for (const ancestorId of ancestorsOf(sourceId, nextVisiting)) ancestors.add(ancestorId);
    }
    ancestorCache.set(nodeId, ancestors);
    return ancestors;
  };
  for (const node of graph.nodes) {
    const allowed = ancestorsOf(node.id);
    for (const mentionId of node.config.content?.mentions ?? []) {
      if (!allowed.has(mentionId)) errors.push(`节点 ${node.name} 引用了非上游节点`);
    }
  }

  const queue = graph.nodes.filter((node) => indegree.get(node.id) === 0).map((node) => node.id);
  const order: string[] = [];
  for (let index = 0; index < queue.length; index += 1) {
    const id = queue[index];
    if (!id) continue;
    order.push(id);
    for (const target of targets.get(id) ?? []) {
      const remaining = (indegree.get(target) ?? 1) - 1;
      indegree.set(target, remaining);
      if (remaining === 0) queue.push(target);
    }
  }
  if (order.length !== graph.nodes.length) errors.push('画布包含循环依赖');

  return { valid: errors.length === 0, errors, order };
}

export function renderRichTextTemplate(template: string, resolveMention: (nodeId: string) => string): string {
  return template.replace(/\{\{node:([^{}]+)\}\}/g, (_token, nodeId: string) => resolveMention(nodeId));
}
