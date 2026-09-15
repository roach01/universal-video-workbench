import { HttpStatus, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { createHash, randomUUID } from 'node:crypto';
import {
  canvasGraphSchema,
  applyCanvasChanges, applyCanvasOperations, assertCanvasStructure, CanvasEditConflict,
  diffCanvasGraphs, generationDefaultsSchema, validateRunnableGraph,
  type CanvasOperation, type CanvasChange, type CanvasChangeSet, type CanvasCommitInput,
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
class CanvasCommitRetry extends Error {}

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
      const before = await transaction.canvas.findUniqueOrThrow({ where: { id: canvasId } });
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
      await transaction.canvasVersion.upsert({
        where: { canvasId_version: { canvasId, version: before.revision } }, update: {},
        create: { canvasId, version: before.revision, graph: before.graph as Prisma.InputJsonValue, ...(before.productionContext ? { productionContext: before.productionContext as Prisma.InputJsonValue } : {}) },
      });
      const requestId = randomUUID();
      const result: CanvasChangeSet = { requestId, baseRevision: before.revision, revision: before.revision + 1, changes: [], idMap: {}, diagnostics: [] };
      await transaction.canvasMutation.create({ data: { canvasId, requestId, inputHash: createHash('sha256').update(JSON.stringify(input)).digest('hex'), baseRevision: before.revision, revision: result.revision, result: result as unknown as Prisma.InputJsonValue } });
      return transaction.canvas.findUniqueOrThrow({ where: { id: canvasId } });
    });
    return this.toDto(canvas);
  }

  async softDelete(userId: string, projectId: string, canvasId: string): Promise<void> {
    await this.requireCanvas(userId, projectId, canvasId);
    await this.prisma.$transaction(async (transaction) => {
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
    if (canvas.revision !== input.revision) throw new DomainError('CANVAS_REVISION_CONFLICT', '画布已被其他修改更新，请刷新后重试', HttpStatus.CONFLICT, { expectedRevision: input.revision });
    await this.commit(userId, projectId, canvas.id, {
      requestId: randomUUID(), baseRevision: input.revision,
      changes: diffCanvasGraphs(canvasGraphSchema.parse(canvas.graph), graph),
    });
    return this.getById(userId, projectId, canvas.id);
  }

  async changes(userId: string, projectId: string, canvasId: string, afterRevision: number): Promise<CanvasChangeSet[]> {
    await this.requireCanvas(userId, projectId, canvasId);
    const records = await this.prisma.canvasMutation.findMany({ where: { canvasId, revision: { gt: afterRevision } }, orderBy: { revision: 'asc' }, take: 200 });
    return records.map(record => record.result as unknown as CanvasChangeSet);
  }

  async applyOperations(userId: string, projectId: string, canvasId: string, input: {
    requestId: string; baseRevision: number; operations: CanvasOperation[];
  }, agent: { sessionId: string; epoch: number }): Promise<CanvasChangeSet> {
    return this.commit(userId, projectId, canvasId, input, agent);
  }

  async commit(userId: string, projectId: string, canvasId: string,
    input: CanvasCommitInput | { requestId: string; baseRevision: number; operations: CanvasOperation[] },
    agent?: { sessionId: string; epoch: number },
  ): Promise<CanvasChangeSet> {
    await this.requireCanvas(userId, projectId, canvasId);
    const inputHash = createHash('sha256').update(JSON.stringify(input)).digest('hex');
    const user = 'operations' in input ? await this.prisma.user.findUnique({ where: { id: userId }, select: { generationDefaults: true } }) : null;
    const defaults = generationDefaultsSchema.safeParse(user?.generationDefaults);
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        return await this.prisma.$transaction(async transaction => {
          const duplicate = await transaction.canvasMutation.findUnique({ where: { canvasId_requestId: { canvasId, requestId: input.requestId } } });
          if (duplicate) {
            if (duplicate.inputHash !== inputHash) throw new DomainError('CANVAS_REQUEST_REUSED', '同一请求 ID 不能用于不同修改', HttpStatus.CONFLICT);
            return duplicate.result as unknown as CanvasChangeSet;
          }
          // A row write serializes this gate with questions and Stop, including across API processes.
          if (agent) {
            const claim = await transaction.canvasAgentSession.updateMany({
              where: { id: agent.sessionId, userId, canvasId, epoch: agent.epoch, status: 'RUNNING' },
              data: { updatedAt: new Date() },
            });
            if (claim.count !== 1) throw new DomainError('CANVAS_AGENT_PAUSED', '团队正在等待回答或已停止，请等待用户继续', HttpStatus.CONFLICT);
          }
          const current = await transaction.canvas.findFirst({ where: { id: canvasId, projectId, deletedAt: null, project: { userId, deletedAt: null } } });
          if (!current) throw new DomainError('CANVAS_NOT_FOUND', '画布不存在', HttpStatus.NOT_FOUND);
          if (input.baseRevision > current.revision) throw new DomainError('CANVAS_REVISION_CONFLICT', '画布版本无效', HttpStatus.CONFLICT);
          const currentGraph = canvasGraphSchema.parse(current.graph);
          let changes: CanvasChange[], idMap: Record<string, string> = {};
          if ('operations' in input) {
            const base = input.baseRevision === current.revision ? current : await transaction.canvasVersion.findUnique({ where: { canvasId_version: { canvasId, version: input.baseRevision } } });
            if (!base) throw new DomainError('CANVAS_REVISION_CONFLICT', '请重新读取画布后再修改', HttpStatus.CONFLICT, { revision: current.revision });
            const baseGraph = canvasGraphSchema.parse(base.graph);
            const applied = applyCanvasOperations(baseGraph, input.operations, randomUUID, defaults.success ? defaults.data : undefined);
            idMap = applied.idMap;
            changes = diffCanvasGraphs(baseGraph, applied.graph);
          } else if (input.changes.some(change => change.entity === 'node' && !change.path.length && change.after === undefined)) {
            // Deleting a referenced node also edits downstream content. Compute those
            // implicit fields against the same base so concurrent text edits conflict.
            const base = input.baseRevision === current.revision ? current : await transaction.canvasVersion.findUnique({ where: { canvasId_version: { canvasId, version: input.baseRevision } } });
            if (!base) throw new DomainError('CANVAS_REVISION_CONFLICT', '请重新读取画布后再修改', HttpStatus.CONFLICT, { revision: current.revision });
            const baseGraph = canvasGraphSchema.parse(base.graph);
            changes = diffCanvasGraphs(baseGraph, applyCanvasChanges(baseGraph, input.changes));
          } else changes = input.changes;
          let graph: CanvasGraph;
          try {
            graph = applyCanvasChanges(currentGraph, changes);
          } catch (error) {
            if (error instanceof CanvasEditConflict) throw new DomainError('CANVAS_FIELD_CONFLICT', error.message, HttpStatus.CONFLICT, { revision: current.revision, conflicts: error.conflicts });
            throw error;
          }
          assertCanvasStructure(graph);
          await this.assertAssets(userId, graph, transaction);
          const actual = diffCanvasGraphs(currentGraph, graph);
          const revision = current.revision + (actual.length ? 1 : 0);
          const result: CanvasChangeSet = { requestId: input.requestId, baseRevision: current.revision, revision, changes: actual, idMap, diagnostics: validateRunnableGraph(graph).errors };
          if (actual.length) {
            await transaction.canvasVersion.upsert({
              where: { canvasId_version: { canvasId, version: current.revision } }, update: {},
              create: { canvasId, version: current.revision, graph: current.graph as Prisma.InputJsonValue, ...(current.productionContext ? { productionContext: current.productionContext as Prisma.InputJsonValue } : {}) },
            });
            const claimed = await transaction.canvas.updateMany({ where: { id: canvasId, revision: current.revision, deletedAt: null }, data: { graph: graph as Prisma.InputJsonValue, revision } });
            if (claimed.count !== 1) throw new CanvasCommitRetry();
            const references = this.assetReferences(graph);
            await transaction.assetReference.deleteMany({ where: { canvasId } });
            if (references.length) await transaction.assetReference.createMany({ data: references.map(reference => ({ ...reference, canvasId })) });
          }
          await transaction.canvasMutation.create({ data: { canvasId, requestId: input.requestId, inputHash, baseRevision: input.baseRevision, revision, result: JSON.parse(JSON.stringify(result)) as Prisma.InputJsonValue } });
          return result;
        });
      } catch (error) {
        if (error instanceof CanvasCommitRetry || (error instanceof Prisma.PrismaClientKnownRequestError && ['P2034', 'P2002'].includes(error.code))) continue;
        if (error instanceof DomainError) throw error;
        throw new DomainError('CANVAS_EDIT_INVALID', error instanceof Error ? error.message : '画布修改失败');
      }
    }
    throw new DomainError('CANVAS_REVISION_CONFLICT', '画布正在更新，请重新读取后重试', HttpStatus.CONFLICT);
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

  private async assertAssets(userId: string, graph: CanvasGraph, database: Pick<PrismaService, 'asset'> = this.prisma): Promise<void> {
    const references = this.assetReferences(graph);
    const assetIds = uniq(references.map((reference) => reference.assetId));
    if (!assetIds.length) return;
    const assets = await database.asset.findMany({ where: { id: { in: assetIds }, userId, status: 'READY', deletedAt: null }, select: { id: true, kind: true } });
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
      return uniq([...configured, ...resultAssets, ...(node.coverAssetId ? [node.coverAssetId] : []), ...(node.type === 'generate.video' && node.config.audioSlice ? [node.config.audioSlice.assetId] : [])]).map((assetId) => ({ assetId, nodeId: node.id }));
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
