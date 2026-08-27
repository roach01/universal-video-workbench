import { describe, expect, it, vi } from 'vitest';
import { RunWorkerService } from '../src/worker/run-worker.service.js';

describe('RunWorkerService', () => {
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

  it('marks an abandoned ambiguous paid submission for manual review', async () => {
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

    expect(updateRun).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: 'NEEDS_REVIEW' }) }));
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
