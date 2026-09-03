import { HttpStatus, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  canvasGraphSchema,
  duplicateCanvasGraph,
  normalizeSceneProductionContext,
  sceneProductionContextSchema,
  type CanvasDto,
  type CanvasGraph,
  type CreateCanvasInput,
  type DuplicateCanvasInput,
  type SaveCanvasInput,
  type UpdateCanvasSettingsInput,
} from '@uvb/contracts';
import { uniq } from 'lodash-es';
import { DomainError } from '../common/domain-error.js';
import { PrismaService } from '../prisma/prisma.service.js';

const emptyGraph = canvasGraphSchema.parse({ nodes: [], edges: [], groups: [], viewport: { x: 0, y: 0, zoom: 1 } });

@Injectable()
export class CanvasService {
  constructor(private readonly prisma: PrismaService) {}

  async list(userId: string, projectId: string) {
    await this.requireProject(userId, projectId);
    const canvases = await this.prisma.canvas.findMany({
      where: { projectId, deletedAt: null },
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
    });
    return canvases.map((canvas) => this.toSummaryDto(canvas));
  }

  async get(userId: string, projectId: string) {
    return this.toDto(await this.requireDefaultCanvas(userId, projectId));
  }

  async getById(userId: string, projectId: string, canvasId: string) {
    return this.toDto(await this.requireCanvas(userId, projectId, canvasId));
  }

  async create(userId: string, projectId: string, input: CreateCanvasInput) {
    await this.requireProject(userId, projectId);
    const canvas = await this.prisma.$transaction(async (transaction) => {
      await this.assertNoAgentLock(transaction, projectId);
      const last = await transaction.canvas.findFirst({
        where: { projectId },
        orderBy: { sortOrder: 'desc' },
        select: { sortOrder: true },
      });
      return transaction.canvas.create({
        data: {
          projectId,
          name: input.name,
          sortOrder: (last?.sortOrder ?? -1) + 1,
          graph: emptyGraph as Prisma.InputJsonValue,
          productionContext: sceneProductionContextSchema.parse({}) as Prisma.InputJsonValue,
        },
      });
    });
    return this.toDto(canvas);
  }

  async duplicate(userId: string, projectId: string, canvasId: string, input: DuplicateCanvasInput) {
    const source = await this.requireCanvas(userId, projectId, canvasId);
    const duplicated = duplicateCanvasGraph(canvasGraphSchema.parse(source.graph));
    const references = this.assetReferences(duplicated.graph);
    const canvas = await this.prisma.$transaction(async (transaction) => {
      await this.assertNoAgentLock(transaction, projectId);
      const last = await transaction.canvas.findFirst({ where: { projectId }, orderBy: { sortOrder: 'desc' }, select: { sortOrder: true } });
      const created = await transaction.canvas.create({
        data: {
          projectId,
          name: input.name ?? `${source.name} 副本`,
          sortOrder: (last?.sortOrder ?? -1) + 1,
          graph: duplicated.graph as Prisma.InputJsonValue,
          productionContext: (source.productionContext ?? {}) as Prisma.InputJsonValue,
        },
      });
      if (references.length) {
        await transaction.assetReference.createMany({ data: references.map((reference) => ({ ...reference, canvasId: created.id })) });
      }
      return created;
    });
    return this.toDto(canvas);
  }

  async updateSettings(userId: string, projectId: string, canvasId: string, input: UpdateCanvasSettingsInput) {
    await this.requireCanvas(userId, projectId, canvasId);
    const canvas = await this.prisma.$transaction(async (transaction) => {
      await this.assertNoAgentLock(transaction, projectId);
      const claimed = await transaction.canvas.updateMany({
        where: { id: canvasId, projectId, deletedAt: null, revision: input.revision },
        data: {
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(input.productionContext !== undefined ? { productionContext: normalizeSceneProductionContext(input.productionContext) as Prisma.InputJsonValue } : {}),
          revision: { increment: 1 },
        },
      });
      if (claimed.count !== 1) {
        throw new DomainError('CANVAS_REVISION_CONFLICT', '场景设置已被其他修改更新，请刷新后重试', HttpStatus.CONFLICT, {
          expectedRevision: input.revision,
        });
      }
      return transaction.canvas.findUniqueOrThrow({ where: { id: canvasId } });
    });
    return this.toDto(canvas);
  }

  async softDelete(userId: string, projectId: string, canvasId: string): Promise<void> {
    await this.requireCanvas(userId, projectId, canvasId);
    await this.prisma.$transaction(async (transaction) => {
      await this.assertNoAgentLock(transaction, projectId);
      const activeCount = await transaction.canvas.count({ where: { projectId, deletedAt: null } });
      if (activeCount <= 1) throw new DomainError('LAST_CANVAS_CANNOT_BE_DELETED', '项目至少需要保留一个场景', HttpStatus.CONFLICT);
      await transaction.canvas.update({ where: { id: canvasId }, data: { deletedAt: new Date() } });
    });
  }

