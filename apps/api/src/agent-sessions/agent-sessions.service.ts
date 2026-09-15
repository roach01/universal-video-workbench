import { requestsMvDelivery } from './mv-delivery-intent.js';
import { productionAssignmentBatchSchema, productionAssignmentBatchDescription } from './production-assignment-batch.js';
import { assetInspectInputSchema, specialistToolSchemas, specialistToolDescriptions, specialistToolNames, checkProductionTimeline } from './production-specialist-tools.js';
import { stripEmptyDraftReceipt, ValidatedProductionDrafts } from './validated-production-drafts.js';
import { canvasInspectionGraph } from './canvas-inspection.js';
import { MvToolsService, mvToolSchemas, mvToolDescriptions } from '../mv/mv-tools.service.js';
import { hashProductionValue } from '../agent-production/production-hash.js';
import { appendProductionDirectives, splitProductionDirectives } from '../agent-production/production-directives.js';
import { HttpStatus, Injectable, Optional } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  canvasGraphSchema,
  AUTO_DL_MODEL_CAPABILITIES,
  canvasMutationBatchSchema,
  canvasNodeSchema,
  canvasOperationBatchSchema,
  assetImageAnalysisSchema,
  generationDefaultsSchema,
  normalizeSceneProductionContext,
  agentQuestionDraftSchema,
  agentQuestionSchema,
  promptReferenceRoleSchema,
  productionInspectInputSchema,
  productionUpdateInputSchema,
  projectProductionContextSchema,
  sceneProductionContextSchema,
  type AgentBrain,
  type AgentEventDto,
  type AgentEventType,
  type AgentQuestion,
  type AgentStoryProposal,
  type AgentSessionDto,
  type AgentSessionAnswerInput,
  type AgentSessionMessageInput,
  type CanvasGraph,
  type CanvasOperationBatch,
  type CreateAgentSessionInput,
  type GenerationDefaults,
  type ProductionPlanFeatureMode,
  type ProductionPlanV1,
} from '@uvb/contracts';
import { z } from 'zod';
import Mustache from 'mustache';
import { CodexProviderService } from '../agent-providers/codex-provider.service.js';
import {
  acceptProductionArtifactInputSchema,
  inspectProductionPlanInputSchema,
  adoptProductionPlanInputSchema,
  prepareProductionAssignmentInputSchema,
  productionCommitToolInputSchema,
  ProductionOrchestrationService,
  type PreparedProductionAssignment,
  type ProductionScopedContext,
} from '../agent-production/production-orchestration.service.js';
import { AssetsService } from '../assets/assets.service.js';
import { DomainError } from '../common/domain-error.js';
import {
  CodexAgentRuntime,
  codexDynamicToolContent,
  type CodexAgentThreadMode,
  type CodexAgentTurnResult,
  type CodexCollaborationEvent,
  type CodexDynamicToolContext,
} from '../codex/codex-agent-runtime.js';
import type { JsonValue } from '../codex/generated/serde_json/JsonValue.js';
import type { DynamicToolSpec } from '../codex/generated/v2/DynamicToolSpec.js';
import type { CodexRuntimeProfile } from '../codex/codex-runtime.manager.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { renderSkillResources } from '../skills/skill-resources.js';
import { MV_PRODUCTION_SYSTEM_SKILL, SYSTEM_SKILLS, systemSkillVersionById } from '../skills/system-skills.js';
import { TextProviderConfigsService } from '../text-provider-configs/text-provider-configs.service.js';
import { AgentSessionStore, type AgentToolBinding, type ProductionPreviewResult } from './agent-session.store.js';
import { lookupTimedLyrics, lyricsLookupInputSchema } from './lyrics-lookup.js';

const emptyToolInputSchema = z.object({}).strict();
const canvasLayoutInputSchema = z.object({ requestId: z.string().trim().min(1).max(128) }).strict();
const canvasLayoutDescription = '仅整理当前画布的节点位置与显示尺寸，消除重叠；不改剧本、提示词、连线、生成设置或已生成候选，不运行生成。无需重编制片稿，每次使用唯一 requestId。';
const canvasInspectInputSchema = z.object({ nodeIds: z.array(z.string().min(1).max(128)).min(1).max(3).optional() }).strict();
const NATIVE_COMPACTION_THRESHOLD = 0.75;
const PRODUCTION_DIRECTOR_COMPACTION_TOKEN_CAP = 100_000;
const assetSearchInputSchema = z.object({
  query: z.string().trim().max(200).optional(),
  kind: z.enum(['image', 'audio', 'video']).optional(),
  limit: z.number().int().min(1).max(20).default(10),
}).strict();
function parseAssetSearchInput(raw: unknown): z.infer<typeof assetSearchInputSchema> {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const value = raw as Record<string, unknown>;
    if (typeof value.limit === 'number' && Number.isSafeInteger(value.limit) && value.limit > 20) {
      return assetSearchInputSchema.parse({ ...value, limit: 20 });
    }
  }
  return assetSearchInputSchema.parse(raw);
}
const finishInputSchema = z.object({ summary: z.string().trim().max(2_000).optional() }).strict();
const canvasFinishDescription = '必须显式调用此工具校验并结束本轮编排，纯文字总结不会结束会话。MV 用户初审模式允许通过现有门禁结束规划交接并等待后台生成/人工审片；approved=true 不等于成片已交付，整片完成仍需通过真实导出校验。';
const canvasCreateInputSchema = z.object({
  requestId: z.string().min(1).max(128),
  sourceNodeId: z.string().min(1).max(128).optional(),
  sourceReferenceRole: promptReferenceRoleSchema.optional(),
  nodes: z.array(canvasNodeSchema).min(1).max(6),
}).strict().refine((input) => !input.sourceReferenceRole || input.sourceNodeId, {
  path: ['sourceReferenceRole'], message: 'sourceReferenceRole 只能和 sourceNodeId 一起使用',
});
const canvasGroupInputSchema = z.object({
  requestId: z.string().min(1).max(128),
  group: z.object({
    id: z.string().min(1).max(128),
    name: z.string().trim().min(1).max(120),
    position: z.object({ x: z.number(), y: z.number() }).strict(),
    width: z.number().min(240).max(8_000).optional(),
    height: z.number().min(140).max(8_000).optional(),
  }).strict(),
  nodes: z.array(canvasNodeSchema).min(1).max(6),
  connections: z.array(z.object({
    source: z.string().min(1).max(128),
    target: z.string().min(1).max(128),
    referenceRole: promptReferenceRoleSchema.optional(),
  }).strict()).max(10).default([]),
}).strict().superRefine((input, context) => {
  if (input.nodes.some((node) => node.groupId)) {
    context.addIssue({ code: 'custom', path: ['nodes'], message: 'canvas.group 会自动设置分组，节点不能预先携带 groupId' });
  }
  if (input.nodes.length + input.connections.length + 1 > 12) {
    context.addIssue({ code: 'custom', path: ['connections'], message: '节点、连线与分组合计不能超过 12 个原子操作' });
  }
});
const canvasImageInputSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('inspect'),
    nodeId: z.string().min(1).max(128),
    assetId: z.string().min(1).max(128).optional(),
  }).strict(),
  z.object({
    action: z.literal('save'),
    requestId: z.string().min(1).max(128),
    nodeId: z.string().min(1).max(128),
    assetId: z.string().min(1).max(128),
    text: z.string().trim().min(1).max(20_000),
  }).strict(),
]);

const canvasOperationTypes = [
  'node.update',
  'node.context.update',
  'node.delete',
  'edge.connect',
  'edge.disconnect',
  'group.create',
  'group.update',
  'group.remove',
  'canvas.move',
  'canvas.layout',
] as const;
const canvasApplyDescription = [
  '原子更新、删除、连接、分组、移动或布局既有画布节点；新增节点一律使用 canvas.create。',
  '每次提交 1–12 个严格类型化操作。',
  `操作 type 只能是：${canvasOperationTypes.join('、')}。`,
  'type 使用点号形式，不得使用蛇形或驼峰形式。示例：{"requestId":"唯一请求ID","operations":[{"type":"node.update","node":{...}}]}。',
  'node.update 接受只含 id 和待修改字段的补丁，服务端会与最新节点合并；不要为了改一个 config 字段重复提交完整节点。',
  '连接既有节点的准确示例：{"type":"edge.connect","edge":{"id":"唯一连线ID","source":"来源节点ID","target":"目标节点ID","referenceRole":"subject"}}。',
  '只能使用 canvas.inspect 已返回的真实 ID；临时 ID 仅在单次创建请求内有效，不能跨调用复用。',
  '只有多个节点确实共享制作变量时才创建组；单节点可直接配置和运行。',
  '当新增或更新节点的 prompt、content.template、content.mentions 或 productionContext 引用了已有节点，但对应连线缺失时，服务端会自动补一条无重复、无环的边，并按来源生产角色推断视频 referenceRole。',
].join(' ');
const gptImage2PromptPolicy = [
  'generate.image 使用 GPT Image 2 生图提示词方案：先说明用途，再按“场景与背景 → 主体 → 关键细节 → 构图与镜头 → 光线与色彩 → 约束”的稳定顺序描述。',
  '复杂画面使用简短中文标签和分段，写清材质、纹理、景别、视角、透视、主体位置、人物视线与互动；真人实拍要保留真实皮肤、织物、环境纹理和自然瑕疵，避免空泛的“高清、精美”。',
  '多张参考图要逐个用 {{node:节点ID}} 指明职责及相互关系；编辑、换装或合成任务必须明确“只改变 X”，并列出身份、脸部、体型、姿态、发型、表情、背景、机位、构图、光线中必须保持的项目。',
  'generate.image 严禁使用 MiniMax H3 的 <Subject N>、<Picture N>、subject_definitions、retention_analysis 或 Ref2VA 六段结构；这些格式只属于 MiniMax H3 视频。',
].join(' ');
const minimaxH3OnlyPromptPattern = /<(?:Subject|Picture|Video|Audio)\s+\d+>|(?:^|\n)\s*(?:subject_definitions|retention_analysis|detailed_description|overall_soundscape|non_diegetic_music)\s*:/i;
const canvasCreateDescription = [
  '一次原子创建 1–6 个画布节点。节点名称和图片提示词默认使用中文；MiniMax H3 视频的六段字段名和镜头/动作结构使用清晰英文，对白保留原语言。',
  gptImage2PromptPolicy,
  '当全部新节点都要使用或承接同一个既有引用节点时，只传一次 sourceNodeId，服务端会自动创建每条边；视频来源有 H3 用途时同时传 sourceReferenceRole。',
  '可以省略 sourceNodeId，但凡节点文字或 mentions 已引用已有节点，服务端会自动补齐缺失连线；仍应准确填写引用与 referenceRole。',
  '每个 generate.image 必须明确设置 config.size（auto、1:1、3:2、2:3、4:3、3:4、5:4、4:5、16:9、9:16、2:1、1:2、21:9、9:21）和 config.resolution（1k、2k、4k）；需要多抽时设置 config.generationCount（1–10，省略为 1）。',
  '每个 generate.video 必须明确设置 config.aspectRatio（16:9、9:16、1:1、4:3、3:4、3:2、2:3、21:9）、config.resolution（使用当前Provider能力列出的分辨率；MV的MiniMax H3固定768p）和 config.durationSeconds（5–15 秒）。按完整行动所需时间选时长，连续动作可直接使用 10–15 秒长镜头；提示词写清动作、反应、运镜路径与终态，不按长镜头比例强制拆短。时长不得超过所选模型上限。',
  '每个 generate.video 必须显式设置 config.provider。AutoDL 与 ComfyUI 是两个独立 Provider：AutoDL 使用 provider=autodl 和 autoDlModel；ComfyUI 使用 provider=comfyui 和 comfyUiConfigId；不得用 comfyUiConfigId 代替 AutoDL。',
  'AutoDL 仅支持三种 autoDlModel：minimax_h3_image_audio_to_video_v2_15s、minimax_h3_lightx2v_v5_15s、minimax_h3_lightx2v_v5；具体图片数、音频数、分辨率与最长时长以启动快照的 autoDl.models 为准。',
  '所有生成字段都放进 node.config。短剧/MV 图片的 config.productionRole 使用 character.turnaround、character-costume.turnaround、prop.turnaround、scene.anchor 或 shot.keyframe；可复用锚点写 config.continuityKey，镜头在 config.continuityKeys 写入实际消费的全部锚点。视频使用 camera.preview 或 shot.video。',
  'productionContext 是节点顶层字段，不放进 config。每个 H3 镜头创建时都要填写 locationId、characterIds、firstFrameBlocking、timing、action、camera；不要创建后再补。',
  '短剧/MV 视频是全能参考节点。先判断关键帧是否必要：动作、走位或运镜主导的镜头默认不建关键帧，视频直接使用最少的人物穿装与场景锚点；只有精确构图、匹配剪辑、复杂遮挡或起始空间关系确需锁定时才创建 shot.keyframe。不要把锚点的制作来源递归接入视频。sourceNodeId 只能生成一种共享来源，其余来源可显式连接，也可由节点引用触发服务端补边。',
  '每个视频优先使用 1–3 张职责明确的图片，复杂角色造型或首尾帧可增加，数量上限以所选模型能力为准。使用关键帧时，不再重复接入已由关键帧可靠承载的场景、构图和道具状态，只额外保留关键帧无法可靠锁定的人物身份素材。直接参考的 generate.image 必须 generationCount=1；已有节点含多个候选输出时，先用单一 assetId 创建 asset.reference 再接入视频。',
  '每个视频输入都必须同时写成富文本 @ 引用。{{node:节点ID}} 绑定画布节点，但不定义 MiniMax H3 编号，也不决定 Provider 输入顺序；服务端会把连线来源规范成可见的 @节点。',
  'MiniMax H3 的每条输入边都设置 referenceRole。当前 ComfyUI 视频统一使用全能参考：人物、服装、物件用 subject，场景用 scene，关键画面用 keyframe，首尾画面可用 first-frame/last-frame，动作视频用 motion，声音用 audio；首尾语义通过对应 Picture 的目标时刻保留。',
  '每个 generate.video 的图片输入按工作流实际素材顺序获得 <Picture N>。可复用人物、服装、物件、场景和风格还获得 <Subject M>，并写明 <Subject M> is ... derived from <Picture N>；每个 {{node:节点ID}} 必须与该节点全部 Subject/Picture 标签写在同一行，不能把所有 token 集中到单独的“参考画布节点”行。@ 顺序不会改变 Picture、Video、Audio 编号。',
  '项目与场景共用约束由 production 上下文继承；节点原始提示词只写本节点差异，不要复制视觉、镜头、声音或质量常量。',
  '只有 referenceRole=style 的输入能定义画风，其他参考只继承人物身份、服装、物件结构或场景布局，不继承原图画风。每镜只使用一个主运镜，或明确固定机位。',
  'MiniMax H3 多参考提示词包含 subject_definitions、summary、retention_analysis、detailed_description、overall_soundscape、non_diegetic_music。六段内的镜头与动作结构使用英文，对白保留原语言；detailed_description 明确初始状态、覆盖完整时长的连续时间段、单一主运镜和稳定终态。config.prompt 与 config.content.template 使用同一份最终文字，config.content.mentions 列出节点 ID，config.content.html 保存对应 mention span。',
  '生产视频必须逐个生成片段创建：一次最多一个 shot.video/camera.preview，并可按需附带最多一个 shot.keyframe；不要批量创建多镜。人物、场景和剧情道具等基础锚点仍可批量创建。',
  '只创建最终生产节点，不创建分析阶段文档；只有多个节点共享制作变量时才使用 canvas.group。',
  '临时节点 ID 以 tmp 开头；真实节点与边 ID 由服务端返回。',
].join(' ');
const canvasImageDescription = [
  '识别带图片的画布节点，或保存简洁、客观的识图结果。',
  '只有确实需要视觉事实，并且素材或参考节点都没有可信 imageAnalysis 时才调用 action=inspect；已有分析会直接以文本返回，不重复加载图片。',
  '识别后用 action=save、返回的 assetId 和客观结论保存；有素材记录时写入素材，否则写入 asset.reference 节点，绝不改写创作提示词。',
].join(' ');
const canvasGroupDescription = [
  '一次原子创建 1–6 个新节点、节点间连线和一个分组；不要先创建节点，再在后续调用中用临时 ID 分组。节点名称与图片提示词默认中文；H3视频六段的镜头和动作结构用英文，对白保留原语言。',
  gptImage2PromptPolicy,
  '节点顶层可放 id、type、name、position、width、height、productionContext。所有生成字段都放进 node.config：config.productionRole、config.continuityKey 或 config.continuityKeys、config.size、config.aspectRatio、config.resolution、config.durationSeconds、config.prompt；不得使用 config.duration。',
  '节点 position 相对分组左上角；connection 两端可以引用本次调用的临时 ID 或既有真实 ID。',
  '每个 shot.video 或 camera.preview 只连接本段真正需要的直接参考；关键帧按需连接，不要递归连接关键帧或穿搭锚点背后的制作来源。动作、走位或运镜主导的镜头默认直接连接最少的人物穿装与场景锚点。',
  '生产视频一次只能创建一个生成片段，即最多一个 shot.video/camera.preview，并可按需附带最多一个 shot.keyframe；不要在同一组里批量塞入多镜。',
  '每条 connection 必须包含 referenceRole。当前 ComfyUI 的准确结构：{"source":"tmp-keyframe","target":"tmp-video","referenceRole":"keyframe"}；人物、服装和物件用 subject，场景用 scene；需首尾帧时使用 first-frame/last-frame，并在提示词明确对应 Picture 的首尾时刻。',
  '同一份视频提示词同时保存完整画布绑定和 H3 语义。Subject 示例：“{{node:anchor-id}} <Subject 1> 是固定人物，derived from <Picture 1>。”关键画面示例：“{{node:tmp-keyframe}} <Picture 2> is the first frame of [Shot 1] at 0.00 seconds; fully_preserved. 普通构图参考才不绑定时刻。”每个 token 与对应的全部标签必须在同一行；Picture 编号按工作流实际素材输入顺序，而不是 token 顺序。',
  '项目与场景共用约束由 production 上下文继承；组只保存真实共享变量，节点只保存本节点构图、动作、机位、节拍、表演或对白等差异。非 style 参考不得改变画风。',
  'config.prompt 必须等于 config.content.template；config.content.mentions 列出每个引用节点；config.content.html 为每个 token 保存匹配的 mention span。服务端会把所有字段中的临时 ID 规范成真实 ID。',
  '如果完整连线超过 12 个原子操作，先创建节点，再用 canvas.apply edge.connect 和返回的真实 ID 补齐既有锚点；只有确实共享变量时才分组。',
  '省略 width、height 时服务端自动推导分组尺寸，并在同一事务中解析全部临时 ID。',
  '节点、连线和分组合计不能超过 12 个原子操作。',
].join(' ');

export type CanvasWorkflowKind = 'general' | 'story-video' | 'music-video';

export function canvasWorkflowKind(prompt: string): CanvasWorkflowKind {
  if (/^MV 制作任务：/u.test(prompt)) return 'music-video';
  if (/(短剧|微电影|预告片|剧情(?:视频|动画|短片)|故事(?:视频|动画)|动画短片|short\s*film|trailer)/i.test(prompt)) {
    return 'story-video';
  }
  return /\b(?:ai\s*)?mv(?=\b|\d)|音乐视频|音乐短片|music\s*video/i.test(prompt) ? 'music-video' : 'general';
}

const isProductionVideoWorkflow = (workflowKind: CanvasWorkflowKind | undefined): boolean => (
  workflowKind === 'story-video' || workflowKind === 'music-video'
);

const externalMasterMusicPattern = /发行版|原曲|原版|(?:音乐|歌曲|音频)母版|后期导入|用户(?:提供|指定|上传).{0,32}(?:歌曲|音乐|音频|音轨)|user[- ]specified|provided\s+(?:song|music|audio|track)|uploaded\s+(?:song|music|audio|track)|original\s+track|master\s+(?:song|music|audio|track)/i;

const promptDirectiveValues = (prompt: string, label: string): string[] => prompt
  .split(/\r?\n/)
  .map((line) => line.trim())
  .flatMap((line) => ['：', ':'].flatMap((separator) => {
    const prefix = `${label}${separator}`;
    if (!line.startsWith(prefix)) return [];
    const value = line.slice(prefix.length).trim().replace(/\s+/g, ' ');
    return value ? [value] : [];
  }));

const promptDirectiveValue = (prompt: string, label: string, minimumLength = 1): string | undefined => {
  const values = promptDirectiveValues(prompt, label);
  return values.length === 1 && Array.from(values[0]!).length >= minimumLength ? values[0] : undefined;
};

const generationPrompt = (node: CanvasGraph['nodes'][number]): string => (
  node.type === 'generate.image' || node.type === 'generate.video'
    ? node.config.content?.template ?? node.config.prompt
    : ''
);

const canvasOperationTypeAliases: Record<string, string> = {
  add_node: 'node.add',
  addNode: 'node.add',
  update_node: 'node.update',
  updateNode: 'node.update',
  update_node_context: 'node.context.update',
  updateNodeContext: 'node.context.update',
  delete_node: 'node.delete',
  deleteNode: 'node.delete',
  connect_edge: 'edge.connect',
  connectEdge: 'edge.connect',
  disconnect_edge: 'edge.disconnect',
  disconnectEdge: 'edge.disconnect',
  create_group: 'group.create',
  createGroup: 'group.create',
  update_group: 'group.update',
  updateGroup: 'group.update',
  remove_group: 'group.remove',
  removeGroup: 'group.remove',
  move_canvas: 'canvas.move',
  moveCanvas: 'canvas.move',
  auto_layout: 'canvas.layout',
  autoLayout: 'canvas.layout',
};

interface AgentSelection {
  brainType: 'codex' | 'text';
  textProviderConfigId: string | null;
  modelId: string;
  reasoningEffort: string;
  supportsVision: boolean;
  runtimeProfile: CodexRuntimeProfile;
}

interface AgentContextSnapshot {
  canvas: { revision: number; graph: CanvasGraph };
  production: {
    project: { id: string; name: string; settingsRevision: number; context: ReturnType<typeof projectProductionContextSchema.parse> };
    scene: { id: string; name: string; revision: number; context: ReturnType<typeof sceneProductionContextSchema.parse> };
  };
  assets: Array<{ id: string; name: string; kind: string; mimeType: string; mediaProbe?: { durationMs: number; sourceHash: string }; imageAnalysis?: { text: string; updatedAt: string } }>;
  skills: Array<{ name: string; description: string; versionId: string; version: string }>;
  generationDefaults: GenerationDefaults;
  textProviders: Array<{ id: string; name: string; kind: string; models: string[] }>;
  comfyUiConfigs: Array<{ id: string; name: string }>;
  autoDl: {
    enabled: boolean;
    models: Array<{ id: string } & (typeof AUTO_DL_MODEL_CAPABILITIES)[keyof typeof AUTO_DL_MODEL_CAPABILITIES]>;
  };
}

type AgentGenerationContext = Pick<AgentContextSnapshot, 'generationDefaults' | 'textProviders' | 'comfyUiConfigs' | 'autoDl'>;

interface AgentReferencedNode {
  id: string;
  name: string;
  type: string;
  config: unknown;
  resultSnapshot: unknown;
}

const responsesDirectorToolNames: Record<string, string> = {
  canvas_inspect: 'canvas.inspect',
  canvas_create: 'canvas.create',
  canvas_group: 'canvas.group',
  canvas_image: 'canvas.image',
  canvas_apply: 'canvas.apply',
  canvas_layout: 'canvas.layout',
  canvas_validate: 'canvas.validate',
  canvas_finish: 'canvas.finish',
  production_inspect: 'production.inspect',
  production_update: 'production.update',
  production_plan_inspect: 'production.inspectPlan',
  production_prepare_assignment: 'production.prepareAssignment',
  production_prepare_assignments: 'production.prepareAssignments',
  production_accept_artifact: 'production.acceptArtifact',
  production_adopt_plan: 'production.adoptPlan',
  canvas_commit_production_plan: 'canvas.commitProductionPlan',
  assets_search: 'assets.search',
  assets_inspect: 'assets.inspect',
  lyrics_lookup: 'lyrics.lookup',
  user_ask: 'user.ask',
};

interface DirectorControl {
  finishRequested: boolean;
  warnings: string[];
  focusMode: boolean;
  focusNodeIds: Set<string>;
  workflowKind?: CanvasWorkflowKind;
  mvDeliveryRequired?: boolean;
  storyApprovalRequired?: boolean;
  storyApproved?: boolean;
  approvedStoryProposal?: AgentStoryProposal;
  lyricsLookupApproved?: boolean;
  lyricsLookupRequired?: boolean;
  lyricsLookupAttempted?: boolean;
  lyricsEvidence?: unknown;
  lyricsLookupDeclined?: boolean;
  completedSubagentIds?: Set<string>;
  completedAssetReviewSubagentIds?: Set<string>;
  completedShotReviewSubagentIds?: Set<string>;
  createdNodeIds?: Set<string>;
  createdNodeTypes?: Map<string, CanvasGraph['nodes'][number]['type']>;
  referenceAssetNodeIds?: Set<string>;
  visionEnabled?: boolean;
  productionPlanMode?: ProductionPlanFeatureMode;
  productionPlan?: ProductionPlanV1;
  productionScopedContext?: ProductionScopedContext;
  discoveredAssetIds?: Set<string>;
  productionAssignmentRunner?: (assignment: PreparedProductionAssignment) => Promise<unknown>;
  activeProductionWorkerThreadIds?: Set<string>;
  productionAbortController?: AbortController;
  waitingForAnswer?: Promise<AgentQuestionResolution>;
  blockingError?: DomainError;
}

interface AgentQuestionResult {
  questionId: string;
  kind: 'option' | 'text';
  answer: string;
  selectedOption: { label: string; description: string; action?: 'answer' | 'approve' | 'revise' } | null;
}

interface AgentQuestionResolution {
  question: AgentQuestion;
  result: AgentQuestionResult;
}

interface AgentContinuation {
  message: string;
}

interface PendingAgentQuestion {
  binding: AgentToolBinding;
  callId: string;
  question: AgentQuestion;
  control: DirectorControl;
  answer: Promise<AgentQuestionResolution>;
  resolve: (resolution: AgentQuestionResolution) => void;
  reject: (error: unknown) => void;
  destructivePreview?: ProductionPreviewResult;
}

@Injectable()
export class AgentSessionsService {
  private readonly pendingQuestions = new Map<string, PendingAgentQuestion>();
  private readonly directorControls = new Map<string, DirectorControl>();

  constructor(
    private readonly store: AgentSessionStore,
    private readonly runtime: CodexAgentRuntime,
    private readonly providers: CodexProviderService,
    private readonly textProviders: TextProviderConfigsService,
    private readonly prisma: PrismaService,
    @Optional() private readonly assets?: AssetsService,
    @Optional() private readonly production?: ProductionOrchestrationService,
    @Optional() private readonly mvTools?: MvToolsService,
  ) {}

  async start(userId: string, projectId: string, input: CreateAgentSessionInput): Promise<AgentSessionDto>;
  async start(userId: string, projectId: string, canvasId: string, input: CreateAgentSessionInput): Promise<AgentSessionDto>;
  async start(userId: string, projectId: string, canvasIdOrInput: string | CreateAgentSessionInput, maybeInput?: CreateAgentSessionInput): Promise<AgentSessionDto> {
    const input = typeof canvasIdOrInput === 'string' ? maybeInput! : canvasIdOrInput;
    const canvasId = typeof canvasIdOrInput === 'string'
      ? canvasIdOrInput
      : (await this.prisma.canvas.findFirst({
          where: { projectId, deletedAt: null, project: { userId, deletedAt: null } },
          orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
          select: { id: true },
        }))?.id;
    if (!canvasId) throw new DomainError('CANVAS_NOT_FOUND', '场景不存在', HttpStatus.NOT_FOUND);
    const referencedNodes = await this.projectReferencedNodes(userId, projectId, canvasId, input.referencedNodeIds, input.prompt);
    const selection = await this.resolveSelection(userId, input.brain);
    const session = await this.store.create(userId, projectId, canvasId, {
      prompt: input.prompt,
      brainType: selection.brainType,
      textProviderConfigId: selection.textProviderConfigId,
      modelId: selection.modelId,
      reasoningEffort: selection.reasoningEffort,
    });
    queueMicrotask(() => { void this.execute(userId, session.id, selection, referencedNodes); });
    return session;
  }

  get(userId: string, sessionId: string): Promise<AgentSessionDto> {
    return this.store.get(userId, sessionId);
  }

  getActive(userId: string, projectId: string, canvasId?: string): Promise<AgentSessionDto | null> {
    return this.store.getActive(userId, projectId, canvasId);
  }

  list(userId: string, projectId: string, canvasId?: string): Promise<AgentSessionDto[]> {
    return this.store.list(userId, projectId, canvasId);
  }

  events(userId: string, sessionId: string, after = 0): Promise<AgentEventDto[]> {
    return this.store.listEvents(userId, sessionId, after);
  }

  latestProductionPreview(userId: string, sessionId: string) {
    return this.store.latestProductionPreview(userId, sessionId);
  }

  undo(userId: string, sessionId: string) {
    return this.store.undo(userId, sessionId);
  }

  async stop(userId: string, sessionId: string): Promise<AgentSessionDto> {
    const stopping = await this.store.beginStop(userId, sessionId);
    if (stopping.session.status !== 'STOPPING') return stopping.session;
    const control = this.directorControls.get(sessionId);
    if (control) {
      (control.productionAbortController ??= new AbortController()).abort(
        new DomainError('AGENT_TOOL_LEASE_EXPIRED', 'Agent 已停止，不再启动专业任务', HttpStatus.CONFLICT),
      );
    }
    this.cancelPendingQuestion(sessionId, 'Agent 已停止，待回答问题已取消');
    const activeProductionWorkers = [...(this.directorControls.get(sessionId)?.activeProductionWorkerThreadIds ?? [])];
    await Promise.allSettled([...new Set([...stopping.threadIds, ...activeProductionWorkers])]
      .map((threadId) => this.runtime.interrupt(userId, threadId)));
    return this.store.finishStop(userId, sessionId);
  }

