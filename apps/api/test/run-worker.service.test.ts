import { describe, expect, it, vi } from 'vitest';
import { RunWorkerService } from '../src/worker/run-worker.service.js';

describe('RunWorkerService', () => {
  it('applies changed concurrency while busy without cancelling active runs', async () => {
    const queued = Array.from({ length: 5 }, (_, index) => ({ id: `run-${index}`, batchId: null, attempt: 1, inputSnapshot: {} }));
    const releases: Array<() => void> = [];
    const execute = vi.fn(() => new Promise<void>(resolve => releases.push(resolve)));
    const setConcurrency = vi.fn();
    let concurrency = 2;
    const prisma = { refresh: vi.fn().mockResolvedValue(true), run: {
      findMany: vi.fn(async () => [...queued]),
      updateMany: vi.fn(async ({ where }: { where: { id: string } }) => { queued.splice(queued.findIndex(run => run.id === where.id), 1); return { count: 1 }; }),
    } };
    const worker = new RunWorkerService(prisma as never, { execute, setConcurrency } as never, { getOrThrow: () => 8 } as never, undefined, undefined, { getGenerationSettings: () => ({ concurrency }) } as never);
    try {
      await worker.scan();
      expect(execute).toHaveBeenCalledTimes(2);
      concurrency = 4;
      await worker.scan();
      expect(execute).toHaveBeenCalledTimes(4);
      expect(setConcurrency).toHaveBeenLastCalledWith(4);
      concurrency = 1;
      await worker.scan();
      expect(execute).toHaveBeenCalledTimes(4);
      expect(setConcurrency).toHaveBeenLastCalledWith(1);
      expect(queued).toHaveLength(1);
    } finally { releases.forEach(release => release()); await worker.waitForIdle(); }
    await worker.scan();
    expect(execute).toHaveBeenCalledTimes(5);
    releases.at(-1)!();
    await worker.waitForIdle();
  });

  it('runs eight independent jobs before claiming a ninth', async () => {
    const queued = Array.from({ length: 9 }, (_, index) => ({ id: `run-${index}`, batchId: null, attempt: 1, inputSnapshot: {} }));
    let release!: () => void;
    const barrier = new Promise<void>(resolve => { release = resolve; });
    const execute = vi.fn(() => barrier);
    const prisma = { refresh: vi.fn().mockResolvedValue(true), run: {
      findMany: vi.fn(async () => [...queued]),
      updateMany: vi.fn(async ({ where }: { where: { id: string } }) => { queued.splice(queued.findIndex(run => run.id === where.id), 1); return { count: 1 }; }),
    } };
    const worker = new RunWorkerService(prisma as never, { execute } as never, { getOrThrow: () => 8 } as never);
    try {
      await worker.scan();
      expect(execute).toHaveBeenCalledTimes(8);
      expect(queued).toHaveLength(1);
      await worker.scan();
      expect(execute).toHaveBeenCalledTimes(8);
    } finally { release(); await worker.waitForIdle(); }
    await worker.scan();
    await worker.waitForIdle();
    expect(execute).toHaveBeenCalledTimes(9);
  });

  it('keeps a failed AutoDL node failed while only rechecking its existing task result', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-09-04T10:00:00.000Z'));
    const completedAt = new Date('2026-09-04T09:55:00.000Z');
    const updateNodeRuns = vi.fn();
    const updateRuns = vi.fn();
    const prisma = {
      refresh: vi.fn().mockResolvedValue(true),
      run: { updateMany: updateRuns },
      nodeRun: {
        findMany: vi.fn().mockResolvedValue([{
          id: 'node-run-autodl',
          runId: 'run-1',
          attempt: 1,
          providerTaskId: 'existing-task-id',
          output: { kind: 'assets', assetIds: [], _autoDlToken: 'saved-token', _autoDlCompletedAt: completedAt.toISOString() },
          finishedAt: completedAt,
          updatedAt: completedAt,
          run: { status: 'NEEDS_REVIEW', attempt: 1, userId: 'user-1' },
        }]),
        updateMany: updateNodeRuns,
      },
    };
    const autoDl = { queryResult: vi.fn().mockResolvedValue({ state: 'completed-without-result' }) };
    const autoDlConfig = { resolve: vi.fn() };
    const worker = new RunWorkerService(prisma as never, { execute: vi.fn() } as never, {
      getOrThrow: (key: string) => ({ WORKER_CONCURRENCY: 2, WORKER_STALE_AFTER_MS: 60_000, AUTODL_JOB_TIMEOUT_MS: 7_200_000 }[key]),
    } as never, autoDlConfig as never, autoDl as never);

    await worker.reconcileAutoDlOutputMissingRuns();
    vi.useRealTimers();

    expect(autoDl.queryResult).toHaveBeenCalledWith('saved-token', 'existing-task-id');
    expect(autoDlConfig.resolve).not.toHaveBeenCalled();
    expect(updateRuns).not.toHaveBeenCalled();
    expect(updateNodeRuns).not.toHaveBeenCalled();
  });

  it('queues the local attachment step when the final expired-task check finds a video URL', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-09-04T12:00:00.000Z'));
    const completedAt = new Date('2026-09-04T09:55:00.000Z');
    const updateNodeRuns = vi.fn()
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 1 });
    const updateRuns = vi.fn().mockResolvedValue({ count: 1 });
    const prisma = {
      refresh: vi.fn().mockResolvedValue(true),
      run: { updateMany: updateRuns },
      nodeRun: {
        findMany: vi.fn().mockResolvedValue([{
          id: 'node-run-autodl', runId: 'run-1', attempt: 1, providerTaskId: 'existing-task-id',
          output: { kind: 'assets', assetIds: [], _autoDlToken: 'saved-token', _autoDlCompletedAt: completedAt.toISOString() },
          finishedAt: completedAt, updatedAt: completedAt,
          run: { status: 'FAILED', attempt: 1, userId: 'user-1' },
        }]),
        updateMany: updateNodeRuns,
      },
      $transaction: vi.fn((callback: (client: typeof prisma) => unknown) => callback(prisma)),
    };
    const autoDl = { queryResult: vi.fn().mockResolvedValue({ state: 'ready', url: 'https://cdn.example.com/video.mp4' }) };
    const worker = new RunWorkerService(prisma as never, { execute: vi.fn() } as never, {
      getOrThrow: (key: string) => ({ WORKER_CONCURRENCY: 2, WORKER_STALE_AFTER_MS: 60_000, AUTODL_JOB_TIMEOUT_MS: 7_200_000 }[key]),
    } as never, { resolve: vi.fn() } as never, autoDl as never);

    await worker.reconcileAutoDlOutputMissingRuns();
    vi.useRealTimers();

    expect(autoDl.queryResult).toHaveBeenCalledWith('saved-token', 'existing-task-id');
    expect(updateNodeRuns).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: 'node-run-autodl', status: 'FAILED', providerTaskId: 'existing-task-id' }),
      data: expect.objectContaining({
        status: 'WAITING',
        output: expect.objectContaining({ _autoDlResultUrl: 'https://cdn.example.com/video.mp4' }),
      }),
    }));
    expect(updateNodeRuns.mock.calls[0]?.[0]?.data).not.toHaveProperty('providerTaskId');
    expect(updateRuns).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: 'run-1', attempt: 1, status: { in: ['FAILED', 'NEEDS_REVIEW'] } }),
      data: expect.objectContaining({ status: 'QUEUED' }),
    }));
  });

  it('checks an expired failed task only once per worker process when no URL exists', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-09-04T12:00:00.000Z'));
    const completedAt = new Date('2026-09-04T09:55:00.000Z');
    const updateNodeRuns = vi.fn().mockResolvedValue({ count: 1 });
    const candidate = {
      id: 'node-run-autodl', runId: 'run-1', attempt: 1, providerTaskId: 'existing-task-id',
      output: { _autoDlToken: 'saved-token', _autoDlCompletedAt: completedAt.toISOString() },
      finishedAt: completedAt, updatedAt: completedAt,
      run: { status: 'FAILED', attempt: 1, userId: 'user-1' },
    };
    const prisma = {
      refresh: vi.fn().mockResolvedValue(true),
      run: { updateMany: vi.fn() },
      nodeRun: { findMany: vi.fn().mockResolvedValue([candidate]), updateMany: updateNodeRuns },
    };
    const autoDl = { queryResult: vi.fn().mockResolvedValue({ state: 'completed-without-result' }) };
    const worker = new RunWorkerService(prisma as never, { execute: vi.fn() } as never, {
      getOrThrow: (key: string) => ({ WORKER_CONCURRENCY: 2, AUTODL_JOB_TIMEOUT_MS: 7_200_000 }[key]),
    } as never, { resolve: vi.fn() } as never, autoDl as never);

    await worker.reconcileAutoDlOutputMissingRuns();
    await worker.reconcileAutoDlOutputMissingRuns();
    vi.useRealTimers();

    expect(autoDl.queryResult).toHaveBeenCalledOnce();
    expect(updateNodeRuns).toHaveBeenCalledOnce();
    expect(updateNodeRuns).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: 'node-run-autodl', status: 'FAILED' }),
      data: { errorMessage: 'AutoDL 任务完成后已继续查询 10 分钟，仍未返回视频地址' },
    }));
  });

  it('resumes a running task waiting for its result without marking it failed on startup', async () => {
    const completedAt = new Date(Date.now() - 60_000);
    const node = { id: 'node-run-autodl', attempt: 1, status: 'RUNNING', provider: 'autodl', providerTaskId: 'existing-task-id', output: { _autoDlCompletedAt: completedAt.toISOString() } };
    const prisma = {
      refresh: vi.fn().mockResolvedValue(true),
      run: { findMany: vi.fn().mockResolvedValue([{ id: 'run-1', attempt: 1, nodeRuns: [node] }]), update: vi.fn().mockResolvedValue({}) },
      nodeRun: { findMany: vi.fn().mockResolvedValue([node]), updateMany: vi.fn().mockResolvedValue({ count: 0 }) },
    };
    const worker = new RunWorkerService(prisma as never, { execute: vi.fn() } as never, {
      getOrThrow: (key: string) => ({ WORKER_CONCURRENCY: 2, WORKER_STALE_AFTER_MS: 60_000 }[key]),
    } as never);
    await worker.onApplicationBootstrap();
    expect(prisma.run.update).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'run-1' }, data: expect.objectContaining({ status: 'QUEUED' }) }));
    expect(prisma.nodeRun.findMany).not.toHaveBeenCalled();
    expect(prisma.nodeRun.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ providerTaskId: null }) }));
    expect(node).toMatchObject({ status: 'RUNNING', providerTaskId: 'existing-task-id', output: { _autoDlCompletedAt: completedAt.toISOString() } });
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
