import { HttpStatus, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { CanvasGraph, SaveCanvasInput } from '@uvb/contracts';
import { uniq } from 'lodash-es';
import { DomainError } from '../common/domain-error.js';
import { PrismaService } from '../prisma/prisma.service.js';

@Injectable()
export class CanvasService {
  constructor(private readonly prisma: PrismaService) {}

  async get(userId: string, projectId: string) {
    const canvas = await this.prisma.canvas.findFirst({
      where: { projectId, project: { userId, deletedAt: null } },
    });
    if (!canvas) throw new DomainError('CANVAS_NOT_FOUND', '画布不存在', HttpStatus.NOT_FOUND);
    return this.toDto(canvas);
  }

  async save(userId: string, projectId: string, input: SaveCanvasInput) {
    const canvas = await this.prisma.canvas.findFirst({
      where: { projectId, project: { userId, deletedAt: null } },
      select: { id: true, revision: true },
    });
    if (!canvas) throw new DomainError('CANVAS_NOT_FOUND', '画布不存在', HttpStatus.NOT_FOUND);

    const references = this.assetReferences(input.graph);
    const assetIds = uniq(references.map((reference) => reference.assetId));
    if (assetIds.length) {
      const assets = await this.prisma.asset.findMany({ where: { id: { in: assetIds }, userId, status: 'READY', deletedAt: null }, select: { id: true, kind: true } });
      if (assets.length !== assetIds.length) throw new DomainError('INVALID_ASSET_REFERENCE', '画布引用了不存在或未就绪的素材');
      const imageIds = new Set(input.graph.nodes.filter((node) => node.type === 'generate.image').flatMap((node) => node.config.imageAssetIds));
      if (assets.some((asset) => imageIds.has(asset.id) && asset.kind !== 'IMAGE')) throw new DomainError('INVALID_IMAGE_REFERENCE', '生图节点只能引用图片素材');
    }

    return this.prisma.$transaction(async (transaction) => {
      const agentLock = await transaction.agentProjectLock.findUnique({ where: { projectId } });
      if (agentLock) throw new DomainError('AGENT_SESSION_ACTIVE', 'Agent 正在编排该画布，请先停止 Agent', HttpStatus.CONFLICT);
      const claimed = await transaction.canvas.updateMany({
        where: { id: canvas.id, revision: input.revision },
        data: { graph: input.graph as Prisma.InputJsonValue, revision: { increment: 1 } },
      });
      if (claimed.count !== 1) {
        throw new DomainError('CANVAS_REVISION_CONFLICT', '画布已被其他修改更新，请刷新后重试', HttpStatus.CONFLICT, { expectedRevision: input.revision });
      }
      await transaction.assetReference.deleteMany({ where: { canvasId: canvas.id } });
      if (references.length) {
        await transaction.assetReference.createMany({ data: references.map((reference) => ({ ...reference, canvasId: canvas.id })) });
      }
      const updated = await transaction.canvas.findUniqueOrThrow({ where: { id: canvas.id } });
      return this.toDto(updated);
    });
  }

  private assetReferences(graph: CanvasGraph): Array<{ assetId: string; nodeId: string }> {
    return graph.nodes.flatMap((node) => {
      const configured = node.type === 'asset.reference' ? node.config.assetIds
        : node.type === 'generate.image' ? node.config.imageAssetIds
          : [];
      const resultAssets = node.resultSnapshot?.artifacts.flatMap((artifact) => artifact.assetId ? [artifact.assetId] : []) ?? [];
      return uniq([...configured, ...resultAssets]).map((assetId) => ({ assetId, nodeId: node.id }));
    });
  }

  private toDto(canvas: { id: string; projectId: string; revision: number; graph: unknown; updatedAt: Date }) {
    return { id: canvas.id, projectId: canvas.projectId, revision: canvas.revision, graph: canvas.graph, updatedAt: canvas.updatedAt.toISOString() };
  }
}
