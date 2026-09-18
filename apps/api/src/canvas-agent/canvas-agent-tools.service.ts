import { HttpStatus, Injectable } from '@nestjs/common';
import {
  canvasApplyInputSchema, canvasContentFromNode, canvasNodeParameterSchema, editableNodeParameters,
  editableNodeTypes, defaultCanvasNodeConfig, validateRunnableGraph, AUTO_DL_MODEL_CAPABILITIES, AUTO_DL_DEFAULT_MODEL,
} from '@uvb/contracts';
import { z } from 'zod';
import { createHash } from 'node:crypto';
import { AssetsService } from '../assets/assets.service.js';
import { DomainError } from '../common/domain-error.js';
import type { DynamicToolSpec } from '../codex/generated/v2/DynamicToolSpec.js';
import type { JsonValue } from '../codex/generated/serde_json/JsonValue.js';
import type { DynamicToolCallResponse } from '../codex/generated/v2/DynamicToolCallResponse.js';
import { GenerationDefaultsService } from '../generation-defaults/generation-defaults.service.js';
import { ImageProviderConfigsService } from '../image-provider-configs/image-provider-configs.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { CanvasService } from '../projects/canvas.service.js';
import { TextProviderConfigsService } from '../text-provider-configs/text-provider-configs.service.js';
import { MINIMAX_H3_SYSTEM_SKILL, SYSTEM_SKILLS } from '../skills/system-skills.js';
import { MusicLookupService, songSearchSchema, songLyricsSchema, songCanvasSchema } from './music-lookup.service.js';
import { MusicCanvasService } from './music-canvas.service.js';
import { AUDIO_ANALYSIS_MAX_MS, audioAnalysisSchema, CanvasAudioService } from './canvas-audio.service.js';

