import { describe, expect, it, vi } from 'vitest';
import { CanvasService, isMvReviewHashCurrent, mvReviewHash } from '../src/projects/canvas.service.js';
import { canvasGraphSchema } from '@uvb/contracts';

const graph = {
  nodes: [{ id: 'input-1', type: 'input.text' as const, name: '输入', position: { x: 0, y: 0 }, config: { text: 'hello' } }],
  edges: [],
  viewport: { x: 0, y: 0, zoom: 1 },
};

describe('CanvasService', () => {
  it('excludes execution limits and pilot selection while retaining creative context in review hashes', () => {
    const parsed = canvasGraphSchema.parse(graph);
    expect(mvReviewHash(parsed, 'input-1', { visualStyle: 'warm', mvLipSyncPilotNodeIds: ['a', 'b'] }, {})).toBe(mvReviewHash(parsed, 'input-1', { visualStyle: 'warm' }, {}));
    const beforeBudget = mvReviewHash(parsed, 'input-1', { visualStyle: 'warm' }, {});
    for (const mvExecution of [{ enabled: true, maxVideoSeconds: 60, maxImageCount: 4 }, { enabled: false, maxVideoSeconds: 1800, maxImageCount: 60 }]) {
      expect(mvReviewHash(parsed, 'input-1', { visualStyle: 'warm', mvExecution }, {})).toBe(beforeBudget);
    }
    expect(mvReviewHash(parsed, 'input-1', { visualStyle: 'cold' }, {})).not.toBe(mvReviewHash(parsed, 'input-1', { visualStyle: 'warm' }, {}));
  });

  it('accepts a legacy hash only with its exact current context and refuses unprovable budget history', () => {
    const parsed = canvasGraphSchema.parse(graph);
    // Captured with the original algorithm, which included mvExecution.
    const legacyHash = 'a95fc39f65714c40b190dc2162ac9d83384b717ebe1da5f24405466c9bfafa55';
    const context = { visualStyle: 'warm', mvExecution: { enabled: true, maxVideoSeconds: 60, maxImageCount: 4 } };
    expect(legacyHash).not.toBe(mvReviewHash(parsed, 'input-1', context, {}));
    expect(isMvReviewHashCurrent(legacyHash, parsed, 'input-1', context, {})).toBe(true);
    expect(isMvReviewHashCurrent(legacyHash, parsed, 'input-1', { ...context, mvExecution: { ...context.mvExecution, maxImageCount: 5 } }, {})).toBe(false);
    expect(isMvReviewHashCurrent(legacyHash, parsed, 'input-1', { ...context, visualStyle: 'cold' }, {})).toBe(false);
    expect(isMvReviewHashCurrent(legacyHash, parsed, 'input-1', context, { location: 'changed' })).toBe(false);
    expect(isMvReviewHashCurrent('a'.repeat(64), parsed, 'input-1', context, {})).toBe(false);
    const edited = structuredClone(parsed);
    if (edited.nodes[0]?.type === 'input.text') edited.nodes[0].config.text = 'changed';
    expect(isMvReviewHashCurrent(legacyHash, edited, 'input-1', context, {})).toBe(false);
    const reselected = structuredClone(parsed);
    reselected.nodes[0]!.selectedOutputAssetId = 'different';
    expect(isMvReviewHashCurrent(legacyHash, reselected, 'input-1', context, {})).toBe(false);
  });
  function reviewFixture() {
    const reviewGraph = canvasGraphSchema.parse({ nodes: [
      { id: 'anchor', type: 'generate.image', name: 'anchor', position: { x: 0, y: 0 }, config: { prompt: 'person' }, selectedOutputAssetId: 'old' },
      { id: 'shot', type: 'generate.video', name: 'shot', position: { x: 400, y: 0 }, config: { prompt: 'walk' }, selectedOutputAssetId: 'video' },
    ], edges: [{ id: 'e', source: 'anchor', target: 'shot' }], viewport: { x: 0, y: 0, zoom: 1 } });
    reviewGraph.nodes[1]!.mediaReview = { status: 'accepted', assetId: 'video', findings: [], note: '', graphHash: mvReviewHash(reviewGraph, 'shot', {}, {}) };
    const canvas = { id: 'canvas', projectId: 'project', name: 'MV', sortOrder: 0, revision: 1, graph: reviewGraph, productionContext: {}, project: { productionContext: {} }, deletedAt: null, updatedAt: new Date() };
    const transaction = {
      agentProjectLock: { findUnique: vi.fn().mockResolvedValue({ sessionId: 'running-director' }) },
      canvas: { findFirst: vi.fn().mockResolvedValue(canvas), updateMany: vi.fn().mockImplementation(({ data }) => { canvas.graph = data.graph; canvas.revision++; return { count: 1 }; }), findUniqueOrThrow: vi.fn().mockImplementation(async () => canvas) },
      asset: { findFirst: vi.fn().mockResolvedValue({ id: 'new' }) },
      assetReference: { deleteMany: vi.fn(), createMany: vi.fn() }, auditLog: { create: vi.fn() },
    };
    const service = new CanvasService({ $transaction: (work: (tx: unknown) => unknown) => work(transaction) } as never);
    return { service, transaction, canvas, original: structuredClone(reviewGraph) };
  }

  it('saves a scoped user review despite a historical lock and invalidates downstream review', async () => {
    const { service, transaction, original } = reviewFixture();
    const result = await service.reviewCandidate('user', 'project', 'canvas', { revision: 1, nodeId: 'anchor', assetId: 'new', status: 'accepted', note: 'identity checked' });
    expect(result.revision).toBe(2);
    expect(result.graph.nodes[0]).toMatchObject({ selectedOutputAssetId: 'new', mediaReview: { assetId: 'new', status: 'accepted', note: 'identity checked', graphHash: expect.any(String) } });
    expect(result.graph.nodes[1]!.mediaReview).toBeUndefined();
    expect(result.graph.nodes.map(n => n.config)).toEqual(original.nodes.map(n => n.config));
    expect(result.graph.edges).toEqual(original.edges);
    expect(transaction.agentProjectLock.findUnique).not.toHaveBeenCalled();
    expect(transaction.asset.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ userId: 'user', kind: 'IMAGE', sourceNodeRun: { nodeId: 'anchor', run: { canvasId: 'canvas', projectId: 'project', userId: 'user' } } }) }));
    expect(transaction.auditLog.create).toHaveBeenCalledWith({ data: expect.objectContaining({ action: 'MV_USER_REVIEW', data: expect.objectContaining({
      nodeId: 'anchor', assetId: 'new', status: 'accepted', graphHash: result.graph.nodes[0]!.mediaReview!.graphHash, reviewedAt: result.graph.nodes[0]!.mediaReview!.reviewedAt,
    }) }) });
  });

  it('records exact rejection provenance without changing the selected candidate', async () => {
    const { service, transaction } = reviewFixture();
    const result = await service.reviewCandidate('user', 'project', 'canvas', { revision: 1, nodeId: 'anchor', assetId: 'new', status: 'rejected', note: 'wrong identity' });
    expect(result.graph.nodes[0]).toMatchObject({ selectedOutputAssetId: 'old', mediaReview: { assetId: 'new', status: 'rejected' } });
    expect(transaction.auditLog.create).toHaveBeenCalledWith({ data: expect.objectContaining({ action: 'MV_USER_REVIEW', data: expect.objectContaining({
      nodeId: 'anchor', assetId: 'new', status: 'rejected', graphHash: result.graph.nodes[0]!.mediaReview!.graphHash, reviewedAt: result.graph.nodes[0]!.mediaReview!.reviewedAt,
    }) }) });
  });

  it('preserves four earlier image reviews, including a rejection, when execution limits are first added', async () => {
    const { service, canvas } = reviewFixture();
    for (let index = 0; index < 4; index++) {
      const node = canvasGraphSchema.parse({ ...graph, nodes: [{ id: `reviewed-${index}`, type: 'generate.image', name: `reference ${index}`, position: { x: 0, y: 0 }, config: { prompt: 'identity' }, selectedOutputAssetId: `asset-${index}` }] }).nodes[0]!;
      canvas.graph.nodes.push(node);
      node.mediaReview = { assetId: `asset-${index}`, status: index === 3 ? 'rejected' : 'accepted', graphHash: mvReviewHash(canvas.graph, node.id, {}, {}), findings: [], note: index === 3 ? 'wrong identity' : 'checked', reviewedAt: '2026-09-06T00:00:00.000Z' };
    }
    const originalReviews = canvas.graph.nodes.slice(-4).map(node => structuredClone(node.mediaReview));
    canvas.project.productionContext = { mvExecution: { enabled: true, maxImageCount: 65, maxVideoSeconds: 700 } };
    const result = await service.reviewCandidate('user', 'project', 'canvas', { revision: 1, nodeId: 'anchor', assetId: 'new', status: 'rejected', note: 'new candidate is wrong' });
    expect(result.graph.nodes.slice(-4).map(node => node.mediaReview)).toEqual(originalReviews);
    expect(result.graph.nodes.at(-1)?.mediaReview).toMatchObject({ status: 'rejected', note: 'wrong identity' });
  });

  it('rejects stale canvas revisions and foreign candidates without writing', async () => {
    const { service, transaction } = reviewFixture();
    const input = { revision: 0, nodeId: 'anchor', assetId: 'foreign', status: 'accepted' as const, note: '' };
    await expect(service.reviewCandidate('user', 'project', 'canvas', input)).rejects.toMatchObject({ code: 'CANVAS_REVISION_CONFLICT' });
    transaction.asset.findFirst.mockResolvedValue(null as never);
    await expect(service.reviewCandidate('user', 'project', 'canvas', { ...input, revision: 1 })).rejects.toMatchObject({ code: 'MV_REVIEW_CANDIDATE_INVALID' });
    expect(transaction.canvas.updateMany).not.toHaveBeenCalled();
  });
  it('creates an isolated empty scene after the existing scenes', async () => {
    const now = new Date('2026-09-02T01:00:00.000Z');
    const transaction = {
      agentProjectLock: { findUnique: vi.fn().mockResolvedValue(null) },
      canvas: {
        findFirst: vi.fn().mockResolvedValue({ sortOrder: 2 }),
        create: vi.fn().mockImplementation(({ data }) => ({
          id: 'canvas-4', revision: 0, deletedAt: null, updatedAt: now, ...data,
        })),
      },
    };
    const prisma = {
      project: { findFirst: vi.fn().mockResolvedValue({ id: 'project-1' }) },
      $transaction: vi.fn((callback: (client: typeof transaction) => unknown) => callback(transaction)),
    };

    const created = await new CanvasService(prisma as never).create('user-1', 'project-1', { name: '雨夜追逐' });

    expect(transaction.canvas.create).toHaveBeenCalledWith({ data: expect.objectContaining({
      projectId: 'project-1', name: '雨夜追逐', sortOrder: 3,
      graph: { nodes: [], edges: [], groups: [], viewport: { x: 0, y: 0, zoom: 1 } },
      productionContext: expect.objectContaining({ location: '', characterIds: [] }),
    }) });
    expect(created).toMatchObject({ id: 'canvas-4', name: '雨夜追逐', sortOrder: 3, revision: 0 });
  });

  it('duplicates scene context and graph structure without copied result snapshots', async () => {
    const now = new Date('2026-09-02T01:00:00.000Z');
    const sourceGraph = {
      nodes: [{
        id: 'image-1', type: 'generate.image' as const, name: '关键帧', position: { x: 0, y: 0 }, config: { prompt: '雨夜' },
        resultSnapshot: { output: { assetIds: ['old-output'] }, artifacts: [], capturedAt: now.toISOString() },
      }],
      edges: [], groups: [], viewport: { x: 0, y: 0, zoom: 1 },
    };
    const source = {
      id: 'canvas-1', projectId: 'project-1', name: '默认场景', sortOrder: 0, revision: 4,
      productionContext: { location: '地下车库' }, graph: sourceGraph, deletedAt: null, updatedAt: now,
    };
    const transaction = {
      agentProjectLock: { findUnique: vi.fn().mockResolvedValue(null) },
      canvas: {
        findFirst: vi.fn().mockResolvedValue({ sortOrder: 1 }),
        create: vi.fn().mockImplementation(({ data }) => ({
          id: 'canvas-copy', revision: 0, deletedAt: null, updatedAt: now, ...data,
        })),
      },
      assetReference: { createMany: vi.fn() },
    };
    const prisma = {
      canvas: { findFirst: vi.fn().mockResolvedValue(source) },
      $transaction: vi.fn((callback: (client: typeof transaction) => unknown) => callback(transaction)),
    };

    const copied = await new CanvasService(prisma as never).duplicate('user-1', 'project-1', 'canvas-1', {});

    expect(copied).toMatchObject({ id: 'canvas-copy', name: '默认场景 副本', sortOrder: 2, productionContext: { location: '地下车库' } });
    expect(copied.graph.nodes[0]?.id).not.toBe('image-1');
    expect(copied.graph.nodes[0]).not.toHaveProperty('resultSnapshot');
  });

  it('keeps at least one active scene when soft deleting', async () => {
    const transaction = {
      agentProjectLock: { findUnique: vi.fn().mockResolvedValue(null) },
      canvas: { count: vi.fn().mockResolvedValue(1), update: vi.fn() },
    };
    const prisma = {
      canvas: { findFirst: vi.fn().mockResolvedValue({ id: 'canvas-1', projectId: 'project-1' }) },
      $transaction: vi.fn((callback: (client: typeof transaction) => unknown) => callback(transaction)),
    };

    await expect(new CanvasService(prisma as never).softDelete('user-1', 'project-1', 'canvas-1')).rejects.toMatchObject({
      code: 'LAST_CANVAS_CANNOT_BE_DELETED', status: 409,
    });
    expect(transaction.canvas.update).not.toHaveBeenCalled();
  });

  it('saves a manual canvas despite a historical Agent project lock', async () => {
    const record = { id: 'canvas-1', projectId: 'project-1', name: '场景', sortOrder: 0, revision: 1, graph,
      productionContext: {}, deletedAt: null, updatedAt: new Date() };
    const transaction = {
      agentProjectLock: { findUnique: vi.fn().mockResolvedValue({ sessionId: 'old-session' }) },
      canvas: {
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        findUniqueOrThrow: vi.fn().mockResolvedValue({ ...record, revision: 2 }),
      },
      assetReference: { deleteMany: vi.fn() },
    };
    const prisma = {
      canvas: { findFirst: vi.fn().mockResolvedValue(record) },
      $transaction: (work: (client: typeof transaction) => unknown) => work(transaction),
    };
    await expect(new CanvasService(prisma as never).save('user-1', 'project-1', { revision: 1, graph }))
      .resolves.toMatchObject({ revision: 2, graph: { nodes: [{ id: 'input-1', config: { text: 'hello' } }] } });
    expect(transaction.canvas.updateMany).toHaveBeenCalledOnce();
    expect(transaction.agentProjectLock.findUnique).not.toHaveBeenCalled();
  });

  it('returns a revision conflict instead of overwriting a newer canvas', async () => {
    const prisma = {
      canvas: { findFirst: vi.fn().mockResolvedValue({ id: 'canvas-1', revision: 2 }) },
      asset: { findMany: vi.fn() },
      $transaction: vi.fn(async (callback: (tx: unknown) => unknown) => callback({
        agentProjectLock: { findUnique: vi.fn().mockResolvedValue(null) },
        canvas: { updateMany: vi.fn().mockResolvedValue({ count: 0 }) },
      })),
    };
    const service = new CanvasService(prisma as never);

    await expect(service.save('user-1', 'project-1', { revision: 1, graph })).rejects.toMatchObject({
      code: 'CANVAS_REVISION_CONFLICT',
      status: 409,
    });
  });

  it('keeps copied result assets referenced by the canvas', async () => {
    const now = new Date('2026-08-27T01:00:00.000Z');
    const graphWithSnapshot = {
      ...graph,
      nodes: [{
        id: 'input-1', type: 'input.text' as const, name: '输入', position: { x: 0, y: 0 }, config: { text: 'hello' },
        resultSnapshot: {
          output: { kind: 'assets', assetIds: ['asset-copy'] },
          artifacts: [{ assetId: 'asset-copy', kind: 'IMAGE' as const, name: '人物参考.png', mimeType: 'image/png', textContent: null, jsonContent: null, createdAt: now.toISOString() }],
          capturedAt: now.toISOString(),
        },
      }],
    };
    const transaction = {
      agentProjectLock: { findUnique: vi.fn().mockResolvedValue(null) },
      canvas: {
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        findUniqueOrThrow: vi.fn().mockResolvedValue({ id: 'canvas-1', projectId: 'project-1', name: '默认场景', sortOrder: 0, revision: 2, productionContext: {}, deletedAt: null, graph: graphWithSnapshot, updatedAt: now }),
      },
      assetReference: { deleteMany: vi.fn().mockResolvedValue({ count: 0 }), createMany: vi.fn().mockResolvedValue({ count: 1 }) },
    };
    const prisma = {
      canvas: { findFirst: vi.fn().mockResolvedValue({ id: 'canvas-1', revision: 1 }) },
      asset: { findMany: vi.fn().mockResolvedValue([{ id: 'asset-copy', kind: 'IMAGE' }]) },
      $transaction: vi.fn((callback: (client: typeof transaction) => unknown) => callback(transaction)),
    };

    await new CanvasService(prisma as never).save('user-1', 'project-1', { revision: 1, graph: graphWithSnapshot });

    expect(transaction.assetReference.createMany).toHaveBeenCalledWith({ data: [{ assetId: 'asset-copy', nodeId: 'input-1', canvasId: 'canvas-1' }] });
  });
});
