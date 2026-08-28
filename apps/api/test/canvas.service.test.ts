import { describe, expect, it, vi } from 'vitest';
import { CanvasService } from '../src/projects/canvas.service.js';

const graph = {
  nodes: [{ id: 'input-1', type: 'input.text' as const, name: '输入', position: { x: 0, y: 0 }, config: { text: 'hello' } }],
  edges: [],
  viewport: { x: 0, y: 0, zoom: 1 },
};

describe('CanvasService', () => {
  it('rejects manual saves while an Agent owns the project canvas', async () => {
    const transaction = {
      agentProjectLock: { findUnique: vi.fn().mockResolvedValue({ sessionId: 'session-1' }) },
      canvas: { updateMany: vi.fn() },
    };
    const prisma = {
      canvas: { findFirst: vi.fn().mockResolvedValue({ id: 'canvas-1', revision: 1 }) },
      asset: { findMany: vi.fn() },
      $transaction: vi.fn((callback: (client: typeof transaction) => unknown) => callback(transaction)),
    };

    await expect(new CanvasService(prisma as never).save('user-1', 'project-1', { revision: 1, graph })).rejects.toMatchObject({
      code: 'AGENT_SESSION_ACTIVE', status: 409,
    });
    expect(transaction.canvas.updateMany).not.toHaveBeenCalled();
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
        findUniqueOrThrow: vi.fn().mockResolvedValue({ id: 'canvas-1', projectId: 'project-1', revision: 2, graph: graphWithSnapshot, updatedAt: now }),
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