const inspectSchema = z.object({ nodeIds: z.array(z.string().min(1)).max(500).optional() }).strict();
const capabilitiesSchema = z.object({ nodeTypes: z.array(z.enum(editableNodeTypes)).optional(), guide: z.literal('minimax-h3').optional() }).strict();
const assetSchema = z.object({ assetId: z.string().min(1) }).strict();
const skillReadSchema = z.object({ name: z.string().min(1), resource: z.string().min(1).optional() }).strict();
const specs = [
  { name: 'canvas_inspect', description: '读取当前画布版本、所有节点摘要、选中节点及指定节点的详细正文和上游引用。首次修改前必须读取；冲突后重新读取。nodeIds 省略时详读用户选中的节点。', schema: inspectSchema },
  { name: 'canvas_capabilities', description: '查询节点可编辑参数、默认值、可用生成服务、模型及 Skill 目录。目录仅含名称、用途和版本；用 skill_read 按需读取正文与资源。guide="minimax-h3" 保留为旧版 H3 指南入口。缺少生成配置可保留草稿。', schema: capabilitiesSchema },
  { name: 'canvas_inspect_asset', description: '查看当前画布已引用或已生成的素材；返回现有描述、媒体信息，支持视觉时提供图片。音频仅返回元数据，实际听取音频必须用 canvas_analyze_audio。不能触发生成。', schema: assetSchema },
  { name: 'canvas_analyze_audio', description: '实际读取当前画布音频，通过已配置的音频理解模型分析对白、歌词、音乐、音效、节奏和情绪。只读，不创建素材或运行节点。先用 canvas_inspect 获取 assetId；可传 question 指定重点、startMs/endMs 指定原音频选区，单次最多 120 秒；未指定 endMs 时自动截取最多 120 秒，并返回 nextStartMs 和覆盖范围。长音频须分段听完再总结，不能将片段当作全曲。时间戳和 BPM 为模型估计。可同时指定 textProviderConfigId/textModelId，默认优先使用支持音频的默认生文模型，否则选已勾选音频输入的模型。缺少配置时如实说明，不猜测。', schema: audioAnalysisSchema },
  { name: 'canvas_apply', description: '按读取的 baseRevision 原子提交 operations。操作按数组顺序执行；node.create.ref 是本批临时别名，后续操作可以引用。content 按数组顺序拼成正文：在人物、场景、道具等实际使用处交替写 text/reference，不能把全部引用作为附件堆在正文末尾。reference 会在当前位置显示为 @，文本来源在运行时就地展开。仅需上游依赖用 edge.connect，不追加正文引用；它也可更新 referenceRole。parameters 只能使用 capabilities 中的可编辑字段。node.update 省略字段保留原值，unsetParameters 明确清空可选参数。位置为画布绝对坐标。canvas.layout 默认只整理本批新节点，整理已有节点必须指定 nodeIds。成功返回真实 ID 映射与增量修改；后续调用使用真实 ID。问题待答或团队停止时不能修改。', schema: canvasApplyInputSchema },
  { name: 'music_search', description: '根据歌名、歌手、专辑或关键词查询歌曲及歌词版本。已知歌名时用 title 和 artist/album 精确筛选，优先于 query；否则用 query 搜索。返回真实 recordId、时长与歌词可用性；核对录音版本后用 music_lyrics 读取。搜索的是歌曲元数据，不提供听音识曲。', schema: songSearchSchema },
  { name: 'music_lyrics', description: '只读查询已核实 recordId 的歌词与 LRC 时间标签，不修改画布。用于歌曲内容分析；时间标签不是音频节拍。制作 MV 等任务需要保存歌曲素材时使用 music_add_to_canvas。', schema: songLyricsSchema },
  { name: 'music_add_to_canvas', description: '把已确认 recordId 的歌曲素材加入当前画布：保存歌词/LRC与来源，复用匹配音频或尝试下载同歌手、同歌名、同时长的完整录音；可指定 audioAssetId 或 audioUrl。获取不到音频时保留待导入节点并说明原因。重复调用复用节点，不覆盖用户编辑。返回真实节点 ID、增量修改和缺失状态。仅在用户的画布创作任务需要这些素材时调用，纯查询不调用；问题待答或团队停止时不能修改。', schema: songCanvasSchema },
  { name: 'skill_read', description: '按名称读取当前任务需要的内置或已启用 Skill。省略 resource 只返回正文和资源路径；提供返回的 resource 路径只读取该资源。只读，不执行 Skill、不修改画布。名称与用途见基础指令及 canvas_capabilities.skills。', schema: skillReadSchema },
];
export function canvasAgentToolDefinitions(): DynamicToolSpec[] {
  return specs.map(spec => ({ type: 'function', name: spec.name, description: spec.description, inputSchema: z.toJSONSchema(spec.schema) as JsonValue }));
}
export interface CanvasAgentToolContext {
  userId: string; projectId: string; canvasId: string; sessionId: string; epoch: number;
  threadId: string; callId: string; selectedNodeIds: string[]; supportsVision: boolean;
}

@Injectable()
export class CanvasAgentToolsService {
  constructor(
    private readonly canvas: CanvasService, private readonly prisma: PrismaService,
    private readonly assets: AssetsService, private readonly defaults: GenerationDefaultsService,
    private readonly textProviders: TextProviderConfigsService, private readonly imageProviders: ImageProviderConfigsService,
    private readonly music: MusicLookupService,
    private readonly musicCanvas: MusicCanvasService,
    private readonly audio: CanvasAudioService,
  ) {}

