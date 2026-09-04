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
const NATIVE_COMPACTION_THRESHOLD = 0.75;
const PRODUCTION_DIRECTOR_COMPACTION_TOKEN_CAP = 100_000;
const assetSearchInputSchema = z.object({
  query: z.string().trim().max(200).optional(),
  kind: z.enum(['image', 'audio', 'video']).optional(),
  limit: z.number().int().min(1).max(20).default(10),
}).strict();
const finishInputSchema = z.object({ summary: z.string().trim().max(2_000).optional() }).strict();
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
  '每个 generate.video 必须明确设置 config.aspectRatio（16:9、9:16、1:1、4:3、3:4、3:2、2:3、21:9）、config.resolution（480p、720p、1080p）和 config.durationSeconds（5–15 秒）。按剪辑节奏选时长：短反应/插入镜头 5–6 秒，普通单动作 6–8 秒，双节拍互动 8–11 秒，只有完整动作链确实需要时才用 12–15 秒；不得习惯性拉满 15 秒。',
  '每个 generate.video 必须显式设置 config.provider。AutoDL 与 ComfyUI 是两个独立 Provider：AutoDL 使用 provider=autodl 和 autoDlModel；ComfyUI 使用 provider=comfyui 和 comfyUiConfigId；不得用 comfyUiConfigId 代替 AutoDL。',
  'AutoDL 仅支持三种 autoDlModel：minimax_h3_image_audio_to_video_v2_15s、minimax_h3_lightx2v_v5_15s、minimax_h3_lightx2v_v5；具体图片数、音频数、分辨率与最长时长以启动快照的 autoDl.models 为准。',
  '所有生成字段都放进 node.config。短剧/MV 图片的 config.productionRole 使用 character.turnaround、character-costume.turnaround、prop.turnaround、scene.anchor 或 shot.keyframe；可复用锚点写 config.continuityKey，镜头在 config.continuityKeys 写入实际消费的全部锚点。视频使用 camera.preview 或 shot.video。',
  'productionContext 是节点顶层字段，不放进 config。每个 H3 镜头创建时都要填写 locationId、characterIds、firstFrameBlocking、timing、action、camera；不要创建后再补。',
  '短剧/MV 视频是全能参考节点。先判断关键帧是否必要：动作、走位或运镜主导的镜头默认不建关键帧，视频直接使用最少的人物穿装与场景锚点；只有精确构图、匹配剪辑、复杂遮挡或起始空间关系确需锁定时才创建 shot.keyframe。不要把锚点的制作来源递归接入视频。sourceNodeId 只能生成一种共享来源，其余来源可显式连接，也可由节点引用触发服务端补边。',
  '每个视频默认只使用 1–3 张图片输入，最多 4 张。使用关键帧时，不再重复接入已由关键帧可靠承载的场景、构图和道具状态，只额外保留关键帧无法可靠锁定的人物身份素材。直接参考的 generate.image 必须 generationCount=1；已有节点含多个候选输出时，先用单一 assetId 创建 asset.reference 再接入视频。',
  '每个视频输入都必须同时写成富文本 @ 引用。{{node:节点ID}} 绑定画布节点，但不定义 MiniMax H3 编号，也不决定 Provider 输入顺序；服务端会把连线来源规范成可见的 @节点。',
  'MiniMax H3 的每条输入边都设置 referenceRole。当前 ComfyUI 视频使用全能参考：人物、服装、物件用 subject，场景用 scene，关键画面与构图用 keyframe，动作视频用 motion，声音用 audio；静态图片不得使用 first-frame 或 last-frame。特别地：当引用上游视频节点时，支持且推荐使用 referenceRole: "first-frame" 将上游视频的尾帧终态作为本视频的首帧，以此实现镜头间精准的动作与画面连续性，避免冗余的静态关键帧。',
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
  '一次原子创建 1–6 个新节点、节点间连线和一个分组；不要先创建节点，再在后续调用中用临时 ID 分组。节点名称和用户可见提示词默认中文。',
  gptImage2PromptPolicy,
  '节点顶层可放 id、type、name、position、width、height、productionContext。所有生成字段都放进 node.config：config.productionRole、config.continuityKey 或 config.continuityKeys、config.size、config.aspectRatio、config.resolution、config.durationSeconds、config.prompt；不得使用 config.duration。',
  '节点 position 相对分组左上角；connection 两端可以引用本次调用的临时 ID 或既有真实 ID。',
  '每个 shot.video 或 camera.preview 只连接本段真正需要的直接参考；关键帧按需连接，不要递归连接关键帧或穿搭锚点背后的制作来源。动作、走位或运镜主导的镜头默认直接连接最少的人物穿装与场景锚点。',
  '生产视频一次只能创建一个生成片段，即最多一个 shot.video/camera.preview，并可按需附带最多一个 shot.keyframe；不要在同一组里批量塞入多镜。',
  '每条 connection 必须包含 referenceRole。当前 ComfyUI 的准确结构：{"source":"tmp-keyframe","target":"tmp-video","referenceRole":"keyframe"}；人物、服装和物件用 subject，场景用 scene，静态图片不得使用 first-frame 或 last-frame；但当连接上游视频节点以继承尾帧作为首帧时，允许且推荐使用 {"source":"上一镜视频ID","target":"当前视频ID","referenceRole":"first-frame"}。',
  '同一份视频提示词同时保存完整画布绑定和 H3 语义。Subject 示例：“{{node:anchor-id}} <Subject 1> 是固定人物，derived from <Picture 1>。”关键画面示例：“{{node:tmp-keyframe}} <Picture 2> 作为本镜整体构图与视觉状态参考，不绑定起始或结束时刻。”每个 token 与对应的全部标签必须在同一行；Picture 编号按工作流实际素材输入顺序，而不是 token 顺序。',
  '项目与场景共用约束由 production 上下文继承；组只保存真实共享变量，节点只保存本节点构图、动作、机位、节拍、表演或对白等差异。非 style 参考不得改变画风。',
  'config.prompt 必须等于 config.content.template；config.content.mentions 列出每个引用节点；config.content.html 为每个 token 保存匹配的 mention span。服务端会把所有字段中的临时 ID 规范成真实 ID。',
  '如果完整连线超过 12 个原子操作，先创建节点，再用 canvas.apply edge.connect 和返回的真实 ID 补齐既有锚点；只有确实共享变量时才分组。',
  '省略 width、height 时服务端自动推导分组尺寸，并在同一事务中解析全部临时 ID。',
  '节点、连线和分组合计不能超过 12 个原子操作。',
].join(' ');

export type CanvasWorkflowKind = 'general' | 'story-video' | 'music-video';

export function canvasWorkflowKind(prompt: string): CanvasWorkflowKind {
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
  assets: Array<{ id: string; name: string; kind: string; mimeType: string; imageAnalysis?: { text: string; updatedAt: string } }>;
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
  canvas_validate: 'canvas.validate',
  canvas_finish: 'canvas.finish',
  production_inspect: 'production.inspect',
  production_update: 'production.update',
  production_plan_inspect: 'production.inspectPlan',
  production_prepare_assignment: 'production.prepareAssignment',
  production_accept_artifact: 'production.acceptArtifact',
  production_adopt_plan: 'production.adoptPlan',
  canvas_commit_production_plan: 'canvas.commitProductionPlan',
  assets_search: 'assets.search',
  lyrics_lookup: 'lyrics.lookup',
  user_ask: 'user.ask',
};

