import { describe, expect, it, vi } from 'vitest';
import { canvasGraphSchema } from '@uvb/contracts';
import { RunsService } from '../src/runs/runs.service.js';
import { DomainError } from '../src/common/domain-error.js';
import { RunExecutorService } from '../src/worker/run-executor.service.js';

describe('graceful run drain', () => {
  it('recovers the submitted draw, stops later draws and dependencies, then resumes only missing work', async () => {
    const graph = canvasGraphSchema.parse({ nodes: [
      { id: 'first', type: 'generate.image', name: 'first', nameMode: 'manual', position: { x: 0, y: 0 }, config: { prompt: 'portrait', generationCount: 2 } },
      { id: 'later', type: 'generate.image', name: 'later', nameMode: 'manual', position: { x: 300, y: 0 }, config: { prompt: 'later frame', generationCount: 1 } },
    ], edges: [{ id: 'edge', source: 'first', target: 'later' }], viewport: { x: 0, y: 0, zoom: 1 } });
    const run = { id: 'run', userId: 'user', projectId: 'project', workerId: 'worker', attempt: 1, status: 'RUNNING', stopScheduling: false, cancelRequestedAt: null, progress: 0, canvasVersion: { graph }, batchId: null };
    const nodes = graph.nodes.map(node => ({ id: `nr-${node.id}`, nodeId: node.id, nodeType: node.type, attempt: 1, status: 'WAITING', providerTaskId: null as string | null, input: null as unknown, output: null as unknown, provider: null as string | null, errorCategory: null as string | null, errorMessage: null as string | null }));
    const stored: Array<{ id: string; sourceRunId: string; sourceNodeRunId: string; kind: string; originalName: string; mimeType: string }> = [];
    const artifacts: Array<{ nodeRunId: string; assetId: string }> = [];
    const prisma = {
      run: {
        findFirst: vi.fn(async () => ({ ...run, nodeRuns: nodes.map(node => ({ ...node })) })),
        findUnique: vi.fn(async () => ({ ...run })),
        updateMany: vi.fn(async ({ where, data }: { where: Record<string, unknown>; data: object }) => {
          const match = Object.entries(where).every(([key, value]) => typeof value === 'object' && value !== null || run[key as keyof typeof run] === value);
          if (match) Object.assign(run, data);
          return { count: match ? 1 : 0 };
        }),
      },
      nodeRun: { update: vi.fn(async ({ where, data }: { where: { id: string }; data: object }) => Object.assign(nodes.find(node => node.id === where.id)!, data)), updateMany: vi.fn() },
      asset: {
        findMany: vi.fn(async ({ where }: { where: { sourceNodeRunId?: string; id?: { in: string[] } } }) => stored.filter(asset => where.sourceNodeRunId ? asset.sourceNodeRunId === where.sourceNodeRunId : where.id?.in.includes(asset.id))),
        findUnique: vi.fn(async ({ where }: { where: { id: string } }) => stored.find(asset => asset.id === where.id)),
      },
      artifact: { findFirst: vi.fn(async ({ where }: { where: { nodeRunId: string; assetId: string } }) => artifacts.find(item => item.nodeRunId === where.nodeRunId && item.assetId === where.assetId)), create: vi.fn(async ({ data }: { data: { nodeRunId: string; assetId: string } }) => { artifacts.push(data); }) },
    };
    Object.assign(prisma, { $transaction: async (work: (transaction: typeof prisma) => unknown) => work(prisma) });
    let charged = 0;
    const providers = {
      submit: vi.fn(async (_input: unknown, onSubmitting: (provider: string) => Promise<void>) => { await onSubmitting('image'); charged++; return `task-${charged}`; }),
      poll: vi.fn(async (_task: string, mayPoll: () => Promise<boolean>) => {
        if (charged === 1) run.stopScheduling = true;
        expect(await mayPoll()).toBe(true);
        return '/result';
      }),
      downloadResult: vi.fn(async () => ({ body: new Uint8Array([1]), mimeType: 'image/png' })),
    };
    const assets = {
      createProviderReference: vi.fn(async () => '/reference.png'),
      storeGenerated: vi.fn(async (input: { nodeRunId: string }) => { const asset = { id: `asset-${stored.length + 1}`, sourceRunId: 'run', sourceNodeRunId: input.nodeRunId, kind: 'IMAGE', originalName: 'image.png', mimeType: 'image/png' }; stored.push(asset); return asset; }),
    };
    const executor = new RunExecutorService(prisma as never, {} as never, providers as never, assets as never, { getOrThrow: () => 6 } as never, {} as never);
    await executor.execute('run', 'worker');
    expect(charged).toBe(1);
    expect(stored.map(asset => asset.id)).toEqual(['asset-1']);
    expect(artifacts.map(item => item.assetId)).toEqual(['asset-1']);
    expect(run.status).toBe('PAUSED');
    expect(nodes.map(node => node.status)).toEqual(['WAITING', 'WAITING']);
    Object.assign(run, { status: 'RUNNING', workerId: 'worker', stopScheduling: false });
    await executor.execute('run', 'worker');
    expect(charged).toBe(3);
    expect(stored).toHaveLength(3);
    expect(new Set(artifacts.map(item => item.assetId)).size).toBe(3);
    expect(run.status).toBe('SUCCEEDED');
  });

  it.each([
    { savedAsset: false, resultUrl: false },
    { savedAsset: false, resultUrl: true },
    { savedAsset: true, resultUrl: false },
  ])('drains old paid H3 with failed/missing references and immutable inputs ($savedAsset, $resultUrl)', async ({ savedAsset, resultUrl }) => {
    const frozen = { inputHash: 'paid-v1', providerPrompt: 'Actual paid prompt', audioSlice: { derivedAssetId: 'paid-wav' } };
    const graph = canvasGraphSchema.parse({ nodes: [
      { id: 'failed-reference', type: 'generate.image', name: 'failed-reference', position: { x: 0, y: 0 }, config: { prompt: 'reference' } },
      { id: 'missing-reference', type: 'asset.reference', name: 'missing-reference', position: { x: 0, y: 300 }, config: { assetIds: ['removed-image'] } },
      { id: 'paid', type: 'generate.video', name: 'paid', nameMode: 'manual', position: { x: 400, y: 0 }, config: { provider: 'autodl', resolution: '768p', durationSeconds: 5, generationCount: 2, mv: { takeId: 'paid', mode: 'performance' }, prompt: 'PLANNING ONLY - obsolete prompt must not run through the new compiler' } },
    ], edges: [{ id: 'one', source: 'failed-reference', target: 'paid' }, { id: 'two', source: 'missing-reference', target: 'paid' }], viewport: { x: 0, y: 0, zoom: 1 } });
    const paid = { id: 'paid-nr', nodeId: 'paid', nodeType: 'generate.video', attempt: 1, status: 'RUNNING', providerTaskId: 'old-task', provider: 'autodl', input: { generationInputSnapshot: frozen }, output: { kind: 'assets', assetIds: [], _completedDraws: 0, ...(resultUrl ? { _autoDlResultUrl: '/saved-result.mp4' } : { _autoDlToken: 'saved-task-token' }) } };
    const run = { id: 'run', userId: 'user', projectId: 'project', canvasId: 'canvas', workerId: 'worker', status: 'RUNNING', stopScheduling: true, cancelRequestedAt: null, attempt: 1, batchId: null, progress: 0, canvasVersion: { graph }, nodeRuns: [paid, { id: 'failed-nr', nodeId: 'failed-reference', nodeType: 'generate.image', attempt: 1, status: 'FAILED', providerTaskId: null, output: null }] };
    const asset = { id: 'saved-video', sourceNodeRunId: 'paid-nr', sourceRunId: 'run', kind: 'VIDEO', originalName: 'paid.mp4', mimeType: 'video/mp4' };
    const prisma = {
      run: {
        findFirst: vi.fn(async () => run), findUnique: vi.fn(async () => run),
        updateMany: vi.fn(async ({ where, data }: { where: Record<string, unknown>; data: object }) => {
          const match = Object.entries(where).every(([key, value]) => value !== null && typeof value === 'object' || run[key as keyof typeof run] === value);
          if (match) Object.assign(run, data);
          return { count: match ? 1 : 0 };
        }),
      },
      nodeRun: { update: vi.fn().mockResolvedValue({}) },
      asset: { findMany: vi.fn().mockResolvedValue(savedAsset ? [asset] : []), findUnique: vi.fn().mockResolvedValue(asset) },
      artifact: { create: vi.fn().mockResolvedValue({}) },
    };
    const assets = { storeGeneratedFile: vi.fn().mockResolvedValue(asset) };
    const provider = {
      submit: vi.fn(), downloadToFile: vi.fn().mockResolvedValue({ mimeType: 'video/mp4' }),
      waitForResult: vi.fn(async (_token: string, _task: string, control: () => Promise<string>) => { expect(await control()).toBe('run'); return '/completed.mp4'; }),
    };
    const providerConfig = { resolve: vi.fn().mockRejectedValue(new Error('provider config is now disabled')) };
    const executor = new RunExecutorService(prisma as never, {} as never, {} as never, assets as never, { getOrThrow: () => 6 } as never, {} as never, undefined, providerConfig as never, provider as never);
    await executor.execute('run', 'worker');
    expect(run.status).toBe('PAUSED');
    expect(provider.submit).not.toHaveBeenCalled();
    expect(providerConfig.resolve).not.toHaveBeenCalled();
    expect(provider.waitForResult).toHaveBeenCalledTimes(savedAsset || resultUrl ? 0 : 1);
    expect(provider.downloadToFile).toHaveBeenCalledTimes(savedAsset ? 0 : 1);
    expect(assets.storeGeneratedFile).toHaveBeenCalledTimes(savedAsset ? 0 : 1);
    if (!savedAsset) expect(assets.storeGeneratedFile).toHaveBeenCalledWith(expect.objectContaining({ metadata: expect.objectContaining({ generationInputSnapshot: frozen }) }));
    expect(prisma.nodeRun.update).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'paid-nr' }, data: { status: 'WAITING' } }));
    expect(prisma.nodeRun.update.mock.calls.some(([arg]) => arg.where.id === 'paid-nr' && 'input' in arg.data)).toBe(false);
    expect(prisma.nodeRun.update.mock.calls.some(([arg]) => arg.where.id === 'paid-nr' && ['FAILED', 'BLOCKED'].includes(arg.data.status))).toBe(false);
    expect(prisma.artifact.create).toHaveBeenCalledTimes(1);
  });

  it('refuses a paid submission reservation after stop has committed', async () => {
    const prisma = { run: { updateMany: vi.fn().mockResolvedValue({ count: 0 }) }, nodeRun: { update: vi.fn() } };
    Object.assign(prisma, { $transaction: (work: (transaction: typeof prisma) => unknown) => work(prisma) });
    const executor = new RunExecutorService(prisma as never, {} as never, {} as never, {} as never, { getOrThrow: () => 1 } as never, {} as never);
    const reserve = executor as unknown as { markSubmitting: (...args: string[]) => Promise<void> };
    await expect(reserve.markSubmitting('run', 'worker', 'node', 'autodl')).rejects.toThrow('RUN_INTERRUPTED');
    expect(prisma.nodeRun.update).not.toHaveBeenCalled();
    expect(prisma.run.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ stopScheduling: false, status: 'RUNNING', workerId: 'worker' }) }));
  });

  it('rechecks stop intent before a secondary-token submission after a definite rate limit', async () => {
    const autoDl = { submit: vi.fn().mockRejectedValue(new DomainError('AUTODL_RATE_LIMITED', 'limited')) };
    const executor = new RunExecutorService({} as never, {} as never, {} as never, {} as never, { getOrThrow: () => 1 } as never, {} as never, undefined, undefined, autoDl as never);
    const reserve = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('RUN_INTERRUPTED'));
    const submit = executor as unknown as { submitAutoDlWithFailover: (connection: object, input: object, reserve: () => Promise<void>) => Promise<unknown> };
    await expect(submit.submitAutoDlWithFailover({ apiToken: 'primary', apiTokens: ['primary', 'backup'] }, {}, reserve)).rejects.toThrow('RUN_INTERRUPTED');
    expect(autoDl.submit).toHaveBeenCalledTimes(1);
    expect(reserve).toHaveBeenCalledTimes(2);
  });

  it.each(['RUNNING', 'QUEUED'])('persists stop intent for %s without cancelling a submitted provider task', async (status) => {
    const run = { status, attempt: 1 };
    const prisma = { run: { updateMany: vi.fn().mockResolvedValue({ count: 1 }), findUniqueOrThrow: vi.fn().mockResolvedValue(run), update: vi.fn() }, nodeRun: { count: vi.fn().mockResolvedValue(1) } };
    Object.assign(prisma, { $transaction: (work: (transaction: typeof prisma) => unknown) => work(prisma) });
    const service = new RunsService(prisma as never, {} as never);
    vi.spyOn(service, 'detail').mockResolvedValue({} as never);
    await service.stopScheduling('user', 'run');
    expect(prisma.run.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: { stopScheduling: true } }));
    expect(prisma.run.update).not.toHaveBeenCalled();
  });

  it('pauses a queued run without in-flight work and does not reset ambiguous runs', async () => {
    const prisma = { run: { updateMany: vi.fn().mockResolvedValue({ count: 1 }), findUniqueOrThrow: vi.fn().mockResolvedValue({ status: 'QUEUED', attempt: 1 }), update: vi.fn() }, nodeRun: { count: vi.fn().mockResolvedValue(0) } };
    Object.assign(prisma, { $transaction: (work: (transaction: typeof prisma) => unknown) => work(prisma) });
    const service = new RunsService(prisma as never, {} as never);
    vi.spyOn(service, 'detail').mockResolvedValue({} as never);
    await service.stopScheduling('user', 'run');
    expect(prisma.run.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: 'PAUSED' }) }));
    prisma.run.updateMany.mockResolvedValue({ count: 0 });
    await expect(service.stopScheduling('user', 'ambiguous-run')).rejects.toMatchObject({ code: 'RUN_NOT_PAUSABLE' });
    await expect(service.resume('user', 'ambiguous-run')).rejects.toMatchObject({ code: 'RUN_NOT_RESUMABLE' });
    expect(prisma.run.updateMany).toHaveBeenLastCalledWith(expect.objectContaining({ where: expect.objectContaining({ status: 'PAUSED' }), data: expect.objectContaining({ stopScheduling: false }) }));
  });
});
