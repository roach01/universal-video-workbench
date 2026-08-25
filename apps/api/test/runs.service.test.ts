import { describe, expect, it, vi } from 'vitest';
import { RunsService } from '../src/runs/runs.service.js';

describe('RunsService detail', () => {
  it('returns node diagnostics and a signed image artifact URL', async () => {
    const createdAt = new Date('2026-08-25T12:00:00.000Z');
    const prisma = {
      run: {
        findFirst: vi.fn().mockResolvedValue({
          id: 'run-1', projectId: 'project-1', mode: 'NODE', targetNodeId: 'image-node', status: 'FAILED', progress: 100, attempt: 1,
          errorCategory: 'APIMART_NOT_CONFIGURED', errorMessage: 'APIMart 尚未配置', createdAt, updatedAt: createdAt,
          nodeRuns: [{
            id: 'node-run-1', nodeId: 'image-node', nodeType: 'generate.image', status: 'FAILED', attempt: 1, provider: 'apimart',
            input: { prompt: '西装定妆照' }, output: null, errorCategory: 'APIMART_NOT_CONFIGURED', errorMessage: 'APIMart 尚未配置',
            startedAt: createdAt, finishedAt: createdAt, updatedAt: createdAt,
          }],
          artifacts: [{
            id: 'artifact-1', nodeRunId: 'node-run-1', assetId: 'asset-1', kind: 'IMAGE', name: '定妆图.png', mimeType: 'image/png',
            textContent: null, jsonContent: null, createdAt,
          }],
        }),
      },
    };
    const assets = { createAccessUrl: vi.fn().mockResolvedValue({ url: 'https://r2.test/output', expiresIn: 900 }) };
    const service = new RunsService(prisma as never, assets as never);

    const detail = await service.detail('user-1', 'run-1');

    expect(detail.nodeRuns[0]?.diagnostic).toMatchObject({ reason: 'APIMart 尚未配置', retryable: true });
    expect(detail.artifacts[0]).toMatchObject({ name: '定妆图.png', url: 'https://r2.test/output' });
    expect(assets.createAccessUrl).toHaveBeenCalledWith('user-1', 'asset-1');
  });
});
