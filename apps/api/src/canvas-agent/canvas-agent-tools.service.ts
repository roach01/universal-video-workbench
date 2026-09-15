import { HttpStatus, Injectable } from '@nestjs/common';
import {
  canvasApplyInputSchema, canvasContentFromNode, canvasNodeParameterSchema, editableNodeParameters,
  editableNodeTypes, defaultCanvasNodeConfig, validateRunnableGraph,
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

const inspectSchema = z.object({ nodeIds: z.array(z.string().min(1)).max(500).optional() }).strict();
const capabilitiesSchema = z.object({ nodeTypes: z.array(z.enum(editableNodeTypes)).optional() }).strict();
const assetSchema = z.object({ assetId: z.string().min(1) }).strict();
const specs = [
  { name: 'canvas_inspect', description: '读取当前画布版本、所有节点摘要、选中节点及指定节点的详细正文和上游引用。首次修改前必须读取；冲突后重新读取。nodeIds 省略时详读用户选中的节点。', schema: inspectSchema },
  { name: 'canvas_capabilities', description: '查询当前节点类型的可编辑 parameters、默认值以及可用生成服务/模型 ID。配置参数前先查询。缺少生成配置允许保留草稿。', schema: capabilitiesSchema },
  { name: 'canvas_inspect_asset', description: '查看当前画布已引用或已生成的素材；返回现有描述、媒体信息，支持视觉时提供图片。不能触发生成。', schema: assetSchema },
  { name: 'canvas_apply', description: '按读取的 baseRevision 原子提交 operations。操作按数组顺序执行；node.create.ref 是本批临时别名，后续操作可以引用。正文用 content 的 text/reference 项；parameters 只能使用 capabilities 中的可编辑字段。node.update 省略字段保留原值，unsetParameters 明确清空可选参数。edge.connect 同时可更新 referenceRole。位置为画布绝对坐标。canvas.layout 默认只整理本批新节点，整理已有节点必须指定 nodeIds。成功返回真实 ID 映射与增量修改；后续调用使用真实 ID。问题待答或团队停止时不能修改。', schema: canvasApplyInputSchema },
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
        this.prisma.skill.findMany({ where: { userId: context.userId, enabled: true }, select: { id: true, name: true, versions: { select: { id: true, version: true }, orderBy: { createdAt: 'desc' }, take: 1 } } }),
      ]);
      result = {
        nodes: (input.nodeTypes ?? editableNodeTypes).map(type => ({ type, parameters: z.toJSONSchema(canvasNodeParameterSchema(type, editableNodeParameters[type])), defaults: defaultCanvasNodeConfig(type, defaults) })),
        textProviders: text.map(config => ({ id: config.id, name: config.name, models: config.models })),
        imageProviders: image.filter(config => config.enabled).map(config => ({ id: config.id, name: config.name, models: config.models })),
        comfyUiConfigs: comfy, autoDlEnabled: autoDl?.enabled ?? false, skills,
      };
    } else if (name === 'canvas_inspect_asset') {
      const input = assetSchema.parse(args);
      const reference = await this.prisma.asset.findFirst({
        where: { id: input.assetId, userId: context.userId, deletedAt: null, status: 'READY' },
      });
      const canvas = await this.canvas.getById(context.userId, context.projectId, context.canvasId);
      const onGraph = canvas.graph.nodes.some(node => (node.type === 'asset.reference' && node.config.assetIds.includes(input.assetId))
        || (node.type === 'generate.image' && node.config.imageAssetIds.includes(input.assetId))
        || node.coverAssetId === input.assetId
        || (node.type === 'generate.video' && node.config.audioSlice?.assetId === input.assetId)
        || node.resultSnapshot?.artifacts.some(artifact => artifact.assetId === input.assetId));
      const generated = reference && await this.prisma.artifact.findFirst({ where: { assetId: input.assetId, nodeRun: { run: { canvasId: context.canvasId, userId: context.userId } } }, select: { id: true } });
      if (!reference || (!onGraph && !generated)) throw new DomainError('CANVAS_ASSET_NOT_FOUND', '素材不在当前画布中', HttpStatus.NOT_FOUND);
      const signed = await this.assets.resolveReferences(context.userId, [input.assetId]);
      const item = signed.items[0];
      result = item;
      if (context.supportsVision && reference.kind === 'IMAGE' && item) {
        const media = await this.assets.createProviderReference(context.userId, input.assetId);
        return { success: true, contentItems: [{ type: 'inputText', text: JSON.stringify(item) }, { type: 'inputImage', imageUrl: media }] };
      }
    } else throw new DomainError('CANVAS_TOOL_NOT_FOUND', '未知画布工具：' + name);
    return { success: true, contentItems: [{ type: 'inputText', text: JSON.stringify(result) }] };
  }
}