interface DirectorControl {
  finishRequested: boolean;
  warnings: string[];
  focusMode: boolean;
  focusNodeIds: Set<string>;
  workflowKind?: CanvasWorkflowKind;
  storyApprovalRequired?: boolean;
  storyApproved?: boolean;
  approvedStoryProposal?: AgentStoryProposal;
  lyricsLookupApproved?: boolean;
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
  productionAssignmentRunner?: (assignment: PreparedProductionAssignment) => Promise<unknown>;
  activeProductionWorkerThreadIds?: Set<string>;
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
      const requestedWorkflowKind = canvasWorkflowKind(input.message);
      if (requestedWorkflowKind === 'story-video' || (requestedWorkflowKind === 'music-video' && control.workflowKind !== 'story-video')) {
        control.workflowKind = requestedWorkflowKind;
      }
      if (control.workflowKind === 'music-video') {
        if (this.userRejectedLyricsLookup(input.message)) control.lyricsLookupApproved = false;
        else if (this.userRequestedLyricsLookup(input.message)) control.lyricsLookupApproved = true;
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
      pending.control.lyricsLookupApproved = result.selectedOption?.action === 'approve' || freeformApproval;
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
      const context = await this.contextSnapshot(userId, sessionId, focusNodeIds);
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
        availableAssetFacts: context.assets.map((asset) => ({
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
      const restoredStoryProposal = storyChanged ? undefined : restoredStoryState?.approvedStoryProposal;
      const control: DirectorControl = {
        finishRequested: false,
        warnings: [],
        focusMode: focusNodeIds.size > 0,
        focusNodeIds,
        workflowKind,
        storyApprovalRequired,
        storyApproved: !storyApprovalRequired || Boolean(restoredStoryProposal),
        lyricsLookupApproved: workflowKind === 'music-video' && this.userRequestedLyricsLookup(workflowRequest),
        ...(restoredStoryProposal ? { approvedStoryProposal: restoredStoryProposal } : {}),
        completedSubagentIds: storyChanged ? new Set() : restoredStoryState?.completedSubagentIds ?? new Set(),
        completedAssetReviewSubagentIds: productionPlanChanged ? new Set() : restoredStoryState?.completedAssetReviewSubagentIds ?? new Set(),
        completedShotReviewSubagentIds: productionPlanChanged ? new Set() : restoredStoryState?.completedShotReviewSubagentIds ?? new Set(),
        createdNodeIds: new Set(),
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
      let resumedDurableThread = false;
      let fallbackUserDirectives: string[] = [];
      if (durableThreadId) {
        directorThreadId = durableThreadId;
        try {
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
          fallbackUserDirectives = [record.prompt.slice(0, 4_000), ...priorDirectives.slice(-10)];
          await this.store.appendSessionEvent(userId, sessionId, lease, 'agent.progress', {
            role: 'orchestrator', state: 'context_fallback', message: '原生线程不可恢复，已根据当前画布和历史用户决策建立新线程',
          });
          try {
            directorThreadId = await this.runtime.startThread({
              ...threadInput,
              dynamicTools: this.directorTools(selection.runtimeProfile.type, selection.supportsVision, productionPlanMode === 'on' ? productionPlan ?? undefined : undefined, workflowKind),
            });
          } catch {
            throw resumeError;
          }
        }
      } else {
        directorThreadId = await this.runtime.startThread({
          ...threadInput,
          dynamicTools: this.directorTools(selection.runtimeProfile.type, selection.supportsVision, productionPlanMode === 'on' ? productionPlan ?? undefined : undefined, workflowKind),
        });
      }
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

      if (resumedDurableThread) {
        const usage = await this.store.latestContextUsage(userId, sessionId);
        if (usage && this.shouldCompactDirectorContext(usage, productionPlanMode)) {
          await this.store.appendSessionEvent(userId, sessionId, lease, 'agent.progress', {
            role: 'orchestrator', state: 'context_compacting', message: '上下文较长，正在使用 Codex 原生压缩',
          });
          try {
            await this.runtime.compactThread(userId, directorThreadId);
            await this.runtime.flushCollaborationEvents(userId, directorThreadId);
          } catch (error) {
            await this.store.appendSessionEvent(userId, sessionId, lease, 'warning', {
              role: 'orchestrator',
              message: `原生上下文压缩未完成，将由 Codex 自动管理：${error instanceof Error ? error.message : '未知错误'}`,
            });
          }
        }
      }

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
        nextMessage = `你尚未调用 ${this.finishToolName(selection.runtimeProfile.type)}。继续处理任务；如果需要专门分析，由你自行编写任务并委派只读子 Agent。画布结构完成后调用完成工具。`;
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
      if (control.productionPlanMode === 'on'
        && control.productionPlan?.routing.profile !== 'DIRECT_EDIT'
        && ['production.update', 'canvas.create', 'canvas.group', 'canvas.apply', 'canvas.image'].includes(name)) {
        throw new DomainError(
          'PRODUCTION_LOW_LEVEL_WRITE_FORBIDDEN',
          '当前生产档位只能通过已预览的确定性制片计划原子提交画布',
          HttpStatus.FORBIDDEN,
        );
      }
      let result: unknown;
      if (name === 'canvas.inspect') {
        emptyToolInputSchema.parse(args);
        const [canvas, generation] = await Promise.all([
          this.store.inspectCanvas(binding.userId, binding.sessionId),
          this.generationContext(binding.userId),
        ]);
        const visibleCanvas = control.focusMode ? this.scopeCanvas(canvas, control.focusNodeIds) : canvas;
        result = { ...visibleCanvas, generation };
      } else if (name === 'production.inspect') {
        result = await this.store.inspectProduction(binding, productionInspectInputSchema.parse(args));
      } else if (name === 'production.update') {
        this.assertStoryWriteApproved(control);
        result = await this.store.updateProduction(binding, productionUpdateInputSchema.parse(args));
      } else if (name === 'production.inspectPlan') {
        emptyToolInputSchema.parse(args);
        if (!this.production || control.productionPlanMode !== 'on') {
          throw new DomainError('PRODUCTION_PLAN_NOT_ACTIVE', '类型化制片计划当前未启用', HttpStatus.CONFLICT);
        }
        result = await this.production.inspect(binding.userId, binding.sessionId);
      } else if (name === 'production.prepareAssignment') {
        if (!this.production || control.productionPlanMode !== 'on' || !control.productionPlan) {
          throw new DomainError('PRODUCTION_PLAN_NOT_ACTIVE', '类型化制片计划当前未启用', HttpStatus.CONFLICT);
        }
        const assignment = await this.production.prepareAssignment(
          binding.userId,
          binding.sessionId,
          control.productionPlan.id,
          prepareProductionAssignmentInputSchema.parse(args),
          control.productionScopedContext ?? {
            focusedNodeIds: [],
            availableAssetFacts: [],
            generationDefaults: { text: null, image: null, video: null },
          },
        );
        result = control.productionAssignmentRunner
          ? await control.productionAssignmentRunner(assignment)
          : assignment;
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
      } else if (name === 'assets.search') {
        result = await this.searchAssets(binding.userId, assetSearchInputSchema.parse(args));
      } else if (name === 'lyrics.lookup') {
        if (control.workflowKind !== 'music-video') {
          throw new DomainError('AGENT_LYRICS_LOOKUP_FORBIDDEN', '联网歌词检索只对 MV 工作流开放', HttpStatus.FORBIDDEN);
        }
        if (!control.lyricsLookupApproved) {
          throw new DomainError(
            'AGENT_LYRICS_LOOKUP_APPROVAL_REQUIRED',
            '用户尚未授权联网歌词检索。请先用 user.ask 的 purpose=lyrics-lookup 说明会向 LRCLIB 发送曲名、歌手、专辑和时长，并取得同意。',
            HttpStatus.CONFLICT,
          );
        }
        result = await lookupTimedLyrics(lyricsLookupInputSchema.parse(args));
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
      } else if (name === 'canvas.validate') {
        emptyToolInputSchema.parse(args);
        result = await this.validateCanvas(binding.userId, binding.sessionId, control.focusMode ? control.focusNodeIds : undefined);
      } else if (name === 'canvas.finish') {
        this.assertStoryWriteApproved(control);
        finishInputSchema.parse(args);
        result = await this.finishCanvas(binding, control);
      } else if (name === 'user.ask') {
        const question = agentQuestionDraftSchema.parse(args);
        if (question.purpose === 'story-approval' && control.productionPlanMode === 'on' && this.production) {
          await this.production.assertStoryApprovalReady(binding.userId, binding.sessionId, question.proposal);
        }
        result = await this.askUser(binding, question, control, toolContext.callId);
      } else {
        throw new DomainError('AGENT_TOOL_FORBIDDEN', `未授权的动态工具：${name}`, HttpStatus.FORBIDDEN);
      }
      if (name !== 'user.ask') {
        const imageEventResult = name === 'canvas.image' ? this.imageToolEventResult(args, result) : undefined;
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
    const workerEffort = selection.reasoningEffort;
    let workerThreadId = '';
    let assignmentFinished = false;
    try {
      workerThreadId = await this.runtime.startThread({
        userId: binding.userId,
        modelId: selection.modelId,
        reasoningEffort: workerEffort,
        baseInstructions: `你是${assignment.visibleName}，只完成应用签发的结构化制片任务。`,
        runtimeProfile: selection.runtimeProfile,
        threadMode: 'production-leaf',
      });
      control.activeProductionWorkerThreadIds?.add(workerThreadId);
      await this.production.bindAssignmentWorker(binding.userId, binding.sessionId, assignment, workerThreadId);
      await this.store.appendSessionEvent(binding.userId, binding.sessionId, binding.lease, 'agent.started', {
        role: 'subagent',
        agentId: workerThreadId,
        threadId: workerThreadId,
        parentThreadId: binding.threadId,
        parentRole: 'director',
        name: assignment.visibleName,
        assignmentId: assignment.assignmentId,
        task: `[UVB_ASSIGNMENT:${assignment.assignmentId}]`,
        modelId: selection.modelId,
        reasoningEffort: workerEffort,
        input: { assignmentId: assignment.assignmentId },
      });
      const turn = await this.runtime.runTurn({
        userId: binding.userId,
        threadId: workerThreadId,
        message: assignment.taskPrompt,
        outputSchema: assignment.outputJsonSchema as JsonValue,
        reasoningEffort: workerEffort,
        onUsage: (usage) => this.store.appendSessionEvent(binding.userId, binding.sessionId, binding.lease, 'agent.usage', {
          role: 'subagent',
          agentId: workerThreadId,
          assignmentId: assignment.assignmentId,
          ...usage,
        }).catch(() => undefined),
      });
      if (turn.status !== 'completed' || turn.error) {
        throw new DomainError(
          'PRODUCTION_ROLE_RUNTIME_FAILED',
          turn.error ?? `${assignment.visibleName}线程以 ${turn.status} 状态结束`,
          HttpStatus.BAD_GATEWAY,
        );
      }
      const completed = await this.production.completeAssignmentWorker(
        binding.userId,
        binding.sessionId,
        assignment,
        workerThreadId,
        turn.text,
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
        artifactIds: completed.artifactIds ?? [],
        reviewIds: completed.reviewIds ?? [],
      });
      return {
        assignmentId: assignment.assignmentId,
        role: assignment.role,
        visibleName: assignment.visibleName,
        attempt: assignment.attempt,
        status: 'SUCCEEDED',
        artifactIds: completed.artifactIds ?? [],
        reviewIds: completed.reviewIds ?? [],
        instruction: '专家输出已由应用层按 Schema 校验并入库；下一步调用 production.inspectPlan，并由 Root Director 决定采纳或修订。',
      };
    } catch (error) {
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
      }).catch(() => undefined);
      throw error;
    } finally {
      if (workerThreadId) {
        control.activeProductionWorkerThreadIds?.delete(workerThreadId);
        await this.runtime.detachThreadTree(binding.userId, workerThreadId).catch(() => undefined);
      }
    }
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
    return /(?:不要|别|无需|不用|禁止|拒绝).{0,18}(?:联网|搜|搜索|检索|查|查询|找|获取|下载)?.{0,8}(?:歌词|lrc|srt)|(?:do\s*not|don't|no).{0,18}(?:search|find|fetch|lookup|lyrics?)/iu.test(prompt);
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
    return /剧本|故事|剧情|情节|片名|人物设定|角色设定|人物目标|角色目标|冲突|反转|结局|结尾|节拍|桥段|对白|台词|时长|画风|视觉风格|美术风格|写实|真人|CG|卡通|动漫|镜头语言|运镜|构图|机位/i.test(message);
  }

  private messageChangesProductionPlan(message: string): boolean {
    const preservesCurrentPlan = /(?:继续|恢复|接着).{0,36}(?:当前|原有|已有|这(?:个|份|段))?.{0,36}(?:计划|ProductionPlan|任务|编排|对话)|不(?:修改|改变|改动)原始需求|不(?:要|需).{0,12}(?:从头|重新).{0,12}(?:新建|建立|创建|规划|开始)/i.test(message);
    const mutationProbe = message
      .replace(/不(?:修改|改变|改动|重做)(?:也不(?:修改|改变|改动|重做))?原始需求/giu, '保留原始需求')
      .replace(/(?:不要|无需|不必)(?:重新)?(?:运行|重跑|执行)[^。；;\n]{0,160}/giu, '');
    const explicitCreativeMutation = /(?:把|将).{0,80}(?:镜头|分镜|运镜|机位|构图|道具|地点|场景|人物|角色|时长|结局|对白|台词|视觉风格|画风|locationId).{0,80}(?:修改|调整|重写|重做|重新设计|改成|改为|换成|替换|删除|移除|新增|增加|不要|不再)|(?:修改|调整|重写|重做|重新设计|改成|改为|换成|替换|删除|移除|新增|增加|不要|不再).{0,80}(?:镜头|分镜|运镜|机位|构图|道具|地点|场景|人物|角色|时长|结局|对白|台词|视觉风格|画风|locationId)/i.test(mutationProbe);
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
        if (question.success && question.data.purpose === 'story-approval' && question.data.proposal) {
          proposals.set(question.data.id, question.data.proposal);
          approvedStoryProposal = undefined;
        }
      }
      if (event.type === 'user.answer') {
        if (typeof payload.answer === 'string') userDirectives.push(`用户回答：${payload.answer.slice(0, 1_000)}`);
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
      `Agent 创建的图片和视频节点名称、可见提示词默认使用中文，仅保留必要的模型标签、固定句式和原语言对白。请用中文重写：${englishOnly.join('、')}。`,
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
  ): Promise<{ approved: boolean; warnings: string[]; corrections: string[] }> {
    const validation = await this.validateCanvas(
      binding.userId,
      binding.sessionId,
      control.focusMode ? control.focusNodeIds : undefined,
    );
    if (!validation.valid) {
      return { approved: false, warnings: validation.warnings, corrections: ['先修复画布结构错误'] };
    }
    if (control.productionPlanMode === 'on' && control.productionPlan?.state === 'COMMITTED') {
      control.finishRequested = true;
      control.warnings.push(...validation.warnings);
      return { approved: true, warnings: [...new Set(validation.warnings)], corrections: [] };
    }
    const { graph } = await this.store.inspectCanvas(binding.userId, binding.sessionId);
    const workflowCorrections = this.workflowCorrections(graph, control);
    if (workflowCorrections.length) {
      return { approved: false, warnings: validation.warnings, corrections: workflowCorrections };
    }
    control.finishRequested = true;
    control.warnings.push(...validation.warnings);
    return { approved: true, warnings: [...new Set(validation.warnings)], corrections: [] };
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
    const overviewNodes = createdNodes.filter((node) => node.type === 'input.text');
    const intermediateTextNodes = createdNodes.filter((node) => ['generate.text', 'optimize.prompt', 'skill.prompt'].includes(node.type));
    const imageNodes = createdNodes.filter((node) => node.type === 'generate.image');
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
      : /(?:MV|音乐视频)(?:概览|概要|总览)|剧本(?:概览|概要|总览)/i;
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
      corrections.push(`每个 H3 视频要在节点制作变量中完整填写首帧调度、时间与节拍、动作和机位；时间段必须覆盖该节点 durationSeconds，最后约 0.5 秒保持稳定终态：${incompleteH3Timelines.map((node) => node.name).join('、')}。`);
    }
    const h3Videos = [...shotVideos, ...cameraPreviews].filter((node) => (
      node.config.provider === 'autodl' || node.config.promptOptimization?.targetModel === 'minimax-h3'
    ));
    const missingStableEndState = h3Videos.filter((node) => !/(?:END_STATE|终态|最终状态|保持|定格|稳定|hold|stable\s+(?:final|end)|settle)/i.test(
      `${node.productionContext?.timing ?? ''}\n${generationPrompt(node)}`,
    ));
    if (missingStableEndState.length) {
      corrections.push(`每个 H3 镜头必须写出可见终态并在末尾稳定约 0.5 秒，供下一镜继承；不能只列动作过程：${missingStableEndState.map((node) => node.name).join('、')}。`);
    }
    const rhythmVideos = [...shotVideos, ...cameraPreviews].filter((node) => node.config.provider === 'autodl');
    const maxDurationVideos = rhythmVideos.filter((node) => node.config.durationSeconds === 15);
    if (rhythmVideos.length >= 3 && maxDurationVideos.length / rhythmVideos.length >= 0.8) {
      corrections.push(`AutoDL 视频时长需要按镜头节奏分配，不能统一拉满 15 秒；当前 ${maxDurationVideos.length}/${rhythmVideos.length} 个节点为 15 秒。短反应/插入镜头通常 5–6 秒，普通单动作 6–8 秒，双节拍互动 8–11 秒。`);
    }
    const musicVideoOverviewText = graph.nodes
      .filter((node) => node.type === 'input.text')
      .map((node) => `${node.name}\n${node.config.text}`)
      .join('\n');
    const explicitOneTake = /(?:主结构|结构|形式|类型|采用|选择|使用)\s*[:：]?\s*(?:一镜到底|one[-\s]?take|continuous[-\s]+long[-\s]+take)/i.test(musicVideoOverviewText)
      && !/(?:不是|非|不要|禁止|拒绝)\s*(?:采用|使用)?\s*(?:一镜到底|one[-\s]?take)/i.test(musicVideoOverviewText);
    const longDurationVideos = rhythmVideos.filter((node) => node.config.durationSeconds >= 11);
    if (musicVideoWorkflow
      && !explicitOneTake
      && rhythmVideos.length >= 6
      && longDurationVideos.length / rhythmVideos.length >= 0.7) {
      corrections.push(`MV 生成片段与编辑镜头不能一比一铺满整首歌；当前 ${longDurationVideos.length}/${rhythmVideos.length} 个 AutoDL 节点为 11–15 秒长片段。除非概览明确选择一镜到底型，否则应从音乐切点和动作预算反推时长：5–6 秒用于反应/插入，6–8 秒用于单次互动，8–11 秒用于双节拍互动，12–15 秒只用于真实长动作链。`);
    }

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
    const videosWithExcessiveReferences = referenceLoads.filter((load) => load.slots > 4);
    if (videosWithExcessiveReferences.length) {
      corrections.push(`动作视频默认只使用 1–3 张图片输入，最多 4 张；请删除重复的构图、场景或道具参考，关键帧存在时不要再次接入它已经承载的制作来源：${videosWithExcessiveReferences.map(({ video, slots }) => `${video.name}（预计 ${slots} 张）`).join('；')}。`);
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
      const subjectNodes = directImages.filter((node) => ['subject', 'scene', 'style'].includes(
        expectedRole(node) ?? edges.find((edge) => edge.source === node.id)?.referenceRole ?? '',
      ));
      const template = video.config.content?.template ?? '';
      const templateLines = template.split(/\r?\n/);
      const issues: string[] = [];
      for (const node of directImages) {
        const pictureNumber = directImages.indexOf(node) + 1;
        const role = expectedRole(node);
        const edgeRole = edges.find((edge) => edge.source === node.id)?.referenceRole;
        if (comfyUiOmniReference && (edgeRole === 'first-frame' || edgeRole === 'last-frame')) {
          issues.push(`${node.name} 的 ComfyUI 全能参考 referenceRole 应为 keyframe，不得使用 ${edgeRole}`);
        } else if (role && edgeRole !== role) issues.push(`${node.name} 的 referenceRole 应为 ${role}`);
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
      corrections.push(`MiniMax H3 引用必须按 Provider 实际输入顺序编号：@ 只绑定画布节点；每个 @ 图片引用所在行必须紧挨对应 <Picture N>，可复用人物、服装、物件和场景再定义为 <Subject M> derived from <Picture N>，并保留 Ref2VA 六段结构。全能参考模式下关键画面只标为 keyframe，不绑定首帧、尾帧或具体时刻。待修正：${h3Problems.map(({ video, issues }) => `${video.name}（${issues.join('；')}）`).join('；')}。`);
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

  private async searchAssets(userId: string, input: z.infer<typeof assetSearchInputSchema>) {
    const kind = input.kind ? ({ image: 'IMAGE', audio: 'AUDIO', video: 'VIDEO' } as const)[input.kind] : undefined;
    const assets = await this.prisma.asset.findMany({
      where: {
        userId,
        status: 'READY',
        deletedAt: null,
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
    const { graph } = await this.store.inspectCanvas(binding.userId, binding.sessionId);
    const node = graph.nodes.find((candidate) => candidate.id === input.nodeId);
    if (!node) throw new DomainError('AGENT_IMAGE_NODE_NOT_FOUND', '要识别的图片节点不存在', HttpStatus.NOT_FOUND);
    if (node.type !== 'asset.reference' && node.type !== 'generate.image') {
      throw new DomainError('AGENT_IMAGE_NODE_UNSUPPORTED', '只有素材图片节点或生图节点可以识图', HttpStatus.UNPROCESSABLE_ENTITY);
    }
    const artifacts = node.resultSnapshot?.artifacts.filter((artifact) => artifact.kind === 'IMAGE' && artifact.assetId) ?? [];
    const candidateIds = node.type === 'asset.reference'
      ? node.config.assetIds
      : artifacts.flatMap((artifact) => artifact.assetId ? [artifact.assetId] : []);
    const assetId = input.action === 'inspect' ? input.assetId ?? candidateIds[0] : input.assetId;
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

  private async contextSnapshot(userId: string, sessionId: string, focusNodeIds = new Set<string>()): Promise<AgentContextSnapshot> {
    const [canvas, session, assets, skills, generation] = await Promise.all([
      this.store.inspectCanvas(userId, sessionId),
      this.prisma.agentSession.findFirst({
        where: { id: sessionId, userId },
        select: { canvas: { include: { project: true } } },
      }),
      this.prisma.asset.findMany({
        where: { userId, status: 'READY', deletedAt: null },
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
    const linkedValues = new Set<string>();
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
    if (focusNodeIds.size) {
      for (const node of scopedCanvas.graph.nodes) {
        collectStrings(node.config);
        collectStrings(node.resultSnapshot);
      }
    }
    const scopedAssets = focusNodeIds.size ? assets.filter((asset) => linkedValues.has(asset.id)) : assets;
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
        const imageAnalysis = this.assetImageAnalysis(asset.metadata);
        return { id: asset.id, name: asset.originalName, kind: asset.kind.toLowerCase(), mimeType: asset.mimeType, ...(imageAnalysis ? { imageAnalysis } : {}) };
      }),
      skills: [...systemSkills, ...userSkills],
      ...generation,
    };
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
    const authoritativeCompiler = productionPlanActive && productionPlan?.routing.profile !== 'DIRECT_EDIT';
    if (runtimeType === 'responses') {
      return [
        { type: 'function', name: 'canvas_inspect', description: '读取最新画布 revision、完整可见图结构，以及当前生图/生视频 Provider、配置和 AutoDL 合法模型标识。', inputSchema: this.jsonSchema(emptyToolInputSchema) },
        { type: 'function', name: 'production_inspect', description: '读取项目、当前场景、指定组或节点的原始制作上下文、字段级有效值与来源。', inputSchema: this.jsonSchema(productionInspectInputSchema) },
        ...(!authoritativeCompiler ? [{ type: 'function' as const, name: 'production_update', description: '一次只更新 project、scene、group 或 node 中一个作用域的名称或制作上下文；scene.locations 是完整地点集合，修改前先 inspect，group/node 用 locationId 选择地点。单节点差异直接写 node，不要求创建组。每次使用唯一 requestId。', inputSchema: this.jsonSchema(productionUpdateInputSchema) }] : []),
        ...(productionPlanActive ? [
          { type: 'function' as const, name: 'production_plan_inspect', description: '读取当前类型化制片计划、角色任务、Artifact、Review 与 Approval 摘要。', inputSchema: this.jsonSchema(emptyToolInputSchema) },
          { type: 'function' as const, name: 'production_prepare_assignment', description: '签发并运行一个应用托管的隔离专业角色任务；调用会等待其结构化输出通过 JSON Schema 并入库，再返回 Artifact 或 Review ID。Root Director 不得为该任务另行 spawnAgent。', inputSchema: this.jsonSchema(prepareProductionAssignmentInputSchema) },
          { type: 'function' as const, name: 'production_accept_artifact', description: 'Root Director 采纳一个已通过 Schema 的 DRAFT Artifact，使其可作为后续角色的输入。', inputSchema: this.jsonSchema(acceptProductionArtifactInputSchema) },
          { type: 'function' as const, name: 'production_adopt_plan', description: '在全部必需角色完成、最终 Artifact 获得新鲜独立 Review、所有问题有处置且故事确认有效后，形成 READY_TO_COMMIT 计划 revision。', inputSchema: this.jsonSchema(adoptProductionPlanInputSchema) },
          { type: 'function' as const, name: 'canvas_commit_production_plan', description: '先 preview 确定性编译并取得 compileHash；门禁通过后用同一 requestId、planHash、compileHash 和 baseRevision 执行一次原子 commit。当前 Session 租约由服务端注入，不会运行任何生成节点。', inputSchema: this.jsonSchema(productionCommitToolInputSchema) },
        ] : []),
        ...(!authoritativeCompiler ? [
          { type: 'function' as const, name: 'canvas_create', description: canvasCreateDescription, inputSchema: this.jsonSchema(canvasCreateInputSchema) },
          { type: 'function' as const, name: 'canvas_group', description: canvasGroupDescription, inputSchema: this.jsonSchema(canvasGroupInputSchema) },
          ...(supportsVision ? [{ type: 'function' as const, name: 'canvas_image', description: canvasImageDescription, inputSchema: this.jsonSchema(canvasImageInputSchema) }] : []),
          { type: 'function' as const, name: 'canvas_apply', description: canvasApplyDescription, inputSchema: this.jsonSchema(canvasMutationBatchSchema) },
        ] : []),
        { type: 'function', name: 'canvas_validate', description: '校验画布结构，并返回不阻塞保存的可运行性警告。', inputSchema: this.jsonSchema(emptyToolInputSchema) },
        { type: 'function', name: 'canvas_finish', description: '全部渐进修改完成后校验并结束本轮画布编排。', inputSchema: this.jsonSchema(finishInputSchema) },
        { type: 'function', name: 'assets_search', description: '按名称与类型搜索当前用户可用素材。', inputSchema: this.jsonSchema(assetSearchInputSchema) },
        ...(workflowKind === 'music-video' ? [{
          type: 'function' as const,
          name: 'lyrics_lookup',
          description: '在用户明确要求联网搜歌词，或已通过 user_ask 的 purpose=lyrics-lookup 同意后，向 LRCLIB 检索候选歌词。返回曲目元数据、同步 LRC、转换后的 SRT 和逐行秒点；结果必须与用户母版核对，歌词秒点不等于鼓点。',
          inputSchema: this.jsonSchema(lyricsLookupInputSchema),
        }] : []),
        { type: 'function', name: 'user_ask', description: '暂停并向用户询问一个会实质影响结果的问题，提供 1–4 个选项。短剧最终确认使用 purpose=story-approval；破坏性编译预览使用 purpose=destructive-approval；MV 联网歌词检索授权使用 purpose=lyrics-lookup。三者都必须提供 approve/revise 动作。界面始终允许自由输入。', inputSchema: this.jsonSchema(agentQuestionDraftSchema) },
      ];
    }
    return [
      {
        type: 'namespace',
        name: 'production',
        description: '读取或修改项目、当前场景、可选组与节点的制作上下文。',
        tools: [
          { type: 'function', name: 'inspect', description: '读取指定作用域的原始上下文、有效值和字段来源。', inputSchema: this.jsonSchema(productionInspectInputSchema) },
          ...(!authoritativeCompiler ? [{ type: 'function' as const, name: 'update', description: '一次更新一个作用域的名称或上下文；scene.locations 是完整地点集合，修改前先 inspect，group/node 用 locationId 选择地点。多个节点共用时才写组，单节点差异直接写节点。每次使用唯一 requestId。', inputSchema: this.jsonSchema(productionUpdateInputSchema) }] : []),
          ...(productionPlanActive ? [
            { type: 'function' as const, name: 'inspectPlan', description: '读取当前类型化制片计划、角色任务、Artifact、Review 与 Approval 摘要。', inputSchema: this.jsonSchema(emptyToolInputSchema) },
            { type: 'function' as const, name: 'prepareAssignment', description: '签发并运行一个应用托管的隔离专业角色任务；调用会等待其结构化输出通过 JSON Schema 并入库，再返回 Artifact 或 Review ID。Root Director 不得为该任务另行 spawnAgent。', inputSchema: this.jsonSchema(prepareProductionAssignmentInputSchema) },
            { type: 'function' as const, name: 'acceptArtifact', description: 'Root Director 采纳一个已通过 Schema 的 DRAFT Artifact，使其可作为后续角色的输入。', inputSchema: this.jsonSchema(acceptProductionArtifactInputSchema) },
            { type: 'function' as const, name: 'adoptPlan', description: '在全部必需角色完成、最终 Artifact 获得新鲜独立 Review、所有问题有处置且故事确认有效后，形成 READY_TO_COMMIT 计划 revision。', inputSchema: this.jsonSchema(adoptProductionPlanInputSchema) },
          ] : []),
        ],
      },
      {
        type: 'namespace',
        name: 'canvas',
        description: '检查、修改、校验并完成当前绑定项目的画布。',
        tools: [
          { type: 'function', name: 'inspect', description: '读取最新画布 revision、完整可见图结构，以及当前生图/生视频 Provider、配置和 AutoDL 合法模型标识。', inputSchema: this.jsonSchema(emptyToolInputSchema) },
          ...(productionPlanActive ? [{ type: 'function' as const, name: 'commitProductionPlan', description: '先 preview 确定性编译并取得 compileHash；门禁通过后用同一 requestId、planHash、compileHash 和 baseRevision 执行一次原子 commit。当前 Session 租约由服务端注入，不会运行任何生成节点。', inputSchema: this.jsonSchema(productionCommitToolInputSchema) }] : []),
          ...(!authoritativeCompiler ? [
            { type: 'function' as const, name: 'create', description: canvasCreateDescription, inputSchema: this.jsonSchema(canvasCreateInputSchema) },
            { type: 'function' as const, name: 'group', description: canvasGroupDescription, inputSchema: this.jsonSchema(canvasGroupInputSchema) },
            ...(supportsVision ? [{ type: 'function' as const, name: 'image', description: canvasImageDescription, inputSchema: this.jsonSchema(canvasImageInputSchema) }] : []),
            { type: 'function' as const, name: 'apply', description: canvasApplyDescription, inputSchema: this.jsonSchema(canvasMutationBatchSchema) },
          ] : []),
          { type: 'function', name: 'validate', description: '校验画布结构，并返回不阻塞保存的可运行性警告。', inputSchema: this.jsonSchema(emptyToolInputSchema) },
          { type: 'function', name: 'finish', description: '全部渐进修改完成后校验并结束本轮画布编排。', inputSchema: this.jsonSchema(finishInputSchema) },
        ],
      },
      {
        type: 'namespace',
        name: 'assets',
        description: '只搜索当前用户已就绪的素材。',
        tools: [{ type: 'function', name: 'search', description: '按名称与类型搜索可用素材。', inputSchema: this.jsonSchema(assetSearchInputSchema) }],
      },
      ...(workflowKind === 'music-video' ? [{
        type: 'namespace' as const,
        name: 'lyrics',
        description: '经用户授权后检索第三方候选歌词与逐行时间轴。',
        tools: [{
          type: 'function' as const,
          name: 'lookup',
          description: '仅在用户明确要求联网搜歌词，或已通过 user.ask 的 purpose=lyrics-lookup 同意后调用。向 LRCLIB 检索候选歌词，返回同步 LRC、SRT 和逐行秒点；先核对版本与时长，歌词秒点不等于鼓点。',
          inputSchema: this.jsonSchema(lyricsLookupInputSchema),
        }],
      }] : []),
      {
        type: 'namespace',
        name: 'user',
        description: '修改画布前，和用户对齐会实质影响结果的歧义。',
        tools: [{ type: 'function', name: 'ask', description: '暂停并询问一个问题，提供 1–4 个选项。短剧最终确认使用 purpose=story-approval；破坏性编译预览使用 purpose=destructive-approval；MV 联网歌词检索授权使用 purpose=lyrics-lookup。三者都必须提供 approve/revise 动作。界面也允许自由输入。', inputSchema: this.jsonSchema(agentQuestionDraftSchema) }],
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
        ? 'canvas_inspect、production_inspect、production_plan_inspect、production_prepare_assignment、production_accept_artifact、production_adopt_plan、canvas_commit_production_plan、assets_search、canvas_validate、canvas_finish、user_ask'
        : `canvas_inspect、production_inspect、production_update${productionPlan ? '、production_plan_inspect、production_prepare_assignment、production_accept_artifact、production_adopt_plan、canvas_commit_production_plan' : ''}、canvas_create、canvas_group${supportsVision ? '、canvas_image' : ''}、assets_search、canvas_apply、canvas_validate、canvas_finish、user_ask`
      : authoritativeCompiler
        ? 'canvas.inspect、production.inspect、production.inspectPlan、production.prepareAssignment、production.acceptArtifact、production.adoptPlan、canvas.commitProductionPlan、assets.search、canvas.validate、canvas.finish、user.ask'
        : `canvas.inspect、production.inspect、production.update${productionPlan ? '、production.inspectPlan、production.prepareAssignment、production.acceptArtifact、production.adoptPlan、canvas.commitProductionPlan' : ''}、canvas.create、canvas.group${supportsVision ? '、canvas.image' : ''}、assets.search、canvas.apply、canvas.validate、canvas.finish、user.ask`;
    const lyricsToolName = workflowKind === 'music-video'
      ? runtimeType === 'responses' ? 'lyrics_lookup' : 'lyrics.lookup'
      : '';
    const toolNames = [baseToolNames, lyricsToolName].filter(Boolean).join('、');
    if (productionPlan && authoritativeCompiler) {
      const tool = (responses: string, chatgpt: string) => runtimeType === 'responses' ? responses : chatgpt;
      return [
        '你是根 Director，负责决定、调度、验收和向用户解释；专业子 Agent 只提交结构化 Artifact，画布由确定性编译器落地。',
        `只使用这些业务工具：${toolNames}。低层节点增删改和 production.update 在本档位不可用。`,
        ...(workflowKind === 'music-video' ? [`MV 歌曲未明确为纯音乐且用户没有提供可用的带时间歌词（LRC/SRT/逐句秒点）时，用户未明确要求联网检索就先用 ${tool('user_ask', 'user.ask')} 的 purpose=lyrics-lookup 说明会向 LRCLIB 发送曲名、歌手、专辑和时长，并提供 approve/revise 选项；同意后才调用 ${tool('lyrics_lookup', 'lyrics.lookup')}。逐行歌词秒点是候选起唱点，不是鼓点。`] : []),
        `当前计划 ${productionPlan.id}，档位 ${productionPlan.routing.profile}；只调度：${productionPlan.routing.assignments.map((assignment) => assignment.role).join('、') || '无专业角色'}。`,
        'routing.assignments 已按服务端依赖顺序排列；严格逐项推进，只有前置 Artifact 已采纳后才启动下一角色，不自行猜测并行或越序。',
        `每次专业分工调用 ${tool('production_prepare_assignment', 'production.prepareAssignment')}，只需指定角色；应用层会按角色自动选取已采纳的精确上游 Artifact、启动隔离专家、强制 JSON Schema 并完成入库。你不得手工接线 Artifact 依赖，不得为类型化角色调用原生 spawnAgent，也不会看到内部完整 taskPrompt。`,
        `工具成功返回 Artifact 或 Review ID 后调用 ${tool('production_plan_inspect', 'production.inspectPlan')}。只采纳真实 assignment 产生且通过 Schema 的 Artifact；自由文本、自述已审查或同线程自审都不算。`,
        `全部当前 Artifact 经独立 Critic 审查并处置问题后，调用 ${tool('production_adopt_plan', 'production.adoptPlan')} 形成 READY_TO_COMMIT revision。`,
        `随后调用 ${tool('canvas_commit_production_plan', 'canvas.commitProductionPlan')} mode=preview。只依据返回的 GateIssue 修订；不要手工计算节点 ID、连线、mention、H3 媒体编号或拆批。`,
        '若 preview.requiresApproval=true，使用 user.ask 明确展示删除、覆盖或结果失效风险并等待用户批准；不得绕过。纯新增且门禁通过可直接 commit。',
        'commit 必须复用成功预览的 requestId、planId、planHash、compileHash 和 baseRevision；当前 Session 租约由服务端注入。提交只编排画布，不运行节点，不调用生图/生视频 Provider。',
        `提交成功后调用 ${tool('canvas_finish', 'canvas.finish')} 完成本轮；失败时保留画布不变并根据稳定错误码修订相应 Artifact。`,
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
      ...(workflowKind === 'music-video' ? [`先盘点母版音频、曲名/歌手/版本、歌词或 LRC/SRT、卡点和段落。歌曲未明确为纯音乐且用户没有提供可用的带时间歌词（LRC/SRT/逐句秒点）时，若用户没有明确要求联网检索，先用 ${runtimeType === 'responses' ? 'user_ask' : 'user.ask'} 的 purpose=lyrics-lookup 说明会向 LRCLIB 发送曲名、歌手、专辑和时长，并提供 action=approve 与 action=revise 选项；用户同意后才调用 ${lyricsToolName}。拒绝或未搜到时继续做待音频落位预案，不得编造歌词、鼓点或秒点。`, '联网返回的是第三方候选；核对曲名、歌手、版本和时长。同步 LRC/SRT 只表示逐行歌词起唱点，不等于鼓点网格；低置信或相近版本先让用户确认，再分配剧情转折、高潮和口型。'] : []),
      '短剧默认处于协作确认模式，除非用户明确说“无需确认”或要求直接制作。协作确认模式下，你必须先逐轮澄清会改变人物目标、核心冲突、反转、结局、时长、交付结构、视觉风格或镜头语言的歧义。视觉风格不明确时只问一次，让用户选择真人实拍、电影 CG、卡通、动漫或自定义；用户已明确时不得重复询问。必须先完成至少一次只读子 Agent 剧本分析，并由你亲自根据已对齐的上下文编写具体任务提示词。',
      '完成剧本分析后，用 user.ask 的 purpose=story-approval 提交结构化 proposal；proposal 必须包含片名、logline、时长、画幅、人物目标、冲突、风险、至少三个带时间码节拍、结局、对白说明和制作说明，并在 productionNotes 中保存一条完整的“视觉风格基线：...”和一条完整的“镜头语言基线：...”，提供 action=approve 与 action=revise 两个选项。用户要求修改或自由输入时继续打磨并再次确认。',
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
      '编写 MiniMax H3 全能参考提示词时，严格使用本系统规则：每条视频输入边都写 referenceRole。当前 ComfyUI 对静态图片不区分首帧和尾帧，人物、服装和物件用 subject，场景用 scene，关键画面与构图统一用 keyframe，动作视频用 motion，声音用 audio，静态图片严禁 first-frame 和 last-frame；但当引用上游视频节点作为首帧来源时，允许且推荐使用 referenceRole: "first-frame" 继承其尾帧作为首帧。',
      'MiniMax H3 视频工作流中的每个实际图片素材按工作流图片输入顺序获得 <Picture N>，与提示词中 @ 的先后无关；一个上游节点的多个输出会占用多个 Picture 槽位，所以直接参考前必须先选定单一素材。人物、服装、物件、场景和风格还要获得独立的 <Subject N>，在 subject_definitions 中写成“{{node:节点ID}} <Subject N> is ... derived from <Picture N>”；每个 token 与该节点全部标签必须独占一行，不能把 token 集中在共享参考行。两个 N 各属于自己的编号序列，不要把 Subject 编号当成图片槽位编号。视频和音频分别按输入顺序使用 <Video N>、<Audio N>。',
      '多参考 H3 的节点局部提示词依次包含 subject_definitions、summary、retention_analysis、detailed_description、overall_soundscape、non_diegetic_music。六段字段名以及镜头、动作、物理反应使用清晰英文，对白保留原语言。detailed_description 必须先写 0 秒已经成立的地点、站位、朝向、手中物与动静状态，再用连续、不重叠的时间段覆盖 config.durationSeconds，最后约 0.5 秒保持稳定终态；按已选 MV/短剧结构使用连续镜头或有动机的 multi-shot，每个内部镜头只设一个主运镜。5–8 秒单动作通常一镜，10 秒以上必须至少包含两个连续因果节拍或 2–3 个明确标时切镜；不得补前史、建立镜头、无动机蒙太奇或其他地点转场。视觉风格与镜头语言基线由编译器注入，不在节点原始提示词中重复；retention_analysis 说明非 style 参考不转移原图画风。全能参考的 <Picture N> 不绑定具体时间，静态图片不是动作或运镜参考，只有 <Video N> motion 引用才提供时间运动参考。',
      '静态关键帧只提供构图与视觉状态，不自动等于视频首帧。0 秒状态以节点 productionContext.firstFrameBlocking 为准：先写动作开始前或上一镜 END_STATE 已经成立的静止/承接状态，再发生本镜动作；只有明确承接上一镜惯性时才允许从运动中开始。',
      '每个新视频都显式填写 config.provider 及该 Provider 的模型/配置。用户明确指定 AutoDL 时，必须使用 provider=autodl 和 snapshot.autoDl.models 中的 autoDlModel，绝不能改用 ComfyUI、comfyUiConfigId 或 LibTV；AutoDL 未启用才向用户说明。用户明确指定其他 Provider 时同理，不得静默替换。',
      'AutoDL 模型没有 audio 输入或未实际连入 audio 引用时，不能要求模型继续、保留或同步指定原曲/音乐母版；non_diegetic_music 写 N/A，并注明母版音乐后期回铺，节点只生成必要的低电平叙事环境声。',
      `若一次创建超过 12 个原子操作，先用 ${runtimeType === 'responses' ? 'canvas_create' : 'canvas.create'} 创建节点，再用 ${runtimeType === 'responses' ? 'canvas_apply' : 'canvas.apply'} 和返回的真实 ID 补齐连线；只有共享变量确实需要组时才使用 ${runtimeType === 'responses' ? 'canvas_group' : 'canvas.group'}。临时 ID 绝不能跨工具调用复用。`,
      '组是共享变量的便利作用域，不是镜头、生成或校验前提。未分组的关键帧、视频与其他节点同样是有效生产拓扑。',
      `生产视频必须一次只落一个生成片段：每次 ${runtimeType === 'responses' ? 'canvas_create/canvas_group' : 'canvas.create/canvas.group'} 最多创建一个 shot.video/camera.preview，并可按需附带最多一个 shot.keyframe。写完该片段的 locationId、characterIds、首帧调度、完整时间段、因果动作节拍和稳定终态；连续拍摄时设一个主运镜，multi-shot 时每个内部镜头各设一个主运镜。检查引用与连线后再创建下一段。人物、场景和道具基础锚点可以先批量创建。`,
      '图片节点局部提示词只定义画面是什么（角色、场景、本镜构图、光线）；视频节点局部提示词只定义画面怎么动（动作、本镜运镜、时序与连续性限制）。最终编译提示词会分别继承共享视觉规则与镜头语言，不要在原始提示词中复写，也不要让二者互相发明新画风或新机位。已有用户人物素材先连对应穿搭锚点；没有人物素材时才先连人物三视图。每个视频默认只使用 1–3 张、最多 4 张图片；直接引用节点必须只有一个选定输出。关键帧存在时不要把其场景、构图和道具制作来源再次扇入视频。',
      '每次新建图片都亲自选择具体 size 与 resolution；每次新建视频都选择 provider、对应模型/配置、aspectRatio、resolution 与符合剪辑节奏的 durationSeconds。视频支持 5–15 秒：短反应/插入镜头通常 5–6 秒，普通单动作 6–8 秒，双节拍互动 8–11 秒，12–15 秒只给确实需要完整长动作链的镜头；禁止统一写成 15 秒。竖屏短剧通常选择 9:16，但以用户目标为准。',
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
        instruction: `先按 productionPlan 路由调用专业任务工具；每次调用由应用层启动一个隔离只读专家并只返回经 Schema 校验的 Artifact 或 Review ID，不要再调用原生 spawnAgent。通过 Review 和 adoption 后，用 ${runtimeType === 'responses' ? 'canvas_commit_production_plan' : 'canvas.commitProductionPlan'} 先 preview、再 commit。不要手写节点、连线、Provider 编号或 H3 绑定，也不要运行生成节点。`,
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
        ? '一个完整的剧本/MV概览，并用 production 上下文保存项目常量与当前场景常量；保留用户引用资产。已有 asset.reference 足以固定人物身份时直接作为身份来源，不重复生成基础人物三视图；按需生成场景穿搭三视图。简单场景一个锚点，复杂场景按空间区域、关键交互区或状态变化使用多个锚点；为跨镜复用、推动情节、手持交互、状态变化或特写物件建立 prop.turnaround，状态变化道具同时定义状态 0/1。再逐段建立 generate.video，只有精确构图、匹配剪辑、复杂遮挡或起始空间关系确需锁定时才附带 generate.image 关键帧；动作、走位或运镜主导的片段默认无关键帧。每个视频默认只消费 1–3 张、最多 4 张实际图片，直接参考节点只能有一个选定输出；关键帧存在时不重复接入它已经承载的场景、构图和道具制作来源。非 style 参考不得改变画风；在提示词中完整 @ 绑定实际直连媒体，并按 Provider 实际素材输入顺序使用 MiniMax H3 的 Subject/Picture/Video/Audio 语义。各视频按节奏使用不同 durationSeconds，禁止统一拉满 15 秒。组只在多个节点共享变量时使用，分析阶段留在对话中。'
        : '按用户目标创建最小可执行画布。',
      referencedNodes,
      snapshot: context,
      supportedNodeTypes: ['input.text', 'asset.reference', 'optimize.prompt', 'generate.text', 'generate.image', 'skill.prompt', 'generate.video', 'output'],
      instruction: `先用简短 Markdown 告诉用户当前计划并遵守 storyWorkflowPolicy。由你决定子任务拆分、亲自编写每个委派提示词并综合子 Agent 的事实输出。存在会改变结构、视觉风格或镜头语言的歧义时使用 ${askToolName} 逐轮对齐；用户已明确时不要重复询问。分析阶段只出现在对话中；画布只保留最终生产节点。先读取 production 上下文，把跨场景常量写 project、当前场景常量写 scene；多个节点共享的变量才写 group，单节点差异写 node，绝不把继承常量复制进节点原始提示词。非 style 参考只继承内容事实，不继承原图画风。生产视频先完成资产清单并建立人物、场景以及跨镜复用/情节驱动/手持交互/状态变化/特写道具锚点；状态变化道具写清状态 0/1。之后一次只创建一个生成片段，每段明确 locationId、实际 characterIds、初始调度、连续时间节拍和稳定终态；连续片段只设一个主运镜，multi-shot 则为每个内部镜头分别设置一个主运镜。逐段判断关键帧必要性：动作、走位或运镜主导时默认无关键帧，直接连接最少锚点；只有精确构图、匹配剪辑、复杂遮挡或起始空间关系确需锁定时才创建 shot.keyframe。视频默认只用 1–3 张、最多 4 张实际图片，每个直接参考节点只能提供一个选定输出；关键帧存在时不重复连接它已经承载的场景、构图和道具制作来源。每个 generate.video 的 config.content 保存完整 @ 节点绑定，每个 token 与其全部标签写在同一行，并写出与 Provider 实际素材输入顺序一致的 MiniMax H3 <Subject N>/<Picture N>/<Video N>/<Audio N> 引用；H3 六段镜头与动作结构使用英文、对白保留原语言。使用 AutoDL 时只从 snapshot.autoDl.models 选择 id，合法标识已经提供，不向用户索取内部模型标识。没有实际 audio 输入时不得要求延续指定音乐母版，音乐留给后期。durationSeconds 按节奏在 5–15 秒内变化，禁止短于 5 秒或统一写成 15 秒。generate.image 只保存 GPT Image 2 结构和 @ 节点职责，严禁写入 H3 标签。新增节点使用 ${createToolName}；显式边遗漏时服务端会按 token/mentions 自动补齐，但仍须表达准确引用。随后一边播报一边渐进修改当前场景，不创建、切换、复制或删除场景，也不运行节点。完成后总结结果并调用 ${this.finishToolName(runtimeType)}。`,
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
        productionPlan: this.productionPlanPromptSummary(productionPlan),
        referencedNodes,
        instruction: '只处理本次新增要求。先读取当前计划状态；若要求实质改变制片事实，旧 Artifact 会失效，应重新调度受影响角色、Review、adopt、preview 和 commit。不得使用低层画布写入或运行生成节点。',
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
      instruction: '只执行这里列出的角色，并按 STORY_EDITOR → CONTINUITY_DESIGNER/EDITOR → CINEMATOGRAPHER → PROMPT_AUTHOR → CRITIC 的依赖顺序推进。CONTINUITY_DESIGNER 与 EDITOR 逻辑上可并行，但 production.prepareAssignment 当前是同步调用，必须依次执行且不得向用户宣称正在并行。每次调用只指定角色；应用层自动选取该角色所需的已采纳 Artifact，并完成隔离专家运行与 Schema 校验。不得手工接线依赖或使用原生协作工具。同一角色失败后最多由同一服务端依赖集重试一次；不得用新 assignment 绕过重试上限，稳定运行时错误应停止并提出一个阻塞问题。',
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