  async call(name: string, args: unknown, context: CanvasAgentToolContext): Promise<DynamicToolCallResponse> {
    let result: unknown;
    if (name === 'canvas_apply') {
      const input = canvasApplyInputSchema.parse(args);
      const requestId = createHash('sha256').update(context.sessionId + ':' + context.epoch + ':' + context.threadId + ':' + context.callId).digest('hex');
      result = await this.canvas.applyOperations(context.userId, context.projectId, context.canvasId, { ...input, requestId }, context);
    } else if (name === 'canvas_inspect') {
      const input = inspectSchema.parse(args);
      const value = await this.canvas.getById(context.userId, context.projectId, context.canvasId);
      const detailed = new Set(input.nodeIds ?? context.selectedNodeIds);
      const runtimes = await this.prisma.nodeRun.findMany({
        where: { run: { canvasId: context.canvasId, userId: context.userId } },
        orderBy: { updatedAt: 'desc' }, take: 500, include: { artifacts: true },
      });
      const byNode = new Map<string, typeof runtimes[number]>();
      for (const runtime of runtimes) if (!byNode.has(runtime.nodeId)) byNode.set(runtime.nodeId, runtime);
      result = {
        revision: value.revision, name: value.name, selectedNodeIds: context.selectedNodeIds,
        groups: value.graph.groups?.map(({ id, name, position, width, height }) => ({ id, name, position, width, height })),
        edges: value.graph.edges,
        nodes: value.graph.nodes.map(node => {
          const runtime = byNode.get(node.id);
          return {
            id: node.id, type: node.type, name: node.name, position: node.position, groupId: node.groupId,
            summary: canvasContentFromNode(node).map(part => part.type === 'text' ? part.text : '@' + part.nodeId).join('').slice(0, 180),
            assetIds: [...new Set([
              ...(node.type === 'asset.reference' ? node.config.assetIds : []),
              ...(node.type === 'generate.image' ? node.config.imageAssetIds : []),
              ...(node.coverAssetId ? [node.coverAssetId] : []),
              ...(node.type === 'generate.video' && node.config.audioSlice ? [node.config.audioSlice.assetId] : []),
              ...(node.resultSnapshot?.artifacts.flatMap(artifact => artifact.assetId ? [artifact.assetId] : []) ?? []),
              ...(runtime?.artifacts.flatMap(artifact => artifact.assetId ? [artifact.assetId] : []) ?? []),
            ])],
            ...(detailed.has(node.id) ? {
              content: canvasContentFromNode(node),
              parameters: Object.fromEntries(editableNodeParameters[node.type].filter(key => key in node.config).map(key => [key, (node.config as Record<string, unknown>)[key]])),
              artifacts: runtime?.artifacts.map(artifact => ({ id: artifact.id, kind: artifact.kind, assetId: artifact.assetId, text: artifact.textContent?.slice(0, 20_000) })),
            } : {}),
          };
        }),
        diagnostics: validateRunnableGraph(value.graph).errors,
      };
    } else if (name === 'canvas_capabilities') {
      const input = capabilitiesSchema.parse(args);
      const [defaults, text, image, comfy, autoDl, skills] = await Promise.all([
        this.defaults.get(context.userId), this.textProviders.list(context.userId), this.imageProviders.list(),
        this.prisma.comfyUiConfig.findMany({ where: { userId: context.userId }, select: { id: true, name: true } }),
        this.prisma.autoDlConfig.findUnique({ where: { userId: context.userId }, select: { enabled: true } }),
        this.prisma.skill.findMany({ where: { userId: context.userId, enabled: true }, select: { id: true, name: true, description: true, versions: { select: { id: true, version: true }, orderBy: { createdAt: 'desc' }, take: 1 } } }),
      ]);
      result = {
        nodes: (input.nodeTypes ?? editableNodeTypes).map(type => ({ type, parameters: z.toJSONSchema(canvasNodeParameterSchema(type, editableNodeParameters[type])), defaults: defaultCanvasNodeConfig(type, defaults) })),
        textProviders: text.map(config => ({ id: config.id, name: config.name, models: config.models })),
        audioAnalysis: { tool: 'canvas_analyze_audio', maxDurationMs: AUDIO_ANALYSIS_MAX_MS,
          models: text.flatMap(config => config.models.filter(model => model.supportsAudio).map(model => ({ textProviderConfigId: config.id, textModelId: model.id }))) },
        imageProviders: image.filter(config => config.enabled).map(config => ({ id: config.id, name: config.name, models: config.models })),
        comfyUiConfigs: comfy, autoDlEnabled: autoDl?.enabled ?? false,
        skills: [
          ...SYSTEM_SKILLS.map(skill => ({ id: skill.id, name: skill.name, description: skill.description, versions: [{ id: skill.version.id, version: skill.version.version }] })),
          ...skills.filter(skill => !SYSTEM_SKILLS.some(system => system.name.toLowerCase() === skill.name.toLowerCase())),
        ],
        video: { autoDlModels: AUTO_DL_MODEL_CAPABILITIES, preferred: autoDl?.enabled ? { provider: 'autodl', autoDlModel: AUTO_DL_DEFAULT_MODEL, resolution: '768p' } : null,
          promptSkill: { name: MINIMAX_H3_SYSTEM_SKILL.name, version: MINIMAX_H3_SYSTEM_SKILL.version.version, guide: 'minimax-h3' } },
        ...(input.guide ? { promptGuidance: MINIMAX_H3_SYSTEM_SKILL.version } : {}),
      };
    } else if (name === 'skill_read') {
      const input = skillReadSchema.parse(args);
      const system = SYSTEM_SKILLS.find(skill => skill.name === input.name);
      const installed = system ? undefined : await this.prisma.skill.findFirst({
        where: { userId: context.userId, name: input.name, enabled: true },
        include: { versions: { orderBy: { createdAt: 'desc' }, take: 1 } },
      });
      const version = system?.version ?? installed?.versions[0];
      if (!version) throw new DomainError('SKILL_NOT_FOUND', 'Skill 不存在或未启用：' + input.name, HttpStatus.NOT_FOUND);
      const resources = Object.fromEntries(Object.entries(version.resources ?? {}).filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
      if (input.resource && !Object.hasOwn(resources, input.resource)) throw new DomainError('SKILL_RESOURCE_NOT_FOUND', 'Skill 中没有该资源：' + input.resource, HttpStatus.NOT_FOUND);
      result = input.resource
        ? { name: input.name, version: version.version, resource: input.resource, content: resources[input.resource] }
        : { name: input.name, version: version.version, instructions: version.promptTemplate, resources: Object.keys(resources) };
    } else if (name === 'canvas_analyze_audio') {
      const input = audioAnalysisSchema.parse(args);
      await this.requireCanvasAsset(input.assetId, context);
      result = await this.audio.analyze(context.userId, input);
    } else if (name === 'canvas_inspect_asset') {
      const input = assetSchema.parse(args);
      const reference = await this.requireCanvasAsset(input.assetId, context);
      const signed = await this.assets.resolveReferences(context.userId, [input.assetId]);
      const item = signed.items[0];
      result = reference.kind === 'AUDIO' ? { ...item, audioContent: '尚未听取音频；调用 canvas_analyze_audio 分析实际内容。' } : item;
      if (context.supportsVision && reference.kind === 'IMAGE' && item) {
        const media = await this.assets.createProviderReference(context.userId, input.assetId);
        return { success: true, contentItems: [{ type: 'inputText', text: JSON.stringify(item) }, { type: 'inputImage', imageUrl: media }] };
      }
    } else if (name === 'music_search') result = await this.music.search(songSearchSchema.parse(args));
    else if (name === 'music_lyrics') result = await this.music.lyrics(songLyricsSchema.parse(args).recordId);
    else if (name === 'music_add_to_canvas') result = await this.musicCanvas.add(songCanvasSchema.parse(args), context);
    else throw new DomainError('CANVAS_TOOL_NOT_FOUND', '未知画布工具：' + name);
    return { success: true, contentItems: [{ type: 'inputText', text: JSON.stringify(result) }] };
  }

  private async requireCanvasAsset(assetId: string, context: CanvasAgentToolContext) {
    const reference = await this.prisma.asset.findFirst({
      where: { id: assetId, userId: context.userId, deletedAt: null, status: 'READY' },
    });
    const canvas = await this.canvas.getById(context.userId, context.projectId, context.canvasId);
    const onGraph = canvas.graph.nodes.some(node => (node.type === 'asset.reference' && node.config.assetIds.includes(assetId))
      || (node.type === 'generate.image' && node.config.imageAssetIds.includes(assetId))
      || node.coverAssetId === assetId
      || (node.type === 'generate.video' && node.config.audioSlice?.assetId === assetId)
      || node.resultSnapshot?.artifacts.some(artifact => artifact.assetId === assetId));
    const generated = reference && await this.prisma.artifact.findFirst({ where: { assetId, nodeRun: { run: { canvasId: context.canvasId, userId: context.userId } } }, select: { id: true } });
    if (!reference || (!onGraph && !generated)) throw new DomainError('CANVAS_ASSET_NOT_FOUND', '素材不在当前画布中', HttpStatus.NOT_FOUND);
    return reference;
  }
}
