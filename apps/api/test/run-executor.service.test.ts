import { HttpStatus } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { DomainError } from '../src/common/domain-error.js';
import { ProviderSubmissionUncertainError } from '../src/providers/provider-errors.js';
import { AI_DRAMA_SYSTEM_SKILL, MINIMAX_H3_SYSTEM_SKILL, ONEIRIC_SYSTEM_SKILLS } from '../src/skills/system-skills.js';
import { canvasGraphSchema } from '@uvb/contracts';
import {
  assertAutoDlInlineReferenceLimit,
  AUTO_DL_INLINE_REFERENCE_MAX_BYTES,
  normalizeGeneratedAssetTitle,
  resolveVideoInputAssetIds,
  RunExecutorService,
} from '../src/worker/run-executor.service.js';

const textSelection = { textProviderConfigId: 'text-config-1', textModelId: 'deepseek-v4-flash' };
const textResult = (text: string) => ({ text, provider: 'deepseek' as const, configName: 'DeepSeek' });

function transactional<T extends object>(prisma: T): T {
  return Object.assign(prisma, { $transaction: vi.fn(async (work: ((tx: T) => unknown) | Promise<unknown>[]) => typeof work === 'function' ? work(prisma) : Promise.all(work)) });
}

describe('RunExecutorService diagnostics', () => {
  it('passes only the cover to output nodes without changing stored candidates', async () => {
    const graph = canvasGraphSchema.parse({ nodes: [
      { id: 'image', type: 'generate.image', name: 'image', position: { x: 0, y: 0 }, config: { prompt: 'portrait' }, coverAssetId: 'second' },
      { id: 'out', type: 'output', name: 'out', position: { x: 300, y: 0 }, config: {} },
    ], edges: [{ id: 'edge', source: 'image', target: 'out' }], viewport: { x: 0, y: 0, zoom: 1 } });
    const upstream = [{ nodeId: 'image', status: 'SUCCEEDED', output: { kind: 'assets', assetIds: ['first', 'second', 'third'] } }];
    const service = new RunExecutorService({ nodeRun: { update: vi.fn() } } as never, {} as never, {} as never, {} as never, { getOrThrow: () => 8 } as never, {} as never);
    const output = await (service as unknown as { executeNode: (...args: unknown[]) => Promise<unknown> }).executeNode(
      {}, graph.nodes[1], { id: 'out-run' }, upstream, graph, 'worker', async () => undefined,
    );
    expect(output).toMatchObject({ values: [{ assetIds: ['second'] }] });
    expect(upstream[0]!.output.assetIds).toEqual(['first', 'second', 'third']);
  });

  it('extracts the video cover without adoption and rejects missing sources', async () => {
    const graph = canvasGraphSchema.parse({ nodes: [
      { id: 'previous', type: 'generate.video', name: 'previous', position: { x: 0, y: 0 }, selectedOutputAssetId: 'chosen', config: { provider: 'autodl', prompt: 'walk' } },
      { id: 'frame', type: 'asset.reference', name: 'tail', position: { x: 300, y: 0 }, config: { assetIds: [], videoFrame: { sourceNodeId: 'previous', selection: { position: 'last', timeMs: 5000 } } } },
      { id: 'next', type: 'generate.video', name: 'next', position: { x: 600, y: 0 }, config: { provider: 'autodl', prompt: '{{node:frame}} Continue.' } },
    ], edges: [{ id: 'a', source: 'previous', target: 'frame' }, { id: 'b', source: 'frame', target: 'next' }], viewport: { x: 0, y: 0, zoom: 1 } });
    const media = { extractVideoFrame: vi.fn().mockResolvedValue({ asset: { id: 'tail-image' }, frame: { sourceAssetId: 'current', timeMs: 4960 } }) };
    const prisma = { nodeRun: { update: vi.fn() } };
    const service = new RunExecutorService(transactional(prisma) as never, {} as never, {} as never, {} as never, { getOrThrow: () => 6 } as never, {} as never, undefined, undefined, media as never);
    const execute = (upstream: unknown[], inputGraph = graph) => (service as unknown as { executeNode: (...args: unknown[]) => Promise<Record<string, unknown>> }).executeNode({ id: 'run', userId: 'user', projectId: 'project' }, graph.nodes[1], { id: 'nr', nodeId: 'frame' }, upstream, inputGraph, 'worker', async () => undefined);
    const output = await execute([{ nodeId: 'previous', output: { assetIds: ['current', 'chosen'] } }]);
    expect(media.extractVideoFrame).toHaveBeenCalledWith('user', 'project', 'current', { position: 'last', timeMs: 5000 });
    expect(resolveVideoInputAssetIds('next', '{{node:frame}} Continue.', graph, [{ nodeId: 'previous', output: { assetIds: ['current'] } }, { nodeId: 'frame', output }])).toEqual(['tail-image']);
    graph.nodes[0]!.coverAssetId = 'chosen';
    await execute([{ nodeId: 'previous', output: { assetIds: ['current', 'chosen'] } }]);
    expect(media.extractVideoFrame).toHaveBeenLastCalledWith('user', 'project', 'chosen', { position: 'last', timeMs: 5000 });
    await expect(execute([], { ...graph, edges: [] })).rejects.toMatchObject({ code: 'VIDEO_FRAME_EDGE_MISSING' });
    await expect(execute([{ nodeId: 'previous', output: { assetIds: [] } }])).rejects.toMatchObject({ code: 'VIDEO_FRAME_SOURCE_MISSING' });
  });
  it('accepts only a concise Chinese generated asset title', () => {
    expect(normalizeGeneratedAssetTitle('名称：街头篮球少年.png')).toBe('街头篮球少年');
    expect(normalizeGeneratedAssetTitle('basketball player')).toBeNull();
    expect(normalizeGeneratedAssetTitle('图')).toBeNull();
    expect(normalizeGeneratedAssetTitle('这是一个明显超过十六个字符限制的媒体文件名称')).toBeNull();
  });

  it('allows eight concurrent node groups and queues the ninth on the shared limiter', async () => {
    const service = new RunExecutorService(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      { getOrThrow: () => 8 } as never,
      {} as never,
    ) as unknown as { nodeLimit: { (work: () => Promise<void>): Promise<void>; concurrency: number } };

    let started = 0;
    let release!: () => void;
    const barrier = new Promise<void>(resolve => { release = resolve; });
    const jobs = Array.from({ length: 9 }, () => service.nodeLimit(async () => { started++; await barrier; }));
    try { await vi.waitFor(() => expect(started).toBe(8)); }
    finally { release(); await Promise.all(jobs); }
    expect(started).toBe(9);
  });

  it('limits only inline AutoDL references to 50 MB', () => {
    expect(() => assertAutoDlInlineReferenceLimit([
      { value: 'data:image/png;base64,AA==', sizeBytes: AUTO_DL_INLINE_REFERENCE_MAX_BYTES },
      { value: 'https://bucket.example.com/large-reference.png', sizeBytes: AUTO_DL_INLINE_REFERENCE_MAX_BYTES + 1 },
    ])).not.toThrow();

    expect(() => assertAutoDlInlineReferenceLimit([
      { value: 'data:image/png;base64,AA==', sizeBytes: AUTO_DL_INLINE_REFERENCE_MAX_BYTES + 1 },
    ])).toThrow(expect.objectContaining({ code: 'AUTODL_INLINE_REFERENCE_TOO_LARGE' }));
  });

  it('starts independent nodes together and waits only for their dependencies', async () => {
    const graph = {
      nodes: [
        { id: 'branch-a', type: 'generate.text', name: '分支 A', position: { x: 0, y: 0 }, config: { ...textSelection, prompt: 'A' } },
        { id: 'branch-b', type: 'generate.text', name: '分支 B', position: { x: 0, y: 100 }, config: { ...textSelection, prompt: 'B' } },
        { id: 'after-b', type: 'generate.text', name: '仅依赖 B', position: { x: 200, y: 100 }, config: { ...textSelection, prompt: 'C' } },
        { id: 'merge', type: 'output', name: '汇总', position: { x: 400, y: 50 }, config: {} },
      ],
      edges: [
        { id: 'a-merge', source: 'branch-a', target: 'merge' },
        { id: 'b-after-b', source: 'branch-b', target: 'after-b' },
        { id: 'after-b-merge', source: 'after-b', target: 'merge' },
      ],
      viewport: { x: 0, y: 0, zoom: 1 },
    };
    const prisma = {
      run: {
        findFirst: vi.fn().mockResolvedValue({
          id: 'run-parallel', userId: 'user-1', projectId: 'project-1', batchId: null, attempt: 1, workerId: 'worker-1',
          canvasVersion: { graph },
          nodeRuns: [
            { id: 'run-a', nodeId: 'branch-a', nodeType: 'generate.text', attempt: 1, status: 'WAITING', output: null, providerTaskId: null },
            { id: 'run-b', nodeId: 'branch-b', nodeType: 'generate.text', attempt: 1, status: 'WAITING', output: null, providerTaskId: null },
            { id: 'run-after-b', nodeId: 'after-b', nodeType: 'generate.text', attempt: 1, status: 'WAITING', output: null, providerTaskId: null },
            { id: 'run-merge', nodeId: 'merge', nodeType: 'output', attempt: 1, status: 'WAITING', output: null, providerTaskId: null },
          ],
        }),
        findUnique: vi.fn().mockResolvedValue({ status: 'RUNNING', workerId: 'worker-1', cancelRequestedAt: null }),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      nodeRun: { update: vi.fn().mockResolvedValue({}), updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
      artifact: { create: vi.fn().mockResolvedValue({}) },
    };
    const resolvers = new Map<string, (value: string) => void>();
    const generate = vi.fn((input: { prompt: string }) => new Promise<ReturnType<typeof textResult>>((resolve) => resolvers.set(input.prompt, (value) => resolve(textResult(value)))));
    const service = new RunExecutorService(
      transactional(prisma) as never,
      { generate } as never,
      {} as never,
      {} as never,
      { getOrThrow: (key: string) => key === 'WORKER_NODE_CONCURRENCY' ? 4 : 10_000 } as never,
      {} as never,
    );

    const execution = service.execute('run-parallel', 'worker-1');
    await vi.waitFor(() => expect(generate).toHaveBeenCalledTimes(2));
    expect(generate.mock.calls.map(([input]) => input.prompt).sort()).toEqual(['A', 'B']);

    resolvers.get('B')?.('B done');
    await vi.waitFor(() => expect(generate).toHaveBeenCalledTimes(3));
    expect(generate.mock.calls[2]?.[0].prompt).toContain('C');
    expect(prisma.nodeRun.update.mock.calls.some(([input]) => input.where.id === 'run-merge' && input.data.status === 'SUCCEEDED')).toBe(false);

    resolvers.get(generate.mock.calls[2]![0].prompt)?.('C done');
    resolvers.get('A')?.('A done');
    await execution;

    const mergeSuccess = prisma.nodeRun.update.mock.calls.find(([input]) => input.where.id === 'run-merge' && input.data.status === 'SUCCEEDED');
    expect(mergeSuccess).toBeTruthy();
  });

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
      transactional(prisma) as never,
      { generate: vi.fn() } as never,
      apiMart as never,
      {} as never,
      { getOrThrow: () => 10_000 } as never,
      {} as never,
    );

    await service.execute('run-1', 'worker-1');

    expect(prisma.nodeRun.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: 'FAILED', errorCategory: 'APIMART_NOT_CONFIGURED', errorMessage: 'APIMart 尚未配置' }),
    }));
    expect(prisma.run.updateMany).toHaveBeenLastCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: 'FAILED', errorCategory: 'APIMART_NOT_CONFIGURED', errorMessage: 'APIMart 尚未配置' }),
    }));
  });

  it('auto-names a successful image with the first Flash model without changing its output shape', async () => {
    const graph = {
      nodes: [{
        id: 'image-node', type: 'generate.image', name: '图生图', nameMode: 'auto', position: { x: 0, y: 0 },
        config: { prompt: '傍晚篮球场上的少年', size: '16:9', resolution: '2k', imageAssetIds: [] },
      }],
      edges: [], viewport: { x: 0, y: 0, zoom: 1 },
    };
    const prisma = {
      run: {
        findFirst: vi.fn().mockResolvedValue({
          id: 'run-image-name', userId: 'user-1', projectId: 'project-1', batchId: null, attempt: 1, workerId: 'worker-1', canvasVersion: { graph },
          nodeRuns: [{ id: 'image-run', nodeId: 'image-node', nodeType: 'generate.image', attempt: 1, status: 'WAITING', output: null, providerTaskId: null, errorCategory: null, errorMessage: null }],
        }),
        findUnique: vi.fn().mockResolvedValue({ status: 'RUNNING', workerId: 'worker-1', cancelRequestedAt: null }),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      nodeRun: { update: vi.fn().mockResolvedValue({}) },
      textProviderConfig: { findMany: vi.fn().mockResolvedValue([
        { id: 'pro-config', discoveredModels: ['deepseek-v4-pro'], manualModels: [] },
        { id: 'flash-config', discoveredModels: ['deepseek-v4-flash'], manualModels: [] },
      ]) },
      asset: {
        findMany: vi.fn().mockResolvedValue([]),
        findUnique: vi.fn().mockResolvedValue({ id: 'generated-image', sourceRunId: 'run-image-name', kind: 'IMAGE', originalName: '街头篮球少年.png', mimeType: 'image/png' }),
      },
      artifact: { create: vi.fn().mockResolvedValue({}) },
    };
    const textProviders = { generate: vi.fn().mockResolvedValue(textResult('街头篮球少年')) };
    const imageProviders = { submit: vi.fn().mockResolvedValue({ body: new Uint8Array([1]), mimeType: 'image/png' }) };
    const assets = { storeGenerated: vi.fn().mockResolvedValue({ id: 'generated-image' }) };
    const service = new RunExecutorService(
      transactional(prisma) as never,
      textProviders as never,
      imageProviders as never,
      assets as never,
      { getOrThrow: (key: string) => key === 'WORKER_NODE_CONCURRENCY' ? 2 : 10_000 } as never,
      {} as never,
    );

    await service.execute('run-image-name', 'worker-1');

    expect(textProviders.generate).toHaveBeenCalledWith(expect.objectContaining({
      configId: 'flash-config', model: 'deepseek-v4-flash', timeoutMs: 30_000,
      prompt: expect.stringContaining('傍晚篮球场上的少年'),
    }));
    expect(assets.storeGenerated).toHaveBeenCalledWith(expect.objectContaining({ name: '街头篮球少年.png' }));
    const success = prisma.nodeRun.update.mock.calls.find(([input]) => input.where.id === 'image-run' && input.data.status === 'SUCCEEDED')?.[0].data.output;
    expect(success).toEqual({ kind: 'assets', assetIds: ['generated-image'] });
    expect(success).not.toHaveProperty('generatedName');
  });

  it('runs up to ten image draws inside one node and checkpoints every completed result', async () => {
    const graph = {
      nodes: [{
        id: 'image-node', type: 'generate.image', name: '批量定妆', nameMode: 'manual', position: { x: 0, y: 0 },
        config: { prompt: '同一人物的定妆照', size: '9:16', resolution: '2k', generationCount: 3, imageAssetIds: [] },
      }],
      edges: [], viewport: { x: 0, y: 0, zoom: 1 },
    };
    const generatedIds = ['generated-1', 'generated-2', 'generated-3'];
    const prisma = {
      run: {
        findFirst: vi.fn().mockResolvedValue({
          id: 'run-multi-image', userId: 'user-1', projectId: 'project-1', batchId: null, attempt: 1, workerId: 'worker-1', canvasVersion: { graph },
          nodeRuns: [{ id: 'image-run', nodeId: 'image-node', nodeType: 'generate.image', attempt: 1, status: 'WAITING', output: null, providerTaskId: null, errorCategory: null, errorMessage: null }],
        }),
        findUnique: vi.fn().mockResolvedValue({ status: 'RUNNING', workerId: 'worker-1', cancelRequestedAt: null }),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      nodeRun: { update: vi.fn().mockResolvedValue({}) },
      asset: {
        findMany: vi.fn().mockResolvedValue([]),
        findUnique: vi.fn(({ where }: { where: { id: string } }) => Promise.resolve({ id: where.id, sourceRunId: 'run-multi-image', kind: 'IMAGE', originalName: `${where.id}.png`, mimeType: 'image/png' })),
      },
      artifact: { create: vi.fn().mockResolvedValue({}) },
    };
    const imageProviders = { submit: vi.fn().mockResolvedValue({ body: new Uint8Array([1]), mimeType: 'image/png' }) };
    const assets = { storeGenerated: vi.fn()
      .mockResolvedValueOnce({ id: generatedIds[0] })
      .mockResolvedValueOnce({ id: generatedIds[1] })
      .mockResolvedValueOnce({ id: generatedIds[2] }) };
    const service = new RunExecutorService(
      transactional(prisma) as never,
      {} as never,
      imageProviders as never,
      assets as never,
      { getOrThrow: (key: string) => key === 'WORKER_NODE_CONCURRENCY' ? 6 : 10_000 } as never,
      {} as never,
    );

    await service.execute('run-multi-image', 'worker-1');

    expect(imageProviders.submit).toHaveBeenCalledTimes(3);
    expect(assets.storeGenerated.mock.calls.map(([input]) => input.name)).toEqual(['批量定妆-01.png', '批量定妆-02.png', '批量定妆-03.png']);
    const checkpoints = prisma.nodeRun.update.mock.calls
      .map(([input]) => input.data.output)
      .filter((output) => output && '_completedDraws' in output);
    expect(checkpoints.map((output) => output._completedDraws)).toEqual([1, 2, 3]);
    const success = prisma.nodeRun.update.mock.calls.find(([input]) => input.data.status === 'SUCCEEDED')?.[0].data.output;
    expect(success).toEqual({ kind: 'assets', assetIds: generatedIds });
    expect(prisma.artifact.create).toHaveBeenCalledTimes(3);
    const successUpdateIndex = prisma.nodeRun.update.mock.calls.findIndex(([input]) => input.data.status === 'SUCCEEDED');
    expect(prisma.artifact.create.mock.invocationCallOrder[0]).toBeLessThan(prisma.nodeRun.update.mock.invocationCallOrder[successUpdateIndex]!);
    expect(prisma.run.updateMany.mock.calls.map(([input]) => input.data.progress).filter((value) => typeof value === 'number')).toEqual(expect.arrayContaining([33, 67, 100]));
  });

  it('continues a partial image draw by submitting only the missing candidates', async () => {
    const graph = {
      nodes: [{
        id: 'image-node', type: 'generate.image', name: '三连抽', nameMode: 'manual', position: { x: 0, y: 0 },
        config: { prompt: '同一人物定妆', size: '9:16', resolution: '2k', generationCount: 3, imageAssetIds: [] },
      }],
      edges: [], viewport: { x: 0, y: 0, zoom: 1 },
    };
    const prisma = {
      run: {
        findFirst: vi.fn().mockResolvedValue({
          id: 'run-resume-image', userId: 'user-1', projectId: 'project-1', batchId: null, attempt: 2, workerId: 'worker-1', canvasVersion: { graph },
          nodeRuns: [{
            id: 'image-attempt-2', nodeId: 'image-node', nodeType: 'generate.image', attempt: 2, status: 'WAITING', provider: null,
            input: { generationCount: 3 }, output: { kind: 'assets', assetIds: ['generated-1'], _completedDraws: 1 }, providerTaskId: null,
            errorCategory: null, errorMessage: null,
          }],
        }),
        findUnique: vi.fn().mockResolvedValue({ status: 'RUNNING', workerId: 'worker-1', cancelRequestedAt: null }),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      nodeRun: { update: vi.fn().mockResolvedValue({}) },
      asset: {
        findMany: vi.fn().mockResolvedValue([]),
        findUnique: vi.fn(({ where }: { where: { id: string } }) => Promise.resolve({
          id: where.id, sourceRunId: 'run-resume-image', kind: 'IMAGE', originalName: `${where.id}.png`, mimeType: 'image/png',
        })),
      },
      artifact: { create: vi.fn().mockResolvedValue({}) },
    };
    const imageProviders = { submit: vi.fn().mockResolvedValue({ body: new Uint8Array([1]), mimeType: 'image/png' }) };
    const assets = { storeGenerated: vi.fn()
      .mockResolvedValueOnce({ id: 'generated-2' })
      .mockResolvedValueOnce({ id: 'generated-3' }) };
    const service = new RunExecutorService(
      transactional(prisma) as never, {} as never, imageProviders as never, assets as never,
      { getOrThrow: (key: string) => key === 'WORKER_NODE_CONCURRENCY' ? 4 : 10_000 } as never,
      {} as never,
    );

    await service.execute('run-resume-image', 'worker-1');

    expect(imageProviders.submit).toHaveBeenCalledTimes(2);
    expect(assets.storeGenerated.mock.calls.map(([input]) => input.name)).toEqual(['三连抽-02.png', '三连抽-03.png']);
    expect(prisma.nodeRun.update.mock.calls.find(([input]) => input.data.status === 'SUCCEEDED')?.[0].data.output).toEqual({
      kind: 'assets', assetIds: ['generated-1', 'generated-2', 'generated-3'],
    });
    expect(prisma.artifact.create.mock.calls.map(([input]) => input.data.assetId)).toEqual(['generated-1', 'generated-2', 'generated-3']);
  });

  it('keeps the current name when the single naming request times out or the node was named manually', async () => {
    const configs = { findMany: vi.fn().mockResolvedValue([{ id: 'flash-config', discoveredModels: ['deepseek-v4-flash'], manualModels: [] }]) };
    const generate = vi.fn().mockRejectedValue(new Error('request timed out'));
    const service = new RunExecutorService(
      { textProviderConfig: configs } as never,
      { generate } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    ) as unknown as {
      generatedAssetBaseName(userId: string, node: {
        id: string; type: 'generate.image'; name: string; nameMode: 'auto' | 'manual'; position: { x: number; y: number };
        config: { prompt: string; size: '1:1'; resolution: '1k'; imageAssetIds: string[] };
      }, prompt: string): Promise<string>;
    };
    const node = { id: 'image-node', type: 'generate.image' as const, name: '图生图', nameMode: 'auto' as const, position: { x: 0, y: 0 }, config: { prompt: '篮球', size: '1:1' as const, resolution: '1k' as const, imageAssetIds: [] } };

    await expect(service.generatedAssetBaseName('user-1', node, '篮球少年')).resolves.toBe('图生图');
    expect(generate).toHaveBeenCalledWith(expect.objectContaining({ timeoutMs: 30_000 }));

    await expect(service.generatedAssetBaseName('user-1', { ...node, name: '我的封面', nameMode: 'manual' }, '篮球少年')).resolves.toBe('我的封面');
    expect(configs.findMany).toHaveBeenCalledTimes(1);

    configs.findMany.mockResolvedValueOnce([]);
    await expect(service.generatedAssetBaseName('user-1', node, '篮球少年')).resolves.toBe('图生图');
    expect(generate).toHaveBeenCalledTimes(1);
  });

  it('uses the configured media naming model before the automatic Flash fallback', async () => {
    const preference = { mediaNamingTextProviderConfigId: 'small-config', mediaNamingTextModelId: 'small-model' };
    const configs = { findMany: vi.fn().mockResolvedValue([
      { id: 'flash-config', discoveredModels: ['deepseek-v4-flash'], manualModels: [], user: preference },
      { id: 'small-config', discoveredModels: ['small-model'], manualModels: [], user: preference },
    ]) };
    const generate = vi.fn().mockResolvedValue(textResult('雨夜追光'));
    const service = new RunExecutorService(
      { textProviderConfig: configs } as never,
      { generate } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    ) as unknown as {
      generatedAssetBaseName(userId: string, node: {
        id: string; type: 'generate.video'; name: string; nameMode: 'auto'; position: { x: number; y: number };
        config: { provider: 'comfyui'; prompt: string; durationSeconds: number };
      }, prompt: string): Promise<string>;
    };
    const node = { id: 'video-node', type: 'generate.video' as const, name: '视频生成', nameMode: 'auto' as const, position: { x: 0, y: 0 }, config: { provider: 'comfyui' as const, prompt: '雨夜奔跑', durationSeconds: 15 } };

    await expect(service.generatedAssetBaseName('user-1', node, '雨夜奔跑')).resolves.toBe('雨夜追光');
    expect(generate).toHaveBeenCalledWith(expect.objectContaining({ configId: 'small-config', model: 'small-model', timeoutMs: 30_000 }));
  });

  it('keeps the authored node request and upstream output when applying a slash-selected Skill', async () => {
    const graph = {
      nodes: [
        { id: 'image-node', type: 'asset.reference', name: '白白1.png', position: { x: 0, y: 0 }, config: { assetIds: ['asset-1'] } },
        {
          id: 'input-node', type: 'input.text', name: '原始需求', position: { x: 200, y: 0 },
          config: {
            text: '15秒视频，{{node:image-node}}和女孩一起打篮球',
            content: { html: '<p></p>', template: '15秒视频，{{node:image-node}}和女孩一起打篮球', mentions: ['image-node'] },
          },
        },
        {
          id: 'text-node',
          type: 'generate.text',
          name: '优化后',
          position: { x: 400, y: 0 },
          config: {
            ...textSelection,
            prompt: '优化 {{node:input-node}} 给出最终提示词',
            content: {
              html: `<p><span data-type="skillMention" data-id="${MINIMAX_H3_SYSTEM_SKILL.version.id}"></span>优化 <span data-type="mention" data-id="input-node"></span> 给出最终提示词</p>`,
              template: '优化 {{node:input-node}} 给出最终提示词',
              mentions: ['input-node'],
              skillVersionIds: [MINIMAX_H3_SYSTEM_SKILL.version.id],
            },
          },
        },
      ],
      edges: [
        { id: 'image-input', source: 'image-node', target: 'input-node' },
        { id: 'input-text', source: 'input-node', target: 'text-node' },
      ],
      viewport: { x: 0, y: 0, zoom: 1 },
    };
    const prisma = {
      run: {
        findFirst: vi.fn().mockResolvedValue({
          id: 'run-skill', userId: 'user-1', projectId: 'project-1', batchId: null, attempt: 1, workerId: 'worker-1',
          canvasVersion: { graph },
          nodeRuns: [
            { id: 'image-run', nodeId: 'image-node', nodeType: 'asset.reference', attempt: 1, status: 'SUCCEEDED', output: { kind: 'assets', assetIds: ['asset-1'] }, providerTaskId: null, errorCategory: null, errorMessage: null },
            { id: 'input-run', nodeId: 'input-node', nodeType: 'input.text', attempt: 1, status: 'WAITING', output: null, providerTaskId: null, errorCategory: null, errorMessage: null },
            { id: 'text-run', nodeId: 'text-node', nodeType: 'generate.text', attempt: 1, status: 'WAITING', output: null, providerTaskId: null, errorCategory: null, errorMessage: null },
          ],
        }),
        findUnique: vi.fn().mockResolvedValue({ status: 'RUNNING', workerId: 'worker-1', cancelRequestedAt: null }),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      nodeRun: { update: vi.fn().mockResolvedValue({}), updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
      skillVersion: { findMany: vi.fn().mockResolvedValue([]) },
      asset: { findMany: vi.fn().mockResolvedValue([{ id: 'asset-1', kind: 'IMAGE' }]) },
      artifact: { create: vi.fn().mockResolvedValue({}) },
    };
    const textProviders = { generate: vi.fn().mockResolvedValue(textResult('### I2VA 最终提示词\n\n```text\n{{node:image-node}} <Subject 1> 在篮球场运球。\n```')) };
    const service = new RunExecutorService(
      transactional(prisma) as never,
      textProviders as never,
      {} as never,
      {} as never,
      { getOrThrow: (key: string) => key === 'WORKER_NODE_CONCURRENCY' ? 4 : 10_000 } as never,
      {} as never,
    );

    await service.execute('run-skill', 'worker-1');

    expect(prisma.skillVersion.findMany).not.toHaveBeenCalled();
    expect(textProviders.generate).toHaveBeenCalledTimes(1);
    expect(textProviders.generate).toHaveBeenCalledWith(expect.objectContaining({
      configId: 'text-config-1',
      model: 'deepseek-v4-flash',
      prompt: '优化 15秒视频，@白白1.png和女孩一起打篮球 给出最终提示词',
      systemPrompt: expect.stringMatching(/MiniMax H3[\s\S]*只输出最终提示词正文/),
    }));
    const generatedSystemPrompt = textProviders.generate.mock.calls[0]?.[0].systemPrompt ?? '';
    expect(generatedSystemPrompt).toMatch(/\{\{node:image-node\}\}[\s\S]*白白1\.png[\s\S]*asset\.reference/);
    expect(generatedSystemPrompt).toMatch(/\{\{node:input-node\}\}[\s\S]*原始需求[\s\S]*input\.text/);
    expect(generatedSystemPrompt).toContain('只输出最终提示词正文');
    expect(generatedSystemPrompt).toContain('不得把它写成首帧');
    expect(new Set([...generatedSystemPrompt.matchAll(/\{\{node:([^{}]+)\}\}/g)].map((match) => match[1]))).toEqual(new Set(['image-node', 'input-node']));
    expect(prisma.nodeRun.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ input: expect.objectContaining({ skillVersionIds: [MINIMAX_H3_SYSTEM_SKILL.version.id] }) }),
    }));
    expect(prisma.artifact.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ textContent: '{{node:image-node}} <Subject 1> 在篮球场运球。' }),
    }));
  });

  it.each([AI_DRAMA_SYSTEM_SKILL, ...ONEIRIC_SYSTEM_SKILLS])('runs $name with the actual task, upstream story and bundled resources without H3 output cleanup', async (skill) => {
    const input = '诊断 <纸条> & 中文对白的作用，只给最小修复。';
    const story = '她说是来还钥匙，却一直等母亲开口挽留。';
    const answer = '# 场景诊断\n\n观众判断由冷漠变为强撑。';
    const graph = canvasGraphSchema.parse({
      nodes: [
        { id: 'story', type: 'input.text', name: '故事', position: { x: 0, y: 0 }, config: { text: story } },
        { id: 'diagnose', type: 'skill.prompt', name: '场景诊断', position: { x: 300, y: 0 }, config: { ...textSelection, skillVersionId: skill.version.id, input } },
      ],
      edges: [{ id: 'context', source: 'story', target: 'diagnose', referenceRole: 'context' }],
      viewport: { x: 0, y: 0, zoom: 1 },
    });
    const prisma = { nodeRun: { update: vi.fn() }, skillVersion: { findFirst: vi.fn() } };
    const textProviders = { generate: vi.fn().mockResolvedValue(textResult(answer)) };
    const service = new RunExecutorService(prisma as never, textProviders as never, {} as never, {} as never, { getOrThrow: () => 4 } as never, {} as never);

    const output = await (service as unknown as { executeNode: (...args: unknown[]) => Promise<unknown> }).executeNode(
      { id: 'run', userId: 'user', projectId: 'project' }, graph.nodes[1], { id: 'diagnose-run' },
      [{ nodeId: 'story', status: 'SUCCEEDED', output: { kind: 'text', text: story } }], graph, 'worker', async () => undefined,
    );

    expect(prisma.skillVersion.findFirst).not.toHaveBeenCalled();
    expect(textProviders.generate).toHaveBeenCalledTimes(1);
    const prompt = textProviders.generate.mock.calls[0]![0].prompt;
    expect(prompt).toContain(input);
    expect(prompt).toContain(story);
    expect(prompt).not.toContain('{{{input}}}');
    expect(prompt).not.toContain('{{{upstream}}}');
    for (const resource of Object.values(skill.version.resources)) expect(prompt).toContain(resource);
    expect(output).toEqual({ kind: 'text', text: answer, skillVersionId: skill.version.id });
  });

  it('changes the shared node concurrency without interrupting active work', async () => {
    const service = new RunExecutorService({} as never, {} as never, {} as never, {} as never, { getOrThrow: () => 8 } as never, {} as never);
    const limiter = (service as unknown as { nodeLimit: (work: () => Promise<void>) => Promise<void> }).nodeLimit;
    let started = 0;
    let release!: () => void;
    const barrier = new Promise<void>(resolve => { release = resolve; });
    service.setConcurrency(1);
    const jobs = Array.from({ length: 4 }, () => limiter(async () => { started++; await barrier; }));
    try {
      await vi.waitFor(() => expect(started).toBe(1));
      service.setConcurrency(3);
      await vi.waitFor(() => expect(started).toBe(3));
      service.setConcurrency(1);
      await Promise.resolve();
      expect(started).toBe(3);
    } finally { release(); await Promise.all(jobs); }
    expect(started).toBe(4);
  });

  it('runs legacy prompt optimizer snapshots as ordinary text generation', async () => {
    const graph = {
      nodes: [
        { id: 'image-node', type: 'asset.reference', name: '人物定妆.png', position: { x: 0, y: 0 }, config: { assetIds: ['asset-1'] } },
        {
          id: 'input-node', type: 'input.text', name: '原始需求', position: { x: 200, y: 0 },
          config: { text: '15 秒视频，{{node:image-node}} 和女孩一起打篮球', content: { html: '<p></p>', template: '15 秒视频，{{node:image-node}} 和女孩一起打篮球', mentions: ['image-node'] } },
        },
        {
          id: 'optimizer-node', type: 'optimize.prompt', name: 'H3 提示词优化', position: { x: 400, y: 0 },
          config: {
            targetModel: 'minimax-h3', ...textSelection, prompt: '优化 {{node:input-node}}', referenceRoles: { 'image-node': 'subject' },
            content: { html: '<p></p>', template: '优化 {{node:input-node}}', mentions: ['input-node'] },
          },
        },
      ],
      edges: [
        { id: 'image-input', source: 'image-node', target: 'input-node', referenceRole: 'style' },
        { id: 'input-optimizer', source: 'input-node', target: 'optimizer-node' },
      ],
      viewport: { x: 0, y: 0, zoom: 1 },
    };
    const prisma = {
      run: {
        findFirst: vi.fn().mockResolvedValue({
          id: 'run-optimizer', userId: 'user-1', projectId: 'project-1', batchId: null, attempt: 1, workerId: 'worker-1',
          canvasVersion: { graph },
          nodeRuns: [
            { id: 'image-run', nodeId: 'image-node', nodeType: 'asset.reference', attempt: 1, status: 'SUCCEEDED', output: { kind: 'assets', assetIds: ['asset-1'] }, providerTaskId: null, errorCategory: null, errorMessage: null },
            { id: 'input-run', nodeId: 'input-node', nodeType: 'input.text', attempt: 1, status: 'WAITING', output: null, providerTaskId: null, errorCategory: null, errorMessage: null },
            { id: 'optimizer-run', nodeId: 'optimizer-node', nodeType: 'optimize.prompt', attempt: 1, status: 'WAITING', output: null, providerTaskId: null, errorCategory: null, errorMessage: null },
          ],
        }),
        findUnique: vi.fn().mockResolvedValue({ status: 'RUNNING', workerId: 'worker-1', cancelRequestedAt: null }),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      nodeRun: { update: vi.fn().mockResolvedValue({}), updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
      asset: { findMany: vi.fn().mockResolvedValue([{ id: 'asset-1', kind: 'IMAGE' }]) },
      artifact: { create: vi.fn().mockResolvedValue({}) },
    };
    const textProviders = { generate: vi.fn().mockResolvedValue(textResult('{{node:image-node}} 在篮球场运球，镜头横向跟随。')) };
    const service = new RunExecutorService(
      transactional(prisma) as never,
      textProviders as never,
      {} as never,
      {} as never,
      { getOrThrow: (key: string) => key === 'WORKER_NODE_CONCURRENCY' ? 4 : 10_000 } as never,
      {} as never,
    );

    await service.execute('run-optimizer', 'worker-1');

    expect(textProviders.generate).toHaveBeenCalledWith(expect.objectContaining({
      configId: 'text-config-1',
      model: 'deepseek-v4-flash',
      prompt: '优化 15 秒视频，@人物定妆.png 和女孩一起打篮球',
    }));
    expect(prisma.nodeRun.update).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'optimizer-run' },
      data: expect.objectContaining({ input: expect.objectContaining({ references: expect.arrayContaining([expect.objectContaining({ nodeId: 'image-node', nodeType: 'asset.reference' })]) }) }),
    }));
    expect(prisma.nodeRun.update).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'optimizer-run' },
      data: expect.objectContaining({ output: { kind: 'text', text: '{{node:image-node}} 在篮球场运球，镜头横向跟随。' } }),
    }));
    expect(prisma.artifact.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ textContent: '{{node:image-node}} 在篮球场运球，镜头横向跟随。' }),
    }));
  });

  it.each(['asset.reference', 'generate.image'] as const)('passes the referenced image from %s to image generation', async (sourceType) => {
    const graph = {
      nodes: [
        { id: 'asset-node', type: sourceType, name: '人物参考', position: { x: 0, y: 0 }, config: sourceType === 'asset.reference' ? { assetIds: ['asset-1'] } : { prompt: '人物定妆照' } },
        {
          id: 'image-node', type: 'generate.image', name: '生图', position: { x: 200, y: 0 },
          config: {
            prompt: '{{node:asset-node}} 西装定妆照', size: '1:1', resolution: '2k', quality: 'high', imageVersion: 'sunburst', imageAssetIds: [],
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
            { id: 'asset-run', nodeId: 'asset-node', nodeType: sourceType, attempt: 1, status: 'SUCCEEDED', output: { kind: 'assets', assetIds: ['asset-1'] }, providerTaskId: null, errorCategory: null, errorMessage: null },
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
      createProviderReference: vi.fn().mockResolvedValue('https://r2.example/reference.png'),
      storeGenerated: vi.fn().mockResolvedValue({ id: 'generated-1' }),
    };
    const service = new RunExecutorService(
      transactional(prisma) as never,
      { generate: vi.fn() } as never,
      apiMart as never,
      assets as never,
      { getOrThrow: () => 10_000 } as never,
      {} as never,
    );

    await service.execute('run-1', 'worker-1');

    expect(apiMart.submit).toHaveBeenCalledWith(expect.objectContaining({ prompt: expect.stringContaining('Image 1: 人物参考\n\n@人物参考 西装定妆照'), resolution: '2k', quality: 'high', imageVersion: 'sunburst', imageReferences: ['https://r2.example/reference.png'] }), expect.any(Function));
  });

  it('resolves media and text references through an input text node', async () => {
    const graph = {
      nodes: [
        { id: 'asset-node', type: 'asset.reference', name: '场景参考', position: { x: 0, y: 0 }, config: { assetIds: ['asset-1'] } },
        {
          id: 'input-node', type: 'input.text', name: '引用说明', position: { x: 200, y: 0 },
          config: {
            text: '{{node:asset-node}} 分析画面构图',
            content: { html: '<p></p>', template: '{{node:asset-node}} 分析画面构图', mentions: ['asset-node'] },
          },
        },
        {
          id: 'text-node', type: 'generate.text', name: '优化提示词', position: { x: 400, y: 0 },
          config: {
            ...textSelection, prompt: '{{node:input-node}} 并优化为生图提示词',
            content: { html: '<p></p>', template: '{{node:input-node}} 并优化为生图提示词', mentions: ['input-node'] },
          },
        },
      ],
      edges: [
        { id: 'asset-input', source: 'asset-node', target: 'input-node' },
        { id: 'input-text', source: 'input-node', target: 'text-node' },
      ],
      viewport: { x: 0, y: 0, zoom: 1 },
    };
    const prisma = {
      run: {
        findFirst: vi.fn().mockResolvedValue({
          id: 'run-references', userId: 'user-1', projectId: 'project-1', batchId: null, attempt: 1, workerId: 'worker-1',
          canvasVersion: { graph },
          nodeRuns: [
            { id: 'asset-run', nodeId: 'asset-node', nodeType: 'asset.reference', attempt: 1, status: 'SUCCEEDED', output: { kind: 'assets', assetIds: ['asset-1'] }, providerTaskId: null, errorCategory: null, errorMessage: null },
            { id: 'input-run', nodeId: 'input-node', nodeType: 'input.text', attempt: 1, status: 'WAITING', output: null, providerTaskId: null, errorCategory: null, errorMessage: null },
            { id: 'text-run', nodeId: 'text-node', nodeType: 'generate.text', attempt: 1, status: 'WAITING', output: null, providerTaskId: null, errorCategory: null, errorMessage: null },
          ],
        }),
        findUnique: vi.fn().mockResolvedValue({ status: 'RUNNING', workerId: 'worker-1', cancelRequestedAt: null }),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      nodeRun: { update: vi.fn().mockResolvedValue({}), updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
      artifact: { create: vi.fn().mockResolvedValue({}) },
    };
    const textProviders = { generate: vi.fn().mockResolvedValue(textResult('优化结果')) };
    const service = new RunExecutorService(
      transactional(prisma) as never,
      textProviders as never,
      {} as never,
      {} as never,
      { getOrThrow: (key: string) => key === 'WORKER_NODE_CONCURRENCY' ? 4 : 10_000 } as never,
      {} as never,
    );

    await service.execute('run-references', 'worker-1');

    expect(prisma.nodeRun.update).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'input-run' },
      data: expect.objectContaining({ output: { kind: 'text', text: '@场景参考 分析画面构图' } }),
    }));
    expect(textProviders.generate).toHaveBeenCalledWith(expect.objectContaining({
      prompt: '@场景参考 分析画面构图 并优化为生图提示词',
    }));
  });

  it('runs multiple ComfyUI draws from one frozen workflow and stores them as one node output', async () => {
    const workflow = { '1': { class_type: 'RandomNoise', inputs: { noise_seed: 42 } }, '2': { class_type: 'SaveVideo', inputs: {} } };
    const firstSeeds = [{ nodeId: '1', inputName: 'noise_seed', value: 101 }];
    const secondSeeds = [{ nodeId: '1', inputName: 'noise_seed', value: 202 }];
    const graph = {
      nodes: [{ id: 'video-node', type: 'generate.video', name: '成片', position: { x: 0, y: 0 }, config: { provider: 'comfyui', comfyUiConfigId: 'cfg-1', libtvModel: 'seedance-2.5', prompt: '', generationCount: 2 } }],
      edges: [], viewport: { x: 0, y: 0, zoom: 1 },
    };
    const prisma = {
      run: {
        findFirst: vi.fn().mockResolvedValue({
          id: 'run-video', userId: 'user-1', projectId: 'project-1', batchId: null, attempt: 1, workerId: 'worker-1',
          inputSnapshot: { comfyUiConfigs: { 'cfg-1': { name: '本地工作站', serverUrl: 'http://127.0.0.1:8189', workflow } } },
          canvasVersion: { graph },
          nodeRuns: [{ id: 'video-run', nodeId: 'video-node', nodeType: 'generate.video', attempt: 1, status: 'WAITING', output: null, providerTaskId: null, errorCategory: null, errorMessage: null }],
        }),
        findUnique: vi.fn().mockResolvedValue({ status: 'RUNNING', workerId: 'worker-1', cancelRequestedAt: null }),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      nodeRun: { update: vi.fn().mockResolvedValue({}) },
      asset: { findUnique: vi.fn(({ where }: { where: { id: string } }) => Promise.resolve({
        id: where.id, sourceRunId: 'run-video', kind: 'VIDEO', originalName: `${where.id}.mp4`, mimeType: 'video/mp4',
        metadata: { comfyUiGeneration: { provider: 'comfyui', mode: 'draw', drawIndex: where.id.endsWith('1') ? 1 : 2, seeds: where.id.endsWith('1') ? firstSeeds : secondSeeds } },
      })) },
      artifact: { create: vi.fn().mockResolvedValue({}) },
    };
    const saveTo = vi.fn().mockResolvedValue(undefined);
    const comfyUi = {
      submitWithSeedInfo: vi.fn()
        .mockResolvedValueOnce({ taskId: 'comfy-job-1', seeds: firstSeeds })
        .mockResolvedValueOnce({ taskId: 'comfy-job-2', seeds: secondSeeds }),
      waitForVideos: vi.fn().mockResolvedValue([{ name: 'ComfyUI_00001.mp4', mimeType: 'video/mp4', sizeBytes: 42, saveTo }]),
    };
    const assets = { storeGeneratedFile: vi.fn().mockResolvedValueOnce({ id: 'video-asset-1' }).mockResolvedValueOnce({ id: 'video-asset-2' }) };
    const service = new RunExecutorService(
      transactional(prisma) as never,
      {} as never,
      {} as never,
      assets as never,
      { getOrThrow: (key: string) => key === 'WORKER_NODE_CONCURRENCY' ? 4 : key === 'ASSET_VIDEO_MAX_BYTES' ? 1_000 : 10_000 } as never,
      comfyUi as never,
    );

    await service.execute('run-video', 'worker-1');

    expect(comfyUi.submitWithSeedInfo).toHaveBeenCalledTimes(2);
    expect(comfyUi.submitWithSeedInfo).toHaveBeenNthCalledWith(1, 'http://127.0.0.1:8189', workflow, { prompt: '', assets: [] });
    expect(comfyUi.submitWithSeedInfo).toHaveBeenNthCalledWith(2, 'http://127.0.0.1:8189', workflow, { prompt: '', assets: [], excludedSeedValues: [101] });
    expect(comfyUi.waitForVideos).toHaveBeenCalledWith('http://127.0.0.1:8189', 'comfy-job-1', expect.any(Function));
    expect(assets.storeGeneratedFile.mock.calls.map(([input]) => input.name)).toEqual(['成片-01.mp4', '成片-02.mp4']);
    expect(assets.storeGeneratedFile.mock.calls.map(([input]) => input.metadata.comfyUiGeneration)).toEqual([
      { provider: 'comfyui', mode: 'draw', drawIndex: 1, seeds: firstSeeds },
      { provider: 'comfyui', mode: 'draw', drawIndex: 2, seeds: secondSeeds },
    ]);
    expect(prisma.artifact.create).toHaveBeenCalledWith({ data: expect.objectContaining({
      kind: 'VIDEO', assetId: 'video-asset-1',
      jsonContent: { comfyUiGeneration: { provider: 'comfyui', mode: 'draw', drawIndex: 1, seeds: firstSeeds } },
    }) });
    expect(prisma.artifact.create).toHaveBeenCalledWith({ data: expect.objectContaining({ kind: 'VIDEO', assetId: 'video-asset-2' }) });
    const output = prisma.nodeRun.update.mock.calls.find(([input]) => input.where.id === 'video-run' && input.data.status === 'SUCCEEDED')?.[0].data.output;
    expect(output).toEqual(expect.objectContaining({ kind: 'assets', assetIds: ['video-asset-1', 'video-asset-2'] }));
    expect(output).not.toHaveProperty('generatedName');
  });

  it('keeps completed ComfyUI draw artifacts when a later draw fails', async () => {
    const workflow = { '1': { class_type: 'RandomNoise', inputs: { noise_seed: 42 } }, '2': { class_type: 'SaveVideo', inputs: {} } };
    const graph = {
      nodes: [{ id: 'video-node', type: 'generate.video', name: '两抽成片', position: { x: 0, y: 0 }, config: { provider: 'comfyui', comfyUiConfigId: 'cfg-1', prompt: '', generationCount: 2 } }],
      edges: [], viewport: { x: 0, y: 0, zoom: 1 },
    };
    const prisma = {
      run: {
        findFirst: vi.fn().mockResolvedValue({
          id: 'run-partial-video', userId: 'user-1', projectId: 'project-1', batchId: null, attempt: 1, workerId: 'worker-1',
          inputSnapshot: { comfyUiConfigs: { 'cfg-1': { name: '本地工作站', serverUrl: 'http://127.0.0.1:8189', workflow } } },
          canvasVersion: { graph },
          nodeRuns: [{ id: 'video-run', nodeId: 'video-node', nodeType: 'generate.video', attempt: 1, status: 'WAITING', output: null, providerTaskId: null, errorCategory: null, errorMessage: null }],
        }),
        findUnique: vi.fn().mockResolvedValue({ status: 'RUNNING', workerId: 'worker-1', cancelRequestedAt: null }),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      nodeRun: { update: vi.fn().mockResolvedValue({}) },
      asset: { findUnique: vi.fn().mockResolvedValue({
        id: 'video-asset-1', sourceRunId: 'run-partial-video', kind: 'VIDEO', originalName: '两抽成片-01.mp4', mimeType: 'video/mp4', metadata: {},
      }) },
      artifact: { create: vi.fn().mockResolvedValue({}) },
    };
    const comfyUi = {
      submitWithSeedInfo: vi.fn()
        .mockResolvedValueOnce({ taskId: 'comfy-job-1', seeds: [] })
        .mockResolvedValueOnce({ taskId: 'comfy-job-2', seeds: [] }),
      waitForVideos: vi.fn()
        .mockResolvedValueOnce([{ name: 'ComfyUI_00001.mp4', mimeType: 'video/mp4', sizeBytes: 42, saveTo: vi.fn().mockResolvedValue(undefined) }])
        .mockRejectedValueOnce(new DomainError('COMFYUI_STATUS_FAILED', '第二抽状态查询失败', HttpStatus.BAD_GATEWAY)),
    };
    const assets = { storeGeneratedFile: vi.fn().mockResolvedValueOnce({ id: 'video-asset-1' }) };
    const service = new RunExecutorService(
      transactional(prisma) as never,
      {} as never,
      {} as never,
      assets as never,
      { getOrThrow: (key: string) => key === 'WORKER_NODE_CONCURRENCY' ? 4 : key === 'ASSET_VIDEO_MAX_BYTES' ? 1_000 : 10_000 } as never,
      comfyUi as never,
    );

    await service.execute('run-partial-video', 'worker-1');

    expect(prisma.nodeRun.update).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'video-run' },
      data: expect.objectContaining({ status: 'FAILED', errorCategory: 'COMFYUI_STATUS_FAILED' }),
    }));
    expect(prisma.artifact.create).toHaveBeenCalledWith({ data: expect.objectContaining({
      runId: 'run-partial-video', nodeRunId: 'video-run', assetId: 'video-asset-1', kind: 'VIDEO',
    }) });
  });

  it.each([
    { cancelBeforeSubmit: false, sharedReference: false, multipleCandidates: false, duplicateSubject: false, multiState: false, freeformPrompt: false },
    { cancelBeforeSubmit: true, sharedReference: false, multipleCandidates: false, duplicateSubject: false, multiState: false, freeformPrompt: false },
    { cancelBeforeSubmit: false, sharedReference: true, multipleCandidates: false, duplicateSubject: false, multiState: false, freeformPrompt: false },
    { cancelBeforeSubmit: false, sharedReference: false, multipleCandidates: true, duplicateSubject: false, multiState: false, freeformPrompt: false },
    { cancelBeforeSubmit: false, sharedReference: false, multipleCandidates: false, duplicateSubject: true, multiState: false, freeformPrompt: false },
    { cancelBeforeSubmit: false, sharedReference: false, multipleCandidates: false, duplicateSubject: false, multiState: true, freeformPrompt: false },
    { cancelBeforeSubmit: false, sharedReference: false, multipleCandidates: false, duplicateSubject: false, multiState: false, freeformPrompt: true },
  ])('prepares AutoDL references and respects cancellation ($cancelBeforeSubmit, shared: $sharedReference, multiple: $multipleCandidates, duplicate: $duplicateSubject, states: $multiState, freeform: $freeformPrompt)', async ({ cancelBeforeSubmit, sharedReference, multipleCandidates, duplicateSubject, multiState, freeformPrompt }) => {
    const authoredPrompt = freeformPrompt
      ? '{{node:reference}} 成年女主 walks toward the camera in one continuous shot.'
      : [
      'subject_definitions:',
      multiState ? '<Subject 9> is the fixed character, derived from <Picture 9>{{node:reference}} for identity and <Picture 10>{{node:costume}} for costume.'
        : '{{node:reference}} <Subject 9> is the fixed character, derived from <Picture 9>.',
      ...(duplicateSubject ? ['<Subject 9> is the room surrounding the character.'] : []),
      ...(sharedReference ? ['{{node:costume}} <Subject 10> is the same character and costume, derived from <Picture 10>.'] : []),
      '',
      'summary:',
      '<Subject 9> walks toward the camera.',
      '',
      'retention_analysis:',
      'Keep <Subject 9> identity stable.',
      '',
      'detailed_description:',
      '[Shot 1] The character walks toward the camera in one continuous shot.',
      '',
      'overall_soundscape:',
      'Quiet footsteps.',
      '',
      'non_diegetic_music:',
      'None.',
    ].join('\n');
    const graph = {
      nodes: [
        { id: 'reference', type: multipleCandidates ? 'generate.image' : 'asset.reference', name: '人物参考', position: { x: 0, y: 0 }, productionContext: { characterIds: ['same-actor'] },
          config: multipleCandidates ? { prompt: '人物参考' } : { assetIds: ['image-1'] },
          ...(multipleCandidates ? { coverAssetId: 'image-2', selectedOutputAssetId: 'old-selection', mediaReview: { assetId: 'image-2', status: 'rejected', note: 'legacy review' } } : {}),
        },
        ...(sharedReference || multiState ? [{ id: 'costume', type: 'asset.reference', name: '原图服装', position: { x: 0, y: 100 }, productionContext: { characterIds: ['same-actor'] }, config: { assetIds: [multiState ? 'image-2' : 'image-1'] } }] : []),
        {
          id: 'video-node', type: 'generate.video', name: 'AutoDL 成片', position: { x: 220, y: 0 },
          config: {
            provider: 'autodl', autoDlModel: 'minimax_h3_lightx2v_v5_15s', prompt: authoredPrompt,
            durationSeconds: 12, aspectRatio: '16:9', resolution: '768p', generationCount: 1,
            ...(sharedReference || multiState || freeformPrompt ? { promptOptimization: { targetModel: 'minimax-h3' } } : {}),
            ...(multipleCandidates ? { mv: { takeId: 'take', mode: 'story' }, promptOptimization: { targetModel: 'minimax-h3' } } : {}),
          },
        },
      ],
      edges: [{ id: 'reference-video', source: 'reference', target: 'video-node' }, ...(sharedReference || multiState ? [{ id: 'costume-video', source: 'costume', target: 'video-node' }] : [])],
      viewport: { x: 0, y: 0, zoom: 1 },
    };
    const prisma = {
      $transaction: vi.fn(async (operations: unknown[]) => Promise.all(operations)),
      run: {
        findFirst: vi.fn().mockResolvedValue({
          id: 'run-autodl', userId: 'user-1', projectId: 'project-1', batchId: null, attempt: 1, workerId: 'worker-1',
          inputSnapshot: { graph }, canvasVersion: { graph },
          nodeRuns: [
            { id: 'reference-run', nodeId: 'reference', nodeType: multipleCandidates ? 'generate.image' : 'asset.reference', attempt: 1, status: multipleCandidates ? 'SUCCEEDED' : 'WAITING', output: multipleCandidates ? { kind: 'assets', assetIds: ['image-1', 'image-2'] } : null, providerTaskId: null, errorCategory: null, errorMessage: null },
            ...(sharedReference || multiState ? [{ id: 'costume-run', nodeId: 'costume', nodeType: 'asset.reference', attempt: 1, status: 'WAITING', output: null, providerTaskId: null, errorCategory: null, errorMessage: null }] : []),
            { id: 'video-run', nodeId: 'video-node', nodeType: 'generate.video', attempt: 1, status: 'WAITING', output: null, providerTaskId: null, errorCategory: null, errorMessage: null },
          ],
        }),
        findUnique: vi.fn().mockResolvedValue({ status: 'RUNNING', workerId: 'worker-1', cancelRequestedAt: null }),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        update: vi.fn().mockResolvedValue({}),
      },
      nodeRun: { update: vi.fn().mockResolvedValue({}), updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
      asset: {
        findMany: vi.fn().mockResolvedValue([{ id: 'image-1', kind: 'IMAGE', size: BigInt(11) }, ...(multipleCandidates || multiState ? [{ id: 'image-2', kind: 'IMAGE', size: BigInt(11) }] : [])]),
        findUnique: vi.fn().mockResolvedValue({ id: 'video-asset', sourceRunId: 'run-autodl', kind: 'VIDEO', originalName: 'AutoDL 成片.mp4', mimeType: 'video/mp4', metadata: { autoDlGeneration: { provider: 'autodl', model: 'minimax_h3_lightx2v_v5_15s', taskId: 'autodl-task-1' } } }),
      },
      artifact: { create: vi.fn().mockResolvedValue({}) },
    };
    const localImageReference = 'data:image/png;base64,bG9jYWwtaW1hZ2U=';
    const secondImageReference = 'data:image/png;base64,c2Vjb25kLWltYWdl';
    const assets = {
      createAccessUrl: vi.fn().mockResolvedValue({ url: '/api/v1/storage/local/signed-token', expiresIn: 3600 }),
      createProviderReference: vi.fn(async (_userId: string, assetId: string) => {
        if (cancelBeforeSubmit) prisma.run.findUnique.mockResolvedValue({ status: 'RUNNING', workerId: 'worker-1', cancelRequestedAt: new Date() } as never);
        return assetId === 'image-2' ? secondImageReference : localImageReference;
      }),
      storeGeneratedFile: vi.fn().mockResolvedValue({ id: 'video-asset' }),
    };
    const autoDlConfig = { resolve: vi.fn().mockResolvedValue({ apiToken: 'token-1' }) };
    const outputPendingSince = new Date('2026-09-04T09:25:25.668Z');
    const autoDl = {
      submit: vi.fn().mockResolvedValue('autodl-task-1'),
      waitForResult: vi.fn(async (
        _token: string,
        _taskId: string,
        _control: () => Promise<string>,
        options: { onCompletedWithoutResult: (completedAt: Date) => Promise<void> },
      ) => {
        await options.onCompletedWithoutResult(outputPendingSince);
        return 'https://cdn.example.com/result.mp4';
      }),
      downloadToFile: vi.fn().mockResolvedValue({ mimeType: 'video/mp4', sizeBytes: 42 }),
    };
    const service = new RunExecutorService(
      transactional(prisma) as never,
      {} as never,
      {} as never,
      assets as never,
      { getOrThrow: (key: string) => key === 'WORKER_NODE_CONCURRENCY' ? 4 : 10_000 } as never,
      {} as never,
      autoDlConfig as never,
      autoDl as never,
    );

    await service.execute('run-autodl', 'worker-1');
    if (freeformPrompt) {
      // H3 warnings are advisory for the worker too: it records them and submits,
      // whether or not the operator confirmed them at run creation.
      expect(autoDl.submit).toHaveBeenCalledWith('token-1', expect.objectContaining({
        model: 'minimax_h3_lightx2v_v5_15s', durationSeconds: 12, resolution: '768p横',
        imageUrls: [localImageReference], audioUrls: [],
        prompt: expect.stringContaining('成年女主 walks toward the camera in one continuous shot.'),
      }));
      expect(prisma.nodeRun.update).not.toHaveBeenCalledWith(expect.objectContaining({
        data: expect.objectContaining({ status: 'FAILED' }),
      }));
      return;
    }
    if (duplicateSubject) {
      expect(autoDl.submit.mock.calls[0]?.[1].prompt).toContain('<Subject 9> is the room surrounding the character.');
      expect(prisma.nodeRun.update).not.toHaveBeenCalledWith(expect.objectContaining({
        data: expect.objectContaining({ status: 'FAILED' }),
      }));
      return;
    }
    if (cancelBeforeSubmit) {
      expect(autoDl.submit).not.toHaveBeenCalled();
      expect(prisma.run.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: 'CANCELLED' }) }));
      return;
    }

    expect(autoDl.submit).toHaveBeenCalledWith('token-1', expect.objectContaining({
      model: 'minimax_h3_lightx2v_v5_15s', durationSeconds: 12,
      resolution: '768p横', imageUrls: [multipleCandidates ? secondImageReference : localImageReference, ...(multiState ? [secondImageReference] : [])], audioUrls: [],
      prompt: expect.stringContaining('<Subject 9> is the fixed character, derived from <Picture 1>'),
    }));
    expect(autoDl.submit.mock.calls[0]?.[1].prompt).toContain('<Subject 9> walks toward the camera.');
    expect(autoDl.submit.mock.calls[0]?.[1].prompt).not.toContain('<Picture 9>');
    if (sharedReference) {
      expect(autoDl.submit.mock.calls[0]?.[1].prompt).toContain('<Subject 10> is the same character and costume, derived from <Picture 1>.');
      expect(autoDl.submit.mock.calls[0]?.[1].prompt).not.toContain('<Picture 10>');
      expect(assets.createProviderReference).toHaveBeenCalledTimes(1);
    }
    if (multiState) {
      const prompt = autoDl.submit.mock.calls[0]?.[1].prompt;
      expect(prompt).toContain('<Picture 1> for identity and <Picture 2> for costume.');
      expect(prompt).not.toContain('<Subject 2>');
      expect(prompt).not.toContain('{{node:');
      expect(assets.createProviderReference).toHaveBeenCalledTimes(2);
    }
    expect(assets.createProviderReference).toHaveBeenCalledWith('user-1', multipleCandidates ? 'image-2' : 'image-1');
    expect(autoDl.waitForResult).toHaveBeenCalledWith('token-1', 'autodl-task-1', expect.any(Function), expect.objectContaining({
      onCompletedWithoutResult: expect.any(Function),
    }));
    expect(prisma.nodeRun.update).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'video-run' },
      data: expect.objectContaining({
        output: expect.objectContaining({ _autoDlToken: 'token-1', _autoDlCompletedAt: outputPendingSince.toISOString() }),
      }),
    }));
    expect(assets.storeGeneratedFile).toHaveBeenCalledWith(expect.objectContaining({
      name: 'AutoDL 成片.mp4',
      metadata: expect.objectContaining({ autoDlGeneration: { provider: 'autodl', model: 'minimax_h3_lightx2v_v5_15s', taskId: 'autodl-task-1' } }),
    }));
    const output = prisma.nodeRun.update.mock.calls.find(([input]) => input.where.id === 'video-run' && input.data.status === 'SUCCEEDED')?.[0].data.output;
    expect(output).toEqual(expect.objectContaining({ kind: 'assets', assetIds: ['video-asset'], resolution: '768p' }));
  });

  it('attaches a reconciled AutoDL result without submitting or polling that task again', async () => {
    const frozenInput = { compilerVersion: 'historical-h3', providerPrompt: 'Original paid submission', inputHash: 'immutable-input', audioSlice: { assetId: 'master', derivedAssetId: 'submitted-wav', startMs: 36_000, endMs: 41_000 } };
    const videoConfig = {
      provider: 'autodl' as const,
      autoDlModel: 'minimax_h3_image_audio_to_video_v2_15s' as const,
      durationSeconds: 5,
      aspectRatio: '16:9' as const,
      resolution: '480p' as const,
      generationCount: 1,
    };
    const graph = {
      nodes: [
        { id: 'video-ambiguous', type: 'generate.video', name: '提交超时', nameMode: 'manual', position: { x: 0, y: 0 }, config: { ...videoConfig, prompt: '雨夜站台上的人物' } },
        { id: 'video-submitted', type: 'generate.video', name: '已经提交', nameMode: 'manual', position: { x: 0, y: 120 }, config: { ...videoConfig, mv: { takeId: 'legacy', mode: 'performance' }, prompt: 'PLANNING ONLY - obsolete prose must not prevent recovery of the paid task.' } },
      ],
      edges: [],
      viewport: { x: 0, y: 0, zoom: 1 },
    };
    let runStatus = 'RUNNING';
    let runWorkerId: string | null = 'worker-1';
    const nodeRunUpdate = vi.fn().mockResolvedValue({});
    const runUpdate = vi.fn(async (input: { data: { status?: string; workerId?: string | null } }) => {
      if (input.data.status) runStatus = input.data.status;
      if ('workerId' in input.data) runWorkerId = input.data.workerId ?? null;
      return {};
    });
    const runUpdateMany = vi.fn(async (input: { data: { status?: string; workerId?: string | null } }) => {
      if (input.data.status) runStatus = input.data.status;
      if ('workerId' in input.data) runWorkerId = input.data.workerId ?? null;
      return { count: 1 };
    });
    const prisma = {
      run: {
        findFirst: vi.fn().mockResolvedValue({
          id: 'run-ambiguous', userId: 'user-1', projectId: 'project-1', batchId: null, attempt: 1, workerId: 'worker-1',
          inputSnapshot: { graph }, canvasVersion: { graph },
          nodeRuns: [
            { id: 'node-ambiguous', nodeId: 'video-ambiguous', nodeType: 'generate.video', attempt: 1, status: 'WAITING', output: null, providerTaskId: null, errorCategory: null, errorMessage: null },
            { id: 'node-submitted', nodeId: 'video-submitted', nodeType: 'generate.video', attempt: 1, status: 'RUNNING', input: { generationInputSnapshot: frozenInput }, output: { kind: 'assets', assetIds: [], _completedDraws: 0, _autoDlToken: 'token-1', _autoDlCompletedAt: '2026-09-04T09:25:25.668Z', _autoDlResultUrl: 'https://cdn.example.com/result.mp4' }, providerTaskId: 'task-submitted', errorCategory: null, errorMessage: null },
          ],
        }),
        findUnique: vi.fn(async () => ({ status: runStatus, workerId: runWorkerId, cancelRequestedAt: null })),
        update: runUpdate,
        updateMany: runUpdateMany,
      },
      nodeRun: { update: nodeRunUpdate },
      asset: {
        findMany: vi.fn().mockResolvedValue([]),
        findUnique: vi.fn().mockResolvedValue({
          id: 'video-asset', sourceRunId: 'run-ambiguous', kind: 'VIDEO', originalName: '已经提交.mp4', mimeType: 'video/mp4', metadata: null,
        }),
      },
      artifact: { create: vi.fn().mockResolvedValue({}) },
      $transaction: vi.fn(async (operations: unknown[]) => Promise.all(operations)),
    };
    const assets = { storeGeneratedFile: vi.fn().mockResolvedValue({ id: 'video-asset' }) };
    const autoDlConfig = { resolve: vi.fn().mockResolvedValue({ apiToken: 'token-1' }) };
    const autoDl = {
      submit: vi.fn().mockRejectedValue(new ProviderSubmissionUncertainError('AutoDL')),
      waitForResult: vi.fn(),
      downloadToFile: vi.fn().mockResolvedValue({ mimeType: 'video/mp4', sizeBytes: 42 }),
    };
    const service = new RunExecutorService(
      transactional(prisma) as never, {} as never, {} as never, assets as never,
      { getOrThrow: (key: string) => key === 'WORKER_NODE_CONCURRENCY' ? 2 : 10_000 } as never,
      {} as never, autoDlConfig as never, autoDl as never,
    );

    await service.execute('run-ambiguous', 'worker-1');

    expect(autoDl.submit).toHaveBeenCalledOnce();
    expect(autoDl.waitForResult).not.toHaveBeenCalled();
    expect(assets.storeGeneratedFile).toHaveBeenCalledOnce();
    expect(assets.storeGeneratedFile).toHaveBeenCalledWith(expect.objectContaining({ metadata: expect.objectContaining({ generationInputSnapshot: frozenInput }) }));
    expect(nodeRunUpdate.mock.calls.some(([args]) => args.where.id === 'node-submitted' && 'input' in args.data)).toBe(false);
    expect(nodeRunUpdate).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'node-submitted' }, data: expect.objectContaining({ status: 'SUCCEEDED' }),
    }));
    expect(runStatus).toBe('NEEDS_REVIEW');
    expect(runWorkerId).toBeNull();
  });

  it('fails over to secondary token when primary AutoDL token is rate-limited and releases lease', async () => {
    const graph = {
      nodes: [
        { id: 'ref-1', type: 'asset.reference', name: '参考图', position: { x: 0, y: 0 }, config: { assetIds: ['image-1'] } },
        {
          id: 'video-node', type: 'generate.video', name: 'AutoDL 成片', position: { x: 220, y: 0 },
          config: {
            provider: 'autodl', autoDlModel: 'minimax_h3_lightx2v_v5_15s', prompt: '{{node:ref-1}} 人物向前走',
            resolution: '768p', aspectRatio: '16:9', durationSeconds: 15, generationCount: 1,
          },
        },
      ],
      edges: [{ id: 'edge-1', source: 'ref-1', target: 'video-node' }],
      viewport: { x: 0, y: 0, zoom: 1 },
    };
    const prisma = {
      run: {
        findFirst: vi.fn().mockResolvedValue({
          id: 'run-failover', userId: 'user-1', projectId: 'project-1', batchId: null, attempt: 1, workerId: 'worker-1',
          inputSnapshot: { graph }, canvasVersion: { graph },
          nodeRuns: [
            { id: 'ref-run', nodeId: 'ref-1', nodeType: 'asset.reference', attempt: 1, status: 'WAITING', output: null, providerTaskId: null, errorCategory: null, errorMessage: null },
            { id: 'video-run', nodeId: 'video-node', nodeType: 'generate.video', attempt: 1, status: 'WAITING', output: null, providerTaskId: null, errorCategory: null, errorMessage: null },
          ],
        }),
        findUnique: vi.fn().mockResolvedValue({ status: 'RUNNING', workerId: 'worker-1', cancelRequestedAt: null }),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      nodeRun: { update: vi.fn().mockResolvedValue({}) },
      asset: {
        findMany: vi.fn().mockResolvedValue([
          { id: 'image-1', kind: 'IMAGE', size: BigInt(1024) },
        ]),
        findUnique: vi.fn().mockResolvedValue({
          id: 'video-asset', sourceRunId: 'run-failover', kind: 'VIDEO', originalName: 'AutoDL 成片.mp4',
          mimeType: 'video/mp4', metadata: { autoDlGeneration: { provider: 'autodl', model: 'minimax_h3_lightx2v_v5_15s', taskId: 'task-tok2' } },
        }),
      },
      artifact: { create: vi.fn().mockResolvedValue({}) },
    };
    const assets = {
      createProviderReference: vi.fn().mockResolvedValue('data:image/png;base64,mock'),
      storeGeneratedFile: vi.fn().mockResolvedValue({ id: 'video-asset' }),
    };
    const release = vi.fn();
    const autoDlConfig = {
      resolve: vi.fn().mockResolvedValue({
        apiToken: 'token-rate-limited',
        apiTokens: ['token-rate-limited', 'token-backup'],
        release,
      }),
    };
    const autoDl = {
      submit: vi.fn()
        .mockRejectedValueOnce(new DomainError('AUTODL_RATE_LIMITED', 'AutoDL 请求过于频繁', HttpStatus.TOO_MANY_REQUESTS))
        .mockResolvedValueOnce('task-tok2'),
      waitForResult: vi.fn().mockResolvedValue('https://1.1.1.1/video.mp4'),
      downloadToFile: vi.fn().mockResolvedValue({ mimeType: 'video/mp4', sizeBytes: 5000 }),
    };
    const service = new RunExecutorService(
      transactional(prisma) as never, {} as never, {} as never, assets as never,
      { getOrThrow: (k: string) => k === 'WORKER_NODE_CONCURRENCY' ? 6 : 5_000 } as never,
      {} as never,
      autoDlConfig as never, autoDl as never,
    );
    await service.execute('run-failover', 'worker-1');

    expect(autoDl.submit).toHaveBeenCalledWith('token-rate-limited', expect.any(Object));
    expect(autoDl.submit).toHaveBeenCalledWith('token-backup', expect.any(Object));
    expect(autoDl.waitForResult).toHaveBeenCalledWith('token-backup', 'task-tok2', expect.any(Function), expect.any(Object));
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('load-balances each draw across different tokens and uses matching token for progress polling in a single node multi-draw', async () => {
    const graph = {
      nodes: [
        { id: 'ref-1', type: 'asset.reference', name: '参考图', position: { x: 0, y: 0 }, config: { assetIds: ['image-1'] } },
        {
          id: 'video-node', type: 'generate.video', name: 'AutoDL 连续两抽', position: { x: 220, y: 0 },
          config: {
            provider: 'autodl', autoDlModel: 'minimax_h3_lightx2v_v5_15s', prompt: '{{node:ref-1}} 人物向前走',
            resolution: '768p', aspectRatio: '16:9', durationSeconds: 15, generationCount: 2,
          },
        },
      ],
      edges: [{ id: 'edge-1', source: 'ref-1', target: 'video-node' }],
      viewport: { x: 0, y: 0, zoom: 1 },
    };
    const prisma = {
      run: {
        findFirst: vi.fn().mockResolvedValue({
          id: 'run-multi-draw', userId: 'user-1', projectId: 'project-1', batchId: null, attempt: 1, workerId: 'worker-1',
          inputSnapshot: { graph }, canvasVersion: { graph },
          nodeRuns: [
            { id: 'ref-run', nodeId: 'ref-1', nodeType: 'asset.reference', attempt: 1, status: 'WAITING', output: null, providerTaskId: null, errorCategory: null, errorMessage: null },
            { id: 'video-run', nodeId: 'video-node', nodeType: 'generate.video', attempt: 1, status: 'WAITING', output: null, providerTaskId: null, errorCategory: null, errorMessage: null },
          ],
        }),
        findUnique: vi.fn().mockResolvedValue({ status: 'RUNNING', workerId: 'worker-1', cancelRequestedAt: null }),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      nodeRun: { update: vi.fn().mockResolvedValue({}) },
      asset: {
        findMany: vi.fn().mockResolvedValue([
          { id: 'image-1', kind: 'IMAGE', size: BigInt(1024) },
        ]),
        findUnique: vi.fn()
          .mockResolvedValueOnce({ id: 'video-asset-1', sourceRunId: 'run-multi-draw', kind: 'VIDEO', originalName: 'AutoDL 连续两抽-01.mp4', mimeType: 'video/mp4', metadata: {} })
          .mockResolvedValueOnce({ id: 'video-asset-2', sourceRunId: 'run-multi-draw', kind: 'VIDEO', originalName: 'AutoDL 连续两抽-02.mp4', mimeType: 'video/mp4', metadata: {} }),
      },
      artifact: { create: vi.fn().mockResolvedValue({}) },
    };
    const assets = {
      createProviderReference: vi.fn().mockResolvedValue('data:image/png;base64,mock'),
      storeGeneratedFile: vi.fn()
        .mockResolvedValueOnce({ id: 'video-asset-1' })
        .mockResolvedValueOnce({ id: 'video-asset-2' }),
    };
    const releaseA = vi.fn();
    const releaseB = vi.fn();
    const autoDlConfig = {
      resolve: vi.fn()
        .mockResolvedValueOnce({ apiToken: 'token-A', apiTokens: ['token-A', 'token-B'], release: releaseA })
        .mockResolvedValueOnce({ apiToken: 'token-B', apiTokens: ['token-A', 'token-B'], release: releaseB }),
    };
    const autoDl = {
      submit: vi.fn()
        .mockResolvedValueOnce('task-A')
        .mockResolvedValueOnce('task-B'),
      waitForResult: vi.fn()
        .mockResolvedValueOnce('https://1.1.1.1/video-1.mp4')
        .mockResolvedValueOnce('https://1.1.1.1/video-2.mp4'),
      downloadToFile: vi.fn()
        .mockResolvedValueOnce({ mimeType: 'video/mp4', sizeBytes: 5000 })
        .mockResolvedValueOnce({ mimeType: 'video/mp4', sizeBytes: 6000 }),
    };
    const service = new RunExecutorService(
      transactional(prisma) as never, {} as never, {} as never, assets as never,
      { getOrThrow: (k: string) => k === 'WORKER_NODE_CONCURRENCY' ? 6 : 5_000 } as never,
      {} as never,
      autoDlConfig as never, autoDl as never,
    );
    await service.execute('run-multi-draw', 'worker-1');

    // Verify Draw 1 used token-A to submit and query progress
    expect(autoDl.submit).toHaveBeenNthCalledWith(1, 'token-A', expect.any(Object));
    expect(autoDl.waitForResult).toHaveBeenNthCalledWith(1, 'token-A', 'task-A', expect.any(Function), expect.any(Object));
    expect(releaseA).toHaveBeenCalledTimes(1);

    // Verify Draw 2 used token-B to submit and query progress (load-balanced across draws, no token mixing!)
    expect(autoDl.submit).toHaveBeenNthCalledWith(2, 'token-B', expect.any(Object));
    expect(autoDl.waitForResult).toHaveBeenNthCalledWith(2, 'token-B', 'task-B', expect.any(Function), expect.any(Object));
    expect(releaseB).toHaveBeenCalledTimes(1);
  });

  it('replays one selected draw at high resolution with its frozen seed map', async () => {
    const workflow = { '1': { class_type: 'RandomNoise', inputs: { noise_seed: 42 } }, '2': { class_type: 'SaveVideo', inputs: {} } };
    const seeds = [{ nodeId: '1', inputName: 'noise_seed', value: 987654321 }];
    const graph = {
      nodes: [{
        id: 'video-node', type: 'generate.video', name: '高清复现', position: { x: 0, y: 0 },
        config: {
          provider: 'comfyui', comfyUiConfigId: 'cfg-1', comfyUiMode: 'replay', replaySourceAssetId: 'candidate-3',
          prompt: '', resolution: '1080p', generationCount: 8,
        },
      }],
      edges: [], viewport: { x: 0, y: 0, zoom: 1 },
    };
    const prisma = {
      run: {
        findFirst: vi.fn().mockResolvedValue({
          id: 'run-replay', userId: 'user-1', projectId: 'project-1', batchId: null, attempt: 1, workerId: 'worker-1',
          inputSnapshot: {
            comfyUiConfigs: { 'cfg-1': { name: '本地工作站', serverUrl: 'http://127.0.0.1:8189', workflow } },
            comfyUiReplaySeeds: { 'candidate-3': seeds },
          },
          canvasVersion: { graph },
          nodeRuns: [{ id: 'video-run', nodeId: 'video-node', nodeType: 'generate.video', attempt: 1, status: 'WAITING', output: null, providerTaskId: null, errorCategory: null, errorMessage: null }],
        }),
        findUnique: vi.fn().mockResolvedValue({ status: 'RUNNING', workerId: 'worker-1', cancelRequestedAt: null }),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      nodeRun: { update: vi.fn().mockResolvedValue({}) },
      asset: { findUnique: vi.fn().mockResolvedValue({ id: 'video-hd', sourceRunId: 'run-replay', kind: 'VIDEO', originalName: '高清复现.mp4', mimeType: 'video/mp4', metadata: null }) },
      artifact: { create: vi.fn().mockResolvedValue({}) },
    };
    const comfyUi = {
      submitWithSeedInfo: vi.fn().mockResolvedValue({ taskId: 'comfy-replay-job', seeds }),
      waitForVideos: vi.fn().mockResolvedValue([{ name: 'output.mp4', mimeType: 'video/mp4', sizeBytes: 42, saveTo: vi.fn() }]),
    };
    const assets = { storeGeneratedFile: vi.fn().mockResolvedValue({ id: 'video-hd' }) };
    const service = new RunExecutorService(
      transactional(prisma) as never,
      {} as never,
      {} as never,
      assets as never,
      { getOrThrow: (key: string) => key === 'WORKER_NODE_CONCURRENCY' ? 4 : key === 'ASSET_VIDEO_MAX_BYTES' ? 1_000 : 10_000 } as never,
      comfyUi as never,
    );

    await service.execute('run-replay', 'worker-1');

    expect(comfyUi.submitWithSeedInfo).toHaveBeenCalledOnce();
    expect(comfyUi.submitWithSeedInfo).toHaveBeenCalledWith('http://127.0.0.1:8189', workflow, {
      prompt: '', assets: [], seedValues: seeds,
    });
    expect(assets.storeGeneratedFile).toHaveBeenCalledWith(expect.objectContaining({
      metadata: expect.objectContaining({
        resolution: '1080p',
        comfyUiGeneration: { provider: 'comfyui', mode: 'replay', drawIndex: 1, seeds, sourceAssetId: 'candidate-3' },
      }),
    }));
  });

  it('keeps the submitted draw seed when resuming an existing ComfyUI task', async () => {
    const workflow = { '1': { class_type: 'RandomNoise', inputs: { noise_seed: 42 } }, '2': { class_type: 'SaveVideo', inputs: {} } };
    const seeds = [{ nodeId: '1', inputName: 'noise_seed', value: 24680 }];
    const graph = {
      nodes: [{ id: 'video-node', type: 'generate.video', name: '恢复抽卡', position: { x: 0, y: 0 }, config: { provider: 'comfyui', comfyUiConfigId: 'cfg-1', comfyUiMode: 'draw', prompt: '', generationCount: 1 } }],
      edges: [], viewport: { x: 0, y: 0, zoom: 1 },
    };
    const prisma = {
      run: {
        findFirst: vi.fn().mockResolvedValue({
          id: 'run-resume', userId: 'user-1', projectId: 'project-1', batchId: null, attempt: 1, workerId: 'worker-1',
          inputSnapshot: { comfyUiConfigs: { 'cfg-1': { name: '本地工作站', serverUrl: 'http://127.0.0.1:8189', workflow } } },
          canvasVersion: { graph },
          nodeRuns: [{
            id: 'video-run', nodeId: 'video-node', nodeType: 'generate.video', attempt: 1, status: 'RUNNING', providerTaskId: 'existing-job', errorCategory: null, errorMessage: null,
            output: { kind: 'assets', assetIds: [], _completedDraws: 0, _comfyUiDraws: [{ drawIndex: 1, seeds }] },
          }],
        }),
        findUnique: vi.fn().mockResolvedValue({ status: 'RUNNING', workerId: 'worker-1', cancelRequestedAt: null }),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      nodeRun: { update: vi.fn().mockResolvedValue({}) },
      asset: {
        findMany: vi.fn().mockResolvedValue([]),
        findUnique: vi.fn().mockResolvedValue({ id: 'video-resumed', sourceRunId: 'run-resume', kind: 'VIDEO', originalName: '恢复抽卡.mp4', mimeType: 'video/mp4', metadata: null }),
      },
      artifact: { create: vi.fn().mockResolvedValue({}) },
    };
    const comfyUi = {
      submitWithSeedInfo: vi.fn(),
      waitForVideos: vi.fn().mockResolvedValue([{ name: 'output.mp4', mimeType: 'video/mp4', sizeBytes: 42, saveTo: vi.fn() }]),
    };
    const assets = { storeGeneratedFile: vi.fn().mockResolvedValue({ id: 'video-resumed' }) };
    const service = new RunExecutorService(
      transactional(prisma) as never, {} as never, {} as never, assets as never,
      { getOrThrow: (key: string) => key === 'WORKER_NODE_CONCURRENCY' ? 4 : key === 'ASSET_VIDEO_MAX_BYTES' ? 1_000 : 10_000 } as never,
      comfyUi as never,
    );

    await service.execute('run-resume', 'worker-1');

    expect(comfyUi.submitWithSeedInfo).not.toHaveBeenCalled();
    expect(comfyUi.waitForVideos).toHaveBeenCalledWith('http://127.0.0.1:8189', 'existing-job', expect.any(Function));
    expect(assets.storeGeneratedFile).toHaveBeenCalledWith(expect.objectContaining({
      metadata: expect.objectContaining({ comfyUiGeneration: { provider: 'comfyui', mode: 'draw', drawIndex: 1, seeds } }),
    }));
  });

  it('expands a media prototype to the connected asset count without mutating the frozen workflow', async () => {
    const workflow = {
      '1': { class_type: 'PrimitiveStringMultiline', inputs: { value: '模板提示词' }, _meta: { title: 'Input Text (Prompt)' } },
      '2': { class_type: 'PrimitiveFloat', inputs: { value: 5 }, _meta: { title: 'Float (Duration)' } },
      '3': { class_type: 'ResolutionSelector', inputs: { aspect_ratio: '16:9 (Widescreen)', megapixels: 0.4, multiple: 32 }, _meta: { title: 'Resolution Selector (Size)' } },
      '10': { class_type: 'LoadImage', inputs: { image: 'template.png' }, _meta: { title: '加载图像' } },
      '11': { class_type: 'ResizeImagesByLongerEdge', inputs: { image: ['10', 0], size: 1024 }, _meta: { title: '缩放图像' } },
      '20': { class_type: 'ReferenceVideoModel', inputs: { prompt: ['1', 0], 'ref_images.ref_image_0': ['11', 0] } },
      '21': { class_type: 'SaveVideo', inputs: { video: ['20', 0] } },
    };
    const frozenWorkflow = structuredClone(workflow);
    const graph = {
      nodes: [
        { id: 'asset-a', type: 'asset.reference', name: '首图', position: { x: 0, y: 0 }, config: { assetIds: ['image-a'] } },
        { id: 'asset-b', type: 'asset.reference', name: '尾图', position: { x: 0, y: 100 }, config: { assetIds: ['image-b'] } },
        {
          id: 'video-node', type: 'generate.video', name: '视频生成', nameMode: 'auto', position: { x: 200, y: 50 },
          config: {
            provider: 'comfyui', comfyUiConfigId: 'cfg-1', libtvModel: 'seedance-2.5',
            prompt: '{{node:asset-b}} <Picture 2> {{node:asset-a}} For the target video, at 0.00 seconds into the target video, <Picture 1> (from [Shot 1]) is fully referenced. 镜头缓慢推进',
            content: {
              html: '<p><span data-type="mention" data-id="asset-b"></span> <span data-type="mention" data-id="asset-a"></span> 镜头缓慢推进</p>',
              template: '{{node:asset-b}} <Picture 2> {{node:asset-a}} For the target video, at 0.00 seconds into the target video, <Picture 1> (from [Shot 1]) is fully referenced. 镜头缓慢推进',
              mentions: ['asset-b', 'asset-a'],
            },
            comfyUiMode: 'draw', durationSeconds: 12, aspectRatio: '9:16', resolution: '720p',
          },
        },
      ],
      edges: [
        { id: 'a-video', source: 'asset-a', target: 'video-node', referenceRole: 'first-frame' },
        { id: 'b-video', source: 'asset-b', target: 'video-node', referenceRole: 'last-frame' },
      ],
      viewport: { x: 0, y: 0, zoom: 1 },
    };
    const prisma = {
      run: {
        findFirst: vi.fn().mockResolvedValue({
          id: 'run-video', userId: 'user-1', projectId: 'project-1', batchId: null, attempt: 1, workerId: 'worker-1',
          inputSnapshot: { comfyUiConfigs: { 'cfg-1': { name: '本地工作站', serverUrl: 'http://127.0.0.1:8189', workflow } } },
          canvasVersion: { graph },
          nodeRuns: [
            { id: 'asset-run-a', nodeId: 'asset-a', nodeType: 'asset.reference', attempt: 1, status: 'SUCCEEDED', output: { kind: 'assets', assetIds: ['image-a'] }, providerTaskId: null, errorCategory: null, errorMessage: null },
            { id: 'asset-run-b', nodeId: 'asset-b', nodeType: 'asset.reference', attempt: 1, status: 'SUCCEEDED', output: { kind: 'assets', assetIds: ['image-b'] }, providerTaskId: null, errorCategory: null, errorMessage: null },
            { id: 'video-run', nodeId: 'video-node', nodeType: 'generate.video', attempt: 1, status: 'WAITING', output: null, providerTaskId: null, errorCategory: null, errorMessage: null },
          ],
        }),
        findUnique: vi.fn().mockResolvedValue({ status: 'RUNNING', workerId: 'worker-1', cancelRequestedAt: null }),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      nodeRun: { update: vi.fn().mockResolvedValue({}) },
      textProviderConfig: { findMany: vi.fn().mockResolvedValue([{ id: 'flash-config', discoveredModels: ['deepseek-v4-flash'], manualModels: [] }]) },
      asset: {
        findMany: vi.fn().mockResolvedValue([{ id: 'image-a', kind: 'IMAGE' }, { id: 'image-b', kind: 'IMAGE' }]),
        findUnique: vi.fn().mockResolvedValue({ id: 'video-asset', sourceRunId: 'run-video', kind: 'VIDEO', originalName: '双人篮球对决.mp4', mimeType: 'video/mp4' }),
      },
      artifact: { create: vi.fn().mockResolvedValue({}) },
    };
    const assets = {
      materializeReadyAssets: vi.fn().mockResolvedValue([
        { id: 'image-a', kind: 'image', name: '首图.png', mimeType: 'image/png', filePath: 'C:\\tmp\\image-a.png' },
        { id: 'image-b', kind: 'image', name: '尾图.png', mimeType: 'image/png', filePath: 'C:\\tmp\\image-b.png' },
      ]),
      storeGeneratedFile: vi.fn().mockResolvedValue({ id: 'video-asset' }),
    };
    const comfyUi = {
      submitWithSeedInfo: vi.fn().mockResolvedValue({ taskId: 'comfy-job-2', seeds: [] }),
      waitForVideos: vi.fn().mockResolvedValue([{ name: 'output.mp4', mimeType: 'video/mp4', sizeBytes: 42, saveTo: vi.fn() }]),
    };
    const textProviders = { generate: vi.fn().mockResolvedValue(textResult('双人篮球对决')) };
    const service = new RunExecutorService(
      transactional(prisma) as never,
      textProviders as never,
      {} as never,
      assets as never,
      { getOrThrow: (key: string) => key === 'WORKER_NODE_CONCURRENCY' ? 4 : key === 'ASSET_VIDEO_MAX_BYTES' ? 1_000 : 10_000 } as never,
      comfyUi as never,
    );

    await service.execute('run-video', 'worker-1');

    const [, submittedWorkflow, invocation] = comfyUi.submitWithSeedInfo.mock.calls[0]!;
    expect((submittedWorkflow['20'] as { inputs: Record<string, unknown> }).inputs).toMatchObject({
      'ref_images.ref_image_0': ['11', 0],
      'ref_images.ref_image_1': ['uvb_image_1_11', 0],
    });
    expect((submittedWorkflow['2'] as { inputs: Record<string, unknown> }).inputs.value).toBe(12);
    expect((submittedWorkflow['3'] as { inputs: Record<string, unknown> }).inputs.aspect_ratio).toBe('9:16 (Portrait Widescreen)');
    expect((submittedWorkflow['3'] as { inputs: Record<string, unknown> }).inputs.megapixels).toBe(0.4);
    expect(invocation).toMatchObject({
      prompt: '<Picture 2> For the target video, at 0.00 seconds into the target video, <Picture 1> (from [Shot 1]) is fully referenced. 镜头缓慢推进',
      promptBinding: { nodeId: '1', inputName: 'value' },
      assets: [
        { binding: { nodeId: '10', kind: 'image' }, filePath: 'C:\\tmp\\image-a.png' },
        { binding: { nodeId: 'uvb_image_1_10', kind: 'image' }, filePath: 'C:\\tmp\\image-b.png' },
      ],
    });
    expect(assets.materializeReadyAssets).toHaveBeenCalledWith('user-1', ['image-a', 'image-b'], expect.any(String));
    expect(textProviders.generate).toHaveBeenCalledWith(expect.objectContaining({ model: 'deepseek-v4-flash', timeoutMs: 30_000, prompt: expect.stringContaining('at 0.00 seconds into the target video') }));
    expect(assets.storeGeneratedFile).toHaveBeenCalledWith(expect.objectContaining({ name: '双人篮球对决.mp4' }));
    expect(workflow).toEqual(frozenWorkflow);
  });

  it('passes static media mentioned by a cached prompt node to the video workflow', () => {
    const graph = canvasGraphSchema.parse({
      nodes: [
        { id: 'person-a', type: 'asset.reference', name: '白白.png', position: { x: 0, y: 0 }, config: { assetIds: ['asset-a'] } },
        { id: 'person-b', type: 'asset.reference', name: 'Nanka.png', position: { x: 0, y: 100 }, config: { assetIds: ['asset-b'] } },
        { id: 'optimizer', type: 'optimize.prompt', name: '全能参考', position: { x: 200, y: 50 }, config: { targetModel: 'minimax-h3', ...textSelection, prompt: '优化', referenceRoles: {} } },
        { id: 'video', type: 'generate.video', name: '视频生成', position: { x: 400, y: 50 }, config: { provider: 'comfyui', comfyUiConfigId: 'cfg-1', prompt: '{{node:optimizer}}', durationSeconds: 15, resolution: '1080p' } },
      ],
      edges: [
        { id: 'a-optimizer', source: 'person-a', target: 'optimizer', referenceRole: 'subject' },
        { id: 'b-optimizer', source: 'person-b', target: 'optimizer', referenceRole: 'subject' },
        { id: 'optimizer-video', source: 'optimizer', target: 'video' },
      ],
      viewport: { x: 0, y: 0, zoom: 1 },
    });

    expect(resolveVideoInputAssetIds(
      'video',
      '{{node:person-b}} <Subject 2> 打篮球',
      graph,
      [{ nodeId: 'optimizer', output: { kind: 'text', text: 'cached' } }],
    )).toEqual(['asset-a', 'asset-b']);
  });
});
