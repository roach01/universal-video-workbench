import { describe, expect, it, vi } from 'vitest';
import { CanvasService } from '../src/projects/canvas.service.js';

const graph = {
  nodes: [{ id: 'input-1', type: 'input.text' as const, name: '输入', position: { x: 0, y: 0 }, config: { text: 'hello' } }],
  edges: [],
  viewport: { x: 0, y: 0, zoom: 1 },
};

describe('CanvasService', () => {
  it('returns a revision conflict instead of overwriting a newer canvas', async () => {
    const prisma = {
      canvas: { findFirst: vi.fn().mockResolvedValue({ id: 'canvas-1', revision: 2 }) },
      asset: { findMany: vi.fn() },
      $transaction: vi.fn(async (callback: (tx: unknown) => unknown) => callback({
        canvas: { updateMany: vi.fn().mockResolvedValue({ count: 0 }) },
      })),
    };
    const service = new CanvasService(prisma as never);

    await expect(service.save('user-1', 'project-1', { revision: 1, graph })).rejects.toMatchObject({
      code: 'CANVAS_REVISION_CONFLICT',
      status: 409,
    });
  });
});
