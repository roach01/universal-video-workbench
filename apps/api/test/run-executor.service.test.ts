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

  it('renders upstream image mentions as node names instead of private asset JSON', async () => {
    const graph = {
      nodes: [
        { id: 'asset-node', type: 'asset.reference', name: '人物参考', position: { x: 0, y: 0 }, config: { assetIds: ['asset-1'] } },
        {
          id: 'image-node', type: 'generate.image', name: '生图', position: { x: 200, y: 0 },
          config: {
            prompt: '{{node:asset-node}} 西装定妆照', size: '1:1', resolution: '1k', imageAssetIds: [],
            content: { html: '<p></p>', template: '{{node:asset-node}} 西装定妆照', mentions: ['asset-node'] },
          },
        },
      ],
      edges: [{ id: 'asset-image', source: 'asset-node', target: 'image-node' }],
      viewport: { x: 0, y: 0, zoom: 1 },
    };
    const prisma = {
      run: {
        findFirst: vi.fn().mockResolvedValue({
          id: 'run-1', userId: 'user-1', projectId: 'project-1', batchId: null, attempt: 1, workerId: 'worker-1',
          canvasVersion: { graph },
          nodeRuns: [
            { id: 'asset-run', nodeId: 'asset-node', nodeType: 'asset.reference', attempt: 1, status: 'SUCCEEDED', output: { kind: 'assets', assetIds: ['asset-1'] }, providerTaskId: null, errorCategory: null, errorMessage: null },
            { id: 'image-run', nodeId: 'image-node', nodeType: 'generate.image', attempt: 1, status: 'WAITING', output: null, providerTaskId: null, errorCategory: null, errorMessage: null },
          ],
        }),
        findUnique: vi.fn().mockResolvedValue({ status: 'RUNNING', workerId: 'worker-1', cancelRequestedAt: null }),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      nodeRun: { update: vi.fn().mockResolvedValue({}) },
      asset: {
        findMany: vi.fn().mockResolvedValue([{ id: 'asset-1' }]),
        findUnique: vi.fn().mockResolvedValue({ id: 'generated-1', sourceRunId: 'run-1', kind: 'IMAGE', originalName: '生图.png', mimeType: 'image/png' }),
      },
      artifact: { create: vi.fn().mockResolvedValue({}) },
    };
    const apiMart = {
      submit: vi.fn().mockResolvedValue('task-1'),
      poll: vi.fn().mockResolvedValue('https://getapib.org/f/image/result.png'),
      downloadResult: vi.fn().mockResolvedValue({ body: new Uint8Array([1]), mimeType: 'image/png' }),
    };
    const assets = {
      createAccessUrl: vi.fn().mockResolvedValue({ url: 'https://r2.example/reference.png' }),
      storeGenerated: vi.fn().mockResolvedValue({ id: 'generated-1' }),
    };
    const service = new RunExecutorService(
      prisma as never,
      { generate: vi.fn() } as never,
      apiMart as never,
      assets as never,
      { getOrThrow: () => 10_000 } as never,
    );

    await service.execute('run-1', 'worker-1');

    expect(apiMart.submit).toHaveBeenCalledWith(expect.objectContaining({ prompt: '@人物参考 西装定妆照' }));
  });
});