  async message(userId: string, sessionId: string, input: AgentSessionMessageInput): Promise<AgentSessionDto> {
    const session = await this.store.getRecord(userId, sessionId);
    if (this.pendingQuestions.has(sessionId) || this.directorControls.get(sessionId)?.waitingForAnswer) {
      throw new DomainError(
        'AGENT_QUESTION_PENDING',
        '当前问题尚未回答；请在问题卡片中选择选项或使用“用户作答”，也可以停止 Agent。',
        HttpStatus.CONFLICT,
      );
    }
    const referencedNodes = await this.sessionReferencedNodes(userId, sessionId, input.referencedNodeIds, input.message);
    const referencedNodeIds = referencedNodes.map((node) => node.id);
    if (['STOPPED', 'SUCCEEDED', 'FAILED'].includes(session.status)) {
      const selection = await this.resolveStoredSelection(userId, session);
      const resumed = await this.store.resume(userId, sessionId);
      await this.store.appendSessionEvent(userId, sessionId, resumed.lease, 'agent.message', {
        role: 'user',
        text: input.message,
        continued: true,
        referencedNodeIds,
        referencedNodes: referencedNodes.map(({ id, name, type }) => ({ id, name, type })),
      });
      queueMicrotask(() => { void this.execute(userId, sessionId, selection, referencedNodes, { message: input.message }); });
      return resumed;
    }
    if (!session.directorThreadId || !['RUNNING', 'REVIEWING'].includes(session.status)) {
      throw new DomainError('AGENT_SESSION_NOT_STEERABLE', 'Director 当前不可接收消息', HttpStatus.CONFLICT);
    }
    const control = this.directorControls.get(sessionId);
    if (control) {
      if (control.productionScopedContext) appendProductionDirectives(control.productionScopedContext, input.message);
      const requestedWorkflowKind = canvasWorkflowKind(input.message);
      if (requestedWorkflowKind === 'story-video' || (requestedWorkflowKind === 'music-video' && control.workflowKind !== 'story-video')) {
        control.workflowKind = requestedWorkflowKind;
      }
      if (control.workflowKind === 'music-video') {
        const lyricsContext = `${session.prompt}\n${input.message}`;
        if (this.userRejectedLyricsLookup(input.message)) {
          control.lyricsLookupApproved = false;
          control.lyricsLookupRequired = false;
          control.lyricsLookupDeclined = true;
        } else if (this.userRequestedLyricsLookup(input.message) || this.mvLyricsLookupRequired(lyricsContext, 'music-video')) {
          control.lyricsLookupApproved = true;
          control.lyricsLookupRequired = true;
          control.lyricsLookupDeclined = false;
        }
      }
      if (referencedNodes.length) {
        control.focusMode = true;
        control.focusNodeIds.clear();
        for (const node of referencedNodes) {
          control.focusNodeIds.add(node.id);
          if (node.type === 'asset.reference') control.referenceAssetNodeIds?.add(node.id);
        }
      }
    }
    const modelMessage = referencedNodes.length
      ? JSON.stringify({ message: input.message, contextScope: 'referenced_nodes_only', referencedNodes })
      : input.message;
    const steered = await this.runtime.steer(userId, session.directorThreadId, modelMessage);
    if (!steered) throw new DomainError('AGENT_SESSION_NOT_STEERABLE', 'Director 当前没有活动 Turn', HttpStatus.CONFLICT);
    if (control?.workflowKind === 'story-video'
      && control.storyApprovalRequired
      && control.storyApproved
      && this.messageChangesApprovedStory(input.message)) {
      control.storyApproved = false;
      delete control.approvedStoryProposal;
      control.completedSubagentIds?.clear();
    }
    if (control && isProductionVideoWorkflow(control.workflowKind) && this.messageChangesProductionPlan(input.message)) {
      control.completedAssetReviewSubagentIds?.clear();
      control.completedShotReviewSubagentIds?.clear();
    }
    await this.store.appendSessionEvent(userId, sessionId, session.lease, 'agent.message', {
      role: 'user',
      text: input.message,
      referencedNodeIds,
      referencedNodes: referencedNodes.map(({ id, name, type }) => ({ id, name, type })),
    });
    return this.store.get(userId, sessionId);
  }

  async answer(userId: string, sessionId: string, input: AgentSessionAnswerInput): Promise<void> {
    const pending = this.pendingQuestions.get(sessionId);
    if (!pending || pending.binding.userId !== userId || pending.question.id !== input.questionId) {
      throw new DomainError('AGENT_QUESTION_NOT_PENDING', '该问题已不在等待回答', HttpStatus.CONFLICT);
    }

    let result: AgentQuestionResult;
    if (input.kind === 'option') {
      const option = pending.question.options.find((candidate) => candidate.id === input.optionId);
      if (!option) throw new DomainError('AGENT_QUESTION_OPTION_INVALID', '所选选项不属于该问题', HttpStatus.UNPROCESSABLE_ENTITY);
      result = {
        questionId: pending.question.id,
        kind: 'option',
        answer: option.label,
        selectedOption: {
          label: option.label,
          description: option.description,
          ...(option.action ? { action: option.action } : {}),
        },
      };
    } else {
      result = { questionId: pending.question.id, kind: 'text', answer: input.text, selectedOption: null };
    }

    this.pendingQuestions.delete(sessionId);
    try {
      await this.store.appendSessionEvent(userId, sessionId, pending.binding.lease, 'user.answer', {
        questionId: result.questionId,
        kind: result.kind,
        answer: result.answer,
        question: pending.question.question,
        ...(result.selectedOption ? { selectedOption: result.selectedOption } : {}),
        ...(pending.question.purpose ? { purpose: pending.question.purpose } : {}),
        ...(result.selectedOption?.action ? { action: result.selectedOption.action } : {}),
        ...(input.kind === 'option' ? { optionId: input.optionId } : {}),
      });
      await this.store.appendSessionEvent(userId, sessionId, pending.binding.lease, 'tool.completed', {
        role: 'director', name: 'user.ask', callId: pending.callId, result: this.toInputJson(result),
      });
    } catch (error) {
      pending.reject(error);
      throw error;
    }
    // Specialists do not inherit the Director conversation. A question-card answer
    // must reach their scoped facts just like an ordinary follow-up message.
    if (pending.control.productionScopedContext) {
      const feedback = this.userAnswerDirective(pending.question.question, result.answer, result.selectedOption?.description);
      appendProductionDirectives(pending.control.productionScopedContext, feedback);
      if (this.messageChangesProductionPlan([result.answer, result.selectedOption?.description ?? ''].join('\n'))) {
        pending.control.completedAssetReviewSubagentIds?.clear();
        pending.control.completedShotReviewSubagentIds?.clear();
      }
    }
    if (pending.question.purpose === 'story-approval') {
      if (pending.control.productionPlanMode === 'on' && this.production) {
        await this.production.recordStoryApproval(
          userId,
          sessionId,
          pending.question.proposal,
          result.selectedOption?.action === 'approve' ? 'APPROVED' : 'REJECTED',
        );
      }
      pending.control.storyApproved = result.selectedOption?.action === 'approve';
      if (pending.control.storyApproved && pending.question.proposal) {
        pending.control.approvedStoryProposal = pending.question.proposal;
      } else {
        delete pending.control.approvedStoryProposal;
      }
    }
    if (pending.question.purpose === 'lyrics-lookup') {
      const freeformAnswer = result.selectedOption ? '' : result.answer.trim();
      const freeformApproval = /^(?:可以|同意|允许|好|要|搜|查|yes|ok|okay|sure)/iu.test(freeformAnswer)
        && !this.userRejectedLyricsLookup(freeformAnswer);
      const approved = result.selectedOption?.action === 'approve' || freeformApproval;
      pending.control.lyricsLookupApproved = approved;
      pending.control.lyricsLookupDeclined = !approved;
      pending.control.lyricsLookupRequired = approved;
    }
    if (pending.question.purpose === 'destructive-approval' && pending.destructivePreview && this.production) {
      await this.production.recordDestructiveApproval(
        userId,
        sessionId,
        pending.destructivePreview.receipt,
        result.selectedOption?.action === 'approve' ? 'APPROVED' : 'REJECTED',
      );
    }
    await this.runtime.interrupt?.(userId, pending.binding.threadId).catch(() => false);
    pending.resolve({ question: pending.question, result });
  }

  private async execute(
    userId: string,
    sessionId: string,
    selection: AgentSelection,
    referencedNodes: AgentReferencedNode[],
    continuation?: AgentContinuation,
  ): Promise<void> {
    let directorThreadId = '';
    let releaseRuntime: (() => void) | null = null;
    let lease = 1;
    try {
      const record = await this.store.getRecord(userId, sessionId);
      lease = record.lease;
      await this.store.transition(userId, sessionId, lease, ['QUEUED'], 'PLANNING');
      await this.store.appendSessionEvent(userId, sessionId, lease, 'agent.progress', {
        role: 'orchestrator', state: 'context', message: '正在读取画布、素材、Skills 与模型配置',
      });
      const focusNodeIds = new Set(referencedNodes.map((node) => node.id));
      const discoveredAssetIds = continuation ? await this.store.restoreDiscoveredAssetIds(userId, sessionId) : new Set<string>();
      const context = await this.contextSnapshot(userId, sessionId, focusNodeIds, discoveredAssetIds);
      await this.store.appendSessionEvent(userId, sessionId, lease, 'agent.progress', {
        role: 'orchestrator', state: 'ready', message: '上下文快照已准备，正在启动主 Agent',
      });
      const workflowRequest = `${record.prompt}\n${continuation?.message ?? ''}`;
      const workflowKind = canvasWorkflowKind(workflowRequest);
      if (workflowKind === 'music-video') {
        await this.store.appendSessionEvent(userId, sessionId, lease, 'agent.progress', {
          role: 'orchestrator',
          name: 'MV Skill',
          state: 'skill_loaded',
          skillName: MV_PRODUCTION_SYSTEM_SKILL.name,
          skillVersion: MV_PRODUCTION_SYSTEM_SKILL.version.version,
          message: `已加载 MV Skill · ${MV_PRODUCTION_SYSTEM_SKILL.name} v${MV_PRODUCTION_SYSTEM_SKILL.version.version}`,
        });
      }
      const storyChanged = continuation ? this.messageChangesApprovedStory(continuation.message) : false;
      const productionPlanChanged = continuation ? this.messageChangesProductionPlan(continuation.message) : false;
      const productionPlanRetry = continuation ? this.messageRequestsProductionRetry(continuation.message) : false;
      const productionPlanMode = this.production?.featureMode() ?? 'off';
      const productionScopedContext: ProductionScopedContext = {
        focusedNodeIds: [...focusNodeIds],
        executionBudget: context.production.project.context.mvExecution,
        manualMvReview: workflowKind === 'music-video' && context.production.project.context?.mvReviewMode !== 'agent',
        ...splitProductionDirectives(continuation ? [continuation.message] : []),
        availableAssetFacts: this.productionAssets(context, discoveredAssetIds, record.prompt).map((asset) => ({
          id: asset.id,
          name: asset.name,
          kind: asset.kind,
          ...(asset.imageAnalysis?.text ? { imageAnalysis: asset.imageAnalysis.text.slice(0, 4_000) } : {}),
        })),
        generationDefaults: context.generationDefaults,
      };
      const productionPlan = await this.production?.begin({
        userId,
        sessionId,
        prompt: workflowRequest.trim(),
        workflowKind,
        referencedNodeIds: [...focusNodeIds],
        canvasRevision: context.canvas.revision,
        settingsRevision: context.production.project.settingsRevision,
        graph: context.canvas.graph,
        invalidateExistingArtifacts: productionPlanChanged,
        renewExistingPlan: !productionPlanChanged && productionPlanRetry,
      }) ?? null;
      const storyApprovalRequired = this.storyApprovalRequired(workflowRequest, workflowKind);
      const restoredStoryState = continuation && isProductionVideoWorkflow(workflowKind)
        ? await this.restoreStoryWorkflowState(userId, sessionId)
        : null;
      if (continuation && restoredStoryState) {
        Object.assign(productionScopedContext, splitProductionDirectives([...restoredStoryState.userDirectives, continuation.message]));
        productionScopedContext.userFeedback = productionScopedContext.creativeDirectives;
      }
      const restoredStoryProposal = storyChanged ? undefined : restoredStoryState?.approvedStoryProposal;
      const lyricsLookupRequired = this.mvLyricsLookupRequired(workflowRequest, workflowKind);
      const restoredLyricsEvidence = continuation && workflowKind === 'music-video'
        ? await this.store.latestLyricsLookupEvidence(userId, sessionId) : null;
      const control: DirectorControl = {
        finishRequested: false,
        warnings: [],
        focusMode: focusNodeIds.size > 0,
        focusNodeIds,
        workflowKind,
        storyApprovalRequired,
        mvDeliveryRequired: workflowKind === 'music-video' && requestsMvDelivery(workflowRequest),
        storyApproved: !storyApprovalRequired || Boolean(restoredStoryProposal),
        lyricsLookupApproved: workflowKind === 'music-video'
          && (lyricsLookupRequired || this.userRequestedLyricsLookup(workflowRequest)),
        lyricsLookupRequired,
        lyricsLookupAttempted: restoredLyricsEvidence !== null,
        ...(restoredLyricsEvidence ? { lyricsEvidence: restoredLyricsEvidence } : {}),
        lyricsLookupDeclined: false,
        ...(restoredStoryProposal ? { approvedStoryProposal: restoredStoryProposal } : {}),
        completedSubagentIds: storyChanged ? new Set() : restoredStoryState?.completedSubagentIds ?? new Set(),
        completedAssetReviewSubagentIds: productionPlanChanged ? new Set() : restoredStoryState?.completedAssetReviewSubagentIds ?? new Set(),
        completedShotReviewSubagentIds: productionPlanChanged ? new Set() : restoredStoryState?.completedShotReviewSubagentIds ?? new Set(),
        createdNodeIds: new Set(),
        discoveredAssetIds,
        createdNodeTypes: new Map(),
        referenceAssetNodeIds: new Set(referencedNodes.filter((node) => node.type === 'asset.reference').map((node) => node.id)),
        visionEnabled: selection.supportsVision,
        productionPlanMode,
        ...(productionPlan ? { productionPlan } : {}),
        productionScopedContext,
        activeProductionWorkerThreadIds: new Set(),
      };
      control.productionAssignmentRunner = (assignment) => this.runProductionAssignment(
        { userId, sessionId, threadId: directorThreadId, lease },
        selection,
        control,
        assignment,
      );
      this.directorControls.set(sessionId, control);
      const handler = (name: string, args: JsonValue, toolContext: CodexDynamicToolContext) => {
        if (!directorThreadId || toolContext.threadId !== directorThreadId) {
          throw new DomainError('AGENT_TOOL_FORBIDDEN', '动态工具线程未登记', HttpStatus.FORBIDDEN);
        }
        return this.handleDirectorTool(
          { userId, sessionId, threadId: directorThreadId, lease },
          responsesDirectorToolNames[name] ?? name,
          args,
          toolContext,
          control,
        );
      };
      const threadMode: CodexAgentThreadMode = productionPlanMode === 'on'
        && productionPlan?.routing.profile !== 'DIRECT_EDIT'
        ? 'production-director'
        : 'director';
      const threadInput = {
        userId,
        modelId: selection.modelId,
        reasoningEffort: selection.reasoningEffort,
        baseInstructions: this.directorInstructions(
          selection.runtimeProfile.type,
          selection.supportsVision,
          productionPlanMode === 'on' ? productionPlan ?? undefined : undefined,
          workflowKind,
        ),
        runtimeProfile: selection.runtimeProfile,
        threadMode,
        toolHandler: handler,
        onCollaborationEvent: async (event: CodexCollaborationEvent) => {
          if (control.waitingForAnswer) return;
          this.recordCollaborationEvent(control, event);
          if (control.productionPlanMode === 'on' && this.production) {
            const reconciliation = await this.production.handleCollaborationEvent(userId, sessionId, event);
            if (reconciliation.handled && reconciliation.status === 'FAILED') {
              control.warnings.push(reconciliation.errorMessage ?? '类型化角色任务输出未通过校验');
              await this.store.appendSessionEvent(userId, sessionId, lease, 'warning', {
                role: 'orchestrator',
                code: reconciliation.errorCode ?? 'PRODUCTION_ROLE_FAILED',
                assignmentId: reconciliation.assignmentId,
                message: reconciliation.errorMessage ?? '类型化角色任务输出未通过校验',
              });
            }
          }
          return this.store.appendSessionEvent(
            userId,
            sessionId,
            lease,
            event.type as AgentEventType,
            this.toInputJson(control.productionPlanMode === 'on' && this.production
              ? this.production.publicEventPayload(event)
              : event.payload),
          );
        },
      };
      const durableThreadId = continuation ? record.directorThreadId : null;
      const dynamicTools = this.directorTools(selection.runtimeProfile.type, selection.supportsVision, productionPlanMode === 'on' ? productionPlan ?? undefined : undefined, workflowKind);
      const toolsetHash = hashProductionValue(dynamicTools);
      let resumedDurableThread = false;
      let fallbackUserDirectives: string[] = [];
      if (durableThreadId) {
        directorThreadId = durableThreadId;
        try {
          // thread/resume cannot replace dynamicTools in the current Codex protocol.
          const priorTools = await this.prisma.auditLog.findFirst({ where: { userId, action: 'DIRECTOR_TOOLSET', entityId: durableThreadId }, orderBy: { createdAt: 'desc' }, select: { data: true } });
          if ((priorTools?.data as { toolsetHash?: string } | null)?.toolsetHash !== toolsetHash) throw new DomainError('DIRECTOR_TOOLSET_CHANGED', '工具清单已升级，正在保留制作计划并更新主 Agent 运行上下文');
          directorThreadId = await this.runtime.resumeThread({ ...threadInput, threadId: durableThreadId });
          resumedDurableThread = true;
        } catch (resumeError) {
          const priorDirectives = [...(restoredStoryState?.userDirectives ?? [])];
          let currentDirectiveIndex = -1;
          for (let index = priorDirectives.length - 1; index >= 0; index -= 1) {
            if (priorDirectives[index] === continuation?.message) {
              currentDirectiveIndex = index;
              break;
            }
          }
          if (currentDirectiveIndex >= 0) priorDirectives.splice(currentDirectiveIndex, 1);
          fallbackUserDirectives = [record.prompt, ...priorDirectives];
          await this.store.appendSessionEvent(userId, sessionId, lease, 'agent.progress', {
            role: 'orchestrator', state: 'context_fallback', message: resumeError instanceof DomainError && resumeError.code === 'DIRECTOR_TOOLSET_CHANGED' ? resumeError.message : '原生线程不可恢复，已根据当前画布和历史用户决策建立新线程',
          });
          try {
            directorThreadId = await this.runtime.startThread({
              ...threadInput,
              dynamicTools,
            });
          } catch {
            throw resumeError;
          }
        }
      } else {
        directorThreadId = await this.runtime.startThread({
          ...threadInput,
          dynamicTools,
        });
      }
      if (resumedDurableThread) {
        const usage = await this.store.latestContextUsage(userId, sessionId);
        if (usage && this.shouldCompactDirectorContext(usage, productionPlanMode)) {
          await this.store.appendSessionEvent(userId, sessionId, lease, 'agent.progress', {
            role: 'orchestrator', state: 'context_compacting', message: productionPlanMode === 'on' ? '上下文较长，正在从保存的制作计划恢复精简上下文' : '上下文较长，正在使用 Codex 原生压缩',
          });
          try {
            if (productionPlanMode === 'on') {
              await this.runtime.detachThreadTree(userId, directorThreadId);
              const priorDirectives = [...(restoredStoryState?.userDirectives ?? [])];
              const currentIndex = priorDirectives.lastIndexOf(continuation?.message ?? '');
              if (currentIndex >= 0) priorDirectives.splice(currentIndex, 1);
              fallbackUserDirectives = [record.prompt, ...priorDirectives];
              directorThreadId = await this.runtime.startThread({ ...threadInput, dynamicTools });
              resumedDurableThread = false;
              await this.store.appendSessionEvent(userId, sessionId, lease, 'agent.progress', {
                role: 'orchestrator', state: 'context_checkpoint_restored', message: '已从保存的制作计划恢复精简上下文，稿件与用户决定保留，正文按需读取',
              });
            } else await this.runtime.compactThread(userId, directorThreadId);
            await this.runtime.flushCollaborationEvents(userId, directorThreadId);
          } catch (error) {
            await this.store.appendSessionEvent(userId, sessionId, lease, 'warning', {
              role: 'orchestrator',
              message: `原生上下文压缩未完成，保留制作计划并更新运行上下文：${error instanceof Error ? error.message : '未知错误'}`,
            });
            // A timed-out compact turn may still own the native thread. Never submit
            // another turn to it; durable artifacts remain in the product session.
            await this.runtime.interrupt(userId, directorThreadId).catch(() => undefined);
            await this.runtime.detachThreadTree(userId, directorThreadId);
            const priorDirectives = [...(restoredStoryState?.userDirectives ?? [])];
            const currentIndex = priorDirectives.lastIndexOf(continuation?.message ?? '');
            if (currentIndex >= 0) priorDirectives.splice(currentIndex, 1);
            fallbackUserDirectives = [record.prompt, ...priorDirectives];
            directorThreadId = await this.runtime.startThread({ ...threadInput, dynamicTools });
            resumedDurableThread = false;
          }
        }
      }

      if (!resumedDurableThread) await this.prisma.auditLog.create({ data: { userId, action: 'DIRECTOR_TOOLSET', entityType: 'CodexThread', entityId: directorThreadId, data: { toolsetHash, sessionId } } });
      releaseRuntime = await this.runtime.retainThread(userId, directorThreadId);
      await this.store.registerThread(userId, sessionId, lease, 'director', directorThreadId, {
        parentRole: 'orchestrator',
        task: '理解需求、按需委派只读子 Agent，并渐进修改画布',
        modelId: selection.modelId,
        reasoningEffort: selection.reasoningEffort,
        input: this.toInputJson({
          request: continuation?.message ?? record.prompt,
          continued: Boolean(continuation),
          canvasRevision: context.canvas.revision,
          referencedNodes: referencedNodes.map(({ id, name, type }) => ({ id, name, type })),
        }),
      });
      await this.store.transition(userId, sessionId, lease, ['PLANNING'], 'RUNNING');
      await this.store.appendSessionEvent(userId, sessionId, lease, 'agent.progress', {
        role: 'director', state: 'starting', message: '主 Agent 已接管任务，并将自行决定是否委派子 Agent',
      });

      let nextMessage = resumedDurableThread && continuation
        ? this.directorContinuationPrompt(
          continuation.message,
          context,
          referencedNodes,
          control.workflowKind ?? 'general',
          Boolean(control.storyApprovalRequired),
          Boolean(control.storyApproved),
          control.approvedStoryProposal,
          control.productionPlanMode === 'on' ? control.productionPlan : undefined,
          selection.runtimeProfile.type,
        )
        : this.directorPrompt(
          continuation?.message ?? record.prompt,
          context,
          referencedNodes,
          selection.runtimeProfile.type,
          control.workflowKind ?? 'general',
          Boolean(control.storyApprovalRequired),
          Boolean(control.storyApproved),
          control.approvedStoryProposal,
          fallbackUserDirectives,
          control.productionPlanMode === 'on' ? control.productionPlan : undefined,
        );
      let completionAttempts = 0;
      while (completionAttempts < 3 && !control.finishRequested) {
        const turn = await this.runAgentTurn(userId, sessionId, lease, 'director', directorThreadId, nextMessage, control);
        await this.runtime.flushCollaborationEvents(userId, directorThreadId);
        if (control.blockingError) throw control.blockingError;
        const waitingForAnswer = control.waitingForAnswer;
        if (waitingForAnswer) {
          const resolution = await waitingForAnswer;
          if (control.waitingForAnswer === waitingForAnswer) delete control.waitingForAnswer;
          nextMessage = this.questionAnswerPrompt(resolution);
          continue;
        }
        if (control.finishRequested) break;
        this.assertCompleted(turn, 'DIRECTOR_TURN_FAILED');
        completionAttempts += 1;
        nextMessage = `这是应用的自动续跑提醒，不是新的用户指令，也不代表维护已完成或用户已批准下一步。严格遵守最新用户要求：若用户明确要求暂停、等待部署或等通知，调用 user.ask（Responses 模式用 user_ask）保持等待，不得自行解除暂停。否则继续未完成工作；类型化制片只通过 production.prepareAssignment（Responses 模式用 production_prepare_assignment）调度已路由角色。${this.directorCompletionProtocol(selection.runtimeProfile.type, control.workflowKind ?? 'general')}`;
      }
      if (!control.finishRequested) throw new DomainError('DIRECTOR_DID_NOT_FINISH', 'Director 未调用 canvas.finish');
      await this.store.complete(userId, sessionId, lease, [...new Set(control.warnings)]);
    } catch (error) {
      const code = error instanceof DomainError ? error.code : 'AGENT_SESSION_FAILED';
      const message = error instanceof Error ? error.message : 'Agent Session 执行失败';
      await this.store.fail(userId, sessionId, lease, code, message).catch(() => undefined);
    } finally {
      this.cancelPendingQuestion(sessionId, 'Agent Session 已结束，待回答问题已取消');
      this.directorControls.delete(sessionId);
      if (directorThreadId) await this.runtime.detachThreadTree(userId, directorThreadId).catch(() => undefined);
      releaseRuntime?.();
    }
  }

  private async runAgentTurn(
    userId: string,
    sessionId: string,
    lease: number,
    role: 'director',
    threadId: string,
    message: string,
    control?: DirectorControl,
  ): Promise<CodexAgentTurnResult> {
    let eventQueue = Promise.resolve();
    let receivedFirstDelta = false;
    const startedAt = Date.now();
    await this.store.appendSessionEvent(userId, sessionId, lease, 'agent.progress', {
      role,
      state: 'thinking',
      message: this.agentProgressMessage(),
    });
    try {
      const turn = await this.runtime.runTurn({
        userId,
        threadId,
        message,
        firstActivityTimeoutMs: 90_000,
        timeoutMs: null,
        onDelta: (delta, channel, context) => {
          if (control?.waitingForAnswer) return;
          const firstDelta = !receivedFirstDelta;
          receivedFirstDelta = true;
          eventQueue = eventQueue
            .then(() => firstDelta
              ? this.store.appendSessionEvent(userId, sessionId, lease, 'agent.progress', {
                role, state: 'streaming', message: `${this.roleDisplayName()} 已开始返回内容`,
              })
              : undefined)
            .then(() => this.store.appendSessionEvent(userId, sessionId, lease, 'agent.text.delta', {
              role, ...(context?.turnId ? { turnId: context.turnId } : {}), delta, channel,
            }))
            .catch(() => undefined);
          return eventQueue;
        },
        onUsage: (usage) => {
          eventQueue = eventQueue
            .then(() => this.store.appendSessionEvent(userId, sessionId, lease, 'agent.usage', { role, ...usage }))
            .catch(() => undefined);
          return eventQueue;
        },
      });
      await eventQueue;
      await this.store.appendSessionEvent(userId, sessionId, lease, 'agent.completed', {
        role,
        status: turn.status,
        turnId: turn.turnId,
        durationMs: Date.now() - startedAt,
        outputFormat: 'markdown',
        output: turn.text,
      }).catch(() => undefined);
      return turn;
    } catch (error) {
      await eventQueue;
      await this.store.appendSessionEvent(userId, sessionId, lease, 'agent.failed', {
        role,
        durationMs: Date.now() - startedAt,
        message: error instanceof Error ? error.message.slice(0, 2_000) : 'Agent Turn 失败',
      }).catch(() => undefined);
      throw error;
    }
  }

