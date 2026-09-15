import { describe, expect, it, vi } from 'vitest';
import { CanvasService } from '../src/projects/canvas.service.js';

const graph = {
  nodes: [{ id: 'input-1', type: 'input.text' as const, name: '输入', position: { x: 0, y: 0 }, config: { text: 'hello' } }],
  edges: [],
  viewport: { x: 0, y: 0, zoom: 1 },
};

describe('CanvasService', () => {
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

  it('accepts an unchanged manual canvas despite a historical Agent project lock without increasing its revision', async () => {
    const record = { id: 'canvas-1', projectId: 'project-1', name: '场景', sortOrder: 0, revision: 1, graph,
      productionContext: {}, deletedAt: null, updatedAt: new Date() };
    const transaction = {
      agentProjectLock: { findUnique: vi.fn().mockResolvedValue({ sessionId: 'old-session' }) },
      canvasMutation: { findUnique: vi.fn().mockResolvedValue(null), create: vi.fn() },
      canvas: {
        findFirst: vi.fn().mockResolvedValue(record),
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
      .resolves.toMatchObject({ revision: 1, graph: { nodes: [{ id: 'input-1', config: { text: 'hello' } }] } });
    expect(transaction.canvas.updateMany).not.toHaveBeenCalled();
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
    const original = { id: 'canvas-1', projectId: 'project-1', name: '默认场景', sortOrder: 0, revision: 1, productionContext: {}, deletedAt: null, graph, updatedAt: now };
    const transaction = {
      agentProjectLock: { findUnique: vi.fn().mockResolvedValue(null) },
      canvasMutation: { findUnique: vi.fn().mockResolvedValue(null), create: vi.fn() },
      canvasVersion: { upsert: vi.fn() },
      asset: { findMany: vi.fn().mockResolvedValue([{ id: 'asset-copy', kind: 'IMAGE' }]) },
      canvas: {
        findFirst: vi.fn().mockResolvedValue(original),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        findUniqueOrThrow: vi.fn().mockResolvedValue({ id: 'canvas-1', projectId: 'project-1', name: '默认场景', sortOrder: 0, revision: 2, productionContext: {}, deletedAt: null, graph: graphWithSnapshot, updatedAt: now }),
      },
      assetReference: { deleteMany: vi.fn().mockResolvedValue({ count: 0 }), createMany: vi.fn().mockResolvedValue({ count: 1 }) },
    };
    const prisma = {
      canvas: { findFirst: vi.fn().mockResolvedValue(original) },
      asset: { findMany: vi.fn().mockResolvedValue([{ id: 'asset-copy', kind: 'IMAGE' }]) },
      $transaction: vi.fn((callback: (client: typeof transaction) => unknown) => callback(transaction)),
    };

    await new CanvasService(prisma as never).save('user-1', 'project-1', { revision: 1, graph: graphWithSnapshot });

    expect(transaction.assetReference.createMany).toHaveBeenCalledWith({ data: [{ assetId: 'asset-copy', nodeId: 'input-1', canvasId: 'canvas-1' }] });
  });
});
