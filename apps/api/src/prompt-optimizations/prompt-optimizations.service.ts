import { resolveVideoInputSources } from '../worker/video-inputs.js';
import { HttpStatus, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { canvasGraphSchema, videoDimensions, type OptimizeVideoPromptInput, type PromptOptimizerTarget, type TextProviderKind } from '@uvb/contracts';
import { uniq } from 'lodash-es';
import { DomainError } from '../common/domain-error.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { TextProviderService } from '../providers/text-provider.service.js';
import {
  buildMinimaxH3SystemPrompt,
  buildPromptReferenceManifest,
  cleanFinalPrompt,
  minimaxH3ReferenceBindingIssues,
  normalizeMinimaxH3ReferenceTags,
  removeUnknownCanvasReferenceTokens,
  stripCanvasReferenceTokens,
  type PromptOptimizerVideoConstraints,
  type PromptReferenceManifestItem,
  type PromptReferenceMode,
} from '../worker/prompt-optimizer.js';

function assetIdsFromOutput(output: Prisma.JsonValue | null): string[] {
  if (!output || typeof output !== 'object' || Array.isArray(output) || !('assetIds' in output) || !Array.isArray(output.assetIds)) return [];
  return output.assetIds.filter((id): id is string => typeof id === 'string');
}

function textFromOutput(output: Prisma.JsonValue | null): string {
  if (!output || typeof output !== 'object' || Array.isArray(output) || !('text' in output) || typeof output.text !== 'string') return '';
  return output.text.trim();
}

@Injectable()
export class PromptOptimizationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly textProviders: TextProviderService,
  ) {}

  async optimize(input: {
    userId: string;
    textProviderConfigId: string;
    textModelId: string;
    targetModel: PromptOptimizerTarget;
    prompt: string;
    references: PromptReferenceManifestItem[];
    constraints?: PromptOptimizerVideoConstraints;
    referenceMode?: PromptReferenceMode;
    onSubmitting?: (provider: TextProviderKind) => Promise<void>;
  }) {
    const systemPrompt = buildMinimaxH3SystemPrompt(input.references, input.constraints, input.referenceMode ? { referenceMode: input.referenceMode } : {});
    const result = await this.textProviders.generate({
      userId: input.userId,
      configId: input.textProviderConfigId,
      model: input.textModelId,
      prompt: input.prompt,
      systemPrompt,
      ...(input.onSubmitting ? { onSubmitting: input.onSubmitting } : {}),
    });
    const cleaned = removeUnknownCanvasReferenceTokens(cleanFinalPrompt(result.text), input.references).trim();
    const text = input.targetModel === 'minimax-h3'
      ? normalizeMinimaxH3ReferenceTags(cleaned, input.references)
      : cleaned;
    if (!text) throw new DomainError('TEXT_PROVIDER_EMPTY_RESULT', '生文服务未返回最终提示词', HttpStatus.BAD_GATEWAY);
    if (input.targetModel === 'minimax-h3') {
      const bindingIssues = minimaxH3ReferenceBindingIssues(text, input.references);
      if (bindingIssues.length) {
        throw new DomainError(
          'MINIMAX_H3_REFERENCE_BINDING_INVALID',
          `生文服务返回的 MiniMax H3 参考绑定与实际媒体槽位不一致：${bindingIssues.slice(0, 8).join('；')}`,
          HttpStatus.BAD_GATEWAY,
        );
      }
    }
    return { text, providerText: stripCanvasReferenceTokens(text), provider: result.provider };
  }

  async optimizeVideoPrompt(userId: string, input: OptimizeVideoPromptInput) {
    const canvas = await this.prisma.canvas.findFirst({
      where: {
        ...(input.canvasId ? { id: input.canvasId } : {}),
        projectId: input.projectId,
        deletedAt: null,
        project: { userId, deletedAt: null },
      },
      select: { id: true, revision: true, graph: true },
    });
    if (!canvas) throw new DomainError('PROJECT_NOT_FOUND', '项目或画布不存在', HttpStatus.NOT_FOUND);
    if (canvas.revision !== input.canvasRevision) throw new DomainError('CANVAS_REVISION_CONFLICT', '画布仍在保存，请稍后重试优化', HttpStatus.CONFLICT);
    const parsed = canvasGraphSchema.safeParse(canvas.graph);
    if (!parsed.success) throw new DomainError('INVALID_CANVAS', '画布数据不合法', HttpStatus.UNPROCESSABLE_ENTITY);
    const graph = parsed.data;
    const target = graph.nodes.find((node) => node.id === input.nodeId);
    if (!target || target.type !== 'generate.video') throw new DomainError('VIDEO_NODE_NOT_FOUND', '视频生成节点不存在', HttpStatus.NOT_FOUND);

    const ancestorIds = new Set<string>();
    const visit = (targetId: string) => {
      for (const edge of graph.edges.filter((candidate) => candidate.target === targetId)) {
        if (ancestorIds.has(edge.source)) continue;
        ancestorIds.add(edge.source);
        visit(edge.source);
      }
    };
    visit(target.id);
    const ancestors = graph.nodes.filter((node) => ancestorIds.has(node.id));
    const recentRuns = ancestorIds.size ? await this.prisma.nodeRun.findMany({
      where: { nodeId: { in: [...ancestorIds] }, status: 'SUCCEEDED', run: { userId, projectId: input.projectId, canvasId: canvas.id } },
      select: { nodeId: true, output: true },
      orderBy: [{ finishedAt: 'desc' }, { createdAt: 'desc' }],
      take: Math.max(50, ancestorIds.size * 10),
    }) : [];
    const latestOutput = new Map<string, Prisma.JsonValue | null>();
    for (const run of recentRuns) if (!latestOutput.has(run.nodeId)) latestOutput.set(run.nodeId, run.output);

    const staticAssetIds = ancestors.flatMap((node) => node.type === 'asset.reference' ? node.config.assetIds : []);
    const outputAssetIds = recentRuns.flatMap((run) => assetIdsFromOutput(run.output));
    const assetIds = uniq([...staticAssetIds, ...outputAssetIds]);
    const assets = assetIds.length ? await this.prisma.asset.findMany({
      where: { id: { in: assetIds }, userId, status: 'READY', deletedAt: null },
      select: { id: true, kind: true },
    }) : [];
    const kindByAssetId = new Map(assets.map((asset) => [asset.id, asset.kind]));
    const kindMap = { IMAGE: 'image', VIDEO: 'video', AUDIO: 'audio' } as const;
    const resolvedSources = resolveVideoInputSources(target.id, input.content.template, graph, ancestors.map((node) => ({ nodeId: node.id, output: latestOutput.get(node.id) ?? null })));
    const sources = resolvedSources.map((source) => {
      const ids = source.assetIds;
      const media = ids.flatMap((assetId) => {
        const kind = kindByAssetId.get(assetId);
        return kind ? [{ assetId, kind: kindMap[kind] }] : [];
      });
      return {
        nodeId: source.nodeId,
        mediaKinds: uniq(media.map((item) => item.kind)),
        media,
      };
    });
    const references = buildPromptReferenceManifest(graph, target.id, sources);
    const upstreamText = ancestors.map((node) => {
      const generated = textFromOutput(latestOutput.get(node.id) ?? null);
      if (generated) return generated;
      if (node.type === 'input.text') return node.config.content?.template ?? node.config.text;
      return '';
    }).filter(Boolean).join('\n\n');
    const prompt = upstreamText ? `${input.content.template}\n\n上游输入：\n${upstreamText}` : input.content.template;
    const dimensions = videoDimensions(target.config.aspectRatio, target.config.resolution);
    const result = await this.optimize({
      userId,
      textProviderConfigId: input.textProviderConfigId,
      textModelId: input.textModelId,
      targetModel: input.targetModel,
      prompt,
      references,
      constraints: {
        durationSeconds: target.config.durationSeconds,
        aspectRatio: target.config.aspectRatio,
        resolution: target.config.resolution,
        ...dimensions,
      },
      referenceMode: target.config.provider === 'comfyui' || target.config.provider === 'autodl' ? 'omni-reference' : 'frame-aware',
    });
    return { text: result.text, providerText: result.providerText };
  }
}