  private async handleDirectorTool(
    binding: AgentToolBinding,
    name: string,
    args: JsonValue,
    toolContext: CodexDynamicToolContext,
    control: DirectorControl,
  ): Promise<unknown> {
    if (control.waitingForAnswer) {
      throw new DomainError(
        'AGENT_QUESTION_PENDING',
        '当前问题尚未回答，Director 已暂停，不能调用其他工具。',
        HttpStatus.CONFLICT,
      );
    }
    await this.store.appendSessionEvent(binding.userId, binding.sessionId, binding.lease, 'tool.started', {
      role: 'director', name, callId: toolContext.callId, arguments: name === 'canvas.image' ? this.imageToolEventArguments(args) : args,
    });
    try {
      this.assertLyricsLookupBeforeProduction(name, control);
      if (control.productionPlanMode === 'on'
        && control.productionPlan?.routing.profile !== 'DIRECT_EDIT'
        && ['production.update', 'canvas.create', 'canvas.group', 'canvas.apply'].includes(name)) {
        throw new DomainError(
          'PRODUCTION_LOW_LEVEL_WRITE_FORBIDDEN',
          '当前生产档位只能通过已预览的确定性制片计划原子提交画布',
          HttpStatus.FORBIDDEN,
        );
      }
      let result: unknown;
      if (name === 'canvas.inspect') {
        const inspection = canvasInspectInputSchema.parse(args);
        const [canvas, generation] = await Promise.all([
          this.store.inspectCanvas(binding.userId, binding.sessionId),
          this.generationContext(binding.userId),
        ]);
        const visibleCanvas = control.focusMode ? this.scopeCanvas(canvas, control.focusNodeIds) : canvas;
        result = { ...visibleCanvas, graph: canvasInspectionGraph(visibleCanvas.graph, inspection.nodeIds), generation };
      } else if (name === 'production.inspect') {
        result = await this.store.inspectProduction(binding, productionInspectInputSchema.parse(args));
      } else if (name === 'production.update') {
        if (JSON.stringify(args).includes('mvExecution')) throw new DomainError('MV_BUDGET_READ_ONLY', 'Agent 不能修改自己的付费授权或额度');
        this.assertStoryWriteApproved(control);
        result = await this.store.updateProduction(binding, productionUpdateInputSchema.parse(args));
      } else if (name === 'production.inspectPlan') {
        const input = inspectProductionPlanInputSchema.parse(args);
        if (!this.production || control.productionPlanMode !== 'on') {
          throw new DomainError('PRODUCTION_PLAN_NOT_ACTIVE', '类型化制片计划当前未启用', HttpStatus.CONFLICT);
        }
        result = {
          ...await this.production.inspect(binding.userId, binding.sessionId, input, true),
          executionControl: control.productionScopedContext?.executionControl ?? { instructions: [] },
          ...(control.workflowKind === 'music-video' ? { qualityWorkflow: { mode: control.productionScopedContext?.manualMvReview !== false ? 'manual' : 'agent' } } : {}),
        };
      } else if (name === 'production.prepareAssignment' || name === 'production.prepareAssignments') {
        const inputs = name === 'production.prepareAssignments'
          ? productionAssignmentBatchSchema.parse(args).assignments
          : [prepareProductionAssignmentInputSchema.parse(args)];
        if (!this.production || control.productionPlanMode !== 'on' || !control.productionPlan) {
          throw new DomainError('PRODUCTION_PLAN_NOT_ACTIVE', '类型化制片计划当前未启用', HttpStatus.CONFLICT);
        }
        const freshContext = await this.contextSnapshot(binding.userId, binding.sessionId, new Set(), control.discoveredAssetIds);
        if (control.productionPlan.state === 'COMMITTED') {
          control.productionPlan = await this.production.reopenCommittedPlan(binding.userId, binding.sessionId, control.productionPlan, await this.store.inspectProductionCompilation(binding));
        }
        control.productionScopedContext = {
          focusedNodeIds: control.productionScopedContext?.focusedNodeIds ?? [],
          generationDefaults: freshContext.generationDefaults,
          musicEvidence: { lyrics: control.lyricsEvidence ?? null, audioAnalysis: await this.mvTools?.musicEvidence?.(binding.userId, binding.sessionId) ?? null },
          executionBudget: freshContext.production.project.context.mvExecution,
          manualMvReview: control.workflowKind === 'music-video' && freshContext.production.project.context.mvReviewMode !== 'agent',
          userFeedback: control.productionScopedContext?.userFeedback,
          creativeDirectives: control.productionScopedContext?.creativeDirectives,
          executionControl: control.productionScopedContext?.executionControl,
          mediaReviewEvidence: freshContext.canvas.graph.nodes.flatMap(node => node.mediaReview && node.mediaReview.status !== 'accepted' ? [{ nodeId: node.id, artifactIds: node.productionSource?.artifactRefs.map(ref => ref.artifactId) ?? [], assetId: node.mediaReview.assetId, status: node.mediaReview.status, findings: node.mediaReview.findings, note: node.mediaReview.note ?? '' }] : []),
          availableAssetFacts: this.productionAssets(freshContext, control.discoveredAssetIds, control.productionPlan.request.originalPrompt).map((asset) => ({ id: asset.id, name: asset.name, kind: asset.kind, ...(asset.imageAnalysis ? { imageAnalysis: asset.imageAnalysis.text.slice(0, 4000) } : {}), ...(asset.mediaProbe ? { mediaProbe: asset.mediaProbe } : {}) })),
        };
        const prepared: Array<{ assignment: PreparedProductionAssignment } | { failure: Record<string, unknown> }> = [];
        // Prepare serially against one context, then run only the independent
        // workers concurrently. Database writes remain short transactions.
        for (const input of inputs) {
          try {
            control.productionAbortController?.signal.throwIfAborted();
            prepared.push({ assignment: await this.production.prepareAssignment(
              binding.userId, binding.sessionId, control.productionPlan.id, input, control.productionScopedContext,
            ) });
          } catch (error) {
            if (name === 'production.prepareAssignment') throw error;
            prepared.push({ failure: { role: input.role, status: 'FAILED',
              scope: { shotIds: 'shotIds' in input ? input.shotIds ?? [] : [], reviewArtifactIds: 'reviewArtifactIds' in input ? input.reviewArtifactIds ?? [] : [],
                ...('promptTask' in input && input.promptTask ? { promptTask: input.promptTask } : {}),
                ...('revisionArtifactIds' in input && input.revisionArtifactIds ? { revisionArtifactIds: input.revisionArtifactIds } : {}) },
              errorCode: error instanceof DomainError ? error.code : 'PRODUCTION_ASSIGNMENT_FAILED',
              errorMessage: error instanceof Error ? error.message : '任务准备失败',
              ...(error instanceof DomainError && error.details ? { details: error.details } : {}),
            } });
          }
        }
        if (name === 'production.prepareAssignment') {
          const item = prepared[0]!;
          if (!('assignment' in item)) throw new Error('Missing production assignment');
          result = control.productionAssignmentRunner ? await control.productionAssignmentRunner(item.assignment) : item.assignment;
        } else {
          const outcomes = await Promise.all(prepared.map(async item => {
            if ('failure' in item) return item.failure;
            try {
              return control.productionAssignmentRunner ? await control.productionAssignmentRunner(item.assignment) : item.assignment;
            } catch (error) {
              return { assignmentId: item.assignment.assignmentId, role: item.assignment.role, scope: item.assignment.scope,
                status: 'FAILED', errorCode: error instanceof DomainError ? error.code : 'PRODUCTION_ASSIGNMENT_FAILED',
                errorMessage: error instanceof Error ? error.message : '专业任务失败',
              };
            }
          }));
          result = { assignments: outcomes, instruction: '逐项查看结果并采纳成功原稿；只修复失败任务，不要重跑整个批次。' };
        }
      } else if (name === 'production.acceptArtifact') {
        if (!this.production || control.productionPlanMode !== 'on') {
          throw new DomainError('PRODUCTION_PLAN_NOT_ACTIVE', '类型化制片计划当前未启用', HttpStatus.CONFLICT);
        }
        const input = acceptProductionArtifactInputSchema.parse(args);
        result = await this.production.acceptArtifact(
          binding.userId,
          binding.sessionId,
          input.artifactId,
          binding.threadId,
          input.restoreInvalidated ?? false,
        );
      } else if (name === 'production.adoptPlan') {
        if (!this.production || control.productionPlanMode !== 'on' || !control.productionPlan) {
          throw new DomainError('PRODUCTION_PLAN_NOT_ACTIVE', '类型化制片计划当前未启用', HttpStatus.CONFLICT);
        }
        result = await this.production.adoptPlan(
          binding.userId,
          binding.sessionId,
          control.productionPlan.id,
          binding.threadId,
          adoptProductionPlanInputSchema.parse(args),
          await this.store.inspectProductionCompilation(binding),
        );
        control.productionPlan = result as ProductionPlanV1;
      } else if (name === 'canvas.commitProductionPlan') {
        if (!this.production || control.productionPlanMode !== 'on' || !control.productionPlan) {
          throw new DomainError('PRODUCTION_PLAN_NOT_ACTIVE', '类型化制片计划当前未启用', HttpStatus.CONFLICT);
        }
        const toolInput = productionCommitToolInputSchema.parse(args);
        const input = { ...toolInput, lease: binding.lease };
        const context = await this.store.inspectProductionCompilation(binding);
        const prepared = await this.production.prepareCanvasMutation({
          userId: binding.userId,
          sessionId: binding.sessionId,
          planId: input.planId,
          planHash: input.planHash,
          graph: context.graph,
          canvasRevision: context.canvasRevision,
          settingsRevision: context.settingsRevision,
          projectContext: context.projectContext,
          sceneContext: context.sceneContext,
          ...(input.pilotShotIds ? { pilotShotIds: input.pilotShotIds } : {}),
          ...(input.referenceOnly ? { referenceOnly: true } : {}),
        });
        if (!prepared.gateResult.valid || !prepared.mutation || !prepared.graph) {
          await this.store.appendSessionEvent(binding.userId, binding.sessionId, binding.lease, 'production.gate.failed', {
            planId: input.planId,
            planHash: input.planHash,
            issueCount: prepared.gateResult.issues.length,
            issues: prepared.gateResult.issues,
          });
          if (input.mode === 'commit') {
            throw new DomainError('PRODUCTION_GATE_FAILED', '制片门禁未通过，画布没有写入', HttpStatus.CONFLICT, prepared.gateResult);
          }
          result = { mode: 'preview', gateResult: prepared.gateResult, mutation: null };
        } else if (input.mode === 'preview') {
          result = await this.store.saveProductionPreview(binding, input, prepared.mutation, prepared.gateResult);
        } else {
          const committed = await this.store.commitProductionPlan(
            binding,
            input,
            prepared.mutation,
            prepared.graph,
            prepared.gateResult,
          );
          control.productionPlan = committed.plan;
          control.createdNodeIds = new Set([
            ...(control.createdNodeIds ?? []),
            ...Object.values(committed.idMap),
          ]);
          result = committed;
        }
      } else if (name === 'assets.inspect') {
        const input = assetInspectInputSchema.parse(args);
        result = await this.inspectAsset(binding.userId, input, Boolean(control.visionEnabled));
        await this.rememberDiscoveredAssets(binding, control, [input.assetId]);
      } else if (name === 'assets.search') {
        const input = parseAssetSearchInput(args);
        result = await this.searchAssets(binding.userId, input);
        if (input.query) await this.rememberDiscoveredAssets(binding, control, (result as Array<{ id: string }>).map(asset => asset.id));
      } else if (name in mvToolSchemas) {
        if (control.workflowKind !== 'music-video' || !this.mvTools || toolContext.threadId !== binding.threadId) throw new DomainError('MV_TOOL_FORBIDDEN', '仅 MV 主导演可使用制片工具');
        result = await this.mvTools.execute(binding.userId, binding.sessionId, name as keyof typeof mvToolSchemas, args);
        if (name === 'mv_music_import' && result && typeof result === 'object' && 'assetId' in result && typeof result.assetId === 'string') {
          await this.rememberDiscoveredAssets(binding, control, [result.assetId]);
        }
      } else if (name === 'lyrics.lookup') {
        if (control.workflowKind !== 'music-video') {
          throw new DomainError('AGENT_LYRICS_LOOKUP_FORBIDDEN', '联网歌词检索只对 MV 工作流开放', HttpStatus.FORBIDDEN);
        }
        if (!control.lyricsLookupApproved) {
          throw new DomainError(
            'AGENT_LYRICS_LOOKUP_APPROVAL_REQUIRED',
            '用户尚未授权联网歌词检索。歌曲元数据本身即表示允许检索；否则先用 user.ask 的 purpose=lyrics-lookup 说明会向 LRCLIB、LrcAPI 与网易云音乐发送曲名、歌手、专辑和时长，并取得同意。',
            HttpStatus.CONFLICT,
          );
        }
        result = await lookupTimedLyrics(lyricsLookupInputSchema.parse(args));
        control.lyricsLookupAttempted = true;
        control.lyricsEvidence = result;
        if (control.productionScopedContext) control.productionScopedContext.musicEvidence = result;
      } else if (name === 'canvas.create') {
        this.assertStoryWriteApproved(control);
        const batch = this.parseCanvasCreateBatch(args);
        this.assertCreateMatchesWorkflow(batch, control);
        result = await this.store.applyOperations(binding, batch);
        this.updateFocusAfterApply(control, result);
      } else if (name === 'canvas.group') {
        this.assertStoryWriteApproved(control);
        const batch = this.parseCanvasGroupBatch(args);
        this.assertCreateMatchesWorkflow(batch, control);
        result = await this.store.applyOperations(binding, batch);
        this.updateFocusAfterApply(control, result);
      } else if (name === 'canvas.image') {
        if (!control.visionEnabled) throw new DomainError('AGENT_VISION_NOT_ENABLED', '当前 Agent 模型未确认支持图片输入', HttpStatus.FORBIDDEN);
        const imageInput = canvasImageInputSchema.parse(args);
        result = await this.handleCanvasImage(binding, imageInput);
      } else if (name === 'canvas.apply') {
        this.assertStoryWriteApproved(control);
        result = await this.store.applyOperations(binding, await this.parseCanvasOperationBatch(binding, args));
        this.updateFocusAfterApply(control, result);
      } else if (name === 'canvas.layout') {
        const input = canvasLayoutInputSchema.parse(args);
        result = await this.store.applyOperations(binding, { requestId: input.requestId, operations: [{ type: 'canvas.layout', direction: 'RIGHT', origin: { x: 80, y: 80 }, layerGap: 360, nodeGap: 220 }] });
      } else if (name === 'canvas.validate') {
        emptyToolInputSchema.parse(args);
        result = await this.validateCanvas(binding.userId, binding.sessionId, control.focusMode ? control.focusNodeIds : undefined);
      } else if (name === 'canvas.finish') {
        this.assertStoryWriteApproved(control);
        finishInputSchema.parse(args);
        result = await this.finishCanvas(binding, control);
      } else if (name === 'user.ask') {
        const question = agentQuestionDraftSchema.parse(args);
        if (question.storyArtifactId) {
          if (control.productionPlanMode !== 'on' || !this.production) throw new DomainError('PRODUCTION_PLAN_NOT_ACTIVE', '原稿确认需要已启用的类型化制片计划', HttpStatus.CONFLICT);
          question.proposal = await this.production.storyApprovalProposal(binding.userId, binding.sessionId, question.storyArtifactId);
        }
        if (question.purpose === 'story-approval' && control.productionPlanMode === 'on' && this.production) {
          await this.production.assertStoryApprovalReady(binding.userId, binding.sessionId, question.proposal);
        }
        result = await this.askUser(binding, question, control, toolContext.callId);
      } else {
        throw new DomainError('AGENT_TOOL_FORBIDDEN', `未授权的动态工具：${name}`, HttpStatus.FORBIDDEN);
      }
      if (name !== 'user.ask') {
        const imageEventResult = name === 'assets.inspect' ? this.assetInspectEventResult(args)
          : name === 'canvas.image' ? this.imageToolEventResult(args, result) : undefined;
        const summary = (name === 'canvas.create' || name === 'canvas.group' || name === 'canvas.apply') && result && typeof result === 'object'
          ? {
            role: 'director', name, callId: toolContext.callId,
            revision: (result as { revision?: unknown }).revision,
            operationCount: (result as { operations?: unknown[] }).operations?.length ?? 0,
            result: this.toolEventResult(name, result),
          }
          : { role: 'director', name, callId: toolContext.callId, result: imageEventResult ?? this.toolEventResult(name, result) };
        await this.store.appendSessionEvent(binding.userId, binding.sessionId, binding.lease, 'tool.completed', summary as Prisma.InputJsonValue);
        if (name === 'canvas.finish' && control.finishRequested) {
          setImmediate(() => { void this.runtime.interrupt?.(binding.userId, binding.threadId).catch(() => false); });
        }
      }
      return result;
    } catch (error) {
      await this.store.appendSessionEvent(binding.userId, binding.sessionId, binding.lease, 'tool.failed', {
        role: 'director', name, callId: toolContext.callId,
        message: error instanceof Error ? error.message.slice(0, 2_000) : '工具调用失败',
      }).catch(() => undefined);
      if (error instanceof DomainError
        && (error.code === 'AGENT_STORY_REVIEW_REQUIRED' || error.code === 'AGENT_STORY_APPROVAL_REQUIRED')
        && !control.blockingError) {
        control.blockingError = error;
        setImmediate(() => { void this.runtime.interrupt?.(binding.userId, binding.threadId).catch(() => false); });
      }
      throw error;
    }
  }

  private async runProductionAssignment(
    binding: AgentToolBinding,
    selection: AgentSelection,
    control: DirectorControl,
    assignment: PreparedProductionAssignment,
  ): Promise<unknown> {
    if (!this.production) throw new DomainError('PRODUCTION_PLAN_NOT_ACTIVE', '类型化制片计划当前未启用', HttpStatus.CONFLICT);
    const startedAt = Date.now();
    const signal = (control.productionAbortController ??= new AbortController()).signal;
    const workerEffort = selection.reasoningEffort;
    let workerThreadId = '';
    let assignmentFinished = false;
    let output = '';
    let eventQueue = Promise.resolve();
    const validatedDrafts = new ValidatedProductionDrafts(assignment.outputJsonSchema);
    const toolNames = specialistToolNames(assignment.role, selection.supportsVision);
    const emit = (type: AgentEventType, payload: Record<string, unknown>) => {
      eventQueue = eventQueue.then(() => this.store.appendSessionEvent(binding.userId, binding.sessionId, binding.lease, type, this.toInputJson({
        role: 'subagent', agentId: workerThreadId, assignmentId: assignment.assignmentId, ...payload,
      }))).then(() => undefined);
      return eventQueue;
    };
    let pendingText = '';
    let pendingTurnId: string | undefined;
    let lastTextFlush = Date.now();
    const flushText = () => {
      if (!pendingText) return eventQueue;
      const delta = pendingText;
      pendingText = '';
      lastTextFlush = Date.now();
      return emit('agent.text.delta', { delta, channel: 'message', turnId: pendingTurnId });
    };
    try {
      signal.throwIfAborted();
      workerThreadId = await this.runtime.startThread({
        userId: binding.userId,
        modelId: selection.modelId,
        reasoningEffort: workerEffort,
        baseInstructions: `你是${assignment.visibleName}，只完成应用签发的结构化制片任务。`,
        runtimeProfile: selection.runtimeProfile,
        threadMode: 'production-leaf',
        dynamicTools: toolNames.map(name => ({ type: 'function' as const, name,
          description: name === 'assets_inspect' ? '读取本任务授权素材。facts 返回真实元数据；支持识图时 image 返回原图，不能仅凭历史分析声称看过原图。' : name === 'assets_search' ? '搜索本任务已授权的用户上传素材；生成素材不参与搜索。' : specialistToolDescriptions[name as keyof typeof specialistToolDescriptions] ?? mvToolDescriptions[name as keyof typeof mvToolDescriptions],
          inputSchema: this.jsonSchema(name === 'assets_inspect' ? assetInspectInputSchema : name === 'assets_search' ? assetSearchInputSchema : specialistToolSchemas[name as keyof typeof specialistToolSchemas] ?? mvToolSchemas[name as keyof typeof mvToolSchemas]),
        })),
        toolHandler: async (name, args, context) => {
          if (context.threadId !== workerThreadId || !toolNames.includes(name)) throw new DomainError('PRODUCTION_TOOL_FORBIDDEN', '该工具不属于当前专业任务', HttpStatus.FORBIDDEN);
          await flushText();
          await emit('tool.started', { name, agentName: assignment.visibleName, callId: context.callId, arguments: name === 'production_validate_output' ? { draftCharacters: String((args as Record<string, JsonValue>)?.outputJson ?? '').length } : args });
          try {
            const validationDraft = name === 'production_validate_output' ? stripEmptyDraftReceipt(specialistToolSchemas.production_validate_output.parse(args).outputJson) : undefined;
            let result = await this.handleSpecialistTool(binding, assignment, name, validationDraft === undefined ? args : { outputJson: validationDraft }, selection.supportsVision);
            if (name === 'production_validate_output' && result && typeof result === 'object' && 'valid' in result && result.valid === true) {
              result = validatedDrafts.recordValidated(validationDraft!);
              await emit('agent.progress', { name: assignment.visibleName, state: 'working', message: '草稿结构校验通过，正在提交结果。' });
            }
            if (name === 'production_progress') await emit('agent.progress', { name: assignment.visibleName, state: 'working', message: specialistToolSchemas.production_progress.parse(args).message });
            await emit('tool.completed', { name, agentName: assignment.visibleName, callId: context.callId, result: name === 'assets_inspect' ? this.assetInspectEventResult(args) : this.toInputJson(result) });
            return result;
          } catch (error) {
            await emit('tool.failed', { name, agentName: assignment.visibleName, callId: context.callId, message: error instanceof Error ? error.message : '工具调用失败' });
            throw error;
          }
        },
      });
      control.activeProductionWorkerThreadIds?.add(workerThreadId);
      signal.throwIfAborted();
      await this.production.bindAssignmentWorker(binding.userId, binding.sessionId, assignment, workerThreadId);
      await this.store.appendSessionEvent(binding.userId, binding.sessionId, binding.lease, 'agent.started', {
        role: 'subagent',
        agentId: workerThreadId,
        threadId: workerThreadId,
        parentThreadId: binding.threadId,
        parentRole: 'director',
        name: assignment.visibleName,
        assignmentId: assignment.assignmentId,
        task: assignment.taskSummary ?? `${assignment.visibleName}：完成分配范围内的制片任务`,
        modelId: selection.modelId,
        reasoningEffort: workerEffort,
        input: this.toInputJson({ assignmentId: assignment.assignmentId, tools: toolNames, inputArtifactIds: assignment.inputArtifactIds ?? [], availableAssetIds: assignment.availableAssetIds ?? [], taskPrompt: assignment.taskPrompt, ...(assignment.scope ? { scope: assignment.scope } : {}) }),
      });
      await emit('agent.progress', { name: assignment.visibleName, state: 'ready', message: '已收到任务和授权工具，正在核查输入资料。' });
      const turn = await this.runtime.runTurn({
        userId: binding.userId,
        threadId: workerThreadId,
        message: assignment.taskPrompt,
        outputSchema: validatedDrafts.outputSchema as JsonValue,
        reasoningEffort: workerEffort,
        signal,
        onDelta: (delta, channel, context) => {
          if (channel !== 'message') return;
          pendingText += delta;
          pendingTurnId = context?.turnId;
          if (pendingText.length >= 384 || Date.now() - lastTextFlush >= 250) return flushText();
        },
        onUsage: usage => emit('agent.usage', { ...usage }),
      });
      output = turn.text;
      await flushText();
      await eventQueue;
      if (turn.status !== 'completed' || turn.error) {
        throw new DomainError(
          'PRODUCTION_ROLE_RUNTIME_FAILED',
          turn.error ?? `${assignment.visibleName}线程以 ${turn.status} 状态结束`,
          HttpStatus.BAD_GATEWAY,
        );
      }
      output = validatedDrafts.resolve(turn.text);
      signal.throwIfAborted();
      const completed = await this.production.completeAssignmentWorker(
        binding.userId,
        binding.sessionId,
        assignment,
        workerThreadId,
        output,
      );
      assignmentFinished = true;
      if (completed.status !== 'SUCCEEDED') {
        throw new DomainError(
          completed.errorCode ?? 'PRODUCTION_ROLE_OUTPUT_INVALID',
          completed.errorMessage ?? `${assignment.visibleName}输出未通过校验`,
          HttpStatus.UNPROCESSABLE_ENTITY,
        );
      }
      await this.store.appendSessionEvent(binding.userId, binding.sessionId, binding.lease, 'agent.completed', {
        role: 'subagent',
        agentId: workerThreadId,
        threadId: workerThreadId,
        parentThreadId: binding.threadId,
        parentRole: 'director',
        name: assignment.visibleName,
        assignmentId: assignment.assignmentId,
        durationMs: Date.now() - startedAt,
        outputCaptured: true,
        outputFormat: 'json',
        output,
        artifactIds: completed.artifactIds ?? [],
        reviewIds: completed.reviewIds ?? [],
      });
      return {
        assignmentId: assignment.assignmentId,
        role: assignment.role,
        visibleName: assignment.visibleName,
        attempt: assignment.attempt,
        status: 'SUCCEEDED',
        ...(assignment.scope ? { scope: assignment.scope } : {}),
        artifactIds: completed.artifactIds ?? [],
        reviewIds: completed.reviewIds ?? [],
        instruction: '专家输出已由应用层按 Schema 校验并入库；下一步调用 production.inspectPlan，并由 Root Director 决定采纳或修订。',
      };
    } catch (error) {
      await flushText().catch(() => undefined);
      await eventQueue.catch(() => undefined);
      const message = error instanceof Error ? error.message.slice(0, 2_000) : `${assignment.visibleName}执行失败`;
      if (workerThreadId && !assignmentFinished) {
        await this.production.failAssignmentWorker(
          binding.userId,
          binding.sessionId,
          assignment,
          workerThreadId,
          message,
        ).catch(() => undefined);
      }
      await this.store.appendSessionEvent(binding.userId, binding.sessionId, binding.lease, 'agent.failed', {
        role: 'subagent',
        agentId: workerThreadId || undefined,
        parentThreadId: binding.threadId,
        parentRole: 'director',
        name: assignment.visibleName,
        assignmentId: assignment.assignmentId,
        durationMs: Date.now() - startedAt,
        message,
        outputFormat: 'json',
        output,
        outputValidated: false,
      }).catch(() => undefined);
      throw error;
    } finally {
      if (workerThreadId) {
        control.activeProductionWorkerThreadIds?.delete(workerThreadId);
        await this.runtime.detachThreadTree(binding.userId, workerThreadId).catch(() => undefined);
      }
    }
  }

  private async handleSpecialistTool(binding: AgentToolBinding, assignment: PreparedProductionAssignment, name: string, args: JsonValue, supportsVision: boolean): Promise<unknown> {
    if (name === 'production_progress') { specialistToolSchemas.production_progress.parse(args); return { recorded: true }; }
    if (name === 'production_timeline_check') return checkProductionTimeline(specialistToolSchemas.production_timeline_check.parse(args));
    if (name === 'production_validate_output') return this.production!.validateAssignmentDraft(binding.userId, binding.sessionId, assignment, specialistToolSchemas.production_validate_output.parse(args).outputJson);
    if (name === 'production_capabilities') { specialistToolSchemas.production_capabilities.parse(args); return assignment.generationTargets; }
    if (name === 'production_read_artifact') {
      const { artifactId } = specialistToolSchemas.production_read_artifact.parse(args);
      if (!assignment.inputArtifactIds?.includes(artifactId)) throw new DomainError('PRODUCTION_ARTIFACT_OUT_OF_SCOPE', '原稿不属于本次任务输入', HttpStatus.FORBIDDEN);
      const result = await this.production!.inspect(binding.userId, binding.sessionId, { artifactIds: [artifactId] });
      return result.requestedArtifacts?.[0];
    }
    if (name === 'assets_search') return this.searchAssets(binding.userId, parseAssetSearchInput(args), assignment.availableAssetIds ?? []);
    const assetInput = assetInspectInputSchema.parse(name === 'assets_inspect' ? args : { assetId: (name === 'mv_music_analyze' ? mvToolSchemas.mv_music_analyze : mvToolSchemas.mv_audio_inspect).parse(args).assetId, view: 'facts' });
    if (!assignment.availableAssetIds?.includes(assetInput.assetId)) throw new DomainError('PRODUCTION_ASSET_OUT_OF_SCOPE', '素材不属于本次任务输入', HttpStatus.FORBIDDEN);
    if (name === 'assets_inspect') return this.inspectAsset(binding.userId, assetInput, supportsVision);
    if ((name === 'mv_audio_inspect' || name === 'mv_music_analyze') && this.mvTools) return this.mvTools.execute(binding.userId, binding.sessionId, name, args);
    throw new DomainError('PRODUCTION_TOOL_UNAVAILABLE', '专业工具当前不可用', HttpStatus.SERVICE_UNAVAILABLE);
  }

  private async inspectAsset(userId: string, input: z.infer<typeof assetInspectInputSchema>, supportsVision: boolean): Promise<unknown> {
    const asset = await this.prisma.asset.findFirst({ where: { id: input.assetId, userId, status: 'READY', deletedAt: null }, select: { id: true, originalName: true, kind: true, mimeType: true, metadata: true } });
    if (!asset) throw new DomainError('AGENT_ASSET_NOT_FOUND', '素材不存在或未就绪', HttpStatus.NOT_FOUND);
    const metadata = asset.metadata && typeof asset.metadata === 'object' && !Array.isArray(asset.metadata) ? asset.metadata : {};
    const facts = { assetId: asset.id, name: asset.originalName, kind: asset.kind, mimeType: asset.mimeType, imageAnalysis: this.assetImageAnalysis(asset.metadata), mediaProbe: metadata.mediaProbe ?? null };
    if (input.view === 'facts') return facts;
    if (!supportsVision || asset.kind !== 'IMAGE' || !this.assets) throw new DomainError('AGENT_IMAGE_UNSUPPORTED', '当前模型或素材不支持直接识图', HttpStatus.UNPROCESSABLE_ENTITY);
    const imageUrl = await this.assets.createProviderReference(userId, asset.id);
    return codexDynamicToolContent([{ type: 'inputText', text: JSON.stringify(facts) }, { type: 'inputImage', imageUrl }]);
  }

  private assertStoryWriteApproved(control: DirectorControl): void {
    if (control.workflowKind !== 'story-video' || !control.storyApprovalRequired || control.storyApproved) return;
    throw new DomainError(
      'AGENT_STORY_APPROVAL_REQUIRED',
      '短剧故事方案尚未获得用户确认。先完成必要的多轮对齐，委派子 Agent 打磨剧本，并通过 user.ask 提交故事方案供用户确认。',
      HttpStatus.CONFLICT,
    );
  }

  private storyApprovalRequired(prompt: string, workflowKind: CanvasWorkflowKind): boolean {
    if (workflowKind !== 'story-video') return false;
    return !/(?:无需|不需要|不用)(?:再)?确认|(?:直接|立即)(?:制作|生成|执行|落画布)/i.test(prompt);
  }

  private userRequestedLyricsLookup(prompt: string): boolean {
    if (this.userRejectedLyricsLookup(prompt)) return false;
    const asksAboutBehavior = /(?:是否|要不要|需不需要|会不会).{0,24}(?:搜|搜索|检索|查|查询|找|获取|下载).{0,12}(?:歌词|lrc|srt)|(?:should|would|whether).{0,24}(?:search|find|fetch|lookup).{0,16}(?:lyrics?|lrc|srt)/iu.test(prompt);
    if (asksAboutBehavior && !/(?:请|帮我|麻烦|直接|同意|允许|please|for\s+me)/iu.test(prompt)) return false;
    return /(?:搜|搜索|检索|查|查询|找|获取|下载).{0,12}(?:同步)?(?:歌词|lrc|srt)|(?:歌词|lrc|srt).{0,12}(?:搜|搜索|检索|查|查询|找|获取|下载)|(?:search|find|fetch|look\s*up|lookup|get|download).{0,24}(?:lyrics?|lrc|srt)/iu.test(prompt);
  }

