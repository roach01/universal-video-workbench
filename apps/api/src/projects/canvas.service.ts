import { createHash } from 'node:crypto';
import { canonicalJsonStringify } from '@uvb/contracts';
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
  type ReviewCanvasCandidateInput,
} from '@uvb/contracts';
import { uniq } from 'lodash-es';
import { DomainError } from '../common/domain-error.js';
import { PrismaService } from '../prisma/prisma.service.js';

const emptyGraph = canvasGraphSchema.parse({ nodes: [], edges: [], groups: [], viewport: { x: 0, y: 0, zoom: 1 } });

function reviewHash(graph: CanvasGraph, nodeId: string, projectContext: unknown, sceneContext: unknown, includeExecution: boolean): string {
  const creativeProjectContext = projectContext && typeof projectContext === 'object' && !Array.isArray(projectContext)
    ? Object.fromEntries(Object.entries(projectContext).filter(([key]) => key !== 'mvLipSyncPilotNodeIds' && (includeExecution || key !== 'mvExecution'))) : projectContext;
  const ids = new Set([nodeId]);
  let changed = true;
  while (changed) { changed = false; for (const edge of graph.edges) if (ids.has(edge.target) && !ids.has(edge.source)) { ids.add(edge.source); changed = true; } }
  const nodes = graph.nodes.filter((node) => ids.has(node.id)).map((node) => ({ id: node.id, type: node.type, config: node.config, productionContext: node.productionContext, groupId: node.groupId, selectedOutputAssetId: node.selectedOutputAssetId })).sort((a,b) => a.id.localeCompare(b.id));
  const edges = graph.edges.filter((edge) => ids.has(edge.target)).map(({ source, target, referenceRole }) => ({ source, target, referenceRole: referenceRole ?? null })).sort((a,b) => canonicalJsonStringify(a).localeCompare(canonicalJsonStringify(b)));
  return createHash('sha256').update(canonicalJsonStringify(JSON.parse(JSON.stringify({ nodes, edges, groups: (graph.groups ?? []).map(({ id, productionContext }) => ({ id, productionContext })), projectContext: creativeProjectContext, sceneContext })))).digest('hex');
}

/** Only production data and connected ancestors invalidate an accepted take. */
export function mvReviewHash(graph: CanvasGraph, nodeId: string, projectContext: unknown, sceneContext: unknown): string {
  return reviewHash(graph, nodeId, projectContext, sceneContext, false);
}

/**
 * Accept a legacy hash only when its complete original input still matches.
 * Legacy hashes that included a subsequently changed budget cannot prove the
 * creative input without that old context; no historical hash is guessed.
 */
