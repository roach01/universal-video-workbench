import { HttpStatus } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { DomainError } from '../src/common/domain-error.js';
import { RunExecutorService } from '../src/worker/run-executor.service.js';

describe('RunExecutorService diagnostics', () => {
  it('preserves a provider domain error on both the node and the run', async () => {
    const graph = {
      nodes: [{
        id: 'image-node',
        type: 'generate.image',
        name: '生图',
        position: { x: 0, y: 0 },
        config: { prompt: '生成一张图', size: '1:1', resolution: '1k', imageAssetIds: [] },
      }],
      edges: [],
      viewport: { x: 0, y: 0, zoom: 1 },
    };
    const prisma = {
      run: {
        findFirst: vi.fn().mockResolvedValue({
          id: 'run-1',
          userId: 'user-1',
          projectId: 'project-1',
          batchId: null,
          attempt: 1,
          workerId: 'worker-1',
          canvasVersion: { graph },
          nodeRuns: [{ id: 'node-run-1', nodeId: 'image-node', nodeType: 'generate.image', attempt: 1, status: 'WAITING', output: null, providerTaskId: null }],
        }),
        findUnique: vi.fn().mockResolvedValue({ status: 'RUNNING', workerId: 'worker-1', cancelRequestedAt: null }),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      nodeRun: { update: vi.fn().mockResolvedValue({}) },
      asset: { findMany: vi.fn().mockResolvedValue([]) },
    };
    const apiMart = {
      submit: vi.fn().mockRejectedValue(new DomainError('APIMART_NOT_CONFIGURED', 'APIMart 尚未配置', HttpStatus.SERVICE_UNAVAILABLE)),
    };
    const service = new RunExecutorService(
      prisma as never,
      { generate: vi.fn() } as never,
      apiMart as never,
      {} as never,
      { getOrThrow: () => 10_000 } as never,
    );

    await service.execute('run-1', 'worker-1');

    expect(prisma.nodeRun.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: 'FAILED', errorCategory: 'APIMART_NOT_CONFIGURED', errorMessage: 'APIMart 尚未配置' }),
    }));
    expect(prisma.run.updateMany).toHaveBeenLastCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: 'FAILED', errorCategory: 'APIMART_NOT_CONFIGURED', errorMessage: 'APIMart 尚未配置' }),
    }));
  });
});