  private userRejectedLyricsLookup(prompt: string): boolean {
    // Negation must target retrieval, not accuracy requirements such as “禁止编造歌词秒点”.
    return /(?:不要|别|无需|不用|禁止|拒绝)\s*(?:再|去|自动|主动)?\s*(?:联网\s*)?(?:搜索|检索|查询|获取|下载|搜|查|找)\s*(?:这首歌的|歌曲的|同步|带时间的)?\s*(?:歌词|lrc|srt)|(?:不要|无需|不用)\s*(?:歌词|lrc|srt)\s*(?:搜索|检索|查询|下载)|(?:do\s*not|don't|no)\s+(?:search(?:\s+for)?|find|fetch|look\s*up|lookup|download)\s+(?:the\s+|synced\s+|timed\s+)?(?:lyrics?|lrc|srt)/iu.test(prompt);
  }

  private userProvidedTrackMetadata(prompt: string): boolean {
    const labeledTitle = /(?:歌名|歌曲名|曲名|track(?:\s*name)?|title)\s*[:：=]\s*[^\n]{1,200}/iu.test(prompt);
    const quotedTitle = /《[^》\n]{1,200}》/u.test(prompt);
    const jsonTitle = /["']trackName["']\s*:\s*["'][^"'\n]{1,200}["']/iu.test(prompt);
    const statedSong = /(?:歌曲|音乐母版|原曲)\s*(?:是|为|[:：])\s*[^\n]{1,200}/u.test(prompt);
    return labeledTitle || quotedTitle || jsonTitle || statedSong;
  }

  private userProvidedTimedLyrics(prompt: string): boolean {
    return /\[(?:\d{1,3}):(?:[0-5]?\d)(?:[.:]\d{1,3})?\]/u.test(prompt)
      || /\d{2}:\d{2}:\d{2}[,.]\d{3}\s*-->\s*\d{2}:\d{2}:\d{2}[,.]\d{3}/u.test(prompt);
  }

  private mvLyricsLookupRequired(prompt: string, workflowKind: CanvasWorkflowKind): boolean {
    if (workflowKind !== 'music-video' || this.userRejectedLyricsLookup(prompt)) return false;
    if (/(?:纯音乐|伴奏版?|instrumental|karaoke|off\s*vocal)/iu.test(prompt)) return false;
    return this.userProvidedTrackMetadata(prompt) && !this.userProvidedTimedLyrics(prompt);
  }

  private assertLyricsLookupBeforeProduction(name: string, control: DirectorControl): void {
    const requiresLyricsEvidence = control.workflowKind === 'music-video'
      && control.lyricsLookupRequired
      && !control.lyricsLookupDeclined
      && !control.lyricsLookupAttempted;
    if (!requiresLyricsEvidence) return;
    const guardedTools = new Set([
      'production.update',
      'production.prepareAssignment',
      'production.prepareAssignments',
      'production.acceptArtifact',
      'production.adoptPlan',
      'canvas.commitProductionPlan',
      'canvas.create',
      'canvas.group',
      'canvas.apply',
      'canvas.finish',
    ]);
    if (!guardedTools.has(name)) return;
    throw new DomainError(
      'AGENT_LYRICS_LOOKUP_REQUIRED',
      '已收到歌曲元数据。开始制片规划或写画布前必须先调用 lyrics.lookup；该工具会依次检索 LRCLIB、可下载同步 LRC 的 LrcAPI 与网易云音乐。禁止用猜测时长替代。',
      HttpStatus.CONFLICT,
    );
  }

  private recordCollaborationEvent(control: DirectorControl, event: CodexCollaborationEvent): void {
    if (event.type !== 'agent.completed' || event.payload.role !== 'subagent') return;
    const id = typeof event.payload.agentId === 'string'
      ? event.payload.agentId
      : typeof event.payload.threadId === 'string' ? event.payload.threadId : null;
    if (!id) return;
    if (this.isStoryReviewTask(event.payload.task)) control.completedSubagentIds?.add(id);
    if (this.isProductionAssetReviewTask(event.payload.task)) control.completedAssetReviewSubagentIds?.add(id);
    if (this.isProductionShotReviewTask(event.payload.task)) control.completedShotReviewSubagentIds?.add(id);
  }

  private isStoryReviewTask(task: unknown): boolean {
    return typeof task === 'string'
      && task.trim().length >= 12
      && /剧本|故事|叙事|剧情|情节|冲突|人物|角色|节拍|反转|结局|story|script|narrative|plot|character|conflict|beat|ending/i.test(task);
  }

  private isProductionAssetReviewTask(task: unknown): boolean {
    return typeof task === 'string'
      && task.trim().length >= 12
      && /资产|物料|道具|人物锚点|场景锚点|状态锚点|asset|material|prop|anchor/i.test(task);
  }

  private isProductionShotReviewTask(task: unknown): boolean {
    return typeof task === 'string'
      && task.trim().length >= 12
      && /逐镜|分镜|镜头|提示词|动作预算|首尾状态|连续性|MiniMax|H3|shot|prompt|continuity/i.test(task);
  }

  private messageChangesApprovedStory(message: string): boolean {
    const creative = splitProductionDirectives([message]).creativeDirectives.join('\n');
    const positive = creative.split(/[。；;\n，,]/u).filter(clause => !/^\s*(?:不要|无需|不必|不改|保留|沿用)/u.test(clause)).join('；');
    return /(?:修改|调整|重写|重做|改成|改为|换成|替换|新增|删除|重新创作).{0,60}(?:剧本|故事|剧情|情节|片名|人物设定|角色设定|人物目标|冲突|反转|结局|时长|视觉风格|画风)|(?:剧本|故事|剧情|情节|片名|人物设定|角色设定|人物目标|冲突|反转|结局|时长|视觉风格|画风).{0,60}(?:修改|调整|重写|重做|改成|改为|换成|替换|新增|删除)/iu.test(positive);
  }

  private messageChangesProductionPlan(message: string): boolean {
    // A completed software repair is status, not a request to rewrite nearby creative content.
    // Only remove a complete maintenance clause; retain all actual creative directives.
    const allClauses = message.split(/[。；;\n，,]/u).map((clause) => clause.trim());
    const completedMaintenance = /^(?:程序|系统|服务|接口|工具|代码|上下文(?:压缩|裁剪)?|(?:智能体|Agent)压缩)(?:问题|故障|错误|超限|失败)?(?:(?:已经|已)(?:修复|恢复|更新)(?:完成)?|(?:修复|恢复|更新)(?:完成|好了))$/u;
    const maintenanceCompleted = allClauses.some(clause => completedMaintenance.test(clause));
    const clauses = allClauses.filter(clause => !completedMaintenance.test(clause));
    message = clauses.join('；');
    const positiveClauses = clauses.filter((clause) => !/^(?:不要|无需|不必|勿|不再|不需要|不改|不重)/u.test(clause));
    const positiveDirective = positiveClauses.join('；');
    const preservesSources = positiveClauses.some((clause) => /(?:保留|沿用).{0,120}(?:Story|Edit|AssetBible|Artifact|剧本|故事|已采纳|(?:已有|现有)素材|成功.*(?:产物|成果))/iu.test(clause));
    const targetedReview = /(?:定向|局部).{0,24}(?:审查|审核|检查|修订)|(?:Critic|评审|审查).{0,60}(?:缺口|问题|连续性|衔接)|(?:仅|只).{0,24}(?:修订|修复|重试)/iu.test(positiveDirective);
    const replacesWholeStory = /(?:推翻|重写|重做|重新(?:设计|创作|规划)).{0,16}(?:整个|全部|全片|原有)?(?:故事|剧情|剧本)|(?:故事|剧情|剧本).{0,16}(?:改成|改为|换成|替换)/u.test(positiveDirective);
    if (preservesSources && targetedReview && !replacesWholeStory) return false;
    // Iterative feedback may change downstream work while explicitly retaining its source artifacts.
    if (/(?:保留|沿用).{0,24}(?:已保存|已采纳|现有|原有|原).{0,24}(?:Story|Edit|Artifact|剧本|故事|剪辑稿|产物|成果)/iu.test(message)
      && /(?:重试|修订|继续|恢复).{0,20}(?:EDITOR|剪辑|摄影|提示词)|(?:EDITOR|剪辑|摄影|提示词).{0,20}(?:重试|修订)/iu.test(message)) return false;
    const preservesCurrentPlan = /(?:继续|恢复|接着).{0,36}(?:当前|原有|已有|这(?:个|份|段))?.{0,36}(?:计划|ProductionPlan|任务|编排|对话)|不(?:修改|改变|改动)原始需求|不(?:要|需).{0,12}(?:从头|重新).{0,12}(?:新建|建立|创建|规划|开始)/i.test(message);
    const mutationProbe = message
      .replace(/不(?:修改|改变|改动|重做)(?:也不(?:修改|改变|改动|重做))?原始需求/giu, '保留原始需求')
      .replace(/(?:不要|无需|不必)(?:重新)?(?:运行|重跑|执行)[^。；;\n]{0,160}/giu, '');
    const creativeMutationPattern = /(?:把|将).{0,80}(?:镜头|分镜|运镜|机位|构图|道具|地点|场景|人物|角色|时长|结局|对白|台词|视觉风格|画风|locationId).{0,80}(?:修改|调整|重写|重做|重新设计|改成|改为|换成|替换|删除|移除|新增|增加|不要|不再)|(?:修改|调整|重写|重做|重新设计|改成|改为|换成|替换|删除|移除|新增|增加|不要|不再).{0,80}(?:镜头|分镜|运镜|机位|构图|道具|地点|场景|人物|角色|时长|结局|对白|台词|视觉风格|画风|locationId)/i;
    const explicitCreativeMutation = creativeMutationPattern.test(mutationProbe);
    const maintenanceResume = maintenanceCompleted || /维护|修复已部署|裁剪修复|入口已部署|部署已完成/u.test(message);
    if (preservesSources && maintenanceResume && !replacesWholeStory
      && !positiveClauses.some(clause => creativeMutationPattern.test(clause))) return false;
    if (preservesCurrentPlan && !explicitCreativeMutation) return false;
    const productionScope = /MV|音乐视频|资产|物料|道具|地点|场景|镜头|分镜|提示词|时序|首帧|终态|连续性|H3|AutoDL|剧本|故事|剧情|人物|角色|时长|视觉风格|镜头语言|运镜|构图|机位/i;
    const mutationIntent = /修改|调整|重写|重做|重新规划|重新设计|新增|增加|补充|删除|移除|替换|换成|改成|不要|不再|应该|需要把|修正|修复|纠正|改进|优化|推翻/i;
    return productionScope.test(message) && mutationIntent.test(message);
  }

  private messageRequestsProductionRetry(message: string): boolean {
    const preservesCurrentPlan = /(?:继续|恢复|接着).{0,36}(?:当前|原有|已有|这(?:个|份|段))?.{0,36}(?:计划|ProductionPlan|任务|编排|对话)|不(?:修改|改变|改动)原始需求/i.test(message);
    const repairIntent = /重试|再试|再次触发|重跑|重新(?:运行|执行)|修订链|修复|修正|纠正|(?:Critic|Review|GateIssue|门禁|审查|校验).{0,40}(?:问题|错误|失败|阻塞|反馈)/i.test(message);
    return preservesCurrentPlan && repairIntent;
  }

  private async restoreStoryWorkflowState(
    userId: string,
    sessionId: string,
  ): Promise<{
    approvedStoryProposal?: AgentStoryProposal;
    completedSubagentIds: Set<string>;
    completedAssetReviewSubagentIds: Set<string>;
    completedShotReviewSubagentIds: Set<string>;
    userDirectives: string[];
  }> {
    const events = await this.store.listWorkflowEvents(userId, sessionId);
    const control: DirectorControl = {
      finishRequested: false,
      warnings: [],
      focusMode: false,
      focusNodeIds: new Set(),
      completedSubagentIds: new Set(),
      completedAssetReviewSubagentIds: new Set(),
      completedShotReviewSubagentIds: new Set(),
    };
    const proposals = new Map<string, AgentStoryProposal>();
    const questions = new Map<string, AgentQuestion>();
    let approvedStoryProposal: AgentStoryProposal | undefined;
    const userDirectives: string[] = [];
    for (const event of events) {
      const payload = event.payload && typeof event.payload === 'object' && !Array.isArray(event.payload)
        ? event.payload as Record<string, unknown>
        : {};
      this.recordCollaborationEvent(control, { type: event.type, payload });
      if (event.type === 'agent.message'
        && payload.role === 'user'
        && typeof payload.text === 'string') {
        userDirectives.push(payload.text.slice(0, 2_000));
        if (this.messageChangesProductionPlan(payload.text)) {
          control.completedAssetReviewSubagentIds?.clear();
          control.completedShotReviewSubagentIds?.clear();
        }
      }
      if (event.type === 'agent.question') {
        const question = agentQuestionSchema.safeParse(event.payload);
        if (question.success) questions.set(question.data.id, question.data);
        if (question.success && question.data.purpose === 'story-approval' && question.data.proposal) {
          proposals.set(question.data.id, question.data.proposal);
          approvedStoryProposal = undefined;
        }
      }
      if (event.type === 'user.answer') {
        if (typeof payload.answer === 'string') {
          const question = typeof payload.questionId === 'string' ? questions.get(payload.questionId) : undefined;
          const storedOption = payload.selectedOption && typeof payload.selectedOption === 'object' && !Array.isArray(payload.selectedOption)
            ? payload.selectedOption as Record<string, unknown> : undefined;
          const legacyOption = payload.kind === 'option'
            ? question?.options.find(option => option.id === payload.optionId || option.label === payload.answer) : undefined;
          const selectedDescription = typeof storedOption?.description === 'string' ? storedOption.description : legacyOption?.description;
          const feedback = this.userAnswerDirective(
            typeof payload.question === 'string' ? payload.question : question?.question,
            payload.answer,
            selectedDescription,
          );
          userDirectives.push(feedback);
          if (this.messageChangesProductionPlan([payload.answer, selectedDescription ?? ''].join('\n'))) {
            control.completedAssetReviewSubagentIds?.clear();
            control.completedShotReviewSubagentIds?.clear();
          }
        }
        const proposal = typeof payload.questionId === 'string' ? proposals.get(payload.questionId) : undefined;
        if (!proposal) continue;
        approvedStoryProposal = payload.action === 'approve' ? proposal : undefined;
      }
    }
    return {
      ...(approvedStoryProposal ? { approvedStoryProposal } : {}),
      completedSubagentIds: control.completedSubagentIds ?? new Set(),
      completedAssetReviewSubagentIds: control.completedAssetReviewSubagentIds ?? new Set(),
      completedShotReviewSubagentIds: control.completedShotReviewSubagentIds ?? new Set(),
      userDirectives: userDirectives.slice(-12),
    };
  }

  private userAnswerDirective(question: string | undefined, answer: string, selectedDescription?: string): string {
    return [
      ...(question ? [`问题：${question.slice(0, 1_000)}`] : []),
      `用户回答：${answer.slice(0, 4_000)}`,
      ...(selectedDescription ? [`所选方案说明：${selectedDescription.slice(0, 1_000)}`] : []),
    ].join('\n');
  }

  private parseCanvasCreateBatch(args: JsonValue): CanvasOperationBatch {
    this.assertReadableGenerationPrompts(args);
    const normalized = this.normalizeCreationReferences(args, 'create');
    this.assertGenerationFieldsInsideConfig(normalized);
    this.assertExplicitGenerationFormats(normalized);
    const parsed = canvasCreateInputSchema.safeParse(normalized);
    if (!parsed.success) {
      const details = parsed.error.issues.slice(0, 5).map((issue) => `${issue.path.join('.') || 'input'}: ${issue.message}`).join('；');
      throw new DomainError('AGENT_TOOL_INPUT_INVALID', `canvas.create 参数错误：${details}`, HttpStatus.UNPROCESSABLE_ENTITY);
    }
    const nodeOperations = parsed.data.nodes.map((node) => ({ type: 'node.add' as const, node }));
    const edgeOperations = parsed.data.sourceNodeId ? parsed.data.nodes.map((node, index) => ({
      type: 'edge.connect' as const,
      edge: { id: `tmp-source-edge-${index + 1}`, source: parsed.data.sourceNodeId!, target: node.id, ...(parsed.data.sourceReferenceRole ? { referenceRole: parsed.data.sourceReferenceRole } : {}) },
    })) : [];
    return canvasOperationBatchSchema.parse({
      requestId: parsed.data.requestId,
      operations: [...nodeOperations, ...edgeOperations],
    });
  }

  private parseCanvasGroupBatch(args: JsonValue): CanvasOperationBatch {
    this.assertReadableGenerationPrompts(args);
    const normalized = this.normalizeCreationReferences(args, 'group');
    this.assertGenerationFieldsInsideConfig(normalized);
    this.assertExplicitGenerationFormats(normalized);
    const parsed = canvasGroupInputSchema.safeParse(normalized);
    if (!parsed.success) {
      const details = parsed.error.issues.slice(0, 5).map((issue) => `${issue.path.join('.') || 'input'}: ${issue.message}`).join('；');
      throw new DomainError('AGENT_TOOL_INPUT_INVALID', `canvas.group 参数错误：${details}`, HttpStatus.UNPROCESSABLE_ENTITY);
    }
    const { group, nodes, connections } = parsed.data;
    const absoluteNodes = nodes.map((node) => ({
      ...node,
      position: { x: group.position.x + node.position.x, y: group.position.y + node.position.y },
    }));
    const inferredWidth = Math.max(240, ...nodes.map((node) => node.position.x + (node.width ?? 248) + 24));
    const inferredHeight = Math.max(140, ...nodes.map((node) => node.position.y + (node.height ?? 180) + 24));
    return canvasOperationBatchSchema.parse({
      requestId: parsed.data.requestId,
      operations: [
        ...absoluteNodes.map((node) => ({ type: 'node.add' as const, node })),
        ...connections.map((connection, index) => ({
          type: 'edge.connect' as const,
          edge: { id: `tmp-group-edge-${index + 1}`, source: connection.source, target: connection.target, ...(connection.referenceRole ? { referenceRole: connection.referenceRole } : {}) },
        })),
        {
          type: 'group.create' as const,
          group: { ...group, width: group.width ?? inferredWidth, height: group.height ?? inferredHeight },
          nodeIds: nodes.map((node) => node.id),
        },
      ],
    });
  }

  private normalizeCreationReferences(args: JsonValue, mode: 'create' | 'group'): JsonValue {
    if (!args || typeof args !== 'object' || Array.isArray(args) || !Array.isArray(args.nodes)) return args;
    const referencesByTarget = new Map<string, string[]>();
    if (mode === 'create' && typeof args.sourceNodeId === 'string') {
      for (const node of args.nodes) {
        if (node && typeof node === 'object' && !Array.isArray(node) && typeof node.id === 'string') {
          referencesByTarget.set(node.id, [args.sourceNodeId]);
        }
      }
    }
    if (mode === 'group' && Array.isArray(args.connections)) {
      for (const connection of args.connections) {
        if (!connection || typeof connection !== 'object' || Array.isArray(connection)
          || typeof connection.source !== 'string' || typeof connection.target !== 'string') continue;
        referencesByTarget.set(connection.target, [...(referencesByTarget.get(connection.target) ?? []), connection.source]);
      }
    }
    return {
      ...args,
      nodes: args.nodes.map((node) => {
        if (!node || typeof node !== 'object' || Array.isArray(node) || typeof node.id !== 'string') return node;
        return this.normalizeAgentNodeReferences(node, referencesByTarget.get(node.id) ?? []);
      }),
    };
  }

  private normalizeAgentNodeReferences(node: { [key: string]: JsonValue | undefined }, inferredReferences: string[]): JsonValue {
    if (!node.config || typeof node.config !== 'object' || Array.isArray(node.config)) return node;
    const config = node.config;
    const content = config.content && typeof config.content === 'object' && !Array.isArray(config.content) ? config.content : {};
    const authored = typeof content.template === 'string' ? content.template : typeof config.prompt === 'string' ? config.prompt : '';
    const tokenReferences = [...authored.matchAll(/\{\{node:([^{}]+)\}\}/g)].map((match) => match[1]!);
    const references = [...new Set([
      ...inferredReferences,
      ...(Array.isArray(content.mentions) ? content.mentions.filter((id): id is string => typeof id === 'string') : []),
      ...tokenReferences,
    ])];
    if (!references.length) return node;
    const template = this.canonicalReferenceTemplate(authored, references);
    return {
      ...node,
      config: {
        ...config,
        prompt: template,
        content: {
          ...content,
          html: this.referenceTemplateHtml(template),
          template,
          mentions: references,
        },
      },
    };
  }

  private canonicalReferenceTemplate(authored: string, references: string[]): string {
    const protectedTokens: string[] = [];
    let template = authored.replace(/\{\{node:[^{}]+\}\}/g, (token) => {
      const marker = `\uE000${protectedTokens.length}\uE001`;
      protectedTokens.push(token);
      return marker;
    });
    for (const nodeId of references) {
      const escaped = nodeId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const boundary = new RegExp(`(^|[^\\p{L}\\p{N}_-])${escaped}(?=$|[^\\p{L}\\p{N}_-])`, 'gu');
      template = template.replace(boundary, (_match, prefix: string) => `${prefix}{{node:${nodeId}}}`);
    }
    template = template.replace(/\uE000(\d+)\uE001/g, (_marker, index: string) => protectedTokens[Number(index)] ?? '');
    const missing = references.filter((nodeId) => !template.includes(`{{node:${nodeId}}}`));
    if (missing.length) {
      const prefix = `参考画布节点：${missing.map((nodeId) => `{{node:${nodeId}}}`).join('、')}。`;
      template = template.trim() ? `${prefix}\n${template.trim()}` : prefix;
    }
    return template.trim();
  }

  private referenceTemplateHtml(template: string): string {
    const escape = (value: string) => value.replace(/[&<>"']/g, (character) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    })[character]!);
    const renderLine = (line: string) => {
      let cursor = 0;
      let html = '';
      for (const match of line.matchAll(/\{\{node:([^{}]+)\}\}/g)) {
        html += escape(line.slice(cursor, match.index));
        const nodeId = match[1]!;
        html += `<span data-type="mention" data-id="${escape(nodeId)}"></span>`;
        cursor = (match.index ?? 0) + match[0].length;
      }
      return html + escape(line.slice(cursor));
    };
    return template.split('\n').map((line) => `<p>${renderLine(line)}</p>`).join('');
  }

  private assertReadableGenerationPrompts(args: JsonValue): void {
    if (!args || typeof args !== 'object' || Array.isArray(args) || !Array.isArray(args.nodes)) return;
    const h3Images = args.nodes.flatMap((node, index) => {
      if (!node || typeof node !== 'object' || Array.isArray(node)
        || node.type !== 'generate.image'
        || !node.config || typeof node.config !== 'object' || Array.isArray(node.config)) return [];
      const content = node.config.content && typeof node.config.content === 'object' && !Array.isArray(node.config.content)
        ? node.config.content
        : null;
      const prompt = typeof content?.template === 'string' ? content.template : node.config.prompt;
      return typeof prompt === 'string' && minimaxH3OnlyPromptPattern.test(prompt)
        ? [`nodes[${index}] ${String(node.name ?? node.type)}`]
        : [];
    });
    if (h3Images.length) {
      throw new DomainError(
        'AGENT_IMAGE_PROMPT_MODEL_MISMATCH',
        `图片节点不能使用 MiniMax H3 的 Subject/Picture 或 Ref2VA 结构；请按 GPT Image 2 的中文生图结构重写：${h3Images.join('、')}。MiniMax H3 只用于视频提示词。`,
        HttpStatus.UNPROCESSABLE_ENTITY,
      );
    }
    const englishOnly = args.nodes.flatMap((node, index) => {
      if (!node || typeof node !== 'object' || Array.isArray(node)
        || (node.type !== 'generate.image' && node.type !== 'generate.video')
        || !node.config || typeof node.config !== 'object' || Array.isArray(node.config)) return [];
      const content = node.config.content && typeof node.config.content === 'object' && !Array.isArray(node.config.content)
        ? node.config.content
        : null;
      const prompt = typeof content?.template === 'string' ? content.template : node.config.prompt;
      const isStructuredH3Video = node.type === 'generate.video'
        && typeof prompt === 'string'
        && minimaxH3OnlyPromptPattern.test(prompt);
      return typeof prompt === 'string' && prompt.trim() && !isStructuredH3Video && !/[\p{Script=Han}]/u.test(prompt)
        ? [`nodes[${index}] ${String(node.name ?? node.type)}`]
        : [];
    });
    if (!englishOnly.length) return;
    throw new DomainError(
      'AGENT_PROMPT_LANGUAGE_REQUIRED',
      `节点名称及普通图片/视频提示词默认使用中文；MiniMax H3结构化视频六段使用英文，对白保留原语言。当前这些非H3提示词需要改为中文：${englishOnly.join('、')}。`,
      HttpStatus.UNPROCESSABLE_ENTITY,
    );
  }

  private assertExplicitGenerationFormats(args: JsonValue): void {
    const input = args && typeof args === 'object' && !Array.isArray(args) ? args as Record<string, JsonValue> : null;
    if (!Array.isArray(input?.nodes)) return;
    const missing: string[] = [];
    for (const [index, rawNode] of input.nodes.entries()) {
      if (!rawNode || typeof rawNode !== 'object' || Array.isArray(rawNode)) continue;
      const node = rawNode as Record<string, JsonValue>;
      const config = node.config && typeof node.config === 'object' && !Array.isArray(node.config)
        ? node.config as Record<string, JsonValue>
        : null;
      if (node.type === 'generate.image') {
        const fields = ['size', 'resolution'].filter((field) => typeof config?.[field] !== 'string');
        if (fields.length) missing.push(`nodes[${index}] generate.image 缺少 ${fields.join('、')}`);
      }
      if (node.type === 'generate.video') {
        const fields = ['provider', 'aspectRatio', 'resolution'].filter((field) => typeof config?.[field] !== 'string');
        if (config?.provider === 'autodl' && typeof config.autoDlModel !== 'string') fields.push('autoDlModel');
        if (config?.provider === 'comfyui' && typeof config.comfyUiConfigId !== 'string') fields.push('comfyUiConfigId');
        if (fields.length) missing.push(`nodes[${index}] generate.video 缺少 ${fields.join('、')}`);
      }
    }
    if (!missing.length) return;
    throw new DomainError(
      'AGENT_GENERATION_FORMAT_REQUIRED',
      `Agent 新建生成节点时必须明确选择 Provider、模型配置、画幅与清晰度，不能依赖隐式默认值：${missing.join('；')}。`,
      HttpStatus.UNPROCESSABLE_ENTITY,
    );
  }

  private assertGenerationFieldsInsideConfig(args: JsonValue): void {
    const input = args && typeof args === 'object' && !Array.isArray(args) ? args as Record<string, JsonValue> : null;
    if (!Array.isArray(input?.nodes)) return;
    const configFields = ['prompt', 'productionRole', 'continuityKey', 'continuityKeys', 'size', 'resolution', 'aspectRatio', 'durationSeconds'];
    const issues = input.nodes.flatMap((rawNode, index) => {
      if (!rawNode || typeof rawNode !== 'object' || Array.isArray(rawNode)) return [];
      const node = rawNode as Record<string, JsonValue>;
      const misplaced = configFields.filter((field) => Object.prototype.hasOwnProperty.call(node, field))
        .map((field) => `nodes[${index}].${field} 应改为 nodes[${index}].config.${field}`);
      const config = node.config && typeof node.config === 'object' && !Array.isArray(node.config)
        ? node.config as Record<string, JsonValue>
        : null;
      const aliases = [
        ['duration', 'durationSeconds'],
        ['aspect_ratio', 'aspectRatio'],
        ['production_role', 'productionRole'],
        ['continuity_key', 'continuityKey'],
        ['continuity_keys', 'continuityKeys'],
      ] as const;
      const aliasIssues = aliases.flatMap(([alias, canonical]) => config && Object.prototype.hasOwnProperty.call(config, alias)
        ? [`nodes[${index}].config.${alias} 不受支持，请改为 nodes[${index}].config.${canonical}`]
        : []);
      return [...misplaced, ...aliasIssues];
    });
    if (!issues.length) return;
    throw new DomainError(
      'AGENT_TOOL_INPUT_INVALID',
      `生成字段层级或命名错误：${issues.join('；')}。节点顶层可放 id、type、name、position、width、height、productionContext。`,
      HttpStatus.UNPROCESSABLE_ENTITY,
    );
  }

  private async parseCanvasOperationBatch(binding: AgentToolBinding, args: JsonValue): Promise<CanvasOperationBatch> {
    const input = args && typeof args === 'object' && !Array.isArray(args)
      ? args as Record<string, JsonValue>
      : null;
    const aliasedOperations = Array.isArray(input?.operations)
      ? input.operations.map((operation) => {
        if (!operation || typeof operation !== 'object' || Array.isArray(operation)) return operation;
        const item = operation as Record<string, JsonValue>;
        const type = typeof item.type === 'string' ? canvasOperationTypeAliases[item.type] ?? item.type : item.type;
        if (type === 'edge.connect') {
          const nestedValue = item.edge && typeof item.edge === 'object' && !Array.isArray(item.edge)
            ? item.edge
            : item.connection && typeof item.connection === 'object' && !Array.isArray(item.connection)
              ? item.connection
              : undefined;
          const nested = nestedValue as Record<string, JsonValue> | undefined;
          const firstString = (...values: Array<JsonValue | undefined>) => values.find((value): value is string => typeof value === 'string');
          const source = firstString(nested?.source, nested?.sourceNodeId, nested?.fromNodeId, item.source, item.sourceNodeId, item.fromNodeId);
          const target = firstString(nested?.target, nested?.targetNodeId, nested?.toNodeId, item.target, item.targetNodeId, item.toNodeId);
          if (source && target) {
            const referenceRole = firstString(nested?.referenceRole, item.referenceRole);
            return {
              type,
              edge: {
                id: firstString(nested?.id, item.id) ?? globalThis.crypto.randomUUID(),
                source,
                target,
                ...(referenceRole ? { referenceRole } : {}),
              },
            };
          }
        }
        return { ...item, type };
      })
      : input?.operations;
    const updateNodes = Array.isArray(aliasedOperations) ? aliasedOperations.flatMap((operation) => {
      if (!operation || typeof operation !== 'object' || Array.isArray(operation)) return [];
      const item = operation as Record<string, JsonValue>;
      return item.type === 'node.update' && item.node && typeof item.node === 'object' && !Array.isArray(item.node)
        ? [item.node]
        : [];
    }) : [];
    this.assertReadableGenerationPrompts({ nodes: updateNodes });
    const normalizedOperations = Array.isArray(aliasedOperations) ? aliasedOperations.map((operation) => {
      if (!operation || typeof operation !== 'object' || Array.isArray(operation)) return operation;
      const item = operation as Record<string, JsonValue>;
      if (item.type !== 'node.update' || !item.node || typeof item.node !== 'object' || Array.isArray(item.node)) return operation;
      return { ...item, node: this.normalizeAgentNodeReferences(item.node, []) };
    }) : aliasedOperations;
    const operations = await this.hydratePartialNodeUpdates(binding, normalizedOperations);
    const normalized = input ? { ...input, operations } : args;
    if (operations && Array.isArray(operations) && operations.some((operation) => operation && typeof operation === 'object' && !Array.isArray(operation)
      && (operation as Record<string, JsonValue>).type === 'node.add')) {
      throw new DomainError(
        'AGENT_USE_CANVAS_CREATE',
        '新增节点请调用 canvas.create；需要继承或引用既有节点时传 sourceNodeId，不关联时省略。canvas.apply 只修改既有画布。',
        HttpStatus.UNPROCESSABLE_ENTITY,
      );
    }
    const parsed = canvasMutationBatchSchema.safeParse(normalized);
    if (parsed.success) return parsed.data;

    const discriminator = parsed.error.issues.find((issue) => issue.path.length === 3
      && issue.path[0] === 'operations' && issue.path[2] === 'type');
    if (discriminator && input && Array.isArray(input.operations)) {
      const index = Number(discriminator.path[1]);
      const operation = input.operations[index];
      const rawType = operation && typeof operation === 'object' && !Array.isArray(operation)
        ? (operation as Record<string, JsonValue>).type
        : undefined;
      throw new DomainError(
        'AGENT_TOOL_INPUT_INVALID',
        `canvas.apply 参数错误：operations[${index}].type=${JSON.stringify(rawType)} 不受支持；请使用 ${canvasOperationTypes.join('、')}。新增节点请改用 canvas.create。`,
        HttpStatus.UNPROCESSABLE_ENTITY,
      );
    }
    const details = parsed.error.issues.slice(0, 5).map((issue) => {
      const path = issue.path.length ? issue.path.join('.') : 'input';
      return `${path}: ${issue.message}`;
    }).join('；');
    throw new DomainError('AGENT_TOOL_INPUT_INVALID', `canvas.apply 参数错误：${details}`, HttpStatus.UNPROCESSABLE_ENTITY);
  }

  private async hydratePartialNodeUpdates(
    binding: AgentToolBinding,
    operations: JsonValue[] | JsonValue | undefined,
  ): Promise<JsonValue[] | JsonValue | undefined> {
    if (!Array.isArray(operations)) return operations;
    const partialIds = operations.flatMap((operation) => {
      if (!operation || typeof operation !== 'object' || Array.isArray(operation)) return [];
      const item = operation as Record<string, JsonValue>;
      if (item.type !== 'node.update' || !item.node || typeof item.node !== 'object' || Array.isArray(item.node)) return [];
      if (canvasNodeSchema.safeParse(item.node).success) return [];
      return typeof item.node.id === 'string' ? [item.node.id] : [];
    });
    if (!partialIds.length) return operations;

    const canvas = await this.store.inspectCanvas(binding.userId, binding.sessionId);
    const nodesById = new Map(canvas.graph.nodes.map((node) => [node.id, node]));
    return operations.map((operation) => {
      if (!operation || typeof operation !== 'object' || Array.isArray(operation)) return operation;
      const item = operation as Record<string, JsonValue>;
      if (item.type !== 'node.update' || !item.node || typeof item.node !== 'object' || Array.isArray(item.node)
        || canvasNodeSchema.safeParse(item.node).success || typeof item.node.id !== 'string') return operation;
      const current = nodesById.get(item.node.id);
      if (!current) {
        throw new DomainError('AGENT_NODE_NOT_FOUND', `找不到要更新的节点：${item.node.id}`, HttpStatus.NOT_FOUND);
      }
      return { ...item, node: this.mergeAgentNodePatch(current, item.node) };
    });
  }

  private mergeAgentNodePatch(current: unknown, patch: unknown): JsonValue {
    if (!current || typeof current !== 'object' || Array.isArray(current)
      || !patch || typeof patch !== 'object' || Array.isArray(patch)) return patch as JsonValue;
    const merged = { ...(current as Record<string, unknown>) } as Record<string, JsonValue>;
    for (const [key, value] of Object.entries(patch)) {
      const previous = (current as Record<string, unknown>)[key];
      merged[key] = previous && typeof previous === 'object' && !Array.isArray(previous)
        && value && typeof value === 'object' && !Array.isArray(value)
        ? this.mergeAgentNodePatch(previous, value)
        : value as JsonValue;
    }
    return merged;
  }

  private assertCreateMatchesWorkflow(batch: CanvasOperationBatch, control: DirectorControl): void {
    if (!isProductionVideoWorkflow(control.workflowKind)) return;
    const newNodes = batch.operations.flatMap((operation) => operation.type === 'node.add' ? [operation.node] : []);
    const newShotKeyframes = newNodes.filter((node): node is Extract<CanvasGraph['nodes'][number], { type: 'generate.image' }> => (
      node.type === 'generate.image' && node.config.productionRole === 'shot.keyframe'
    ));
    const newShotVideos = newNodes.filter((node): node is Extract<CanvasGraph['nodes'][number], { type: 'generate.video' }> => (
      node.type === 'generate.video' && ['shot.video', 'camera.preview'].includes(node.config.productionRole ?? '')
    ));
    if (newShotKeyframes.length > 1 || newShotVideos.length > 1) {
      throw new DomainError(
        'AGENT_VIDEO_SHOT_BATCH_TOO_LARGE',
        '生产视频必须逐段落画布：一次 canvas.create/canvas.group 最多创建一个 shot.video（或 camera.preview），并可按需附带最多一个 shot.keyframe。先完成当前片段的上下文与提示词检查，再创建下一段。',
        HttpStatus.UNPROCESSABLE_ENTITY,
      );
    }
    if (control.workflowKind === 'music-video'
      && (newShotKeyframes.length || newShotVideos.length)
      && !control.completedAssetReviewSubagentIds?.size) {
      throw new DomainError(
        'AGENT_VIDEO_ASSET_REVIEW_REQUIRED',
        '创建 MV 镜头前，先委派一个只读子 Agent 审查人物、地点、服装、剧情道具及其状态 0/1 清单；Director 综合结果并建立必要锚点后再逐镜创建。',
        HttpStatus.CONFLICT,
      );
    }
    const existingOverviewCount = [...(control.createdNodeTypes?.values() ?? [])].filter((type) => type === 'input.text').length;
    const newOverviewCount = newNodes.filter((node) => node.type === 'input.text').length;
    const intermediateTextNodes = newNodes.filter((node) => ['generate.text', 'optimize.prompt', 'skill.prompt'].includes(node.type));
    if (existingOverviewCount + newOverviewCount > 1 || intermediateTextNodes.length) {
      throw new DomainError(
        'AGENT_VIDEO_WORKFLOW_STRUCTURE',
        '短剧/MV 生产画布只保留一个 input.text 概览。分析与提示词推导留在对话中；静态画面写入 generate.image 锚点，动作与镜头写入 generate.video。',
        HttpStatus.UNPROCESSABLE_ENTITY,
      );
    }
    const invalidImages = newNodes.filter((node) => node.type === 'generate.image' && (
      !node.config.productionRole
      || node.config.size === 'auto'
      || (node.config.productionRole === 'shot.keyframe' ? !node.config.continuityKeys?.length : !node.config.continuityKey)
    ));
    const invalidVideos = newNodes.filter((node) => node.type === 'generate.video' && !node.config.productionRole);
    if (invalidImages.length || invalidVideos.length) {
      throw new DomainError(
        'AGENT_VIDEO_WORKFLOW_STRUCTURE',
        '短剧/MV 生成字段必须写在 node.config 内：config.productionRole；人物/服装/场景/物件锚点使用 config.continuityKey，shot.keyframe 使用 config.continuityKeys，图片还要使用具体 config.size（不能是 auto）和 config.resolution。不要把这些字段放在节点顶层。',
        HttpStatus.UNPROCESSABLE_ENTITY,
      );
    }

    const productionNodes = newNodes.filter((node) => node.type === 'generate.image' || node.type === 'generate.video');
    const missingComposition = productionNodes.filter((node) => node.type === 'generate.image'
      && node.config.productionRole === 'shot.keyframe'
      && !node.productionContext?.firstFrameBlocking
      && !promptDirectiveValue(generationPrompt(node), '本镜构图', 4));
    const missingMovement = productionNodes.filter((node) => node.type === 'generate.video'
      && ['shot.video', 'camera.preview'].includes(node.config.productionRole ?? '')
      && !node.productionContext?.camera
      && !promptDirectiveValue(generationPrompt(node), '本镜运镜', 4));
    if (missingComposition.length || missingMovement.length) {
      throw new DomainError(
        'AGENT_VIDEO_WORKFLOW_STYLE_REQUIRED',
        '关键帧需要在节点制作变量中写首帧调度，或在原始提示词写“本镜构图”；视频与运镜预览需要写节点机位，或在原始提示词写“本镜运镜”。共享视觉与镜头规则应写入项目/场景制作上下文，不要复制进节点。',
        HttpStatus.UNPROCESSABLE_ENTITY,
      );
    }

    if (control.workflowKind === 'music-video') {
      const spatialNodes = newNodes.filter((node) => (
        (node.type === 'generate.image' && ['scene.anchor', 'shot.keyframe'].includes(node.config.productionRole ?? ''))
        || (node.type === 'generate.video' && ['shot.video', 'camera.preview'].includes(node.config.productionRole ?? ''))
      ));
      const missingLocation = spatialNodes.filter((node) => !node.productionContext?.locationId);
      const missingCast = newShotKeyframes.filter((node) => (
        node.config.continuityKeys?.some((key) => /character|costume|outfit|人物|角色/i.test(key))
        && !node.productionContext?.characterIds?.length
      ));
      if (missingLocation.length || missingCast.length) {
        throw new DomainError(
          'AGENT_VIDEO_SHOT_CONTEXT_REQUIRED',
          `MV 场景锚点和逐镜节点必须显式选择 productionContext.locationId；使用人物/穿搭锚点的关键帧还必须填写本镜实际出场的 characterIds。待补：${[...new Set([...missingLocation, ...missingCast].map((node) => node.name))].join('、')}。`,
          HttpStatus.UNPROCESSABLE_ENTITY,
        );
      }
      const keyframe = newShotKeyframes[0];
      const video = newShotVideos[0];
      if (keyframe && video) {
        const linkedInBatch = batch.operations.some((operation) => operation.type === 'edge.connect'
          && operation.edge.source === keyframe.id
          && operation.edge.target === video.id);
        const linkedInContent = video.config.content?.mentions.includes(keyframe.id)
          || generationPrompt(video).includes(`{{node:${keyframe.id}}}`);
        if (!linkedInBatch && !linkedInContent) {
          throw new DomainError(
            'AGENT_VIDEO_SHOT_PAIR_REQUIRED',
            '同一批同时创建 shot.keyframe 与 shot.video 时，必须通过连线或富文本 @ 引用绑定；不要把不同镜头的关键帧和视频拼成一批。',
            HttpStatus.UNPROCESSABLE_ENTITY,
          );
        }
        const keyframeCharacters = [...(keyframe.productionContext?.characterIds ?? [])].sort();
        const videoCharacters = [...(video.productionContext?.characterIds ?? [])].sort();
        if (keyframe.productionContext?.locationId !== video.productionContext?.locationId
          || keyframeCharacters.join('\u0000') !== videoCharacters.join('\u0000')) {
          throw new DomainError(
            'AGENT_VIDEO_SHOT_CONTEXT_MISMATCH',
            '同一镜的 shot.keyframe 与 shot.video 必须使用相同的 locationId 和 characterIds，避免编译时混入错误地点或未出场人物。',
            HttpStatus.UNPROCESSABLE_ENTITY,
          );
        }
      }
    }

    const incompleteH3Videos = newShotVideos.filter((node) => (
      node.config.provider === 'autodl' || node.config.promptOptimization?.targetModel === 'minimax-h3'
    ) && ['firstFrameBlocking', 'timing', 'action', 'camera'].some((field) => (
      !node.productionContext?.[field as 'firstFrameBlocking' | 'timing' | 'action' | 'camera']?.trim()
    )));
    if (incompleteH3Videos.length) {
      throw new DomainError(
        'AGENT_VIDEO_SHOT_CONTEXT_REQUIRED',
        `每个 H3 视频必须在创建时完整填写节点级首帧调度、时间与节拍、动作和机位，且最后约 0.5 秒保持稳定终态：${incompleteH3Videos.map((node) => node.name).join('、')}。`,
        HttpStatus.UNPROCESSABLE_ENTITY,
      );
    }
  }

  private updateFocusAfterApply(control: DirectorControl, result: unknown): void {
    if (!result || typeof result !== 'object') return;
    const operations = (result as { operations?: unknown }).operations;
    if (!Array.isArray(operations)) return;
    for (const operation of operations) {
      if (!operation || typeof operation !== 'object' || Array.isArray(operation)) continue;
      const item = operation as Record<string, unknown>;
      const node = item.node && typeof item.node === 'object' && !Array.isArray(item.node)
        ? item.node as Record<string, unknown>
        : null;
      if ((item.type === 'node.add' || item.type === 'node.update') && typeof node?.id === 'string') {
        if (item.type === 'node.add') control.createdNodeIds?.add(node.id);
        if (control.createdNodeIds?.has(node.id) && typeof node.type === 'string') {
          control.createdNodeTypes?.set(node.id, node.type as CanvasGraph['nodes'][number]['type']);
        }
        if (control.focusMode) control.focusNodeIds.add(node.id);
      }
      if (item.type === 'node.delete' && typeof item.nodeId === 'string') {
        control.createdNodeIds?.delete(item.nodeId);
        control.createdNodeTypes?.delete(item.nodeId);
        if (control.focusMode) control.focusNodeIds.delete(item.nodeId);
      }
    }
  }

  private scopeCanvas(canvas: { revision: number; graph: CanvasGraph }, focusNodeIds: Set<string>): { revision: number; graph: CanvasGraph } {
    const nodes = canvas.graph.nodes.filter((node) => focusNodeIds.has(node.id));
    const nodeIds = new Set(nodes.map((node) => node.id));
    const groupIds = new Set(nodes.flatMap((node) => node.groupId ? [node.groupId] : []));
    return {
      revision: canvas.revision,
      graph: {
        nodes,
        edges: canvas.graph.edges.filter((edge) => nodeIds.has(edge.source) && nodeIds.has(edge.target)),
        groups: (canvas.graph.groups ?? []).filter((group) => groupIds.has(group.id)),
        viewport: canvas.graph.viewport,
      },
    };
  }

  private async finishCanvas(
    binding: AgentToolBinding,
    control: DirectorControl,
  ): Promise<{ approved: boolean; warnings: string[]; corrections: string[]; delivery?: Awaited<ReturnType<MvToolsService['deliveryStatus']>> }> {
    const validation = await this.validateCanvas(
      binding.userId,
      binding.sessionId,
      control.focusMode ? control.focusNodeIds : undefined,
    );
    if (!validation.valid) {
      return { approved: false, warnings: validation.warnings, corrections: ['先修复画布结构错误'] };
    }
    let delivery: Awaited<ReturnType<MvToolsService['deliveryStatus']>> | undefined;
    const warnings = [...validation.warnings];
    if (control.mvDeliveryRequired) {
      delivery = await this.mvTools?.deliveryStatus(binding.userId, binding.sessionId);
      if (delivery?.readyForUserReview && !delivery.complete) warnings.push(delivery.message);
      if (!delivery?.complete && !delivery?.readyForUserReview) return { approved: false, warnings, corrections: [delivery?.message ?? '完整 MV 尚未合成；请继续生成、审片和 mv_export，不能以画布提交代替成片交付。'], ...(delivery ? { delivery } : {}) };
    }
    if (control.productionPlanMode === 'on' && control.productionPlan?.state === 'COMMITTED') {
      control.finishRequested = true;
      control.warnings.push(...warnings);
      return { approved: true, warnings: [...new Set(warnings)], corrections: [], ...(delivery ? { delivery } : {}) };
    }
    const { graph } = await this.store.inspectCanvas(binding.userId, binding.sessionId);
    const workflowCorrections = this.workflowCorrections(graph, control);
    if (workflowCorrections.length) {
      return { approved: false, warnings, corrections: workflowCorrections, ...(delivery ? { delivery } : {}) };
    }
    control.finishRequested = true;
    control.warnings.push(...warnings);
    return { approved: true, warnings: [...new Set(warnings)], corrections: [], ...(delivery ? { delivery } : {}) };
  }

  private workflowCorrections(graph: CanvasGraph, control: DirectorControl): string[] {
    if (!isProductionVideoWorkflow(control.workflowKind)) return [];
    const storyWorkflow = control.workflowKind === 'story-video';
    const musicVideoWorkflow = control.workflowKind === 'music-video';
    const createdIds = control.createdNodeIds ?? new Set<string>();
    const scopedIds = createdIds.size
      ? createdIds
      : control.focusMode ? control.focusNodeIds : null;
    const createdNodes = scopedIds ? graph.nodes.filter((node) => scopedIds.has(node.id)) : graph.nodes;
    const dependencyIds = new Set(createdNodes.map((node) => node.id));
    let foundAncestor = true;
    while (foundAncestor) { foundAncestor = false; for (const edge of graph.edges) if (dependencyIds.has(edge.target) && !dependencyIds.has(edge.source)) { dependencyIds.add(edge.source); foundAncestor = true; } }
    const productionNodes = graph.nodes.filter((node) => dependencyIds.has(node.id));
    const overviewNodes = graph.nodes.filter((node) => node.type === 'input.text');
    const intermediateTextNodes = createdNodes.filter((node) => ['generate.text', 'optimize.prompt', 'skill.prompt'].includes(node.type));
    const imageNodes = productionNodes.filter((node) => node.type === 'generate.image');
    const videoNodes = createdNodes.filter((node) => node.type === 'generate.video');
    const characterAnchors = imageNodes.filter((node) => node.config.productionRole === 'character.turnaround');
    const costumeAnchors = imageNodes.filter((node) => node.config.productionRole === 'character-costume.turnaround');
    const propAnchors = imageNodes.filter((node) => node.config.productionRole === 'prop.turnaround');
    const sceneAnchors = imageNodes.filter((node) => node.config.productionRole === 'scene.anchor');
    const shotKeyframes = imageNodes.filter((node) => node.config.productionRole === 'shot.keyframe');
    const shotVideos = videoNodes.filter((node) => node.config.productionRole === 'shot.video');
    const cameraPreviews = videoNodes.filter((node) => node.config.productionRole === 'camera.preview');
    const consistencyAnchors = [...characterAnchors, ...costumeAnchors, ...propAnchors, ...sceneAnchors];
    const costumeIds = new Set(costumeAnchors.map((node) => node.id));
    const referencedCharacterSources = graph.nodes.filter((node) => node.type === 'asset.reference'
      && graph.edges.some((edge) => edge.source === node.id
        && costumeIds.has(edge.target)
        && edge.referenceRole === 'subject'));
    const referencedCharacterSourceIds = new Set(referencedCharacterSources.map((node) => node.id));
    const corrections: string[] = [];

    if (musicVideoWorkflow) {
      const assetReviewIds = control.completedAssetReviewSubagentIds ?? new Set<string>();
      const shotReviewIds = control.completedShotReviewSubagentIds ?? new Set<string>();
      if (!assetReviewIds.size) {
        corrections.push('MV 开镜前必须完成一次只读资产审查，列出人物、地点、服装，以及所有跨镜、手持交互、会改变状态或需要特写的剧情道具。');
      }
      if (![...shotReviewIds].some((id) => !assetReviewIds.has(id))) {
        corrections.push('MV 完成逐镜提示词后，必须由另一个只读子 Agent 检查 H3 时间段、动作预算、首尾状态和跨镜连续性；Director 仍是唯一写画布的 Agent。');
      }
    }

    const overviewNamePattern = storyWorkflow
      ? /剧本(?:概览|概要|总览)/
      : /(?:MV|音乐视频)\s*(?:概览|概要|总览)|剧本\s*(?:概览|概要|总览)/i;
    if (overviewNodes.length !== 1 || !overviewNodes.every((node) => overviewNamePattern.test(node.name)) || intermediateTextNodes.length) {
      corrections.push('短剧/MV 画布只保留一个 input.text“剧本概览/MV 概览”；故事、音乐结构、分镜和提示词推导属于对话过程，不要拆成文本阶段节点。');
    }
    const approvedProposal = control.approvedStoryProposal;
    const overview = overviewNodes[0];
    if (approvedProposal && overview) {
      const overviewText = overview.config.text;
      const requiredFragments = [
        approvedProposal.title,
        ...approvedProposal.characters.map((character) => character.name),
        ...approvedProposal.beats.map((beat) => beat.timecode),
        approvedProposal.ending,
      ];
      const missingFragments = requiredFragments.filter((fragment) => !overviewText.includes(fragment));
      if (missingFragments.length) {
        corrections.push(`剧本概览必须完整承载已确认故事方案，包括片名、人物、每个时间码节拍和结局；当前缺少：${missingFragments.join('、')}。`);
      }
    }
    const characterDependent = storyWorkflow
      || characterAnchors.length > 0
      || costumeAnchors.length > 0
      || shotKeyframes.some((node) => node.config.continuityKeys?.some((key) => /character|costume|outfit|人物|角色/i.test(key)));
    if (characterDependent && !characterAnchors.length && !referencedCharacterSources.length) {
      corrections.push('每个主要人物都需要身份来源：优先直接使用用户提供并以 subject 连入穿搭锚点的 asset.reference；没有可用人物参考时才创建 productionRole=character.turnaround 的人物三视图。');
    }
    if (characterDependent && !costumeAnchors.length) corrections.push('创建 productionRole=character-costume.turnaround 的人物穿装三视图，并由对应人物身份来源连入。');
    if (!sceneAnchors.length) corrections.push('为主要空间创建 productionRole=scene.anchor 的场景锚点，固定布局、光线、色彩和空间关系。');
    if (!shotVideos.length) corrections.push('为每个镜头创建 productionRole=shot.video 的 generate.video 视频节点。');
    const unclassifiedMedia = [...imageNodes, ...videoNodes].filter((node) => !node.config.productionRole);
    if (unclassifiedMedia.length) corrections.push(`为生成节点标明 productionRole：${unclassifiedMedia.map((node) => node.name).join('、')}。`);
    const h3Images = imageNodes.filter((node) => minimaxH3OnlyPromptPattern.test(generationPrompt(node)));
    if (h3Images.length) {
      corrections.push(`图片节点必须改用 GPT Image 2 生图结构，不能包含 MiniMax H3 的 Subject/Picture 或 Ref2VA 六段标签：${h3Images.map((node) => node.name).join('、')}。`);
    }
    const anchorsWithoutKey = consistencyAnchors.filter((node) => !node.config.continuityKey);
    if (anchorsWithoutKey.length) corrections.push(`可复用人物、服装、场景和物件锚点必须有 continuityKey：${anchorsWithoutKey.map((node) => node.name).join('、')}。`);
    const stateChangingPropsWithoutStates = propAnchors.filter((node) => {
      const prompt = generationPrompt(node);
      return /打开|关闭|插入|拔出|亮起|熄灭|破损|断裂|解锁|锁定|切换|状态|open|close|insert|remove|unlock|switch|state/i.test(prompt)
        && !(/(?:状态\s*0|state\s*0)/i.test(prompt) && /(?:状态\s*1|state\s*1)/i.test(prompt));
    });
    if (stateChangingPropsWithoutStates.length) {
      corrections.push(`会发生可见状态变化的剧情道具锚点必须同时定义状态 0、状态 1、触发动作、固定结构和手持尺度：${stateChangingPropsWithoutStates.map((node) => node.name).join('、')}。`);
    }

    if (shotKeyframes.some((node) => !node.productionContext?.firstFrameBlocking && !promptDirectiveValue(generationPrompt(node), '本镜构图', 4))) {
      corrections.push('每个 shot.keyframe 必须在节点制作变量中填写首帧调度，明确景别、机位、主体站位和视线方向；旧节点也可继续使用“本镜构图：...”。');
    }
    if ([...shotVideos, ...cameraPreviews].some((node) => !node.productionContext?.camera && !promptDirectiveValue(generationPrompt(node), '本镜运镜', 4))) {
      corrections.push('每个 shot.video 与 camera.preview 必须在节点制作变量中填写机位，每镜只允许一个有动机的主运镜，或明确固定机位；旧节点也可继续使用“本镜运镜：...”。');
    }
    const incompleteH3Timelines = [...shotVideos, ...cameraPreviews].filter((node) => (
      node.config.provider === 'autodl' || node.config.promptOptimization?.targetModel === 'minimax-h3'
    ) && ['firstFrameBlocking', 'timing', 'action', 'camera'].some((field) => {
      const value = node.productionContext?.[field as 'firstFrameBlocking' | 'timing' | 'action' | 'camera'];
      return !value?.trim();
    }));
    if (incompleteH3Timelines.length) {
      corrections.push(`每个 H3 视频要在节点制作变量中完整填写首帧调度、时间与节拍、动作和机位；时间段必须覆盖该节点 durationSeconds，结尾动作按剧情与剪辑设计：${incompleteH3Timelines.map((node) => node.name).join('、')}。`);
    }
    const h3Videos = [...shotVideos, ...cameraPreviews].filter((node) => (
      node.config.provider === 'autodl' || node.config.promptOptimization?.targetModel === 'minimax-h3'
    ));
    const missingStableEndState = h3Videos.filter((node) => !node.config.mv?.endState && !/(?:END_STATE|终态|最终状态|保持|定格|稳定|hold|stable\s+(?:final|end)|settle)/i.test(
      `${node.productionContext?.timing ?? ''}\n${generationPrompt(node)}`,
    ));
    if (missingStableEndState.length) {
      corrections.push(`每个 H3 镜头必须写出可见终态供下一镜继承；末尾是否停顿由剪辑决定：${missingStableEndState.map((node) => node.name).join('、')}。`);
    }
    // Duration limits belong to provider validation. A high proportion of long
    // shots is not evidence of bad pacing and must not force extra generations.

    const incoming = new Map<string, string[]>();
    for (const edge of graph.edges) incoming.set(edge.target, [...(incoming.get(edge.target) ?? []), edge.source]);
    const incomingEdges = new Map<string, CanvasGraph['edges']>();
    for (const edge of graph.edges) incomingEdges.set(edge.target, [...(incomingEdges.get(edge.target) ?? []), edge]);
    const nodeById = new Map(graph.nodes.map((node) => [node.id, node]));
    const imageSlotEstimate = (node: CanvasGraph['nodes'][number]): number => {
      const completedImages = node.resultSnapshot?.artifacts.filter((artifact) => artifact.kind === 'IMAGE').length ?? 0;
      if (completedImages) return completedImages;
      if (node.type === 'generate.image') return node.config.generationCount ?? 1;
      if (node.type === 'asset.reference') return node.config.assetIds.length;
      return 0;
    };
    const referenceLoads = [...shotVideos, ...cameraPreviews].map((video) => {
      const imageReferences = (incomingEdges.get(video.id) ?? []).flatMap((edge) => {
        if (edge.referenceRole === 'motion' || edge.referenceRole === 'audio') return [];
        const source = nodeById.get(edge.source);
        if (!source || (source.type !== 'generate.image' && source.type !== 'asset.reference')) return [];
        return [{ source, slots: imageSlotEstimate(source) }];
      });
      return {
        video,
        slots: imageReferences.reduce((total, reference) => total + reference.slots, 0),
        multiOutputSources: imageReferences.filter((reference) => reference.slots > 1).map((reference) => reference.source),
      };
    });
    const videosWithMultiOutputReferences = referenceLoads.filter((load) => load.multiOutputSources.length);
    if (videosWithMultiOutputReferences.length) {
      corrections.push(`每个视频直连参考节点只能提供一个选定图片；多候选输出会分别占用 Picture 槽位并造成编号和注意力漂移。请把选中的单一 assetId 建成 asset.reference 后再连接：${videosWithMultiOutputReferences.map(({ video, multiOutputSources }) => `${video.name}（${multiOutputSources.map((source) => source.name).join('、')}）`).join('；')}。`);
    }
    const videosWithExcessiveReferences = referenceLoads.flatMap((load) => {
      const config = load.video.config;
      if (config.provider !== 'autodl' || !config.autoDlModel) return [];
      const limit = AUTO_DL_MODEL_CAPABILITIES[config.autoDlModel].maxImages;
      return load.slots > limit ? [{ ...load, limit }] : [];
    });
    if (videosWithExcessiveReferences.length) {
      corrections.push(`视频图片输入超过所选模型上限；请保留职责明确的参考并删除重复来源：${videosWithExcessiveReferences.map(({ video, slots, limit }) => `${video.name}（预计 ${slots} 张，上限 ${limit} 张）`).join('；')}。`);
    }
    const videosMissingRequiredImages = referenceLoads.filter(({ video, slots }) => {
      if (video.config.provider !== 'autodl' || !video.config.autoDlModel) return false;
      return AUTO_DL_MODEL_CAPABILITIES[video.config.autoDlModel].imageRequired && slots === 0;
    });
    if (videosMissingRequiredImages.length) {
      corrections.push(`当前 AutoDL 模型至少需要一张图片输入；“无关键帧”应直接保留最少的人物/服装或场景锚点，不能变成零图片：${videosMissingRequiredImages.map(({ video }) => video.name).join('、')}。`);
    }
    const groupById = new Map((graph.groups ?? []).map((group) => [group.id, group]));
    const selectedLocationId = (node: CanvasGraph['nodes'][number]) => node.productionContext?.locationId
      ?? (node.groupId ? groupById.get(node.groupId)?.productionContext?.locationId : null);
    const selectedCharacterIds = (node: CanvasGraph['nodes'][number]) => node.productionContext?.characterIds?.length
      ? node.productionContext.characterIds
      : node.groupId ? groupById.get(node.groupId)?.productionContext?.characterIds ?? [] : [];
    if (musicVideoWorkflow) {
      const spatialNodes = [...sceneAnchors, ...shotKeyframes, ...shotVideos, ...cameraPreviews];
      const missingLocation = spatialNodes.filter((node) => !selectedLocationId(node));
      if (missingLocation.length) {
        corrections.push(`MV 的场景锚点和逐镜节点必须由节点或所属组显式选择 locationId，不能静默回退到默认地点：${missingLocation.map((node) => node.name).join('、')}。`);
      }
      const missingCast = shotKeyframes.filter((node) => (
        node.config.continuityKeys?.some((key) => /character|costume|outfit|人物|角色/i.test(key))
        && !selectedCharacterIds(node).length
      ));
      if (missingCast.length) {
        corrections.push(`使用人物/穿搭锚点的 MV 关键帧必须由节点或所属组填写本镜实际出场的 characterIds：${missingCast.map((node) => node.name).join('、')}。`);
      }
      const contextMismatches = [...shotVideos, ...cameraPreviews].flatMap((video) => {
        const keyframe = (incoming.get(video.id) ?? []).map((id) => nodeById.get(id)).find((node) => (
          node?.type === 'generate.image' && node.config.productionRole === 'shot.keyframe'
        ));
        if (!keyframe) return [];
        const sameLocation = selectedLocationId(video) === selectedLocationId(keyframe);
        const videoCharacters = [...selectedCharacterIds(video)].sort().join('\u0000');
        const keyframeCharacters = [...selectedCharacterIds(keyframe)].sort().join('\u0000');
        return sameLocation && videoCharacters === keyframeCharacters ? [] : [`${keyframe.name} / ${video.name}`];
      });
      if (contextMismatches.length) {
        corrections.push(`同一镜的关键帧与视频必须选择相同 locationId 和 characterIds，避免编译时混入错误地点或未出场人物：${contextMismatches.join('、')}。`);
      }
    }
    const unboundMasterMusicVideos = h3Videos.filter((video) => {
      if (video.config.provider !== 'autodl' || !externalMasterMusicPattern.test(generationPrompt(video))) return false;
      if (/后期|post[- ]production/i.test(generationPrompt(video))) return false;
      const capability = video.config.autoDlModel ? AUTO_DL_MODEL_CAPABILITIES[video.config.autoDlModel] : undefined;
      const hasAudioReference = (incomingEdges.get(video.id) ?? []).some((edge) => edge.referenceRole === 'audio');
      return !capability || capability.maxAudio === 0 || !hasAudioReference;
    });
    if (unboundMasterMusicVideos.length) {
      corrections.push(`没有可用 audio 输入的 AutoDL H3 节点不能要求延续指定原曲或音乐母版；把 non_diegetic_music 写为 N/A，并注明母版歌曲后期回铺：${unboundMasterMusicVideos.map((node) => node.name).join('、')}。`);
    }
    const costumeWithoutCharacter = costumeAnchors.filter((node) => !(incoming.get(node.id) ?? []).some((sourceId) => {
      const source = nodeById.get(sourceId);
      return (source?.type === 'generate.image' && source.config.productionRole === 'character.turnaround')
        || referencedCharacterSourceIds.has(sourceId);
    }));
    if (costumeWithoutCharacter.length) {
      corrections.push(`人物穿装三视图必须由对应人物身份来源连入；优先使用用户已有 asset.reference，没有可用参考时才使用人物三视图：${costumeWithoutCharacter.map((node) => node.name).join('、')}。`);
    }

    const malformedShots = shotKeyframes.flatMap((shot) => {
      const continuityKeys = shot.config.continuityKeys ?? [];
      const sources = (incoming.get(shot.id) ?? []).flatMap((sourceId) => {
        const source = nodeById.get(sourceId);
        return source?.type === 'generate.image' ? [source] : [];
      });
      const linkedKeys = new Set(sources.flatMap((source) => source.config.continuityKey ? [source.config.continuityKey] : []));
      const missingKeys = continuityKeys.filter((key) => !linkedKeys.has(key));
      const hasCostume = sources.some((source) => source.config.productionRole === 'character-costume.turnaround');
      const hasScene = sources.some((source) => source.config.productionRole === 'scene.anchor');
      return !continuityKeys.length || missingKeys.length || !hasCostume || !hasScene
        ? [`${shot.name}${missingKeys.length ? `（未连入 ${missingKeys.join('、')}）` : ''}`]
        : [];
    });
    if (malformedShots.length) {
      corrections.push(`每个 shot.keyframe 都要在 continuityKeys 中列出并连入本镜使用的人物穿装、场景和剧情物件锚点：${malformedShots.join('、')}。`);
    }

    const referenceProblems = [...shotVideos, ...cameraPreviews].flatMap((video) => {
      const incomingIds = new Set(incoming.get(video.id) ?? []);
      const requiredReferences = [...incomingIds].flatMap((sourceId) => {
        const source = nodeById.get(sourceId);
        return source && ['asset.reference', 'generate.image', 'generate.video'].includes(source.type) ? [source] : [];
      });
      const templateIds = new Set([...(video.config.content?.template ?? '').matchAll(/\{\{node:([^{}]+)\}\}/g)].map((match) => match[1]!));
      const htmlIds = new Set([...(video.config.content?.html ?? '').matchAll(/data-id=(['"])([^'"]+)\1/g)].map((match) => match[2]!));
      const declaredIds = new Set(video.config.content?.mentions ?? []);
      const missingMentions = requiredReferences.filter((reference) => (
        !templateIds.has(reference.id) || !declaredIds.has(reference.id) || !htmlIds.has(reference.id)
      ));
      const promptMismatch = video.config.prompt !== video.config.content?.template;
      return missingMentions.length || promptMismatch
        ? [{ video, missingMentions, promptMismatch }]
        : [];
    });
    const videosMissingMentions = referenceProblems.filter((problem) => problem.missingMentions.length || problem.promptMismatch);
    if (videosMissingMentions.length) {
      corrections.push(`镜头视频提示词必须完整 @ 引用每个实际直连媒体：在 config.content.template 写 {{node:节点ID}}，在 config.content.mentions 列出同一批 ID，并在 config.content.html 使用 data-type="mention"、data-id="节点ID" 的 span；同时让 config.prompt 等于 template。待补：${videosMissingMentions.map(({ video, missingMentions, promptMismatch }) => `${video.name}（${[...missingMentions.map((node) => node.name), ...(promptMismatch ? ['prompt/template 不一致'] : [])].join('、')}）`).join('；')}。`);
    }

    const h3Sections = ['subject_definitions', 'summary', 'retention_analysis', 'detailed_description', 'overall_soundscape', 'non_diegetic_music'];
    const h3Problems = [...shotVideos, ...cameraPreviews].flatMap((video) => {
      if (video.config.promptOptimization?.targetModel !== 'minimax-h3') return [];
      const edges = incomingEdges.get(video.id) ?? [];
      const directIds = new Set(edges.map((edge) => edge.source));
      const directImages = graph.nodes.filter((node) => directIds.has(node.id) && (node.type === 'generate.image' || node.type === 'asset.reference'));
      const directVideos = graph.nodes.filter((node) => directIds.has(node.id) && node.type === 'generate.video');
      const comfyUiOmniReference = video.config.provider === 'comfyui' || video.config.provider === 'autodl';
      const expectedRole = (node: CanvasGraph['nodes'][number]) => node.type === 'generate.image'
        ? node.config.productionRole === 'shot.keyframe' ? (comfyUiOmniReference ? 'keyframe' : 'first-frame')
          : node.config.productionRole === 'scene.anchor' ? 'scene'
            : ['character.turnaround', 'character-costume.turnaround', 'prop.turnaround'].includes(node.config.productionRole ?? '') ? 'subject'
              : undefined
        : undefined;
      const explicitPictureRole = (role: string | undefined) => role === 'keyframe' || role === 'first-frame' || role === 'last-frame';
      const subjectNodes = directImages.filter((node) => {
        const edgeRole = edges.find((edge) => edge.source === node.id)?.referenceRole;
        return !explicitPictureRole(edgeRole) && ['subject', 'scene', 'style'].includes(expectedRole(node) ?? edgeRole ?? '');
      });
      const template = video.config.content?.template ?? '';
      const templateLines = template.split(/\r?\n/);
      const issues: string[] = [];
      for (const node of directImages) {
        const pictureNumber = directImages.indexOf(node) + 1;
        const role = expectedRole(node);
        const edgeRole = edges.find((edge) => edge.source === node.id)?.referenceRole;
        const explicitFrame = comfyUiOmniReference && explicitPictureRole(edgeRole);
        if (role && edgeRole !== role && !explicitFrame) issues.push(`${node.name} 的 referenceRole 应为 ${role}`);
        const bindingLine = templateLines.find((line) => line.includes(`{{node:${node.id}}}`)) ?? '';
        if (!bindingLine.includes(`<Picture ${pictureNumber}>`)) issues.push(`${node.name} 的 @ 引用旁缺少 <Picture ${pictureNumber}>`);
        const subjectNumber = subjectNodes.indexOf(node) + 1;
        if (subjectNumber > 0 && (!bindingLine.includes(`<Subject ${subjectNumber}>`) || !bindingLine.includes(`derived from <Picture ${pictureNumber}>`))) {
          issues.push(`${node.name} 应写为 <Subject ${subjectNumber}> derived from <Picture ${pictureNumber}>`);
        }
      }
      for (const node of directVideos) {
        const edgeRole = edges.find((edge) => edge.source === node.id)?.referenceRole;
        if (edgeRole && !['first-frame', 'motion', 'reference'].includes(edgeRole)) {
          issues.push(`${node.name} 作为视频引用的 referenceRole 应为 first-frame、motion 或 reference，当前为 ${edgeRole}`);
        }
      }
      const missingSections = h3Sections.filter((section) => !new RegExp(`(?:^|\\n)${section}\\s*:`, 'i').test(template));
      if (missingSections.length) issues.push(`缺少 ${missingSections.join('、')}`);
      return issues.length ? [{ video, issues }] : [];
    });
    if (h3Problems.length) {
      corrections.push(`MiniMax H3 引用必须按 Provider 实际输入顺序编号：@ 只绑定画布节点；每个 @ 图片引用所在行必须紧挨对应 <Picture N>，可复用人物、服装、物件和场景再定义为 <Subject M> derived from <Picture N>，并保留 Ref2VA 六段结构。全能参考支持用 Picture 指定首帧、关键帧或尾帧及目标时刻；普通构图参考才不指定时间。待修正：${h3Problems.map(({ video, issues }) => `${video.name}（${issues.join('；')}）`).join('；')}。`);
    }

    const referenceAssetNodeIds = control.referenceAssetNodeIds ?? new Set<string>();
    if (referenceAssetNodeIds.size) {
      const charactersWithoutReference = characterAnchors.filter((node) => !(incoming.get(node.id) ?? [])
        .some((sourceId) => referenceAssetNodeIds.has(sourceId)));
      if (charactersWithoutReference.length) {
        corrections.push(`人物三视图必须直接引用本次 @ 人物素材：${charactersWithoutReference.map((node) => node.name).join('、')}。`);
      }
    }

    return corrections;
  }

  private async validateCanvas(userId: string, sessionId: string, focusNodeIds?: Set<string>): Promise<{ valid: boolean; warnings: string[] }> {
    const { graph } = await this.store.inspectCanvas(userId, sessionId);
    const parsed = canvasGraphSchema.safeParse(graph);
    if (!parsed.success) return { valid: false, warnings: parsed.error.issues.map((issue) => issue.message) };
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { generationDefaults: true } });
    const defaults = generationDefaultsSchema.safeParse(user?.generationDefaults).success
      ? generationDefaultsSchema.parse(user?.generationDefaults)
      : { text: null, image: null, video: null };
    const warnings: string[] = [];
    for (const node of graph.nodes) {
      if (focusNodeIds && !focusNodeIds.has(node.id)) continue;
      if ((node.type === 'generate.text' || node.type === 'optimize.prompt' || node.type === 'skill.prompt')
        && !(node.config.textProviderConfigId && (node.config.textModelId || node.config.model)) && !defaults.text) {
        warnings.push(`${node.name}：未配置文本模型`);
      }
      if (node.type === 'generate.image' && !(node.config.imageProviderConfigId && node.config.imageModelId) && !defaults.image) {
        warnings.push(`${node.name}：未配置图像模型`);
      }
      if (node.type === 'generate.video' && node.config.provider === 'comfyui' && !node.config.comfyUiConfigId && defaults.video?.provider !== 'comfyui') {
        warnings.push(`${node.name}：未配置 ComfyUI`);
      }
      if (node.type === 'skill.prompt' && !systemSkillVersionById(node.config.skillVersionId)) {
        const count = await this.prisma.skillVersion.count({ where: { id: node.config.skillVersionId, skill: { userId, enabled: true } } });
        if (!count) warnings.push(`${node.name}：Skill 版本不可用`);
      }
    }
    return { valid: true, warnings: [...new Set(warnings)] };
  }

  private async rememberDiscoveredAssets(binding: AgentToolBinding, control: DirectorControl, assetIds: string[]) {
    const known = control.discoveredAssetIds ?? new Set<string>();
    const added = [...new Set(assetIds)].filter(id => !known.has(id));
    if (!added.length) return;
    await this.store.appendSessionEvent(binding.userId, binding.sessionId, binding.lease, 'assets.discovered', { assetIds: added });
    for (const id of added) known.add(id);
    control.discoveredAssetIds = known;
  }

  private async searchAssets(userId: string, input: z.infer<typeof assetSearchInputSchema>, allowedAssetIds?: string[]) {
    const kind = input.kind ? ({ image: 'IMAGE', audio: 'AUDIO', video: 'VIDEO' } as const)[input.kind] : undefined;
    const assets = await this.prisma.asset.findMany({
      where: {
        userId,
        status: 'READY',
        deletedAt: null,
        sourceType: 'UPLOAD',
        ...(allowedAssetIds ? { id: { in: allowedAssetIds } } : {}),
        ...(kind ? { kind } : {}),
        ...(input.query ? { originalName: { contains: input.query } } : {}),
      },
      select: { id: true, originalName: true, kind: true, mimeType: true, size: true, metadata: true, createdAt: true },
      orderBy: { createdAt: 'desc' },
      take: input.limit,
    });
    return assets.map((asset) => {
      const imageAnalysis = this.assetImageAnalysis(asset.metadata);
      return {
        id: asset.id,
        name: asset.originalName,
        kind: asset.kind.toLowerCase(),
        mimeType: asset.mimeType,
        size: asset.size.toString(),
        createdAt: asset.createdAt.toISOString(),
        ...(imageAnalysis ? { imageAnalysis } : {}),
      };
    });
  }

  private async handleCanvasImage(binding: AgentToolBinding, input: z.infer<typeof canvasImageInputSchema>): Promise<unknown> {
    const { graph, canvasId } = await this.store.inspectCanvas(binding.userId, binding.sessionId);
    const node = graph.nodes.find((candidate) => candidate.id === input.nodeId);
    if (!node) throw new DomainError('AGENT_IMAGE_NODE_NOT_FOUND', '要识别的图片节点不存在', HttpStatus.NOT_FOUND);
    if (node.type !== 'asset.reference' && node.type !== 'generate.image') {
      throw new DomainError('AGENT_IMAGE_NODE_UNSUPPORTED', '只有素材图片节点或生图节点可以识图', HttpStatus.UNPROCESSABLE_ENTITY);
    }
    const artifacts = node.resultSnapshot?.artifacts.filter((artifact) => artifact.kind === 'IMAGE' && artifact.assetId) ?? [];
    const generated = node.type === 'generate.image' && canvasId ? await this.prisma.asset.findMany({
      where: { userId: binding.userId, kind: 'IMAGE', status: 'READY', deletedAt: null, sourceNodeRun: { nodeId: node.id, run: { canvasId, userId: binding.userId } } },
      select: { id: true }, orderBy: { createdAt: 'desc' }, take: 500,
    }) : [];
    const candidateIds = node.type === 'asset.reference'
      ? node.config.assetIds
      : [...new Set([...generated.map(asset => asset.id), ...artifacts.flatMap((artifact) => artifact.assetId ? [artifact.assetId] : [])])];
    const selectedAssetId = node.selectedOutputAssetId && candidateIds.includes(node.selectedOutputAssetId) ? node.selectedOutputAssetId : undefined;
    const assetId = input.action === 'inspect' ? input.assetId ?? selectedAssetId ?? candidateIds[0] : input.assetId;
    if (!assetId || !candidateIds.includes(assetId)) {
      throw new DomainError(
        'AGENT_IMAGE_ASSET_UNAVAILABLE',
        node.type === 'generate.image' ? '该生图节点还没有可识别的图片结果' : '所选图片不属于该节点',
        HttpStatus.UNPROCESSABLE_ENTITY,
      );
    }

    const asset = await this.prisma.asset.findFirst({
      where: { id: assetId, userId: binding.userId, kind: 'IMAGE', status: 'READY', deletedAt: null },
      select: { id: true, originalName: true, mimeType: true, metadata: true },
    });
    if (input.action === 'inspect') {
      if (!asset) throw new DomainError('AGENT_IMAGE_ASSET_UNAVAILABLE', '图片素材不存在或尚未就绪', HttpStatus.NOT_FOUND);
      const savedAnalysis = this.assetImageAnalysis(asset.metadata);
      if (savedAnalysis) return { action: 'inspect', nodeId: node.id, assetId, imageAnalysis: savedAnalysis, reused: true };
      if (!this.assets) throw new DomainError('AGENT_IMAGE_SERVICE_UNAVAILABLE', '图片读取服务不可用', HttpStatus.SERVICE_UNAVAILABLE);
      const imageUrl = await this.assets.createProviderReference(binding.userId, assetId);
      const artifactName = artifacts.find((artifact) => artifact.assetId === assetId)?.name;
      return codexDynamicToolContent([
        {
          type: 'inputText',
          text: JSON.stringify({
            nodeId: node.id,
            assetId,
            name: asset.originalName ?? artifactName ?? node.name,
            mimeType: asset.mimeType,
          }),
        },
        { type: 'inputImage', imageUrl },
      ]);
    }

    if (asset) {
      if (!this.assets) throw new DomainError('AGENT_IMAGE_SERVICE_UNAVAILABLE', '图片素材服务不可用', HttpStatus.SERVICE_UNAVAILABLE);
      await this.assets.saveImageAnalysis(binding.userId, assetId, input.text);
      return { action: 'save', storage: 'asset', nodeId: node.id, assetId };
    }
    if (node.type !== 'asset.reference') {
      throw new DomainError('AGENT_IMAGE_ASSET_UNAVAILABLE', '图片素材不存在或尚未就绪', HttpStatus.NOT_FOUND);
    }

    const updated = canvasNodeSchema.parse({
      ...node,
      config: { ...node.config, imageAnalysis: { assetId, text: input.text } },
    });
    const applied = await this.store.applyOperations(binding, canvasOperationBatchSchema.parse({
      requestId: input.requestId,
      operations: [{ type: 'node.update', node: updated }],
    }));
    return {
      action: 'save',
      storage: 'node',
      nodeId: node.id,
      assetId,
      revision: applied && typeof applied === 'object' ? (applied as { revision?: unknown }).revision : undefined,
    };
  }

  private imageToolEventArguments(args: JsonValue): Prisma.InputJsonValue {
    if (!args || typeof args !== 'object' || Array.isArray(args)) return { action: 'invalid' };
    const input = args as Record<string, JsonValue>;
    return {
      action: typeof input.action === 'string' ? input.action : 'invalid',
      nodeId: typeof input.nodeId === 'string' ? input.nodeId : null,
      assetId: typeof input.assetId === 'string' ? input.assetId : null,
    };
  }

  private assetInspectEventResult(args: JsonValue): Prisma.InputJsonValue {
    const input = assetInspectInputSchema.parse(args);
    // Log the actual library operation without persisting provider URLs or image bytes.
    return { action: 'inspect', assetId: input.assetId, view: input.view };
  }

  private assetImageAnalysis(metadata: Prisma.JsonValue | null): { text: string; updatedAt: string } | null {
    if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return null;
    const parsed = assetImageAnalysisSchema.safeParse(metadata.imageAnalysis);
    return parsed.success ? parsed.data : null;
  }

  private imageToolEventResult(args: JsonValue, result: unknown): Prisma.InputJsonValue {
    const safeArguments = this.imageToolEventArguments(args) as Prisma.InputJsonObject;
    const output = result && typeof result === 'object' && !Array.isArray(result) ? result as Record<string, unknown> : null;
    return {
      ...safeArguments,
      ...(output?.storage === 'asset' || output?.storage === 'node' ? { storage: output.storage } : {}),
      ...(typeof output?.revision === 'number' ? { revision: output.revision } : {}),
    };
  }

  private async askUser(
    binding: AgentToolBinding,
    draft: z.infer<typeof agentQuestionDraftSchema>,
    control: DirectorControl,
    callId: string,
  ): Promise<{ status: 'waiting_for_user'; questionId: string }> {
    if (this.pendingQuestions.has(binding.sessionId)) {
      throw new DomainError('AGENT_QUESTION_ALREADY_PENDING', '当前已有一个问题等待用户回答', HttpStatus.CONFLICT);
    }
    if (draft.purpose === 'story-approval'
      && control.storyApprovalRequired
      && !control.completedSubagentIds?.size) {
      throw new DomainError(
        'AGENT_STORY_REVIEW_REQUIRED',
        '提交短剧方案供用户确认前，必须先由 Director 自己编写任务提示词并完成至少一次只读子 Agent 剧本分析。',
        HttpStatus.CONFLICT,
      );
    }
    if (draft.purpose === 'story-approval') {
      control.storyApproved = false;
      delete control.approvedStoryProposal;
    }
    if (draft.purpose === 'lyrics-lookup') {
      if (control.workflowKind !== 'music-video') {
        throw new DomainError('AGENT_LYRICS_LOOKUP_FORBIDDEN', '联网歌词检索确认只对 MV 工作流开放', HttpStatus.FORBIDDEN);
      }
      if (control.lyricsLookupApproved && control.lyricsLookupRequired && !control.lyricsLookupDeclined) {
        throw new DomainError(
          'AGENT_LYRICS_LOOKUP_ALREADY_AUTHORIZED',
          '用户已提供歌曲元数据，视为授权本次歌词检索；无需重复询问，直接调用 lyrics.lookup。',
          HttpStatus.CONFLICT,
        );
      }
      control.lyricsLookupApproved = false;
    }
    const destructivePreview = draft.purpose === 'destructive-approval'
      ? await this.store.latestProductionPreview(binding.userId, binding.sessionId)
      : null;
    if (draft.purpose === 'destructive-approval'
      && (!destructivePreview?.requiresApproval || Date.parse(destructivePreview.receipt.expiresAt) <= Date.now())) {
      throw new DomainError('PRODUCTION_DESTRUCTIVE_PREVIEW_REQUIRED', '必须先生成仍有效且确有破坏性变更的制片预览', HttpStatus.CONFLICT);
    }
    const question: AgentQuestion = {
      id: globalThis.crypto.randomUUID(),
      ...(draft.purpose ? { purpose: draft.purpose } : {}),
      header: draft.header,
      question: draft.question,
      ...(draft.proposal ? { proposal: draft.proposal } : {}),
      options: draft.options.map((option) => ({ id: globalThis.crypto.randomUUID(), ...option })),
    };
    let resolve!: (resolution: AgentQuestionResolution) => void;
    let reject!: (error: unknown) => void;
    const answer = new Promise<AgentQuestionResolution>((resolveQuestion, rejectQuestion) => {
      resolve = resolveQuestion;
      reject = rejectQuestion;
    });
    void answer.catch(() => undefined);
    control.waitingForAnswer = answer;
    this.pendingQuestions.set(binding.sessionId, {
      binding, callId, question, control, answer, resolve, reject,
      ...(destructivePreview ? { destructivePreview } : {}),
    });
    try {
      await this.store.appendSessionEvent(binding.userId, binding.sessionId, binding.lease, 'agent.question', question as Prisma.InputJsonValue);
    } catch (error) {
      this.pendingQuestions.delete(binding.sessionId);
      if (control.waitingForAnswer === answer) delete control.waitingForAnswer;
      reject(error);
      throw error;
    }
    setImmediate(() => { void this.runtime.interrupt?.(binding.userId, binding.threadId).catch(() => false); });
    return { status: 'waiting_for_user', questionId: question.id };
  }

  private cancelPendingQuestion(sessionId: string, message: string): void {
    const pending = this.pendingQuestions.get(sessionId);
    if (!pending) return;
    this.pendingQuestions.delete(sessionId);
    pending.reject(new DomainError('AGENT_QUESTION_CANCELLED', message, HttpStatus.CONFLICT));
  }

  private questionAnswerPrompt({ question, result }: AgentQuestionResolution): string {
    return [
      '用户已回答上一条阻塞问题。只使用这次明确回答继续处理；不要把未选择的选项当作用户意图。',
      JSON.stringify({
        type: 'user.answer',
        questionId: question.id,
        question: question.question,
        answer: result.answer,
        selectedOption: result.selectedOption,
      }),
      '如果仍存在会实质影响结果的必要问题，继续调用 user.ask，并再次等待回答；否则继续当前任务。',
    ].join('\n');
  }

  private async resolveSelection(userId: string, brain: AgentBrain): Promise<AgentSelection> {
    if (brain.type === 'text') {
      const efforts = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
      if (!efforts.includes(brain.reasoningEffort)) {
        throw new DomainError('AGENT_REASONING_EFFORT_UNAVAILABLE', '所选生文推理强度不可用', HttpStatus.UNPROCESSABLE_ENTITY);
      }
      const [{ connection, availableModels, supportsVision }, stored] = await Promise.all([
        this.textProviders.resolveAgentConnection(userId, brain.textProviderConfigId, brain.modelId),
        this.prisma.agentProviderSetting.findUnique({ where: { userId }, select: { proxyUrl: true } }),
      ]);
      return {
        brainType: 'text',
        textProviderConfigId: brain.textProviderConfigId,
        modelId: brain.modelId,
        reasoningEffort: brain.reasoningEffort,
        supportsVision,
        runtimeProfile: {
          type: 'responses',
          id: brain.textProviderConfigId,
          name: connection.name,
          baseUrl: connection.baseUrl,
          apiKey: connection.apiKey,
          proxyUrl: stored?.proxyUrl ?? null,
          models: availableModels.map((modelId) => ({
            id: modelId,
            displayName: modelId,
            efforts,
            contextWindow: 1_048_576,
          })),
        },
      };
    }
    const status = await this.providers.getStatus(userId);
    if (status.state !== 'CONNECTED') throw new DomainError('CODEX_NOT_CONNECTED', '请先在设置中连接 Codex', HttpStatus.CONFLICT);
    const models = await this.providers.models(userId);
    if (!models.length) throw new DomainError('CODEX_MODELS_UNAVAILABLE', 'Codex 未返回可用模型', HttpStatus.BAD_GATEWAY);
    const stored = await this.prisma.agentProviderSetting.findUnique({ where: { userId } });
    if (stored?.modelId && !models.some((candidate) => candidate.id === stored.modelId)) throw new DomainError('CODEX_MODEL_UNAVAILABLE', `已保存模型 ${stored.modelId} 未在当前授权账号列表中，刷新模型列表后重试；不会自动更换模型`, HttpStatus.CONFLICT);
    const model = models.find((candidate) => candidate.id === stored?.modelId)
      ?? models.find((candidate) => candidate.isDefault)
      ?? models[0]!;
    const effort = model.supportedReasoningEfforts.some((candidate) => candidate.effort === stored?.reasoningEffort)
      ? stored!.reasoningEffort!
      : model.defaultReasoningEffort;
    if (stored?.modelId !== model.id || stored.reasoningEffort !== effort) {
      await this.prisma.agentProviderSetting.upsert({
        where: { userId },
        update: { modelId: model.id, reasoningEffort: effort },
        create: { userId, modelId: model.id, reasoningEffort: effort },
      });
    }
    return {
      brainType: 'codex',
      textProviderConfigId: null,
      modelId: model.id,
      reasoningEffort: effort,
      supportsVision: true,
      runtimeProfile: { type: 'chatgpt', proxyUrl: status.proxyUrl ?? null },
    };
  }

  private resolveStoredSelection(
    userId: string,
    session: { brainType: string; textProviderConfigId: string | null; modelId: string; reasoningEffort: string },
  ): Promise<AgentSelection> {
    if (session.brainType !== 'text') return this.resolveSelection(userId, { type: 'codex' });
    if (!session.textProviderConfigId) {
      throw new DomainError('TEXT_PROVIDER_CONFIG_NOT_FOUND', '原 Agent 会话的生文配置已不存在', HttpStatus.CONFLICT);
    }
    return this.resolveSelection(userId, {
      type: 'text',
      textProviderConfigId: session.textProviderConfigId,
      modelId: session.modelId,
      reasoningEffort: session.reasoningEffort,
    });
  }

  private async contextSnapshot(userId: string, sessionId: string, focusNodeIds = new Set<string>(), discoveredAssetIds = new Set<string>()): Promise<AgentContextSnapshot> {
    const [canvas, session, assets, skills, generation] = await Promise.all([
      this.store.inspectCanvas(userId, sessionId),
      this.prisma.agentSession.findFirst({
        where: { id: sessionId, userId },
        select: { canvas: { include: { project: true } } },
      }),
      this.prisma.asset.findMany({
        where: { userId, status: 'READY', deletedAt: null, sourceType: 'UPLOAD' },
        select: { id: true, originalName: true, kind: true, mimeType: true, metadata: true },
        orderBy: { createdAt: 'desc' },
        take: 100,
      }),
      this.prisma.skill.findMany({
        where: { userId, enabled: true },
        select: { name: true, description: true, versions: { select: { id: true, version: true }, orderBy: { createdAt: 'desc' }, take: 1 } },
      }),
      this.generationContext(userId),
    ]);
    const userSkills = skills.flatMap((skill) => skill.versions.map((version) => ({
      name: skill.name, description: skill.description, versionId: version.id, version: version.version,
    })));
    const systemSkills = SYSTEM_SKILLS.map((skill) => ({
      name: skill.name, description: skill.description, versionId: skill.version.id, version: skill.version.version,
    }));
    const scopedCanvas = focusNodeIds.size ? this.scopeCanvas(canvas, focusNodeIds) : canvas;
    const linkedValues = new Set<string>(discoveredAssetIds);
    const collectStrings = (value: unknown): void => {
      if (typeof value === 'string') {
        linkedValues.add(value);
        return;
      }
      if (Array.isArray(value)) {
        for (const item of value) collectStrings(item);
        return;
      }
      if (value && typeof value === 'object') {
        for (const child of Object.values(value)) collectStrings(child);
      }
    };
    for (const node of scopedCanvas.graph.nodes) {
      collectStrings(node.config);
      collectStrings(node.resultSnapshot);
      if (node.selectedOutputAssetId) linkedValues.add(node.selectedOutputAssetId);
      if (node.mediaReview) linkedValues.add(node.mediaReview.assetId);
    }
    // The latest-100 list is discovery only. Bound source assets must remain
    // readable even after new generations push them out of that window.
    const recentIds = new Set(assets.map(asset => asset.id));
    const missingIds = [...linkedValues].filter(id => /^[\w-]{1,128}$/u.test(id) && !recentIds.has(id));
    const linkedAssets = missingIds.length ? await this.prisma.asset.findMany({
      where: { id: { in: missingIds }, userId, status: 'READY', deletedAt: null },
      select: { id: true, originalName: true, kind: true, mimeType: true, metadata: true },
    }) : [];
    const availableAssets = [...new Map([...assets, ...linkedAssets].map(asset => [asset.id, asset])).values()];
    const scopedAssets = focusNodeIds.size ? availableAssets.filter((asset) => linkedValues.has(asset.id)) : availableAssets;
    if (!session?.canvas) throw new DomainError('CANVAS_NOT_FOUND', '场景不存在', HttpStatus.NOT_FOUND);
    return {
      canvas: scopedCanvas,
      production: {
        project: {
          id: session.canvas.project.id,
          name: session.canvas.project.name,
          settingsRevision: session.canvas.project.settingsRevision,
          context: projectProductionContextSchema.parse(session.canvas.project.productionContext ?? {}),
        },
        scene: {
          id: session.canvas.id,
          name: session.canvas.name,
          revision: session.canvas.revision,
          context: normalizeSceneProductionContext(sceneProductionContextSchema.parse(session.canvas.productionContext ?? {})),
        },
      },
      assets: scopedAssets.map((asset) => {
        const metadata = asset.metadata as { mediaProbe?: { durationMs?: unknown; sourceHash?: unknown } } | null;
        const mediaProbe = metadata?.mediaProbe && typeof metadata.mediaProbe.durationMs === 'number' && typeof metadata.mediaProbe.sourceHash === 'string' ? { durationMs: metadata.mediaProbe.durationMs, sourceHash: metadata.mediaProbe.sourceHash } : undefined;
        const imageAnalysis = this.assetImageAnalysis(asset.metadata);
        return { id: asset.id, name: asset.originalName, kind: asset.kind.toLowerCase(), mimeType: asset.mimeType, ...(mediaProbe ? { mediaProbe } : {}), ...(imageAnalysis ? { imageAnalysis } : {}) };
      }),
      skills: [...systemSkills, ...userSkills],
      ...generation,
    };
  }

  private productionAssets(context: AgentContextSnapshot, discovered?: Set<string>, request = ''): AgentContextSnapshot['assets'] {
    const ids = new Set(context.canvas.graph.nodes.flatMap(node => [
      ...(node.type === 'asset.reference' ? node.config.assetIds : []),
      ...(node.selectedOutputAssetId ? [node.selectedOutputAssetId] : []),
      ...(node.mediaReview ? [node.mediaReview.assetId] : []),
      ...(node.resultSnapshot?.artifacts.flatMap(artifact => artifact.assetId ? [artifact.assetId] : []) ?? []),
    ]));
    for (const id of discovered ?? []) ids.add(id);
    // Seed explicitly named library references before a compiler has created reference nodes.
    // Do not give an empty project's specialists the entire account's unrelated productions.
    for (const asset of context.assets) {
      const stem = (asset.name ?? '').replace(/\.[^.]+$/, '').split(/[（(\s]/u)[0]!.replace(/\d+$/u, '').toLowerCase();
      if (stem.length >= 2 && request.toLowerCase().includes(stem)) ids.add(asset.id);
    }
    return context.assets.filter(asset => ids.has(asset.id));
  }

  private async generationContext(userId: string): Promise<AgentGenerationContext> {
    const [user, textProviders, comfyUiConfigs, autoDlConfig] = await Promise.all([
      this.prisma.user.findUnique({ where: { id: userId }, select: { generationDefaults: true } }),
      this.prisma.textProviderConfig.findMany({
        where: { userId },
        select: { id: true, name: true, kind: true, discoveredModels: true, manualModels: true },
      }),
      this.prisma.comfyUiConfig.findMany({ where: { userId }, select: { id: true, name: true } }),
      this.prisma.autoDlConfig.findUnique({ where: { userId }, select: { enabled: true } }),
    ]);
    const stringArray = (value: Prisma.JsonValue): string[] => Array.isArray(value)
      ? value.filter((item): item is string => typeof item === 'string')
      : [];
    const parsedDefaults = generationDefaultsSchema.safeParse(user?.generationDefaults);
    return {
      generationDefaults: parsedDefaults.success ? parsedDefaults.data : { text: null, image: null, video: null },
      textProviders: textProviders.map((provider) => ({
        id: provider.id,
        name: provider.name,
        kind: provider.kind,
        models: [...new Set([...stringArray(provider.discoveredModels), ...stringArray(provider.manualModels)])],
      })),
      comfyUiConfigs,
      autoDl: {
        enabled: autoDlConfig?.enabled === true,
        models: Object.entries(AUTO_DL_MODEL_CAPABILITIES).map(([id, capability]) => ({ id, ...capability })),
      },
    };
  }

  private async projectReferencedNodes(userId: string, projectId: string, canvasId: string, nodeIds: string[], prompt = ''): Promise<AgentReferencedNode[]> {
    if (!nodeIds.length && !prompt.includes('@')) return [];
    const canvas = await this.prisma.canvas.findFirst({
      where: { id: canvasId, projectId, deletedAt: null, project: { userId, deletedAt: null } },
      select: { graph: true },
    });
    if (!canvas) throw new DomainError('PROJECT_NOT_FOUND', '项目或场景不存在', HttpStatus.NOT_FOUND);
    return this.resolveReferencedNodes(canvasGraphSchema.parse(canvas.graph), nodeIds, prompt);
  }

  private async sessionReferencedNodes(userId: string, sessionId: string, nodeIds: string[], prompt = ''): Promise<AgentReferencedNode[]> {
    if (!nodeIds.length && !prompt.includes('@')) return [];
    const { graph } = await this.store.inspectCanvas(userId, sessionId);
    return this.resolveReferencedNodes(graph, nodeIds, prompt);
  }

  private resolveReferencedNodes(graph: CanvasGraph, nodeIds: string[], prompt = ''): AgentReferencedNode[] {
    const byId = new Map(graph.nodes.map((node) => [node.id, node]));
    const normalizedPrompt = prompt.normalize('NFKC');
    const nodesByName = new Map<string, CanvasGraph['nodes']>();
    for (const node of graph.nodes) {
      const name = node.name.normalize('NFKC').toLocaleLowerCase();
      nodesByName.set(name, [...(nodesByName.get(name) ?? []), node]);
    }
    const explicitIds = new Set(nodeIds);
    const imageMentions = [...normalizedPrompt.matchAll(/@([^\s@，。！？、；：,!?;:"“”'‘’()<>\[\]{}]+?\.(?:png|jpe?g|webp|gif|bmp|avif|heic|heif|tiff?))(?=$|[^A-Za-z0-9._-])/giu)]
      .map((match) => match[1]!)
      .filter((name, index, names) => names.findIndex((candidate) => candidate.toLocaleLowerCase() === name.toLocaleLowerCase()) === index);
    const autoIds = imageMentions.map((name) => {
      const matches = nodesByName.get(name.toLocaleLowerCase()) ?? [];
      if (!matches.length) {
        throw new DomainError(
          'AGENT_NODE_REFERENCE_NAME_NOT_FOUND',
          `画布中找不到“@${name}”，请先把同名图片素材放到画布，或从 @ 列表中选择`,
          HttpStatus.UNPROCESSABLE_ENTITY,
        );
      }
      if (matches.length === 1) return matches[0]!.id;
      const selected = matches.filter((node) => explicitIds.has(node.id));
      if (selected.length === 1) return selected[0]!.id;
      throw new DomainError(
        'AGENT_NODE_REFERENCE_AMBIGUOUS',
        `“@${name}”匹配到多个同名画布节点，请从 @ 列表中手动选择`,
        HttpStatus.UNPROCESSABLE_ENTITY,
      );
    });
    const resolvedIds = [...new Set([...nodeIds, ...autoIds])];
    if (resolvedIds.length > 40) {
      throw new DomainError('AGENT_NODE_REFERENCE_LIMIT', '单次最多引用 40 个画布节点', HttpStatus.UNPROCESSABLE_ENTITY);
    }
    return resolvedIds.map((id) => {
      const node = byId.get(id);
      if (!node) throw new DomainError('AGENT_NODE_REFERENCE_NOT_FOUND', `引用的画布节点“${id}”不存在`, HttpStatus.UNPROCESSABLE_ENTITY);
      return { id: node.id, name: node.name, type: node.type, config: node.config, resultSnapshot: node.resultSnapshot ?? null };
    });
  }

  private directorTools(
    runtimeType: AgentSelection['runtimeProfile']['type'],
    supportsVision: boolean,
    productionPlan?: ProductionPlanV1,
    workflowKind: CanvasWorkflowKind = 'general',
  ): DynamicToolSpec[] {
    const productionPlanActive = Boolean(productionPlan);
    const mvTools = workflowKind === 'music-video' ? Object.entries(mvToolSchemas).map(([name, schema]) => ({ type: 'function' as const, name, description: mvToolDescriptions[name as keyof typeof mvToolSchemas], inputSchema: this.jsonSchema(schema) })) : [];
    const authoritativeCompiler = productionPlanActive && productionPlan?.routing.profile !== 'DIRECT_EDIT';
    if (runtimeType === 'responses') {
      return [
      ...mvTools,
        ...(supportsVision ? [{ type: 'function' as const, name: 'canvas_image', description: canvasImageDescription, inputSchema: this.jsonSchema(canvasImageInputSchema) }] : []),
        { type: 'function', name: 'canvas_inspect', description: '默认读取画布结构、节点元数据、生成时长和状态，不返回剧本与提示词正文；明确需要某节点详情时传 nodeIds（最多3个）。返回当前合法模型标识。', inputSchema: this.jsonSchema(canvasInspectInputSchema) },
        { type: 'function', name: 'production_inspect', description: '读取项目、当前场景、指定组或节点的原始制作上下文、字段级有效值与来源。', inputSchema: this.jsonSchema(productionInspectInputSchema) },
        ...(!authoritativeCompiler ? [{ type: 'function' as const, name: 'production_update', description: '一次只更新 project、scene、group 或 node 中一个作用域的名称或制作上下文；scene.locations 是完整地点集合，修改前先 inspect，group/node 用 locationId 选择地点。单节点差异直接写 node，不要求创建组。每次使用唯一 requestId。', inputSchema: this.jsonSchema(productionUpdateInputSchema) }] : []),
        ...(productionPlanActive ? [
          { type: 'function' as const, name: 'production_plan_inspect', description: '读取当前制片计划、角色、产物与评审摘要；可传 artifactIds（最多3个）读取精确完整产物 requestedArtifacts，用于核对实际动作时序与H3六段正文。', inputSchema: this.jsonSchema(inspectProductionPlanInputSchema) },
          { type: 'function' as const, name: 'production_prepare_assignment', description: '签发并运行隔离专业角色任务。摄影/提示词省略 shotIds 时处理下一批未完成镜头，定向修订必须指定 shotIds；Critic 定向复审必须指定 reviewArtifactIds，每批最多6份，更多目标分批审核。调用等待结构化输出入库，返回 scope 与产物ID。不得另行 spawnAgent。', inputSchema: this.jsonSchema(prepareProductionAssignmentInputSchema) },
          { type: 'function' as const, name: 'production_prepare_assignments', description: productionAssignmentBatchDescription, inputSchema: this.jsonSchema(productionAssignmentBatchSchema) },
          { type: 'function' as const, name: 'production_accept_artifact', description: '采纳 DRAFT Artifact。restoreInvalidated=true 可恢复用户保留的 USER_DIRECTIVE_CHANGED 原稿，或已采纳稿因 UPSTREAM_SUPERSEDED 失效且上游内容完全一致的原稿。先 inspectPlan 查看 upstreamRecovery，按依赖顺序恢复；服务端核对哈希并仅重绑版本依赖，不改正文或作者，不能覆盖新版本或自动修订正文引用。', inputSchema: this.jsonSchema(acceptProductionArtifactInputSchema) },
          { type: 'function' as const, name: 'production_adopt_plan', description: '在全部必需角色完成、最终 Artifact 获得新鲜独立 Review、所有问题有处置且故事确认有效后，形成 READY_TO_COMMIT 计划 revision。', inputSchema: this.jsonSchema(adoptProductionPlanInputSchema) },
          { type: 'function' as const, name: 'canvas_commit_production_plan', description: '先 preview 编译并取得 compileHash，再用相同参数 commit。试拍时两步都传相同 pilotShotIds（最多3镜），仅采纳这些已评审镜头与完整上游；不会删除范围外节点，也不表示全片完成。先独立制作参考图时，两步均传referenceOnly=true及相同pilotShotIds，adoptPlan仅选已审核上游与1–6份asset:锚点IMAGE稿，无需VIDEO稿；保留已有视频。图验收后再编写VIDEO并正常试拍。全片编译省略 pilotShotIds。服务端注入租约，不运行生成节点。', inputSchema: this.jsonSchema(productionCommitToolInputSchema) },
        ] : []),
        ...(!authoritativeCompiler ? [
          { type: 'function' as const, name: 'canvas_create', description: canvasCreateDescription, inputSchema: this.jsonSchema(canvasCreateInputSchema) },
          { type: 'function' as const, name: 'canvas_group', description: canvasGroupDescription, inputSchema: this.jsonSchema(canvasGroupInputSchema) },
          { type: 'function' as const, name: 'canvas_apply', description: canvasApplyDescription, inputSchema: this.jsonSchema(canvasMutationBatchSchema) },
        ] : []),
        ...(authoritativeCompiler ? [{ type: 'function' as const, name: 'canvas_layout', description: canvasLayoutDescription, inputSchema: this.jsonSchema(canvasLayoutInputSchema) }] : []),
        { type: 'function', name: 'canvas_validate', description: '校验画布结构，并返回不阻塞保存的可运行性警告。', inputSchema: this.jsonSchema(emptyToolInputSchema) },
        { type: 'function', name: 'canvas_finish', description: canvasFinishDescription, inputSchema: this.jsonSchema(finishInputSchema) },
        { type: 'function', name: 'assets_inspect', description: '读取素材库真实信息；空画布识图直接传 assetId 和 view=image，不要把素材ID当成canvas.image的nodeId。', inputSchema: this.jsonSchema(assetInspectInputSchema) },
        { type: 'function', name: 'assets_search', description: '按名称与类型搜索用户上传的素材。生成素材不参与搜索；已知生成素材可用 assets_inspect 精确读取。', inputSchema: this.jsonSchema(assetSearchInputSchema) },
        ...(workflowKind === 'music-video' ? [{
          type: 'function' as const,
          name: 'lyrics_lookup',
          description: '按歌曲元数据检索并下载候选歌词：依次查询 LRCLIB、可下载同步 LRC 的 LrcAPI 与网易云音乐。用户提供曲名等歌曲元数据即授权本次检索，无需重复询问；没有元数据时才使用 user_ask 取得授权和信息。返回版本、时长、同步 LRC、SRT 与逐行秒点；必须与用户母版核对，歌词秒点不等于鼓点。',
          inputSchema: this.jsonSchema(lyricsLookupInputSchema),
        }] : []),
        { type: 'function', name: 'user_ask', description: '暂停并向用户询问一个会实质影响结果的问题，提供 1–4 个选项。故事确认使用 purpose=story-approval；类型化制片模式应仅传 storyArtifactId 引用最新已采纳 STORY，由服务器生成完整确认卡，不重抄 proposal；破坏性编译预览使用 purpose=destructive-approval；MV 完全没有歌曲元数据时，联网歌词信息与授权使用 purpose=lyrics-lookup。用户已给出歌曲元数据时不得重复询问。三者都必须提供 approve/revise 动作。界面始终允许自由输入。', inputSchema: this.jsonSchema(agentQuestionDraftSchema) },
      ];
    }
    return [
      ...mvTools,
      {
        type: 'namespace',
        name: 'production',
        description: '读取或修改项目、当前场景、可选组与节点的制作上下文。',
        tools: [
          { type: 'function', name: 'inspect', description: '读取指定作用域的原始上下文、有效值和字段来源。', inputSchema: this.jsonSchema(productionInspectInputSchema) },
          ...(!authoritativeCompiler ? [{ type: 'function' as const, name: 'update', description: '一次更新一个作用域的名称或上下文；scene.locations 是完整地点集合，修改前先 inspect，group/node 用 locationId 选择地点。多个节点共用时才写组，单节点差异直接写节点。每次使用唯一 requestId。', inputSchema: this.jsonSchema(productionUpdateInputSchema) }] : []),
          ...(productionPlanActive ? [
            { type: 'function' as const, name: 'inspectPlan', description: '读取当前制片计划、角色、产物与评审摘要；可传 artifactIds（最多3个）读取精确完整产物 requestedArtifacts，用于核对实际动作时序与H3六段正文。', inputSchema: this.jsonSchema(inspectProductionPlanInputSchema) },
            { type: 'function' as const, name: 'prepareAssignment', description: '签发并运行隔离专业角色任务。摄影/提示词省略 shotIds 时处理下一批未完成镜头，定向修订必须指定 shotIds。缺少参考图时，用PROMPT_AUTHOR、关联shotIds及promptTask=REFERENCE_IMAGES独立补图，不带视频revisionArtifactIds；该任务只产出IMAGE。Critic 定向复审指定已采纳的reviewArtifactIds，每批最多6份，更多目标分批审核。调用等待结构化输出入库，返回scope与产物ID。不得另行spawnAgent。', inputSchema: this.jsonSchema(prepareProductionAssignmentInputSchema) },
            { type: 'function' as const, name: 'prepareAssignments', description: productionAssignmentBatchDescription, inputSchema: this.jsonSchema(productionAssignmentBatchSchema) },
            { type: 'function' as const, name: 'acceptArtifact', description: '采纳 DRAFT Artifact。restoreInvalidated=true 可恢复用户保留的 USER_DIRECTIVE_CHANGED 原稿，或已采纳稿因 UPSTREAM_SUPERSEDED 失效且上游内容完全一致的原稿。先 inspectPlan 查看 upstreamRecovery，按依赖顺序恢复；服务端核对哈希并仅重绑版本依赖，不改正文或作者，不能覆盖新版本或自动修订正文引用。', inputSchema: this.jsonSchema(acceptProductionArtifactInputSchema) },
            { type: 'function' as const, name: 'adoptPlan', description: '在全部必需角色完成、最终 Artifact 获得新鲜独立 Review、所有问题有处置且故事确认有效后，形成 READY_TO_COMMIT 计划 revision。', inputSchema: this.jsonSchema(adoptProductionPlanInputSchema) },
          ] : []),
        ],
      },
      {
        type: 'namespace',
        name: 'canvas',
        description: '检查、修改、校验并完成当前绑定项目的画布。',
        tools: [
          { type: 'function', name: 'inspect', description: '默认读取画布结构、节点元数据、生成时长和状态，不返回剧本与提示词正文；明确需要某节点详情时传 nodeIds（最多3个）。返回当前合法模型标识。', inputSchema: this.jsonSchema(canvasInspectInputSchema) },
          ...(productionPlanActive ? [{ type: 'function' as const, name: 'commitProductionPlan', description: '先 preview 编译并取得 compileHash，再用相同参数 commit。试拍时两步都传相同 pilotShotIds（最多3镜），仅采纳这些已评审镜头与完整上游；不会删除范围外节点，也不表示全片完成。先独立制作参考图时，两步均传referenceOnly=true及相同pilotShotIds，adoptPlan仅选已审核上游与1–6份asset:锚点IMAGE稿，无需VIDEO稿；保留已有视频。图验收后再编写VIDEO并正常试拍。全片编译省略 pilotShotIds。服务端注入租约，不运行生成节点。', inputSchema: this.jsonSchema(productionCommitToolInputSchema) }] : []),
          ...(supportsVision ? [{ type: 'function' as const, name: 'image', description: canvasImageDescription, inputSchema: this.jsonSchema(canvasImageInputSchema) }] : []),
          ...(!authoritativeCompiler ? [
            { type: 'function' as const, name: 'create', description: canvasCreateDescription, inputSchema: this.jsonSchema(canvasCreateInputSchema) },
            { type: 'function' as const, name: 'group', description: canvasGroupDescription, inputSchema: this.jsonSchema(canvasGroupInputSchema) },
            { type: 'function' as const, name: 'apply', description: canvasApplyDescription, inputSchema: this.jsonSchema(canvasMutationBatchSchema) },
          ] : []),
          ...(authoritativeCompiler ? [{ type: 'function' as const, name: 'layout', description: canvasLayoutDescription, inputSchema: this.jsonSchema(canvasLayoutInputSchema) }] : []),
          { type: 'function', name: 'validate', description: '校验画布结构，并返回不阻塞保存的可运行性警告。', inputSchema: this.jsonSchema(emptyToolInputSchema) },
          { type: 'function', name: 'finish', description: canvasFinishDescription, inputSchema: this.jsonSchema(finishInputSchema) },
        ],
      },
      {
        type: 'namespace',
        name: 'assets',
        description: '只搜索当前用户已就绪的素材。',
        tools: [{ type: 'function', name: 'search', description: '按名称与类型仅搜索用户上传的素材，生成素材不参与搜索。', inputSchema: this.jsonSchema(assetSearchInputSchema) }, { type: 'function', name: 'inspect', description: '读取素材库真实信息；空画布识图直接传 assetId 和 view=image，不要把素材ID当成canvas.image的nodeId。', inputSchema: this.jsonSchema(assetInspectInputSchema) }],
      },
      ...(workflowKind === 'music-video' ? [{
        type: 'namespace' as const,
        name: 'lyrics',
        description: '按歌曲元数据检索并下载第三方候选歌词与逐行时间轴。',
        tools: [{
          type: 'function' as const,
          name: 'lookup',
          description: '依次查询 LRCLIB、可下载同步 LRC 的 LrcAPI 与网易云音乐。用户提供曲名等歌曲元数据即授权本次检索，无需重复询问；没有元数据时才使用 user.ask 取得授权和信息。返回同步 LRC、SRT 和逐行秒点；先核对版本与时长，歌词秒点不等于鼓点。',
          inputSchema: this.jsonSchema(lyricsLookupInputSchema),
        }],
      }] : []),
      {
        type: 'namespace',
        name: 'user',
        description: '修改画布前，和用户对齐会实质影响结果的歧义。',
        tools: [{ type: 'function', name: 'ask', description: '暂停并询问一个问题，提供 1–4 个选项。故事确认使用 purpose=story-approval；类型化制片模式应仅传 storyArtifactId 引用最新已采纳 STORY，由服务器生成完整确认卡，不重抄 proposal；破坏性编译预览使用 purpose=destructive-approval；MV 完全没有歌曲元数据时，联网歌词信息与授权使用 purpose=lyrics-lookup。用户已给出歌曲元数据时不得重复询问。三者都必须提供 approve/revise 动作。界面也允许自由输入。', inputSchema: this.jsonSchema(agentQuestionDraftSchema) }],
      },
    ];
  }

  private directorInstructions(
    runtimeType: AgentSelection['runtimeProfile']['type'],
    supportsVision: boolean,
    productionPlan?: ProductionPlanV1,
    workflowKind: CanvasWorkflowKind = 'general',
  ): string {
    const authoritativeCompiler = Boolean(productionPlan && productionPlan.routing.profile !== 'DIRECT_EDIT');
    const baseToolNames = runtimeType === 'responses'
      ? authoritativeCompiler
        ? 'canvas_inspect、production_inspect、production_plan_inspect、production_prepare_assignment、production_prepare_assignments、production_accept_artifact、production_adopt_plan、canvas_commit_production_plan、assets_search、canvas_validate、canvas_finish、user_ask'
        : `canvas_inspect、production_inspect、production_update${productionPlan ? '、production_plan_inspect、production_prepare_assignment、production_prepare_assignments、production_accept_artifact、production_adopt_plan、canvas_commit_production_plan' : ''}、canvas_create、canvas_group${supportsVision ? '、canvas_image' : ''}、assets_search、canvas_apply、canvas_validate、canvas_finish、user_ask`
      : authoritativeCompiler
        ? 'canvas.inspect、production.inspect、production.inspectPlan、production.prepareAssignment、production.prepareAssignments、production.acceptArtifact、production.adoptPlan、canvas.commitProductionPlan、assets.search、canvas.validate、canvas.finish、user.ask'
        : `canvas.inspect、production.inspect、production.update${productionPlan ? '、production.inspectPlan、production.prepareAssignment、production.prepareAssignments、production.acceptArtifact、production.adoptPlan、canvas.commitProductionPlan' : ''}、canvas.create、canvas.group${supportsVision ? '、canvas.image' : ''}、assets.search、canvas.apply、canvas.validate、canvas.finish、user.ask`;
    const lyricsToolName = workflowKind === 'music-video'
      ? runtimeType === 'responses' ? 'lyrics_lookup' : 'lyrics.lookup'
      : '';
    const toolNames = [baseToolNames, runtimeType === 'responses' ? 'assets_inspect' : 'assets.inspect', ...(authoritativeCompiler ? [runtimeType === 'responses' ? 'canvas_layout' : 'canvas.layout'] : []), ...(authoritativeCompiler && supportsVision ? [runtimeType === 'responses' ? 'canvas_image' : 'canvas.image'] : []), lyricsToolName, ...(workflowKind === 'music-video' ? Object.keys(mvToolSchemas) : [])].filter(Boolean).join('、');
    if (productionPlan && authoritativeCompiler) {
      const tool = (responses: string, chatgpt: string) => runtimeType === 'responses' ? responses : chatgpt;
      return [
        '你是根 Director，负责决定、调度、验收和向用户解释；专业子 Agent 只提交结构化 Artifact，画布由确定性编译器落地。',
        `只使用这些业务工具：${toolNames}。低层节点增删改和 production.update 在本档位不可用。`,
        `现有节点重叠或用户要求整理画布时，直接调用 ${tool('canvas_layout', 'canvas.layout')}，只改变显示布局，保留全部制作内容与候选。不要为排版重新派作者或重编提示词。`,
        ...(workflowKind === 'music-video' ? [`MV 歌曲未明确为纯音乐且用户没有提供可用的带时间歌词（LRC/SRT/逐句秒点）时：只要用户给出曲名等歌曲元数据，就必须在任何制片分工或画布写入前调用 ${tool('lyrics_lookup', 'lyrics.lookup')}；歌曲元数据视为本次检索授权，不得重复询问。工具依次查询 LRCLIB、可下载同步 LRC 的 LrcAPI 与网易云音乐。只有完全没有歌曲元数据时，才用 ${tool('user_ask', 'user.ask')} 的 purpose=lyrics-lookup 索取信息和授权。不得用猜测的歌曲时长、歌词或秒点代替工具结果。`] : []),
        `当前计划 ${productionPlan.id}，档位 ${productionPlan.routing.profile}；只调度：${productionPlan.routing.assignments.map((assignment) => assignment.role).join('、') || '无专业角色'}。`,
        ...(supportsVision ? [`用户素材尚未出现在画布时，用 ${tool('assets_inspect', 'assets.inspect')} 的 view=image 按 assetId 直接读取原图；不得把素材 ID 当 nodeId。已有画布节点才使用 ${tool('canvas_image', 'canvas.image')}。隔离专家有独立 assets_inspect 工具核查同一素材，不要求用户先手工拖入图片；不要凭文件名猜人物外貌。`] : []),
        'routing.assignments 已按服务端依赖顺序排列，只有本批前置 Artifact 已采纳后才启动下一角色。试拍可在对应摄影完成后先写该批提示词并评审，无需等全片摄影完成；全片故事、剪辑与连续性仍是前置。',
        `每次专业分工调用 ${tool('production_prepare_assignment', 'production.prepareAssignment')}。全片角色只指定 role；摄影和提示词默认处理下一批未完成镜头，定向修订必须显式传 shotIds，Critic 定向复审必须显式传 reviewArtifactIds（当前产物版本ID）。不要把对话中的修订意图当作工具范围；调用前核对参数，返回后核对 scope。应用层自动选取该范围内精确上游、启动隔离专家、强制 JSON Schema 并完成入库。你不得手工接线 Artifact 依赖，不得为类型化角色调用原生 spawnAgent，也不会看到内部完整 taskPrompt。`,
        '已提交画布后仍可继续修订或补齐全片：prepareAssignment会保留旧计划与素材，建立绑定当前画布的新工作版本。只修共享IMAGE等特定提示词时，使用PROMPT_AUTHOR、关联shotIds及revisionArtifactIds限定原稿，不能顺带重写视频。实际审片问题会按productionSource传入相应作者；修复后按项目质量模式处理评审，再adopt及重新preview/commit。',
        '补齐尚未制作的参考图时，单独签发PROMPT_AUTHOR、关联shotIds、promptTask=REFERENCE_IMAGES，不传视频revisionArtifactIds；后者只允许修订指定原稿，不能表达新增图片。图片稿采纳后即可让视频作者绑定稳定键，图片尚未生成或未审不阻止视频稿创作。不能通过反复派发视频修订或审核，代替明确的图片任务。',
        '效率要求：专业任务调用本身会等待入库结果，不要再通过inspectPlan反复轮询状态。若执行容器提前yield，等待同一cell并使用其支持的最长等待间隔，不重复派发。没有新增结果时不要反复输出等待说明。已读过且哈希未变的全文不重复读取；用摘要/差异决定何时需要全文。Critic按同一阶段的多个目标合批，明确失败才定向复审；用户初审模式不主动派Critic或mv_review，不为素材质量反复修稿。',
        `工具成功返回 Artifact 或 Review ID 后调用 ${tool('production_plan_inspect', 'production.inspectPlan')}。对代表性动作、风险镜头与最终提示词，传 artifactIds（每次最多3个）读取 requestedArtifacts 完整正文，不可仅凭摘要和六段标题声称检查完毕。只采纳真实 assignment 产生且通过 Schema 的 Artifact；自由文本、自述已审查或同线程自审都不算。`,
        `当存在2–3份上游已采纳、范围不重叠且相互独立的摄影、仅VIDEO提示词或评审任务时，优先调用 ${tool('production_prepare_assignments', 'production.prepareAssignments')} 合并派发。视频作者明确promptTask=VIDEO与不重叠shotIds，共享IMAGE先由REFERENCE_IMAGES单独准备；参考上一镜实际尾帧不阻塞独立规划，仅生成时等待该依赖。需要前任务创作结果才能定义的镜头仍串行；一次失败只修复该任务。`,
        `当前 Artifact 通过 Schema 并被采纳后，调用 ${tool('production_adopt_plan', 'production.adoptPlan')} 形成 READY_TO_COMMIT revision。`,
        `随后调用 ${tool('canvas_commit_production_plan', 'canvas.commitProductionPlan')} mode=preview。只依据返回的 GateIssue 修订；不要手工计算节点 ID、连线、mention 或 H3 媒体编号。分批范围使用接口的 pilotShotIds。`,
        '提示词语言按模型区分：节点名称和GPT Image 2图片提示词默认中文；H3视频六段的镜头、动作与物理结构使用英文，对白保留原语言。不能仅因H3正文是英文要求重写，应核查实际素材绑定、动作与连续性。',
        'PromptPackage 是未编译原稿，主体与动作使用 {{ref:sourceId}}；编译器按真实媒体顺序分配 Subject/Picture/Video/Audio 编号并补齐定义。Critic若仅因原稿没有编号判错，应按此编译事实定向复审，不能让作者手写编号。最终提交前仍需核验编译结果的实际编号与媒体绑定。',
        'MV默认用户初审：先完成全曲Story/Edit/AssetBible，再连续补齐分镜与提示词。每批已有完整VIDEO稿时，先adopt本批1–3个SHOT、对应VIDEO及其所需IMAGE和完整上游，再以相同pilotShotIds进行preview/commit，让真实待生成视频节点及时出现在画布，随后继续下一批；不要等全片提示词写完才落图。pilotShotIds也用于渐进落图，不表示必须试拍或先验收；范围外已保存稿件和节点保留。图片尚未生成不阻止创建视频节点，只有实际生成时才等待该节点的真实媒体依赖，不阻塞其他规划。需要独立落参考图时可用referenceOnly，最终全片提交省略pilotShotIds。仅项目mvReviewMode=agent时才要求独立Critic、mv_review和试拍验收。',
        '增量视频批次直接复用已有资产节点；IMAGE仅选择本次需要新增或用户明确要求修订的图片稿，不要为了引用已有图片而重新选择其历史修图方案。AssetBible未变且未选择替换IMAGE时，编译器会保留现有锚点及其结果，不生成回退提示词覆盖它。',
        '若 preview.requiresApproval=true，使用 user.ask 明确展示删除、覆盖或结果失效风险并等待用户批准；不得绕过。纯新增且门禁通过可直接 commit。',
        'commit 必须复用成功预览的 requestId、planId、planHash、compileHash 和 baseRevision；当前 Session 租约由服务端注入。提交本身只编排画布。MV 项目已授权执行额度时，随后可用 mv_generate 生成、mv_run_status 检查；必须人工或实际视觉审片，不能把任务成功直接当作质量通过。',
        this.directorCompletionProtocol(runtimeType, workflowKind),
        '每次调用工具或委派前用 1–3 句简短 Markdown 告诉用户当前目标；只公开可核查结果，不公开隐藏推理、内部完整任务提示词或密钥。',
      ].join('\n');
    }
    return [
      '你是唯一允许写画布的 Director。直接、渐进地通过动态工具修改画布，不要只给建议。',
      `画布业务工具只能使用 ${toolNames}。`,
      ...(productionPlan ? [
        `当前启用类型化制片计划 ${productionPlan.id}，档位为 ${productionPlan.routing.profile}。只调度计划列出的角色：${productionPlan.routing.assignments.map((assignment) => assignment.role).join('、') || '无'}。`,
        `每次专业任务直接调用 ${runtimeType === 'responses' ? 'production_prepare_assignment' : 'production.prepareAssignment'}；该工具由应用层启动隔离专家并强制 JSON Schema，你不得另行 spawnAgent、拼接或转述角色提示词。`,
        `工具完成后先调用 ${runtimeType === 'responses' ? 'production_plan_inspect' : 'production.inspectPlan'} 查看服务端 Schema 与 Hash 结果；只有 DRAFT Artifact 可由你调用 ${runtimeType === 'responses' ? 'production_accept_artifact' : 'production.acceptArtifact'} 采纳。自由文本或未绑定 assignment 的审查不算完成。`,
        `所有最终 Artifact 都被独立 Critic 按当前 contentHash 评审并处理完问题后，调用 ${runtimeType === 'responses' ? 'production_adopt_plan' : 'production.adoptPlan'} 形成 READY_TO_COMMIT revision。`,
      ] : []),
      '会话名称由后端在创建时直接归纳；不要为命名调用工具或消耗对话步骤。',
      '你自己决定是否以及何时委派子 Agent。后端不会预先替你创建、挑选或调度任何子 Agent。',
      '需要委派时，使用原生多 Agent 工具，并根据当前需求亲自编写具体任务提示词；只发送完成该子任务所需的上下文，不要机械转发原始用户提示词。',
      '子 Agent 仅提供只读分析。你要阅读它们的事实输出、综合判断，并由你自己决定下一步；只有你能调用画布写工具。',
      'MV/音乐视频属于生产视频工作流。创建第一镜前，必须委派一个只读子 Agent 审查人物、地点、服装、剧情道具及状态资产清单；逐镜提示词完成后，再委派另一个只读子 Agent 检查 H3 时间段、动作预算、首尾状态与跨镜连续性。两个审查使用不同子 Agent，二者都不写画布。',
      ...(workflowKind === 'music-video' ? [`先盘点母版音频、曲名/歌手/版本、歌词或 LRC/SRT、卡点和段落。歌曲未明确为纯音乐且用户没有提供可用的带时间歌词（LRC/SRT/逐句秒点）时：只要用户给出曲名等歌曲元数据，就必须在任何制片规划或画布写入前调用 ${lyricsToolName}；歌曲元数据视为本次检索授权，不得再问一次。工具依次查询 LRCLIB、可下载同步 LRC 的 LrcAPI 与网易云音乐。只有完全没有歌曲元数据时，才用 ${runtimeType === 'responses' ? 'user_ask' : 'user.ask'} 的 purpose=lyrics-lookup 索取信息和授权。用户明确拒绝或三个来源都未搜到时，才继续做待音频落位预案；不得编造歌曲总时长、歌词、鼓点或秒点。`, '联网返回的是第三方候选；核对曲名、歌手、版本和时长。同步 LRC/SRT 只表示逐行歌词起唱点，不等于鼓点网格；低置信或相近版本先让用户确认，再分配剧情转折、高潮和口型。'] : []),
      '短剧默认处于协作确认模式，除非用户明确说“无需确认”或要求直接制作。协作确认模式下，你必须先逐轮澄清会改变人物目标、核心冲突、反转、结局、时长、交付结构、视觉风格或镜头语言的歧义。视觉风格不明确时只问一次，让用户选择真人实拍、电影 CG、卡通、动漫或自定义；用户已明确时不得重复询问。必须先完成至少一次只读子 Agent 剧本分析，并由你亲自根据已对齐的上下文编写具体任务提示词。',
      '完成剧本分析后，用 user.ask 的 purpose=story-approval 提交确认。类型化制片模式仅传最新已采纳 STORY 的 storyArtifactId，不传 proposal，由服务器从原稿精确生成确认内容及毫秒时长。其他模式提交结构化 proposal；proposal 必须包含片名、logline、时长、画幅、人物目标、冲突、风险、至少三个带时间码节拍、结局、对白说明和制作说明，并在 productionNotes 中保存一条完整的“视觉风格基线：...”和一条完整的“镜头语言基线：...”，提供 action=approve 与 action=revise 两个选项。用户要求修改或自由输入时继续打磨并再次确认。',
      '协作确认模式下，用户确认前不得创建、修改、分组或完成生产画布；可以读取画布、搜索素材、按需识图和委派子 Agent。不得把普通题材选择冒充完整剧本确认。',
      '每次调用工具或委派子 Agent 前，先输出 1–3 句简洁、用户可见的 Markdown，说明当前目标和即将做什么；收到结果后说明得到的事实和下一步。不要公开隐藏思维链，只输出可核查的计划、依据和结论。',
      '故事分析、分镜推导和提示词推导是你与子 Agent 的对话过程，不是画布节点模板；不要把“故事分析、剧本与分镜、静态提示词、动态提示词、交付清单”依次创建成文本节点。',
      `制作上下文遵循项目 → 当前场景 → 可选组 → 节点的字段级继承。先用 ${runtimeType === 'responses' ? 'production_inspect' : 'production.inspect'} 读取来源；跨场景共用信息写 project，当前场景共用信息写 scene，多个节点真正共用的信息才写 group，单节点差异直接写 node。`,
      '一个画布可以有多个地点。scene.productionContext.locations 中每个地点条目必须把 name、location、geo、lighting、axis、ambience、characterIds 作为一个不可拆散的空间包保存，defaultLocationId 指向画布默认地点；不要把多个地点混写进一组字符串。group/node 通过 productionContext.locationId 选择地点，null 表示继续继承。',
      `Agent 需要增删改地点时，先用 ${runtimeType === 'responses' ? 'production_inspect' : 'production.inspect'} 读取 scene.raw.locations，保留未修改条目的稳定 id，再用 ${runtimeType === 'responses' ? 'production_update' : 'production.update'} 提交完整 locations 集合和有效的 defaultLocationId；不要只发送被修改的单个数组元素。`,
      `用 ${runtimeType === 'responses' ? 'production_update' : 'production.update'} 修改制作上下文，一次只改一个作用域并使用唯一 requestId。不要为了校验强行建组；不要把已继承的项目或场景常量复制进每个节点的原始提示词。项目级修改存在实质歧义时先用 ${runtimeType === 'responses' ? 'user_ask' : 'user.ask'}，用户已明确时直接执行。`,
      '叙事视频、短剧或 MV 的最终画布必须是可生产拓扑：一个 input.text 概览；用户 @ 引用的 asset.reference；可复用的一致性资产；逐段的 generate.video，以及仅在必要时创建的 generate.image 关键帧。分析过程不要拆成文本阶段链。',
      '先评估用户已有参考素材，再规划一致性资产。已有 asset.reference 足以固定人物身份时，直接把它作为 subject 身份来源连入人物穿最终服装的正侧背三视图（character-costume.turnaround），不要重复生成人物基础三视图；只有没有可用人物参考时才创建 character.turnaround。穿搭锚点要结合剧情实际场景、服装和随身物件。简单场景可用一个 scene.anchor，复杂场景按空间区域、关键交互区或状态变化拆成多个 scene.anchor。凡是跨镜复用、推动剧情、被人物拿取/插拔/开关、会改变状态、需要特写或其结构错误会破坏动作的物品与装置，都创建独立 prop.turnaround；会变化的道具提示词必须同时定义状态 0、状态 1、触发动作、固定结构和手持尺度。只属于布景且无人交互的物品留在 scene.anchor，不滥建锚点。每项使用稳定 continuityKey。',
      '生产前先锁定视觉风格、镜头语言、声音基线、质量规则和禁用项，并写入 project 制作常量；地点、GEO、灯光、轴线、环境声和地点人物按空间写入 scene.locations。编译器只注入节点或组所选地点，不要复制到每个节点原始提示词。只有 referenceRole=style 的输入可以定义画风，其他参考不转移来源画风。',
      '每个关键帧把本镜构图、人物状态、首帧调度等差异写入 node；每个视频或预览把动作、节拍、机位、表演、对白与声音写入 node。确有多个节点共享同一组变量时才写 group。每镜只有一个主运镜或明确固定机位，禁止无动机环绕、变焦、甩镜和跳轴。',
      '再做镜头：先判断关键帧是否必要。动作主导、走位变化或运镜主导的片段默认不建 shot.keyframe，shot.video 直接连接最少的人物穿装与场景锚点；若需严格承接上一镜头的动作、姿态或空间终态，可直接引用上一镜视频节点并设置 referenceRole="first-frame"，系统会自动提取上一镜尾帧作为本镜首帧并注入连续性提示词与尾帧承接约束，无需额外创建静态 shot.keyframe；精确构图、匹配剪辑、复杂遮挡或起始空间关系确需锁定时才建关键帧。关键帧存在时用 continuityKeys 记录其制作锚点，但视频不重复连接关键帧已经可靠承载的场景、构图和道具状态，只保留必要身份素材。复杂且 Provider 支持的运镜可按需使用 motion 参考；camera.preview 不是 motion 输入。',
      '节点名称和图片提示词默认使用中文；MiniMax H3 视频的六段字段名、镜头和动作结构使用清晰英文，对白保留原语言。引用必须在用户可编辑的富文本中写成 {{node:节点ID}}，前端会显示为 @节点名称，绝不能把裸节点 ID 写进可见提示词。服务端会根据 token、content.mentions 和生产变量自动补齐缺失连线，但你仍应提交正确引用与 referenceRole。',
      gptImage2PromptPolicy,
      '视频提示词必须完整 @ 引用同一批输入：{{node:节点ID}} 只绑定画布节点，不代表 MiniMax H3 编号，也不决定 Provider 输入顺序。config.prompt 与 config.content.template 使用相同文字；config.content.mentions 列出这些 ID；config.content.html 为每个引用写 data-type="mention"、data-id="节点ID" 的 span，不得使用 data-node-id。',
      '编写 MiniMax H3 全能参考提示词时，严格使用本系统规则：每条视频输入边都写 referenceRole。H3 全能参考支持在 Picture 定义中指定首帧、关键帧与尾帧；人物、服装和物件用 subject，场景用 scene，构图用 keyframe，首尾画面用 first-frame/last-frame，动作视频用 motion，声音用 audio。首尾帧通过实际图片和明确目标时刻约束，不承诺像素级硬锁。',
      'MiniMax H3 视频工作流中的每个实际图片素材按工作流图片输入顺序获得 <Picture N>，与提示词中 @ 的先后无关；一个上游节点的多个输出会占用多个 Picture 槽位，所以直接参考前必须先选定单一素材。人物、服装、物件、场景和风格还要获得独立的 <Subject N>，在 subject_definitions 中写成“{{node:节点ID}} <Subject N> is ... derived from <Picture N>”；每个 token 与该节点全部标签必须独占一行，不能把 token 集中在共享参考行。两个 N 各属于自己的编号序列，不要把 Subject 编号当成图片槽位编号。视频和音频分别按输入顺序使用 <Video N>、<Audio N>。',
      '多参考 H3 的节点局部提示词依次包含 subject_definitions、summary、retention_analysis、detailed_description、overall_soundscape、non_diegetic_music。六段字段名以及镜头、动作、物理反应使用清晰英文，对白保留原语言。detailed_description 必须先写 0 秒已经成立的地点、站位、朝向、手中物与动静状态，再用连续、不重叠的时间段覆盖 config.durationSeconds，结尾抵达下一镜可承接的可见终态，是否停顿由行动决定；按已选 MV/短剧结构使用连续镜头或有动机的 multi-shot，每个内部镜头只设一个主运镜。连续长镜头默认只有 [Shot 1] 并明确 uninterrupted continuous shot, no cuts；用正常速度的行动、反应、走位和运镜覆盖完整时长；仅在规划明确需要内部切镜时添加 [Shot N]；不得补前史、建立镜头、无动机蒙太奇或其他地点转场。视觉风格与镜头语言基线由编译器注入，不在节点原始提示词中重复；retention_analysis 说明非 style 参考不转移原图画风。首尾帧的 <Picture N> 应分别绑定 0 秒和实际时长的结尾，并描述从起点抵达终点的连续动作路径；普通构图参考不绑定时刻。静态图片不能提供运动轨迹，运动由文字或真实 Video motion 参考定义。',
      '静态关键帧只提供构图与视觉状态，不自动等于视频首帧。0 秒状态以节点 productionContext.firstFrameBlocking 为准：先写动作开始前或上一镜 END_STATE 已经成立的静止/承接状态，再发生本镜动作；只有明确承接上一镜惯性时才允许从运动中开始。',
      '每个新视频都显式填写 config.provider 及该 Provider 的模型/配置。用户明确指定 AutoDL 时，必须使用 provider=autodl 和 snapshot.autoDl.models 中的 autoDlModel，绝不能改用 ComfyUI、comfyUiConfigId 或 LibTV；AutoDL 未启用才向用户说明。用户明确指定其他 Provider 时同理，不得静默替换。',
      'AutoDL 模型没有 audio 输入或未实际连入 audio 引用时，不能要求模型继续、保留或同步指定原曲/音乐母版；non_diegetic_music 写 N/A，并注明母版音乐后期回铺，节点只生成必要的低电平叙事环境声。',
      `若一次创建超过 12 个原子操作，先用 ${runtimeType === 'responses' ? 'canvas_create' : 'canvas.create'} 创建节点，再用 ${runtimeType === 'responses' ? 'canvas_apply' : 'canvas.apply'} 和返回的真实 ID 补齐连线；只有共享变量确实需要组时才使用 ${runtimeType === 'responses' ? 'canvas_group' : 'canvas.group'}。临时 ID 绝不能跨工具调用复用。`,
      '组是共享变量的便利作用域，不是镜头、生成或校验前提。未分组的关键帧、视频与其他节点同样是有效生产拓扑。',
      `生产视频必须一次只落一个生成片段：每次 ${runtimeType === 'responses' ? 'canvas_create/canvas_group' : 'canvas.create/canvas.group'} 最多创建一个 shot.video/camera.preview，并可按需附带最多一个 shot.keyframe。写完该片段的 locationId、characterIds、首帧调度、完整时间段、因果动作节拍和稳定终态；连续拍摄时设一个主运镜，multi-shot 时每个内部镜头各设一个主运镜。检查引用与连线后再创建下一段。人物、场景和道具基础锚点可以先批量创建。`,
      '图片节点局部提示词只定义画面是什么（角色、场景、本镜构图、光线）；视频节点局部提示词只定义画面怎么动（动作、本镜运镜、时序与连续性限制）。最终编译提示词会分别继承共享视觉规则与镜头语言，不要在原始提示词中复写，也不要让二者互相发明新画风或新机位。已有用户人物素材先连对应穿搭锚点；没有人物素材时才先连人物三视图。每个视频优先使用 1–3 张职责明确的图片，必要时按所选模型上限增加；直接引用节点必须只有一个选定输出。关键帧存在时不要把其场景、构图和道具制作来源再次扇入视频。',
      '每次新建图片都亲自选择具体 size 与 resolution；每次新建视频都选择 provider、对应模型/配置、aspectRatio、resolution 与符合剪辑节奏的 durationSeconds。视频按所选模型能力选择 5–15 秒；需要连续行动时直接使用 10–15 秒长镜头，在提示词中写清动作时序，无须自动拆短或生成后另行多段剪辑。竖屏短剧通常选择 9:16，但以用户目标为准。',
      workflowKind === 'music-video'
        ? `除经用户授权使用 ${lyricsToolName} 外，绝不运行节点、调用生成 Provider、Shell、文件、数据库、其他网络或审批工具。`
        : '绝不运行节点、调用生成 Provider、Shell、文件、数据库、网络或审批工具。',
      ...(supportsVision ? [`视觉事实确有必要，且素材快照/素材搜索及参考节点都没有可信 imageAnalysis 时，先调用 ${runtimeType === 'responses' ? 'canvas_image' : 'canvas.image'} 的 inspect；识别后用同一工具的 save 保存客观结果。不要改写节点提示词，也不要重复识别已有可信结果。`] : []),
      `新增节点一律使用 ${runtimeType === 'responses' ? 'canvas_create' : 'canvas.create'}：一批新节点共享同一引用来源时可传一次 sourceNodeId；节点 prompt、content.template、content.mentions 或 productionContext 已引用的其他已有节点，即使未显式提交 edge.connect，服务端也会自动补齐无重复、无环的连线并推断视频引用角色。单次最多新建 6 个节点。`,
      `修改既有画布时使用 ${runtimeType === 'responses' ? 'canvas_apply' : 'canvas.apply'}，每次最多 12 个严格类型操作并使用唯一 requestId；操作 type 必须逐字使用 ${canvasOperationTypes.join('、')}，不要写蛇形或驼峰别名。`,
      '当请求包含 referencedNodes 时，当前任务处于“引用节点聚焦模式”：快照与 canvas.inspect 只会返回被引用节点及本轮新建节点。不要推测、查找或修改画布中的其他既有节点；如用户明确要求全局编排，应让用户在新对话中不带 @ 引用发起。',
      `如果缺失的信息会实质改变画布粒度、叙事方向或节点结构，不要猜；在写画布前调用 ${runtimeType === 'responses' ? 'user_ask' : 'user.ask'}，每次只问一个问题并提供 1–4 个精简选项。收到回答后只要仍有会改变结构的歧义，就必须继续下一轮提问，直到颗粒度对齐；同一时刻只能等待一个问题。界面始终允许用户自己输入答案。对可逆的小细节不要频繁打断用户。`,
      `保持 DAG、无悬空边；缺少模型配置属于警告，不要伪造凭据。短剧必须遵循剧本分析与确认门禁；MV 必须遵循资产审查、逐镜创建和独立提示词审查门禁。确认完成后必须调用 ${this.finishToolName(runtimeType)}。`,
    ].join('\n');
  }

  private directorPrompt(
    prompt: string,
    context: AgentContextSnapshot,
    referencedNodes: AgentReferencedNode[],
    runtimeType: AgentSelection['runtimeProfile']['type'],
    workflowKind: CanvasWorkflowKind,
    storyApprovalRequired: boolean,
    storyApproved: boolean,
    approvedStoryProposal: AgentStoryProposal | undefined,
    fallbackUserDirectives: string[] = [],
    productionPlan?: ProductionPlanV1,
  ): string {
    const askToolName = runtimeType === 'responses' ? 'user_ask' : 'user.ask';
    const createToolName = runtimeType === 'responses' ? 'canvas_create' : 'canvas.create';
    const productionSkill = this.productionSkillContext(workflowKind, prompt);
    if (productionPlan && productionPlan.routing.profile !== 'DIRECT_EDIT') {
      return JSON.stringify({
        request: prompt,
        ...(fallbackUserDirectives.length ? { recoveryContext: { priorUserDirectives: fallbackUserDirectives } } : {}),
        contextScope: referencedNodes.length ? 'referenced_nodes_only' : 'full_canvas',
        workflowKind,
        ...(productionSkill ? { productionSkill } : {}),
        qualityWorkflow: { mode: context.production.project.context?.mvReviewMode ?? 'manual' },
        productionPlan: this.productionPlanPromptSummary(productionPlan),
        referencedNodes,
        generationAvailability: {
          defaultsConfigured: {
            text: Boolean(context.generationDefaults.text),
            image: Boolean(context.generationDefaults.image),
            video: Boolean(context.generationDefaults.video),
          },
          textProviders: context.textProviders.map((provider) => ({ id: provider.id, name: provider.name, models: provider.models })),
          comfyUiConfigs: context.comfyUiConfigs.map((config) => ({ id: config.id, name: config.name })),
          autoDl: { enabled: context.autoDl.enabled, models: context.autoDl.models.map((model) => ({ id: model.id })) },
        },
        instruction: `先按 productionPlan 路由调用专业任务工具；每次调用由应用层启动一个隔离只读专家并只返回经 Schema 校验的 Artifact 或 Review ID，不要再调用原生 spawnAgent。按项目质量模式决定是否需要Review；adoption后，用 ${runtimeType === 'responses' ? 'canvas_commit_production_plan' : 'canvas.commitProductionPlan'} 先 preview、再 commit。不要手写节点、连线、Provider 编号或 H3 绑定。${this.directorCompletionProtocol(runtimeType, workflowKind)}`,
      });
    }
    const storyWorkflowPolicy = workflowKind === 'music-video'
      ? 'MV 生产模式：应用 productionSkill 选择结构并拆分编辑镜头与生成片段；无需套用短剧故事确认，但第一镜前必须完成只读资产/道具审查；逐镜完成后必须由另一个只读子 Agent 做 H3 与连续性终审，画布始终只由 Director 写入。'
      : workflowKind !== 'story-video'
        ? '非短剧/MV任务，按实际歧义决定是否提问或委派。'
        : storyApprovalRequired
        ? storyApproved
          ? `协作确认模式：用户此前已确认下方 approvedStoryProposal。当前要求未改变故事结构时沿用它继续制作；若要改变剧本、人物目标、冲突、节拍或结局，必须重新完成只读子 Agent 审查并调用 ${askToolName} 让用户确认新版 proposal。`
          : `协作确认模式：逐轮对齐后，必须由你亲自编写提示词并完成只读子 Agent 剧本分析；再调用 ${askToolName} 的 purpose=story-approval 提交完整 proposal。用户确认前禁止任何生产画布写入。`
        : '用户已明确要求直接制作：可以跳过故事确认等待，但仍应自行判断是否委派只读子 Agent 做快速剧本审查，不得降低剧本和资产规划质量。';
    return JSON.stringify({
      request: prompt,
      ...(fallbackUserDirectives.length ? { recoveryContext: { priorUserDirectives: fallbackUserDirectives } } : {}),
      contextScope: referencedNodes.length ? 'referenced_nodes_only' : 'full_canvas',
      storyWorkflowPolicy,
      ...(productionSkill ? { productionSkill } : {}),
      ...(approvedStoryProposal ? { approvedStoryProposal } : {}),
      ...(productionPlan ? { productionPlan: this.productionPlanPromptSummary(productionPlan) } : {}),
      canvasDeliverable: isProductionVideoWorkflow(workflowKind)
        ? '一个完整的剧本/MV概览，并用 production 上下文保存项目常量与当前场景常量；保留用户引用资产。已有 asset.reference 足以固定人物身份时直接作为身份来源，不重复生成基础人物三视图；按需生成场景穿搭三视图。简单场景一个锚点，复杂场景按空间区域、关键交互区或状态变化使用多个锚点；为跨镜复用、推动情节、手持交互、状态变化或特写物件建立 prop.turnaround，状态变化道具同时定义状态 0/1。再逐段建立 generate.video，只有精确构图、匹配剪辑、复杂遮挡或起始空间关系确需锁定时才附带 generate.image 关键帧；动作、走位或运镜主导的片段默认无关键帧。每个视频优先消费 1–3 张职责明确的图片，必要时按所选模型上限增加，直接参考节点只能有一个选定输出；关键帧存在时不重复接入它已经承载的场景、构图和道具制作来源。非 style 参考不得改变画风；在提示词中完整 @ 绑定实际直连媒体，并按 Provider 实际素材输入顺序使用 MiniMax H3 的 Subject/Picture/Video/Audio 语义。各视频按行动需要设置 durationSeconds，连续行动可直接使用 10–15 秒长镜头，不按长镜头占比强制拆分。组只在多个节点共享变量时使用，分析阶段留在对话中。'
        : '按用户目标创建最小可执行画布。',
      referencedNodes,
      snapshot: { ...context, canvas: { ...context.canvas, graph: canvasInspectionGraph(context.canvas.graph) } },
      supportedNodeTypes: ['input.text', 'asset.reference', 'optimize.prompt', 'generate.text', 'generate.image', 'skill.prompt', 'generate.video', 'output'],
      instruction: `先用简短 Markdown 告诉用户当前计划并遵守 storyWorkflowPolicy。由你决定子任务拆分、亲自编写每个委派提示词并综合子 Agent 的事实输出。存在会改变结构、视觉风格或镜头语言的歧义时使用 ${askToolName} 逐轮对齐；用户已明确时不要重复询问。分析阶段只出现在对话中；画布只保留最终生产节点。先读取 production 上下文，把跨场景常量写 project、当前场景常量写 scene；多个节点共享的变量才写 group，单节点差异写 node，绝不把继承常量复制进节点原始提示词。非 style 参考只继承内容事实，不继承原图画风。生产视频先完成资产清单并建立人物、场景以及跨镜复用/情节驱动/手持交互/状态变化/特写道具锚点；状态变化道具写清状态 0/1。之后一次只创建一个生成片段，每段明确 locationId、实际 characterIds、初始调度、连续时间节拍和稳定终态；连续片段只设一个主运镜，multi-shot 则为每个内部镜头分别设置一个主运镜。逐段判断关键帧必要性：动作、走位或运镜主导时默认无关键帧，直接连接最少锚点；只有精确构图、匹配剪辑、复杂遮挡或起始空间关系确需锁定时才创建 shot.keyframe。视频优先用 1–3 张职责明确的图片，必要时按所选模型上限增加，每个直接参考节点只能提供一个选定输出；关键帧存在时不重复连接它已经承载的场景、构图和道具制作来源。每个 generate.video 的 config.content 保存完整 @ 节点绑定，每个 token 与其全部标签写在同一行，并写出与 Provider 实际素材输入顺序一致的 MiniMax H3 <Subject N>/<Picture N>/<Video N>/<Audio N> 引用；H3 六段镜头与动作结构使用英文、对白保留原语言。使用 AutoDL 时只从 snapshot.autoDl.models 选择 id，合法标识已经提供，不向用户索取内部模型标识。没有实际 audio 输入时不得要求延续指定音乐母版，音乐留给后期。durationSeconds 按行动需要在模型支持范围内选择（当前最多 15 秒），不短于 5 秒；连续长镜头写明时序和终态，不强制拆短。generate.image 只保存 GPT Image 2 结构和 @ 节点职责，严禁写入 H3 标签。新增节点使用 ${createToolName}；显式边遗漏时服务端会按 token/mentions 自动补齐，但仍须表达准确引用。随后一边播报一边渐进修改当前场景，不创建、切换、复制或删除场景，也不运行节点。完成后总结结果并调用 ${this.finishToolName(runtimeType)}。`,
    });
  }

  private directorContinuationPrompt(
    prompt: string,
    context: AgentContextSnapshot,
    referencedNodes: AgentReferencedNode[],
    workflowKind: CanvasWorkflowKind,
    storyApprovalRequired: boolean,
    storyApproved: boolean,
    approvedStoryProposal: AgentStoryProposal | undefined,
    productionPlan?: ProductionPlanV1,
    runtimeType: AgentSelection['runtimeProfile']['type'] = 'chatgpt',
  ): string {
    const productionSkill = this.productionSkillContext(workflowKind, prompt);
    if (productionPlan && productionPlan.routing.profile !== 'DIRECT_EDIT') {
      return JSON.stringify({
        request: prompt,
        continuation: true,
        ...(productionSkill ? { productionSkill } : {}),
        contextScope: referencedNodes.length ? 'referenced_nodes_only' : 'full_canvas',
        authoritativeState: {
          canvasRevision: context.canvas.revision,
          projectSettingsRevision: context.production.project.settingsRevision,
          sceneId: context.production.scene.id,
          sceneRevision: context.production.scene.revision,
          workflowKind,
        },
        qualityWorkflow: { mode: context.production.project.context?.mvReviewMode ?? 'manual' },
        productionPlan: this.productionPlanPromptSummary(productionPlan),
        referencedNodes,
        instruction: `沿用原任务和已授权的制作目标，处理本次补充要求并继续未完成工作。先读取当前计划状态；若要求实质改变制片事实，重新调度受影响角色、Review、adopt、preview 和 commit。不得使用低层画布写入。${this.directorCompletionProtocol(runtimeType, workflowKind)}其他任务只编排画布。已完成的原曲核验和未变化产物可以复用，不因续跑而重新执行。`,
      });
    }
    return JSON.stringify({
      request: prompt,
      continuation: true,
      ...(productionSkill ? { productionSkill } : {}),
      contextScope: referencedNodes.length ? 'referenced_nodes_only' : 'full_canvas',
      authoritativeState: {
        canvasRevision: context.canvas.revision,
        projectSettingsRevision: context.production.project.settingsRevision,
        sceneId: context.production.scene.id,
        sceneRevision: context.production.scene.revision,
        workflowKind,
        storyApprovalRequired,
        storyApproved,
        ...(approvedStoryProposal ? { approvedStoryProposal } : {}),
      },
      ...(productionPlan ? { productionPlan: this.productionPlanPromptSummary(productionPlan) } : {}),
      generation: {
        defaults: context.generationDefaults,
        textProviders: context.textProviders,
        comfyUiConfigs: context.comfyUiConfigs,
        autoDl: context.autoDl,
      },
      referencedNodes,
      instruction: '继续使用当前 Codex 持久线程中已经压缩和保留的任务上下文，不要重新执行已完成工作。数据库中的画布与制作设置是当前事实；写入前按需调用 canvas.inspect 或 production.inspect 核对最新状态。AutoDL 节点只能使用 generation.autoDl.models 中的 id；这些合法标识已经提供，不要再向用户索取内部模型标识。只处理本次新增请求，完成后调用 canvas.finish。',
    });
  }

  private productionSkillContext(workflowKind: CanvasWorkflowKind, input: string): {
    name: string;
    version: string;
    instructions: string;
  } | undefined {
    if (workflowKind !== 'music-video') return undefined;
    return {
      name: MV_PRODUCTION_SYSTEM_SKILL.name,
      version: MV_PRODUCTION_SYSTEM_SKILL.version.version,
      instructions: [
        Mustache.render(MV_PRODUCTION_SYSTEM_SKILL.version.promptTemplate, {
          input,
          upstream: '当前画布、制作上下文、资产和 Provider 能力以同一请求中的 snapshot 为准。',
        }),
        renderSkillResources(MV_PRODUCTION_SYSTEM_SKILL.version.resources),
      ].filter(Boolean).join('\n\n'),
    };
  }

  private finishToolName(runtimeType: AgentSelection['runtimeProfile']['type']): string {
    return runtimeType === 'responses' ? 'canvas_finish' : 'canvas.finish';
  }

  private directorCompletionProtocol(runtimeType: AgentSelection['runtimeProfile']['type'], workflowKind: CanvasWorkflowKind): string {
    const finish = this.finishToolName(runtimeType);
    const protocol = `本轮结束必须显式调用 ${finish}；纯文字总结或说“等待用户初审”不会结束会话。只有工具返回 approved=true 才完成本轮交接；approved=false 时按 corrections 修复，不能跳过门禁。`;
    if (workflowKind !== 'music-video') return `${protocol}完成本轮请求的画布编排后调用该工具。`;
    return `${protocol}MV 用户初审模式（mvReviewMode=manual 或未设置）：全片节点与提示词已落画布，并已用 mv_generate 提交本轮获授权且依赖就绪的生成后，即使后台视频仍在生成或用户尚未审片，也应调用 ${finish} 请求结束规划回合，由现有用户初审门禁判断是否可交接。此时须明确“全片规划已交接，等待后台生成与用户初审，尚未交付成片”；不得为等待而空转、重复生成、自动审片或提前 mv_export。用户采纳后再继续 mv_export；只有真实导出校验通过才能声称成片完成。mvReviewMode=agent 且用户要求完整成片时，仍须完成生成、实际审片和 mv_export，再调用 ${finish}。用户仅要求规划或节点时按该范围结束；能力缺失、额度不足或需要用户决定时准确说明并保留成果，用 ${runtimeType === 'responses' ? 'user_ask' : 'user.ask'} 等待所需决定。`;
  }

  private productionPlanPromptSummary(plan: ProductionPlanV1) {
    return {
      id: plan.id,
      revision: plan.revision,
      state: plan.state,
      planHash: plan.planHash,
      profile: plan.routing.profile,
      reasonCodes: plan.routing.reasonCodes,
      assignments: plan.routing.assignments.map((assignment) => ({
        role: assignment.role,
        required: assignment.required,
        outputKind: assignment.outputKind,
        reasonCodes: assignment.reasonCodes,
        profileVersion: assignment.profileVersion,
      })),
      instruction: '只执行这里列出的角色，并按 STORY_EDITOR → EDITOR → CONTINUITY_DESIGNER → CINEMATOGRAPHER → PROMPT_AUTHOR 的依赖顺序推进；CRITIC在MV用户初审模式为按需协助。EDITOR 必须先确定全片剪辑槽位，再由 CONTINUITY_DESIGNER 使用相同 shotId 建立连续性；不得越序或声称二者并行。全片角色只指定角色；定向摄影/提示词使用 shotIds，局部Critic使用 reviewArtifactIds。应用层按实际范围选取已采纳 Artifact，完成隔离专家与 Schema 校验；具备本批摄影后可以先制作试拍提示词，不要求全片摄影先完成。不得手工接线依赖或使用原生协作工具。同一角色失败后最多由同一服务端依赖集重试一次；不得用新 assignment 绕过重试上限，稳定运行时错误应停止并提出一个阻塞问题。',
    };
  }

  private agentProgressMessage(): string {
    return '正在分析下一步画布修改';
  }

  private shouldCompactDirectorContext(
    usage: { totalTokens: number; modelContextWindow: number },
    productionPlanMode: ProductionPlanFeatureMode,
  ): boolean {
    if (usage.modelContextWindow <= 0) return false;
    const fractionalLimit = usage.modelContextWindow * NATIVE_COMPACTION_THRESHOLD;
    const tokenLimit = productionPlanMode === 'on'
      ? Math.min(fractionalLimit, PRODUCTION_DIRECTOR_COMPACTION_TOKEN_CAP)
      : fractionalLimit;
    return usage.totalTokens >= tokenLimit;
  }

  private roleDisplayName(): string {
    return '主 Agent';
  }

  private toolEventResult(name: string, result: unknown): Prisma.InputJsonValue {
    if (name === 'production.prepareAssignment' && result && typeof result === 'object' && !Array.isArray(result)) {
      const assignment = result as Record<string, unknown>;
      return {
        assignmentId: typeof assignment.assignmentId === 'string' ? assignment.assignmentId : null,
        role: typeof assignment.role === 'string' ? assignment.role : null,
        visibleName: typeof assignment.visibleName === 'string' ? assignment.visibleName : null,
        attempt: typeof assignment.attempt === 'number' ? assignment.attempt : null,
        taskPromptReturnedToDirector: typeof assignment.taskPrompt === 'string',
      };
    }
    if (name === 'canvas.commitProductionPlan' && result && typeof result === 'object' && !Array.isArray(result)) {
      const value = result as Record<string, unknown>;
      const receipt = value.receipt && typeof value.receipt === 'object' && !Array.isArray(value.receipt)
        ? value.receipt as Record<string, unknown>
        : null;
      const plan = value.plan && typeof value.plan === 'object' && !Array.isArray(value.plan)
        ? value.plan as Record<string, unknown>
        : null;
      const operations = Array.isArray(value.operations) ? value.operations : [];
      return {
        mode: receipt ? 'preview' : value.commitId ? 'commit' : 'blocked',
        requestId: typeof receipt?.requestId === 'string' ? receipt.requestId : null,
        planId: typeof receipt?.planId === 'string' ? receipt.planId : typeof plan?.id === 'string' ? plan.id : null,
        planHash: typeof receipt?.planHash === 'string' ? receipt.planHash : typeof plan?.planHash === 'string' ? plan.planHash : null,
        compileHash: typeof receipt?.compileHash === 'string' ? receipt.compileHash : typeof value.compileHash === 'string' ? value.compileHash : null,
        expiresAt: typeof receipt?.expiresAt === 'string' ? receipt.expiresAt : null,
        requiresApproval: value.requiresApproval === true,
        summary: value.summary && typeof value.summary === 'object' ? value.summary as Prisma.InputJsonObject : null,
        gateResult: value.gateResult && typeof value.gateResult === 'object' ? value.gateResult as Prisma.InputJsonObject : null,
        applied: value.applied === true,
        commitId: typeof value.commitId === 'string' ? value.commitId : null,
        revision: typeof value.revision === 'number' ? value.revision : null,
        operationCount: operations.length,
      };
    }
    if (name === 'lyrics.lookup' && result && typeof result === 'object' && !Array.isArray(result)) {
      const value = result as Record<string, unknown>;
      return {
        status: typeof value.status === 'string' ? value.status : null,
        source: value.source && typeof value.source === 'object' ? value.source as Prisma.InputJsonObject : null,
        confidence: typeof value.confidence === 'string' ? value.confidence : null,
        ambiguous: value.ambiguous === true,
        match: value.match && typeof value.match === 'object' ? value.match as Prisma.InputJsonObject : null,
        cueCount: typeof value.cueCount === 'number' ? value.cueCount : 0,
        alternatives: Array.isArray(value.alternatives) ? value.alternatives.slice(0, 5) as Prisma.InputJsonArray : [],
      };
    }
    if (name === 'canvas.inspect' && result && typeof result === 'object') {
      const canvas = result as { revision?: unknown; graph?: { nodes?: unknown[]; edges?: unknown[]; groups?: unknown[] } };
      const nodes = Array.isArray(canvas.graph?.nodes) ? canvas.graph.nodes : [];
      return {
        revision: typeof canvas.revision === 'number' ? canvas.revision : null,
        nodeCount: nodes.length,
        edgeCount: Array.isArray(canvas.graph?.edges) ? canvas.graph.edges.length : 0,
        groupCount: Array.isArray(canvas.graph?.groups) ? canvas.graph.groups.length : 0,
        nodes: nodes.flatMap((node) => {
          if (!node || typeof node !== 'object' || Array.isArray(node)) return [];
          const item = node as Record<string, unknown>;
          return [{
            id: typeof item.id === 'string' ? item.id : '',
            name: typeof item.name === 'string' ? item.name : '',
            type: typeof item.type === 'string' ? item.type : '',
          }];
        }),
      };
    }
    return this.toInputJson(result ?? null);
  }

  private toInputJson(value: unknown): Prisma.InputJsonValue {
    return JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
  }

  private assertCompleted(turn: CodexAgentTurnResult, code: string): void {
    if (turn.status === 'completed') return;
    throw new DomainError(code, turn.error ?? `Codex Turn ${turn.status}`, HttpStatus.BAD_GATEWAY);
  }

  private jsonSchema(schema: z.ZodType): JsonValue {
    const converted = z.toJSONSchema(schema) as Record<string, unknown>;
    if (converted.type === 'object') return converted as JsonValue;

    // Zod emits a root `oneOf` (without `type`) for discriminated unions.
    // Responses-compatible providers require every function parameter schema
    // to declare an object at the root, even when each union branch is already
    // object-shaped.
    const unionBranches = ['oneOf', 'anyOf'].flatMap((keyword) => (
      Array.isArray(converted[keyword]) ? converted[keyword] as unknown[] : []
    ));
    const objectUnion = unionBranches.length > 0 && unionBranches.every((branch) => (
      branch !== null
      && typeof branch === 'object'
      && !Array.isArray(branch)
      && (branch as Record<string, unknown>).type === 'object'
    ));
    if (objectUnion) return { ...converted, type: 'object' } as JsonValue;

    throw new Error('Agent dynamic tool input schema must be object-shaped');
  }
}