export function isMvReviewHashCurrent(hash: string | undefined, graph: CanvasGraph, nodeId: string, projectContext: unknown, sceneContext: unknown): boolean {
  return Boolean(hash && (hash === mvReviewHash(graph, nodeId, projectContext, sceneContext)
    || hash === reviewHash(graph, nodeId, projectContext, sceneContext, true)));
}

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
    const graph = canvasGraphSchema.parse(input.graph);
    if (graph.nodes.some((node) => node.mediaReview?.status === 'accepted')) {
    const previous = canvasGraphSchema.parse(canvas.graph);
    const project = await this.prisma.project.findUniqueOrThrow({ where: { id: projectId }, select: { productionContext: true } });
    for (const node of graph.nodes) {
      if (node.mediaReview?.status !== 'accepted') continue;
      const before = previous.nodes.find((item) => item.id === node.id);
      const changed = mvReviewHash(previous, node.id, project.productionContext, canvas.productionContext) !== mvReviewHash(graph, node.id, project.productionContext, canvas.productionContext);
      const staleContext = before?.mediaReview?.graphHash && !isMvReviewHashCurrent(before.mediaReview.graphHash, graph, node.id, project.productionContext, canvas.productionContext);
      if ((changed || staleContext) && before?.mediaReview?.reviewedAt === node.mediaReview.reviewedAt) { delete node.mediaReview; continue; }
      node.mediaReview.graphHash = mvReviewHash(graph, node.id, project.productionContext, canvas.productionContext);
    }
    }
    await this.assertAssets(userId, graph);
    const references = this.assetReferences(graph);

    return this.prisma.$transaction(async (transaction) => {
      await this.assertNoAgentLock(transaction, projectId);
      const claimed = await transaction.canvas.updateMany({
        where: { id: canvas.id, projectId, deletedAt: null, revision: input.revision },
        data: { graph: graph as Prisma.InputJsonValue, revision: { increment: 1 } },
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

  async reviewCandidate(userId: string, projectId: string, canvasId: string, input: ReviewCanvasCandidateInput): Promise<CanvasDto> {
    return this.prisma.$transaction(async transaction => {
      const canvas = await transaction.canvas.findFirst({ where: { id: canvasId, projectId, deletedAt: null, project: { userId, deletedAt: null } }, include: { project: true } });
      if (!canvas) throw new DomainError('CANVAS_NOT_FOUND', '画布不存在', HttpStatus.NOT_FOUND);
      if (canvas.revision !== input.revision) throw new DomainError('CANVAS_REVISION_CONFLICT', '画布已更新，请核对最新候选后再次初审', HttpStatus.CONFLICT);
      const graph = canvasGraphSchema.parse(canvas.graph);
      const node = graph.nodes.find(item => item.id === input.nodeId);
      if (!node || !['generate.image', 'generate.video'].includes(node.type)) throw new DomainError('MV_REVIEW_NODE_INVALID', '只能初审图片或视频节点');
      const asset = await transaction.asset.findFirst({ where: { id: input.assetId, userId, status: 'READY', deletedAt: null, kind: node.type === 'generate.video' ? 'VIDEO' : 'IMAGE', sourceNodeRun: { nodeId: node.id, run: { canvasId, projectId, userId } } }, select: { id: true } });
      if (!asset) throw new DomainError('MV_REVIEW_CANDIDATE_INVALID', '候选不属于本镜头或已不可用');
      if (input.status !== 'rejected') node.selectedOutputAssetId = input.assetId;
      delete node.mediaReview;
      if (input.status !== 'selected') node.mediaReview = {
        assetId: input.assetId, status: input.status, findings: [], note: input.note,
        reviewedAt: new Date().toISOString(), graphHash: mvReviewHash(graph, node.id, canvas.project.productionContext, canvas.productionContext),
      };
      for (const other of graph.nodes) if (other.id !== node.id && other.mediaReview?.graphHash && !isMvReviewHashCurrent(other.mediaReview.graphHash, graph, other.id, canvas.project.productionContext, canvas.productionContext)) delete other.mediaReview;
      const changed = await transaction.canvas.updateMany({ where: { id: canvasId, revision: input.revision }, data: { graph: graph as Prisma.InputJsonValue, revision: { increment: 1 } } });
      if (changed.count !== 1) throw new DomainError('CANVAS_REVISION_CONFLICT', '画布已更新，请重新初审', HttpStatus.CONFLICT);
      await transaction.assetReference.deleteMany({ where: { canvasId, nodeId: node.id } });
      const references = this.assetReferences(graph).filter(reference => reference.nodeId === node.id);
      if (references.length) await transaction.assetReference.createMany({ data: references.map(reference => ({ ...reference, canvasId })) });
      await transaction.auditLog.create({ data: { userId, action: 'MV_USER_REVIEW', entityType: 'Canvas', entityId: canvasId, data: {
        ...input, graphHash: mvReviewHash(graph, node.id, canvas.project.productionContext, canvas.productionContext),
        ...(node.mediaReview?.reviewedAt ? { reviewedAt: node.mediaReview.reviewedAt } : {}),
      } } });
      return this.toDto(await transaction.canvas.findUniqueOrThrow({ where: { id: canvasId } }));
    });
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
      return uniq([...configured, ...resultAssets, ...(node.selectedOutputAssetId ? [node.selectedOutputAssetId] : []), ...(node.type === 'generate.video' && node.config.audioSlice ? [node.config.audioSlice.assetId] : [])]).map((assetId) => ({ assetId, nodeId: node.id }));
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
