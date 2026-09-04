import { describe, expect, it, vi } from 'vitest';
import { RunWorkerService } from '../src/worker/run-worker.service.js';

describe('RunWorkerService', () => {
  it('requeues legacy AutoDL output-missing failures when the worker starts', async () => {
    const completedAt = new Date('2026-09-04T09:25:25.668Z');
    const updateNodeRuns = vi.fn()
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 1 });
    const updateRuns = vi.fn().mockResolvedValue({ count: 1 });
    const prisma = {
      refresh: vi.fn().mockResolvedValue(true),
      run: { findMany: vi.fn().mockResolvedValue([]), updateMany: updateRuns },
      nodeRun: {
        findMany: vi.fn().mockResolvedValue([{
          id: 'node-run-autodl',
          runId: 'run-1',
          attempt: 1,
          output: { kind: 'assets', assetIds: [], _autoDlToken: 'saved-token' },
          finishedAt: completedAt,
          updatedAt: completedAt,
          run: { status: 'NEEDS_REVIEW', attempt: 1 },
        }]),
        updateMany: updateNodeRuns,
      },
      $transaction: vi.fn((callback: (client: typeof prisma) => unknown) => callback(prisma)),
    };
    const worker = new RunWorkerService(prisma as never, { execute: vi.fn() } as never, {
      getOrThrow: (key: string) => key === 'WORKER_CONCURRENCY' ? 2 : 60_000,
    } as never);

    await worker.onApplicationBootstrap();

    expect(updateRuns).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: 'run-1', attempt: 1, status: { in: ['FAILED', 'NEEDS_REVIEW'] } }),
      data: expect.objectContaining({ status: 'QUEUED', workerId: null, heartbeatAt: null, finishedAt: null }),
    }));
    expect(updateNodeRuns).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: 'node-run-autodl', status: 'FAILED', errorCategory: 'AUTODL_VIDEO_OUTPUT_MISSING' }),
      data: expect.objectContaining({
        status: 'RUNNING',
        output: expect.objectContaining({ _autoDlToken: 'saved-token', _autoDlCompletedAt: completedAt.toISOString() }),
        errorCategory: null,
        errorMessage: null,
        finishedAt: null,
      }),
    }));
    expect(updateNodeRuns.mock.calls[0]?.[0]?.data).not.toHaveProperty('providerTaskId');
    expect(updateNodeRuns).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ runId: 'run-1', attempt: 1, status: 'BLOCKED', errorCategory: 'UPSTREAM_NODE_FAILED' }),
      data: expect.objectContaining({ status: 'WAITING' }),
    }));
  });

  it('executes only runs won by the atomic QUEUED to RUNNING claim', async () => {
    const execute = vi.fn().mockResolvedValue(undefined);
    const updateMany = vi.fn()
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 0 });
    const prisma = {
      refresh: vi.fn().mockResolvedValue(true),
      run: {
        findMany: vi.fn().mockResolvedValue([{ id: 'run-1' }, { id: 'run-2' }]),
        updateMany,
      },
    };
    const config = { getOrThrow: (key: string) => ({ WORKER_CONCURRENCY: 2, WORKER_STALE_AFTER_MS: 60_000 }[key]) };
    const worker = new RunWorkerService(prisma as never, { execute } as never, config as never);

    await worker.scan();
    await worker.waitForIdle();

    expect(updateMany).toHaveBeenCalledTimes(2);
    expect(execute).toHaveBeenCalledOnce();
    expect(execute).toHaveBeenCalledWith('run-1', expect.any(String));
  });

  it('keeps a downstream run waiting while its bound upstream node is still running', async () => {
    const execute = vi.fn();
    const updateMany = vi.fn();
    const prisma = {
      refresh: vi.fn().mockResolvedValue(true),
      run: {
        findMany: vi.fn().mockResolvedValue([{
          id: 'run-downstream', batchId: null, attempt: 1,
          inputSnapshot: { upstreamRunDependencies: [{ nodeId: 'keyframe', nodeRunId: 'node-run-keyframe' }] },
        }]),
        updateMany,
      },
      nodeRun: { findMany: vi.fn().mockResolvedValue([{
        id: 'node-run-keyframe', status: 'RUNNING', output: null, run: { status: 'RUNNING' },
      }]) },
    };
    const worker = new RunWorkerService(prisma as never, { execute } as never, {
      getOrThrow: (key: string) => key === 'WORKER_CONCURRENCY' ? 2 : 60_000,
    } as never);

    await worker.scan();
    await worker.waitForIdle();

    expect(updateMany).not.toHaveBeenCalled();
    expect(execute).not.toHaveBeenCalled();
  });

  it('hydrates a finished upstream result and then executes the waiting downstream run', async () => {
    const execute = vi.fn().mockResolvedValue(undefined);
    const now = new Date('2026-09-03T08:10:00.000Z');
    const source = {
      id: 'node-run-keyframe', nodeId: 'keyframe', nodeType: 'generate.image', status: 'SUCCEEDED',
      input: { prompt: '雨夜车内' }, output: { kind: 'assets', assetIds: ['asset-keyframe'] },
      startedAt: now, finishedAt: now, run: { status: 'SUCCEEDED' },
      artifacts: [{ assetId: 'asset-keyframe', kind: 'IMAGE', name: '关键帧.png', mimeType: 'image/png', textContent: null, jsonContent: null }],
    };
    const nodeRunFindMany = vi.fn()
      .mockResolvedValueOnce([source])
      .mockResolvedValueOnce([source]);
    const nodeRunCreate = vi.fn().mockResolvedValue({ id: 'cached-keyframe' });
    const artifactCreateMany = vi.fn().mockResolvedValue({ count: 1 });
    const assetReferenceCreateMany = vi.fn().mockResolvedValue({ count: 1 });
    const updateMany = vi.fn().mockResolvedValue({ count: 1 });
    const prisma = {
      refresh: vi.fn().mockResolvedValue(true),
      run: {
        findMany: vi.fn().mockResolvedValue([{
          id: 'run-downstream', batchId: null, attempt: 1,
          inputSnapshot: { upstreamRunDependencies: [{ nodeId: 'keyframe', nodeRunId: 'node-run-keyframe' }] },
        }]),
        updateMany,
      },
      nodeRun: { findMany: nodeRunFindMany, findUnique: vi.fn().mockResolvedValue(null), create: nodeRunCreate },
      asset: { findMany: vi.fn().mockResolvedValue([{ id: 'asset-keyframe' }]) },
      artifact: { createMany: artifactCreateMany },
      assetReference: { createMany: assetReferenceCreateMany },
      $transaction: vi.fn((callback: (client: typeof prisma) => unknown) => callback(prisma)),
    };
    const worker = new RunWorkerService(prisma as never, { execute } as never, {
      getOrThrow: (key: string) => key === 'WORKER_CONCURRENCY' ? 2 : 60_000,
    } as never);

    await worker.scan();
    await worker.waitForIdle();

    expect(nodeRunCreate).toHaveBeenCalledWith({ data: expect.objectContaining({
      runId: 'run-downstream', nodeId: 'keyframe', nodeType: 'generate.image', attempt: 1,
      status: 'SUCCEEDED', provider: 'cache', output: { kind: 'assets', assetIds: ['asset-keyframe'] },
    }) });
    expect(artifactCreateMany).toHaveBeenCalledWith({ data: [expect.objectContaining({ runId: 'run-downstream', nodeRunId: 'cached-keyframe', assetId: 'asset-keyframe' })] });
    expect(assetReferenceCreateMany).toHaveBeenCalledWith({ data: [{ assetId: 'asset-keyframe', runId: 'run-downstream', nodeId: 'keyframe' }] });
    expect(execute).toHaveBeenCalledWith('run-downstream', expect.any(String));
  });

  it('fails a waiting downstream run when the bound upstream node fails', async () => {
    const execute = vi.fn();
    const updateMany = vi.fn().mockResolvedValue({ count: 1 });
    const blockWaiting = vi.fn().mockResolvedValue({ count: 1 });
    const prisma = {
      refresh: vi.fn().mockResolvedValue(true),
      run: {
        findMany: vi.fn().mockResolvedValue([{
          id: 'run-downstream', batchId: null, attempt: 1,
          inputSnapshot: { upstreamRunDependencies: [{ nodeId: 'keyframe', nodeRunId: 'node-run-keyframe' }] },
        }]),
        updateMany,
      },
      nodeRun: {
        findMany: vi.fn().mockResolvedValue([{ id: 'node-run-keyframe', status: 'FAILED', output: null, run: { status: 'FAILED' } }]),
        updateMany: blockWaiting,
      },
      $transaction: vi.fn(async (operations: unknown[]) => Promise.all(operations)),
    };
    const worker = new RunWorkerService(prisma as never, { execute } as never, {
      getOrThrow: (key: string) => key === 'WORKER_CONCURRENCY' ? 2 : 60_000,
    } as never);

    await worker.scan();

    expect(updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: 'run-downstream', status: 'QUEUED' }),
      data: expect.objectContaining({ status: 'FAILED', errorCategory: 'UPSTREAM_NODE_FAILED' }),
    }));
    expect(blockWaiting).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ runId: 'run-downstream', status: 'WAITING' }),
      data: expect.objectContaining({ status: 'BLOCKED', errorCategory: 'UPSTREAM_NODE_FAILED' }),
    }));
    expect(execute).not.toHaveBeenCalled();
  });

  it('quarantines an abandoned ambiguous submission and requeues its safe siblings', async () => {
    const updateRun = vi.fn();
    const updateNode = vi.fn();
    const prisma = {
      refresh: vi.fn().mockResolvedValue(true),
      run: {
        findMany: vi.fn().mockResolvedValue([{
          id: 'run-1',
          attempt: 1,
          nodeRuns: [{ id: 'node-run-1', attempt: 1, status: 'SUBMITTING', provider: 'apimart', providerTaskId: null }],
        }]),
        update: updateRun.mockResolvedValue({}),
      },
      $transaction: vi.fn(async (operations: unknown[]) => Promise.all(operations)),
      nodeRun: { update: updateNode.mockResolvedValue({}) },
    };
    const config = { getOrThrow: () => 2 };
    const worker = new RunWorkerService(prisma as never, { execute: vi.fn() } as never, config as never);

    await worker.recoverStaleRuns();

    expect(updateRun).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: 'QUEUED', workerId: null, heartbeatAt: null, startedAt: null, finishedAt: null }),
    }));
    expect(updateNode).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: 'NEEDS_REVIEW' }) }));
  });

  it('uses the configured stale heartbeat window with fake time', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-08-25T12:00:00.000Z'));
    const findMany = vi.fn().mockResolvedValue([]);
    const worker = new RunWorkerService({ refresh: vi.fn().mockResolvedValue(true), run: { findMany } } as never, { execute: vi.fn() } as never, {
      getOrThrow: (key: string) => key === 'WORKER_CONCURRENCY' ? 2 : 60_000,
    } as never);

    await worker.recoverStaleRuns();

    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { status: 'RUNNING', heartbeatAt: { lt: new Date('2026-08-25T11:59:00.000Z') } } }));
    vi.useRealTimers();
  });
});