  async save(userId: string, projectId: string, input: SaveCanvasInput): Promise<CanvasDto>;
  async save(userId: string, projectId: string, canvasId: string, input: SaveCanvasInput): Promise<CanvasDto>;
  async save(userId: string, projectId: string, canvasIdOrInput: string | SaveCanvasInput, maybeInput?: SaveCanvasInput) {
    const input = typeof canvasIdOrInput === 'string' ? maybeInput! : canvasIdOrInput;
    const canvas = typeof canvasIdOrInput === 'string'
      ? await this.requireCanvas(userId, projectId, canvasIdOrInput)
      : await this.requireDefaultCanvas(userId, projectId);
    await this.assertAssets(userId, input.graph);
    const references = this.assetReferences(input.graph);

    return this.prisma.$transaction(async (transaction) => {
      await this.assertNoAgentLock(transaction, projectId);
      const claimed = await transaction.canvas.updateMany({
        where: { id: canvas.id, projectId, deletedAt: null, revision: input.revision },
        data: { graph: input.graph as Prisma.InputJsonValue, revision: { increment: 1 } },
      });
      if (claimed.count !== 1) {
        throw new DomainError('CANVAS_REVISION_CONFLICT', '画布已被其他修改更新，请刷新后重试', HttpStatus.CONFLICT, { expectedRevision: input.revision });
      }
      await transaction.assetReference.deleteMany({ where: { canvasId: canvas.id } });
      if (references.length) {
        await transaction.assetReference.createMany({ data: references.map((reference) => ({ ...reference, canvasId: canvas.id })) });
      }
      return this.toDto(await transaction.canvas.findUniqueOrThrow({ where: { id: canvas.id } }));
    });
  }

  async saveDefault(userId: string, projectId: string, input: SaveCanvasInput) {
    return this.save(userId, projectId, input);
  }

  private async requireProject(userId: string, projectId: string) {
    const project = await this.prisma.project.findFirst({ where: { id: projectId, userId, deletedAt: null }, select: { id: true } });
    if (!project) throw new DomainError('PROJECT_NOT_FOUND', '项目不存在', HttpStatus.NOT_FOUND);
    return project;
  }

  private async requireCanvas(userId: string, projectId: string, canvasId: string) {
    const canvas = await this.prisma.canvas.findFirst({
      where: { id: canvasId, projectId, deletedAt: null, project: { userId, deletedAt: null } },
    });
    if (!canvas) throw new DomainError('CANVAS_NOT_FOUND', '场景不存在', HttpStatus.NOT_FOUND);
    return canvas;
  }

  private async requireDefaultCanvas(userId: string, projectId: string) {
    const canvas = await this.prisma.canvas.findFirst({
      where: { projectId, deletedAt: null, project: { userId, deletedAt: null } },
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
    });
    if (!canvas) throw new DomainError('CANVAS_NOT_FOUND', '场景不存在', HttpStatus.NOT_FOUND);
    return canvas;
  }

  private async assertNoAgentLock(transaction: Prisma.TransactionClient, projectId: string): Promise<void> {
    const lock = await transaction.agentProjectLock.findUnique({ where: { projectId } });
    if (lock) throw new DomainError('AGENT_SESSION_ACTIVE', 'Agent 正在编排该场景，请先停止 Agent', HttpStatus.CONFLICT);
  }

  private async assertAssets(userId: string, graph: CanvasGraph): Promise<void> {
    const references = this.assetReferences(graph);
    const assetIds = uniq(references.map((reference) => reference.assetId));
    if (!assetIds.length) return;
    const assets = await this.prisma.asset.findMany({ where: { id: { in: assetIds }, userId, status: 'READY', deletedAt: null }, select: { id: true, kind: true } });
    if (assets.length !== assetIds.length) throw new DomainError('INVALID_ASSET_REFERENCE', '画布引用了不存在或未就绪的素材');
    const imageIds = new Set(graph.nodes.filter((node) => node.type === 'generate.image').flatMap((node) => node.config.imageAssetIds));
    if (assets.some((asset) => imageIds.has(asset.id) && asset.kind !== 'IMAGE')) throw new DomainError('INVALID_IMAGE_REFERENCE', '生图节点只能引用图片素材');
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

  private toSummaryDto(canvas: Parameters<CanvasService['toDto']>[0]) {
    const { graph: _graph, ...summary } = this.toDto(canvas);
    return summary;
  }

  private toDto(canvas: {
    id: string;
    projectId: string;
    name: string;
    sortOrder: number;
    revision: number;
    productionContext: Prisma.JsonValue | null;
    graph: Prisma.JsonValue;
    deletedAt: Date | null;
    updatedAt: Date;
  }) {
    return {
      id: canvas.id,
      projectId: canvas.projectId,
      name: canvas.name,
      sortOrder: canvas.sortOrder,
      revision: canvas.revision,
      productionContext: normalizeSceneProductionContext(sceneProductionContextSchema.parse(canvas.productionContext ?? {})),
      deletedAt: canvas.deletedAt?.toISOString() ?? null,
      graph: canvasGraphSchema.parse(canvas.graph),
      updatedAt: canvas.updatedAt.toISOString(),
    };
  }
}
