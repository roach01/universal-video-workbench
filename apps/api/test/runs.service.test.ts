import path from 'node:path';
import { access, writeFile } from 'node:fs/promises';
import { PassThrough, Writable } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import { canvasGraphSchema } from '@uvb/contracts';
import yauzl, { type Entry, type ZipFile } from 'yauzl';
import { RunsService } from '../src/runs/runs.service.js';

async function readZipEntries(buffer: Buffer): Promise<Map<string, Buffer>> {
  const zip = await new Promise<ZipFile>((resolve, reject) => yauzl.fromBuffer(buffer, { lazyEntries: true, autoClose: false }, (error, value) => {
    if (error || !value) reject(error ?? new Error('ZIP 打开失败'));
    else resolve(value);
  }));
  return new Promise((resolve, reject) => {
    const entries = new Map<string, Buffer>();
    zip.on('error', reject);
    zip.on('entry', (entry: Entry) => {
      if (entry.fileName.endsWith('/')) { zip.readEntry(); return; }
      zip.openReadStream(entry, (error, stream) => {
        if (error || !stream) { reject(error ?? new Error('ZIP 条目读取失败')); return; }
        const chunks: Buffer[] = [];
        stream.on('data', (chunk: Buffer) => chunks.push(chunk));
        stream.on('error', reject);
        stream.on('end', () => { entries.set(entry.fileName, Buffer.concat(chunks)); zip.readEntry(); });
      });
    });
    zip.on('end', () => { zip.close(); resolve(entries); });
    zip.readEntry();
  });
}

const textProviderConfig = {
  id: 'text-config-1', name: 'DeepSeek', kind: 'deepseek', baseUrl: 'https://api.deepseek.com',
  discoveredModels: ['deepseek-v4-flash'], manualModels: [],
};
const textSelection = { textProviderConfigId: 'text-config-1', textModelId: 'deepseek-v4-flash' };
const copiedImageGraph = {
  nodes: [
    {
      id: 'image-copy', type: 'generate.image', name: '篮球少年 副本', nameMode: 'auto' as const, position: { x: 0, y: 0 },
      config: { prompt: '篮球少年', size: '1:1', resolution: '1k', imageAssetIds: [] },
      resultSnapshot: {
        output: { kind: 'assets', assetIds: ['asset-copy'] },
        artifacts: [{ assetId: 'asset-copy', kind: 'IMAGE' as const, name: '篮球少年.png', mimeType: 'image/png', textContent: null, jsonContent: null, createdAt: '2026-08-26T08:00:00.000Z' }],
        capturedAt: '2026-08-26T08:00:00.000Z',
      },
    },
    { id: 'output-node', type: 'output' as const, name: '输出', position: { x: 240, y: 0 }, config: {} },
  ],
  edges: [{ id: 'image-output', source: 'image-copy', target: 'output-node' }],
  viewport: { x: 0, y: 0, zoom: 1 },
};

describe('RunsService detail', () => {
  it('freezes only a group and its inputs, reuses completed results, and records the group target', async () => {
    const now = new Date();
    const graph = { nodes: [
      { id: 'input', type: 'input.text', name: '输入', position: { x: 0, y: 0 }, config: { text: '当前正文' } },
      { id: 'text', type: 'generate.text', name: '文案', position: { x: 0, y: 0 }, config: { ...textSelection, prompt: '写文案' } },
      { id: 'output', type: 'output', name: '组内输出', groupId: 'shots', position: { x: 0, y: 0 }, config: {} },
      { id: 'draft', type: 'generate.image', name: '组外草稿', position: { x: 0, y: 0 }, config: { prompt: '' } },
    ], groups: [{ id: 'shots', name: '镜头组', position: { x: 0, y: 0 }, width: 600, height: 400 }],
    edges: [{ id: 'a', source: 'input', target: 'text' }, { id: 'b', source: 'text', target: 'output' }], viewport: { x: 0, y: 0, zoom: 1 } };
    const tx = {
      canvasVersion: { upsert: vi.fn().mockResolvedValue({ id: 'version' }) },
      run: { create: vi.fn().mockResolvedValue({ id: 'run', projectId: 'project', canvasId: 'canvas', mode: 'GROUP', targetNodeId: null, targetGroupId: 'shots', status: 'QUEUED', progress: 0, attempt: 1, errorCategory: null, errorMessage: null, createdAt: now, updatedAt: now, nodeRuns: [{ id: 'nr', nodeId: 'text' }] }) },
    };
    const prisma = {
      canvas: { findFirst: vi.fn().mockResolvedValue({ id: 'canvas', revision: 1, graph, project: { id: 'project' } }) },
      run: { findFirst: vi.fn().mockResolvedValue(null) },
      nodeRun: { findMany: vi.fn().mockResolvedValue([{ id: 'cached', nodeId: 'text', status: 'SUCCEEDED', input: null, output: { kind: 'text', text: '已有文案' }, finishedAt: now, artifacts: [] }]) },
      $transaction: (work: (client: typeof tx) => unknown) => work(tx),
    };
    const service = new RunsService(prisma as never, {} as never);
    const result = await service.create('user', { projectId: 'project', mode: 'GROUP', targetGroupId: 'shots' });
    expect(result).toMatchObject({ mode: 'GROUP', targetGroupId: 'shots', targetNodeId: null });
    const created = tx.run.create.mock.calls[0]![0].data;
    expect(created).toMatchObject({ mode: 'GROUP', targetGroupId: 'shots' });
    expect(created.inputSnapshot.graph.nodes.map((node: { id: string }) => node.id)).toEqual(['input', 'text', 'output']);
    expect(created.inputSnapshot.rawGraph.nodes).toHaveLength(4);
    expect(created.nodeRuns.create).toEqual([
      { nodeId: 'input', nodeType: 'input.text' },
      expect.objectContaining({ nodeId: 'text', provider: 'cache', status: 'SUCCEEDED' }),
      { nodeId: 'output', nodeType: 'output' },
    ]);
    prisma.run.findFirst.mockResolvedValueOnce({ id: 'run' });
    await expect(service.create('user', { projectId: 'project', mode: 'GROUP', targetGroupId: 'shots' })).rejects.toMatchObject({ code: 'RUN_ALREADY_ACTIVE' });
    expect(prisma.run.findFirst).toHaveBeenLastCalledWith(expect.objectContaining({ where: expect.objectContaining({ mode: 'GROUP', targetGroupId: 'shots' }) }));
    expect(tx.run.create).toHaveBeenCalledTimes(1);
    await expect(service.create('user', { projectId: 'project', mode: 'GROUP', targetGroupId: 'missing' })).rejects.toMatchObject({ code: 'INVALID_RUN_TARGET' });
    prisma.canvas.findFirst.mockResolvedValueOnce({ id: 'canvas', revision: 1, graph: { ...graph, nodes: [] }, project: { id: 'project' } });
    await expect(service.create('user', { projectId: 'project', mode: 'GROUP', targetGroupId: 'shots' })).rejects.toMatchObject({ code: 'EMPTY_RUN' });
  });

  it('submits authored prompts without retired project, scene, group or node variables', async () => {
    const now = new Date();
    const graph = {
      nodes: [{ id: 'image', type: 'generate.image', name: '图片', position: { x: 0, y: 0 }, groupId: 'group',
        productionContext: { purpose: '旧制作目的' }, config: { prompt: '只生成一朵花' } }],
      groups: [{ id: 'group', name: '组', position: { x: 0, y: 0 }, width: 300, height: 300, productionContext: { action: '旧组动作' } }],
      edges: [], viewport: { x: 0, y: 0, zoom: 1 },
    };
    const transaction = {
      canvasVersion: { upsert: vi.fn().mockResolvedValue({ id: 'version' }) },
      run: { create: vi.fn().mockResolvedValue({ id: 'run', projectId: 'project', mode: 'NODE', targetNodeId: 'image', status: 'QUEUED', progress: 0, attempt: 1, errorCategory: null, errorMessage: null, createdAt: now, updatedAt: now, nodeRuns: [{ id: 'node-run', nodeId: 'image' }] }) },
    };
    const prisma = {
      run: { findFirst: vi.fn().mockResolvedValue(null) },
      canvas: { findFirst: vi.fn().mockResolvedValue({ id: 'canvas', revision: 1, graph, productionContext: { location: '旧场景' }, project: { id: 'project', productionContext: { visualStyle: '旧项目风格' } } }) },
      $transaction: vi.fn((work: (client: typeof transaction) => unknown) => work(transaction)),
    };
    await new RunsService(prisma as never, {} as never).create('user', { projectId: 'project', mode: 'NODE', targetNodeId: 'image' });
    const snapshot = transaction.run.create.mock.calls[0]![0].data.inputSnapshot;
    expect(snapshot.graph.nodes[0].config.prompt).toBe('只生成一朵花');
    expect(snapshot.graph.nodes[0]).not.toHaveProperty('productionContext');
    expect(snapshot.graph.groups[0]).not.toHaveProperty('productionContext');
    expect(snapshot).not.toHaveProperty('production');
    expect(snapshot.rawGraph.nodes[0].productionContext.purpose).toBe('旧制作目的');
  });
  it('recomputes a derived frame from the existing paid take instead of replaying its stale image cache', async () => {
    const now = new Date();
    const graph = { nodes: [
      { id: 'previous', type: 'generate.video', name: 'previous', position: { x: 0, y: 0 }, config: { provider: 'autodl', prompt: 'walk' }, selectedOutputAssetId: 'chosen' },
      { id: 'frame', type: 'asset.reference', name: 'tail', position: { x: 300, y: 0 }, config: { assetIds: [], videoFrame: { sourceNodeId: 'previous', selection: { position: 'last' } } } },
      { id: 'out', type: 'output', name: 'out', position: { x: 600, y: 0 }, config: {} },
    ], edges: [{ id: 'a', source: 'previous', target: 'frame' }, { id: 'b', source: 'frame', target: 'out' }], viewport: { x: 0, y: 0, zoom: 1 } };
    const candidates = [
      { id: 'old-video', nodeId: 'previous', status: 'SUCCEEDED', input: null, output: { kind: 'assets', assetIds: ['chosen'] }, finishedAt: now, artifacts: [] },
      { id: 'old-frame', nodeId: 'frame', status: 'SUCCEEDED', input: null, output: { kind: 'assets', assetIds: ['stale-tail'] }, finishedAt: now, artifacts: [] },
    ];
    const tx = {
      canvasVersion: { upsert: vi.fn().mockResolvedValue({ id: 'version' }) },
      asset: { findMany: vi.fn().mockResolvedValue([{ id: 'chosen', kind: 'VIDEO' }]) },
      assetReference: { createMany: vi.fn() },
      run: { create: vi.fn().mockResolvedValue({ id: 'run', projectId: 'project', mode: 'NODE', targetNodeId: 'out', status: 'QUEUED', progress: 0, attempt: 1, errorCategory: null, errorMessage: null, createdAt: now, updatedAt: now, nodeRuns: [{ id: 'p', nodeId: 'previous' }, { id: 'f', nodeId: 'frame' }, { id: 'o', nodeId: 'out' }] }) },
    };
    const prisma = { run: { findFirst: vi.fn().mockResolvedValue(null) }, agentProjectLock: { findUnique: vi.fn().mockResolvedValue(null) }, canvas: { findFirst: vi.fn().mockResolvedValue({ id: 'canvas', revision: 2, graph, project: { id: 'project' } }) }, nodeRun: { findMany: vi.fn().mockResolvedValue(candidates) }, $transaction: (work: (client: typeof tx) => unknown) => work(tx) };
    await new RunsService(prisma as never, {} as never).create('user', { projectId: 'project', mode: 'NODE', targetNodeId: 'out' });
    expect(tx.run.create.mock.calls[0]![0].data.nodeRuns.create).toEqual([
      expect.objectContaining({ nodeId: 'previous', provider: 'cache', output: { kind: 'assets', assetIds: ['chosen'] } }),
      { nodeId: 'frame', nodeType: 'asset.reference' }, { nodeId: 'out', nodeType: 'output' },
    ]);
    expect(JSON.stringify(tx.assetReference.createMany.mock.calls)).not.toContain('stale-tail');
  });
  it('allows image generation despite a historical Agent lock', async () => {
    const now = new Date('2026-08-31T10:00:00.000Z');
    const graph = {
      nodes: [{
        id: 'image-1', type: 'generate.image', name: '镜头关键帧', position: { x: 0, y: 0 },
        config: { prompt: '白白站在客厅门口', size: '9:16', resolution: '2k', imageAssetIds: [] },
      }],
      edges: [], viewport: { x: 0, y: 0, zoom: 1 },
    };
    const transaction = {
      canvasVersion: { upsert: vi.fn().mockResolvedValue({ id: 'version-1' }) },
      run: { create: vi.fn().mockResolvedValue({
        id: 'run-1', projectId: 'project-1', mode: 'NODE', targetNodeId: 'image-1', status: 'QUEUED', progress: 0, attempt: 1,
        errorCategory: null, errorMessage: null, createdAt: now, updatedAt: now, nodeRuns: [{ id: 'node-run-1', nodeId: 'image-1' }],
      }) },
    };
    const prisma = {
      run: { findFirst: vi.fn().mockResolvedValue(null) },
      agentProjectLock: { findUnique: vi.fn().mockResolvedValue({ sessionId: 'session-1' }) },
      canvas: { findFirst: vi.fn().mockResolvedValue({ id: 'canvas-1', revision: 7, graph, project: { id: 'project-1' } }) },
      $transaction: vi.fn((callback: (client: typeof transaction) => unknown) => callback(transaction)),
    };
    const service = new RunsService(prisma as never, {} as never);

    await expect(service.create('user-1', { projectId: 'project-1', mode: 'NODE', targetNodeId: 'image-1' })).resolves.toMatchObject({
      id: 'run-1', targetNodeId: 'image-1', status: 'QUEUED',
    });
    expect(transaction.run.create).toHaveBeenCalledOnce();
  });

  it('rejects a duplicate active run for the same target node', async () => {
    const graph = {
      nodes: [{
        id: 'image-1', type: 'generate.image', name: '镜头关键帧', position: { x: 0, y: 0 },
        config: { prompt: '白白站在客厅门口', size: '9:16', resolution: '2k', imageAssetIds: [] },
      }],
      edges: [], viewport: { x: 0, y: 0, zoom: 1 },
    };
    const prisma = {
      agentProjectLock: { findUnique: vi.fn().mockResolvedValue(null) },
      canvas: { findFirst: vi.fn().mockResolvedValue({ id: 'canvas-1', revision: 7, graph, project: { id: 'project-1' } }) },
      run: { findFirst: vi.fn().mockResolvedValue({ id: 'run-active' }) },
      $transaction: vi.fn(),
    };

    await expect(new RunsService(prisma as never, {} as never).create('user-1', {
      projectId: 'project-1', mode: 'NODE', targetNodeId: 'image-1',
    })).rejects.toMatchObject({ code: 'RUN_ALREADY_ACTIVE', status: 409, details: { runId: 'run-active' } });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it.each(['ALL', 'NODE'] as const)('creates a manual %s text run despite a historical Agent lock', async mode => {
    const graph = {
      nodes: [{
        id: 'text-1', type: 'generate.text', name: '文案', position: { x: 0, y: 0 },
        config: { ...textSelection, prompt: '改写文案' },
      }],
      edges: [], viewport: { x: 0, y: 0, zoom: 1 },
    };
    const now = new Date();
    const transaction = {
      canvasVersion: { upsert: vi.fn().mockResolvedValue({ id: 'version-1' }) },
      run: { create: vi.fn().mockResolvedValue({ id: 'run-1', projectId: 'project-1', mode, targetNodeId: mode === 'NODE' ? 'text-1' : null, status: 'QUEUED', progress: 0, attempt: 1, createdAt: now, updatedAt: now, nodeRuns: [] }) },
    };
    const prisma = {
      textProviderConfig: { findMany: vi.fn().mockResolvedValue([textProviderConfig]) },
      nodeRun: { findMany: vi.fn().mockResolvedValue([]) },
      $transaction: (work: (client: typeof transaction) => unknown) => work(transaction),
      run: { findFirst: vi.fn().mockResolvedValue(null) },
      agentProjectLock: { findUnique: vi.fn().mockResolvedValue({ sessionId: 'session-1' }) },
      canvas: { findFirst: vi.fn().mockResolvedValue({ id: 'canvas-1', revision: 7, graph, project: { id: 'project-1' } }) },
    };

    await expect(new RunsService(prisma as never, {} as never).create('user-1', {
      projectId: 'project-1', mode, ...(mode === 'NODE' ? { targetNodeId: 'text-1' } : {}),
    })).resolves.toMatchObject({ id: 'run-1', status: 'QUEUED' });
    expect(transaction.run.create).toHaveBeenCalledOnce();
    expect(prisma.agentProjectLock.findUnique).not.toHaveBeenCalled();
  });

  it('runs available canvas branches when ComfyUI video is not configured', async () => {
    const now = new Date('2026-08-26T01:00:00.000Z');
    const graph = {
      nodes: [
        { id: 'text-1', type: 'generate.text', name: '文案', position: { x: 0, y: 0 }, config: { ...textSelection, prompt: '写文案' } },
        { id: 'video-1', type: 'generate.video', name: '视频', position: { x: 0, y: 100 }, config: { provider: 'comfyui', prompt: '生成视频' } },
        { id: 'video-output', type: 'output', name: '视频输出', position: { x: 220, y: 100 }, config: {} },
      ],
      edges: [{ id: 'video-edge', source: 'video-1', target: 'video-output' }],
      viewport: { x: 0, y: 0, zoom: 1 },
    };
    const transaction = {
      canvasVersion: { upsert: vi.fn().mockResolvedValue({ id: 'version-1' }) },
      nodeRun: { findMany: vi.fn().mockResolvedValue([]) },
      run: { create: vi.fn().mockResolvedValue({
        id: 'run-1', projectId: 'project-1', mode: 'ALL', targetNodeId: null, status: 'QUEUED', progress: 0, attempt: 1,
        errorCategory: null, errorMessage: null, createdAt: now, updatedAt: now, nodeRuns: [{ id: 'text-run', nodeId: 'text-1' }],
      }) },
    };
    const prisma = {
      run: { findFirst: vi.fn().mockResolvedValue(null) },
      agentProjectLock: { findUnique: vi.fn().mockResolvedValue(null) },
      canvas: { findFirst: vi.fn().mockResolvedValue({ id: 'canvas-1', revision: 1, graph, project: { id: 'project-1' } }) },
      nodeRun: transaction.nodeRun,
      textProviderConfig: { findMany: vi.fn().mockResolvedValue([textProviderConfig]) },
      asset: { findMany: vi.fn().mockResolvedValue([]) },
      $transaction: vi.fn((callback: (client: typeof transaction) => unknown) => callback(transaction)),
    };
    const service = new RunsService(prisma as never, {} as never);

    await service.create('user-1', { projectId: 'project-1', mode: 'ALL' });

    expect(transaction.run.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({
      nodeRuns: { create: [{ nodeId: 'text-1', nodeType: 'generate.text' }] },
    }) }));
  });

  it('still rejects explicitly running an unconfigured ComfyUI video node', async () => {
    const graph = {
      nodes: [{ id: 'video-1', type: 'generate.video', name: '视频', position: { x: 0, y: 0 }, config: { provider: 'comfyui', prompt: '生成视频' } }],
      edges: [], viewport: { x: 0, y: 0, zoom: 1 },
    };
    const service = new RunsService({
      run: { findFirst: vi.fn().mockResolvedValue(null) },
      agentProjectLock: { findUnique: vi.fn().mockResolvedValue(null) },
      canvas: { findFirst: vi.fn().mockResolvedValue({ id: 'canvas-1', revision: 1, graph, project: { id: 'project-1' } }) },
    } as never, {} as never);

    await expect(service.create('user-1', { projectId: 'project-1', mode: 'NODE', targetNodeId: 'video-1' })).rejects.toMatchObject({
      code: 'COMFYUI_CONFIG_NOT_FOUND',
    });
  });

  it.each(['libtv', 'wan', 'scail'])('queues an integrated %s video node', async (provider) => {
    const now = new Date();
    const graph = { nodes: [{ id: 'video-1', type: 'generate.video', name: 'Video', position: { x: 0, y: 0 }, config: { provider, prompt: 'a red ball', integration: { model: provider === 'libtv' ? 'star-video2.5' : provider === 'wan' ? 'wan3.0' : 'scail', parameters: {}, references: {} } } }], edges: [], viewport: { x: 0, y: 0, zoom: 1 } };
    const transaction = {
      canvasVersion: { upsert: vi.fn().mockResolvedValue({ id: 'version-1' }) },
      run: { create: vi.fn().mockResolvedValue({ id: 'run-1', projectId: 'project-1', mode: 'NODE', targetNodeId: 'video-1', status: 'QUEUED', progress: 0, attempt: 1, errorCategory: null, errorMessage: null, createdAt: now, updatedAt: now, nodeRuns: [{ id: 'nr-1', nodeId: 'video-1' }] }) },
    };
    const service = new RunsService({
      run: { findFirst: vi.fn().mockResolvedValue(null) }, agentProjectLock: { findUnique: vi.fn().mockResolvedValue(null) },
      canvas: { findFirst: vi.fn().mockResolvedValue({ id: 'canvas-1', revision: 1, graph, project: { id: 'project-1' } }) },
      asset: { findMany: vi.fn().mockResolvedValue([]) },
      $transaction: vi.fn((callback: (client: typeof transaction) => unknown) => callback(transaction)),
    } as never, {} as never);
    await service.create('user-1', { projectId: 'project-1', mode: 'NODE', targetNodeId: 'video-1' });
    expect(transaction.run.create).toHaveBeenCalled();
  });

  it('rejects a text-provider config that was deleted or belongs to another user', async () => {
    const graph = {
      nodes: [{ id: 'text-1', type: 'generate.text', name: '文案', position: { x: 0, y: 0 }, config: { ...textSelection, prompt: '写文案' } }],
      edges: [], viewport: { x: 0, y: 0, zoom: 1 },
    };
    const service = new RunsService({
      run: { findFirst: vi.fn().mockResolvedValue(null) },
      agentProjectLock: { findUnique: vi.fn().mockResolvedValue(null) },
      canvas: { findFirst: vi.fn().mockResolvedValue({ id: 'canvas-1', revision: 1, graph, project: { id: 'project-1' } }) },
      textProviderConfig: { findMany: vi.fn().mockResolvedValue([]) },
    } as never, {} as never);

    await expect(service.create('user-1', { projectId: 'project-1', mode: 'NODE', targetNodeId: 'text-1' })).rejects.toMatchObject({
      code: 'TEXT_PROVIDER_CONFIG_NOT_FOUND',
    });
  });

  it('rejects a selected text model that disappeared during refresh', async () => {
    const graph = {
      nodes: [{ id: 'text-1', type: 'generate.text', name: '文案', position: { x: 0, y: 0 }, config: { ...textSelection, prompt: '写文案' } }],
      edges: [], viewport: { x: 0, y: 0, zoom: 1 },
    };
    const service = new RunsService({
      run: { findFirst: vi.fn().mockResolvedValue(null) },
      agentProjectLock: { findUnique: vi.fn().mockResolvedValue(null) },
      canvas: { findFirst: vi.fn().mockResolvedValue({ id: 'canvas-1', revision: 1, graph, project: { id: 'project-1' } }) },
      textProviderConfig: { findMany: vi.fn().mockResolvedValue([{ ...textProviderConfig, discoveredModels: ['deepseek-chat'] }]) },
    } as never, {} as never);

    await expect(service.create('user-1', { projectId: 'project-1', mode: 'NODE', targetNodeId: 'text-1' })).rejects.toMatchObject({
      code: 'TEXT_PROVIDER_MODEL_UNAVAILABLE',
    });
  });

  it('freezes the selected ComfyUI configuration into the run input snapshot', async () => {
    const now = new Date('2026-08-26T01:00:00.000Z');
    const workflow = { '1': { class_type: 'SaveVideo', inputs: {} } };
    const graph = {
      nodes: [{ id: 'video-1', type: 'generate.video', name: 'Comfy 视频', position: { x: 0, y: 0 }, config: { provider: 'comfyui', comfyUiConfigId: 'cfg-1', libtvModel: 'seedance-2.5', prompt: '' } }],
      edges: [], viewport: { x: 0, y: 0, zoom: 1 },
    };
    const transaction = {
      canvasVersion: { upsert: vi.fn().mockResolvedValue({ id: 'version-1' }) },
      run: { create: vi.fn().mockResolvedValue({ id: 'run-1', projectId: 'project-1', mode: 'NODE', targetNodeId: 'video-1', status: 'QUEUED', progress: 0, attempt: 1, errorCategory: null, errorMessage: null, createdAt: now, updatedAt: now, nodeRuns: [{ id: 'node-run-1', nodeId: 'video-1' }] }) },
    };
    const prisma = {
      run: { findFirst: vi.fn().mockResolvedValue(null) },
      agentProjectLock: { findUnique: vi.fn().mockResolvedValue(null) },
      canvas: { findFirst: vi.fn().mockResolvedValue({ id: 'canvas-1', revision: 1, graph, project: { id: 'project-1' } }) },
      comfyUiConfig: { findMany: vi.fn().mockResolvedValue([{ id: 'cfg-1', name: '工作站', serverUrl: 'http://127.0.0.1:8189', workflow }]) },
      asset: { findMany: vi.fn().mockResolvedValue([]) },
      $transaction: vi.fn((callback: (client: typeof transaction) => unknown) => callback(transaction)),
    };
    const service = new RunsService(prisma as never, {} as never);

    await service.create('user-1', { projectId: 'project-1', mode: 'NODE', targetNodeId: 'video-1' });

    expect(transaction.run.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({
      inputSnapshot: expect.objectContaining({ comfyUiConfigs: { 'cfg-1': expect.objectContaining({ id: 'cfg-1', name: '工作站', serverUrl: 'http://127.0.0.1:8189', workflow, template: { media: [] } }) } }),
    }) }));
  });

  it('rejects MiniMax H3 reference overflow before creating a run', async () => {
    const assetIds = Array.from({ length: 10 }, (_, index) => `image-${index + 1}`);
    const workflow = {
      '1': { class_type: 'LoadImage', inputs: { image: 'template.png' } },
      '2': { class_type: 'MiniMaxH3ReferenceToVideo', inputs: { 'ref_images.ref_image_0': ['1', 0] } },
    };
    const graph = {
      nodes: [
        { id: 'references', type: 'asset.reference', name: '参考图组', position: { x: 0, y: 0 }, config: { assetIds } },
        { id: 'video-1', type: 'generate.video', name: '视频生成', position: { x: 240, y: 0 }, config: { provider: 'comfyui', comfyUiConfigId: 'cfg-1', prompt: '{{node:references}}' } },
      ],
      edges: [{ id: 'references-video', source: 'references', target: 'video-1' }],
      viewport: { x: 0, y: 0, zoom: 1 },
    };
    const prisma = {
      run: { findFirst: vi.fn().mockResolvedValue(null) },
      agentProjectLock: { findUnique: vi.fn().mockResolvedValue(null) },
      canvas: { findFirst: vi.fn().mockResolvedValue({ id: 'canvas-1', revision: 1, graph, project: { id: 'project-1' } }) },
      comfyUiConfig: { findMany: vi.fn().mockResolvedValue([{ id: 'cfg-1', name: '工作站', serverUrl: 'http://127.0.0.1:8189', workflow }]) },
      nodeRun: { findMany: vi.fn().mockResolvedValue([]) },
      asset: { findMany: vi.fn().mockResolvedValue(assetIds.map((id) => ({ id, kind: 'IMAGE' }))) },
      $transaction: vi.fn(),
    };

    await expect(new RunsService(prisma as never, {} as never).create('user-1', {
      projectId: 'project-1', mode: 'NODE', targetNodeId: 'video-1',
    })).rejects.toMatchObject({
      code: 'COMFYUI_INPUT_LIMIT_EXCEEDED',
      status: 422,
      message: '节点“视频生成”图片引用 10 个，当前工作流最多支持 9 个',
    });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it.each(['future', 'snapshot', 'cache'])('counts ten %s image candidates as one downstream reference', source => {
    const assetIds = Array.from({ length: 10 }, (_, index) => `image-${index}`);
    const output = { kind: 'assets', assetIds };
    const graph = canvasGraphSchema.parse({ nodes: [
      { id: 'images', type: 'generate.image', name: '多抽', position: { x: 0, y: 0 }, coverAssetId: 'image-6',
        config: { prompt: 'portrait', generationCount: 10 },
        ...(source === 'snapshot' ? { resultSnapshot: { output, artifacts: [], capturedAt: '2026-09-15T00:00:00.000Z' } } : {}),
      },
      { id: 'video', type: 'generate.video', name: '视频', position: { x: 300, y: 0 },
        config: { provider: 'comfyui', comfyUiConfigId: 'cfg', prompt: '{{node:images}}' } },
    ], edges: [{ id: 'edge', source: 'images', target: 'video' }], viewport: { x: 0, y: 0, zoom: 1 } });
    const service = new RunsService({} as never, {} as never) as unknown as { assertComfyUiInputLimits: (...args: unknown[]) => void };
    expect(() => service.assertComfyUiInputLimits(
      graph, [graph.nodes[1]], { cfg: { template: { media: [{ kind: 'image', capacity: 1 }] } } },
      new Map(assetIds.map(id => [id, 'image'])),
      source === 'cache' ? new Map([['images', { output }]]) : undefined,
      source === 'snapshot' ? new Set(['images']) : undefined,
    )).not.toThrow();
  });

  it('validates the selected draw asset and freezes its seed map for replay', async () => {
    const now = new Date('2026-08-26T01:00:00.000Z');
    const workflow = { '129': { class_type: 'RandomNoise', inputs: { noise_seed: 42 } } };
    const seeds = [{ nodeId: '129', inputName: 'noise_seed', value: 987654321 }];
    const graph = {
      nodes: [{
        id: 'video-1', type: 'generate.video', name: '高清复现', position: { x: 0, y: 0 },
        config: { provider: 'comfyui', comfyUiConfigId: 'cfg-1', comfyUiMode: 'replay', replaySourceAssetId: 'candidate-3', resolution: '1080p', generationCount: 1 },
      }],
      edges: [], viewport: { x: 0, y: 0, zoom: 1 },
    };
    const transaction = {
      canvasVersion: { upsert: vi.fn().mockResolvedValue({ id: 'version-1' }) },
      run: { create: vi.fn().mockResolvedValue({ id: 'run-1', projectId: 'project-1', mode: 'NODE', targetNodeId: 'video-1', status: 'QUEUED', progress: 0, attempt: 1, errorCategory: null, errorMessage: null, createdAt: now, updatedAt: now, nodeRuns: [{ id: 'node-run-1', nodeId: 'video-1' }] }) },
    };
    const prisma = {
      run: { findFirst: vi.fn().mockResolvedValue(null) },
      agentProjectLock: { findUnique: vi.fn().mockResolvedValue(null) },
      canvas: { findFirst: vi.fn().mockResolvedValue({ id: 'canvas-1', revision: 1, graph, project: { id: 'project-1' } }) },
      comfyUiConfig: { findMany: vi.fn().mockResolvedValue([{ id: 'cfg-1', name: '工作站', serverUrl: 'http://127.0.0.1:8189', workflow }]) },
      asset: { findMany: vi.fn().mockResolvedValue([{ id: 'candidate-3', kind: 'VIDEO', metadata: { comfyUiGeneration: { provider: 'comfyui', mode: 'draw', drawIndex: 3, seeds } } }]) },
      $transaction: vi.fn((callback: (client: typeof transaction) => unknown) => callback(transaction)),
    };
    const service = new RunsService(prisma as never, {} as never);

    await service.create('user-1', { projectId: 'project-1', mode: 'NODE', targetNodeId: 'video-1' });

    expect(prisma.asset.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: { in: ['candidate-3'] }, userId: 'user-1', kind: 'VIDEO' }),
    }));
    expect(transaction.run.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({
      inputSnapshot: expect.objectContaining({ comfyUiReplaySeeds: { 'candidate-3': seeds } }),
    }) }));
  });

  it('keeps successful outputs and only schedules unfinished or failed nodes when running the whole canvas', async () => {
    const now = new Date('2026-09-02T10:00:00.000Z');
    const graph = {
      nodes: [
        { id: 'image-success', type: 'generate.image', name: '已有成图', position: { x: 0, y: 0 }, config: { prompt: '已有画面', size: '16:9', resolution: '1k', imageAssetIds: [] } },
        { id: 'image-failed', type: 'generate.image', name: '失败成图', position: { x: 240, y: 0 }, config: { prompt: '重试画面', size: '16:9', resolution: '1k', imageAssetIds: [] } },
      ],
      edges: [], viewport: { x: 0, y: 0, zoom: 1 },
    };
    const transaction = {
      canvasVersion: { upsert: vi.fn().mockResolvedValue({ id: 'version-1' }) },
      nodeRun: { findMany: vi.fn().mockResolvedValue([
        {
          id: 'previous-success', nodeId: 'image-success', status: 'SUCCEEDED', input: { prompt: '已有画面' },
          output: { kind: 'assets', assetIds: ['asset-success'] }, startedAt: now, finishedAt: now,
          artifacts: [{ id: 'artifact-success', assetId: 'asset-success', kind: 'IMAGE', name: '已有成图.png', mimeType: 'image/png', textContent: null, jsonContent: null }],
        },
        {
          id: 'previous-failure', nodeId: 'image-failed', status: 'FAILED', input: { prompt: '重试画面' },
          output: null, startedAt: now, finishedAt: now, artifacts: [],
        },
        {
          id: 'older-success', nodeId: 'image-failed', status: 'SUCCEEDED', input: { prompt: '旧画面' },
          output: { kind: 'assets', assetIds: ['asset-older'] }, startedAt: now, finishedAt: now,
          artifacts: [{ id: 'artifact-older', assetId: 'asset-older', kind: 'IMAGE', name: '旧成图.png', mimeType: 'image/png', textContent: null, jsonContent: null }],
        },
      ]) },
      asset: { findMany: vi.fn().mockResolvedValue([{ id: 'asset-success', kind: 'IMAGE' }]) },
      run: { create: vi.fn().mockResolvedValue({
        id: 'run-incremental', projectId: 'project-1', canvasId: 'canvas-1', mode: 'ALL', targetNodeId: null,
        status: 'QUEUED', progress: 50, attempt: 1, errorCategory: null, errorMessage: null, createdAt: now, updatedAt: now,
        nodeRuns: [{ id: 'cached-success', nodeId: 'image-success' }, { id: 'retry-failure', nodeId: 'image-failed' }],
      }) },
      artifact: { createMany: vi.fn().mockResolvedValue({ count: 1 }) },
      assetReference: { createMany: vi.fn().mockResolvedValue({ count: 1 }) },
    };
    const prisma = {
      run: { findFirst: vi.fn().mockResolvedValue(null) },
      agentProjectLock: { findUnique: vi.fn().mockResolvedValue(null) },
      canvas: { findFirst: vi.fn().mockResolvedValue({ id: 'canvas-1', revision: 3, graph, project: { id: 'project-1' } }) },
      nodeRun: transaction.nodeRun,
      $transaction: vi.fn((callback: (client: typeof transaction) => unknown) => callback(transaction)),
    };

    await new RunsService(prisma as never, {} as never).create('user-1', { projectId: 'project-1', canvasId: 'canvas-1', mode: 'ALL' });

    expect(transaction.run.create.mock.calls[0]![0].data.nodeRuns.create).toEqual([
      expect.objectContaining({ nodeId: 'image-success', status: 'SUCCEEDED', provider: 'cache', output: { kind: 'assets', assetIds: ['asset-success'] } }),
      { nodeId: 'image-failed', nodeType: 'generate.image' },
    ]);
    expect(transaction.run.create.mock.calls[0]![0].data.progress).toBe(0);
    expect(transaction.artifact.createMany).toHaveBeenCalledWith({ data: [expect.objectContaining({ nodeRunId: 'cached-success', assetId: 'asset-success' })] });
  });

  it('reuses successful ancestors from the same frozen canvas version and reruns the target', async () => {
    const now = new Date('2026-08-26T01:00:00.000Z');
    const graph = {
      nodes: [
        { id: 'prompt-node', type: 'generate.text', name: '优化提示词', position: { x: 0, y: 0 }, config: { ...textSelection, prompt: '优化' } },
        { id: 'image-node', type: 'generate.image', name: '文生图', position: { x: 200, y: 0 }, config: { prompt: '{{node:prompt-node}}', size: '16:9', resolution: '1k', imageAssetIds: [] } },
      ],
      edges: [{ id: 'prompt-image', source: 'prompt-node', target: 'image-node' }],
      viewport: { x: 0, y: 0, zoom: 1 },
    };
    const transaction = {
      canvasVersion: { upsert: vi.fn().mockResolvedValue({ id: 'version-1' }) },
      nodeRun: {
        findMany: vi.fn()
          .mockResolvedValueOnce([{
            id: 'previous-prompt-run', nodeId: 'prompt-node', status: 'SUCCEEDED', input: { prompt: '优化' }, output: { kind: 'text', text: '电影感街景' }, finishedAt: now,
            artifacts: [{ id: 'old-artifact', assetId: null, kind: 'TEXT', name: '优化提示词.txt', mimeType: 'text/plain', textContent: '电影感街景', jsonContent: null }],
            run: { canvasVersionId: 'version-1', canvasVersion: { graph } },
          }]),
      },
      run: {
        create: vi.fn().mockResolvedValue({
          id: 'run-2', projectId: 'project-1', mode: 'THROUGH', targetNodeId: 'image-node', status: 'QUEUED', progress: 50, attempt: 1, errorCategory: null, errorMessage: null, createdAt: now, updatedAt: now,
          nodeRuns: [
            { id: 'new-prompt-run', nodeId: 'prompt-node' },
            { id: 'new-image-run', nodeId: 'image-node' },
          ],
        }),
      },
      artifact: { createMany: vi.fn().mockResolvedValue({ count: 1 }) },
      assetReference: { createMany: vi.fn().mockResolvedValue({ count: 0 }) },
    };
    const prisma = {
      run: { findFirst: vi.fn().mockResolvedValue(null) },
      agentProjectLock: { findUnique: vi.fn().mockResolvedValue(null) },
      canvas: { findFirst: vi.fn().mockResolvedValue({ id: 'canvas-1', revision: 7, graph, project: { id: 'project-1' } }) },
      nodeRun: transaction.nodeRun,
      textProviderConfig: { findMany: vi.fn().mockResolvedValue([textProviderConfig]) },
      asset: { findMany: vi.fn().mockResolvedValue([]) },
      $transaction: vi.fn((callback: (client: typeof transaction) => unknown) => callback(transaction)),
    };
    const service = new RunsService(prisma as never, {} as never);

    await service.create('user-1', { projectId: 'project-1', mode: 'THROUGH', targetNodeId: 'image-node' });

    const createInput = transaction.run.create.mock.calls[0]![0];
    expect(createInput.data.nodeRuns.create).toEqual([
      expect.objectContaining({ nodeId: 'prompt-node', status: 'SUCCEEDED', provider: 'cache', output: { kind: 'text', text: '电影感街景' } }),
      { nodeId: 'image-node', nodeType: 'generate.image' },
    ]);
    expect(createInput.data.progress).toBe(0);
    expect(transaction.artifact.createMany).toHaveBeenCalledWith({ data: [expect.objectContaining({ runId: 'run-2', nodeRunId: 'new-prompt-run', textContent: '电影感街景' })] });
  });

  it('binds an active upstream node run instead of failing or submitting it again', async () => {
    const now = new Date('2026-09-03T08:00:00.000Z');
    const graph = {
      nodes: [
        { id: 'keyframe', type: 'generate.image', name: '镜头关键帧', position: { x: 0, y: 0 }, config: { prompt: '雨夜车内', size: '16:9', resolution: '2k', imageAssetIds: [] } },
        {
          id: 'video', type: 'generate.video', name: '依赖关键帧的下游', position: { x: 240, y: 0 },
          config: { provider: 'autodl', autoDlModel: 'minimax_h3_lightx2v_v5_15s', prompt: '{{node:keyframe}} 开始运动', aspectRatio: '16:9', resolution: '768p', durationSeconds: 12, generationCount: 1 },
        },
      ],
      edges: [{ id: 'keyframe-video', source: 'keyframe', target: 'video' }],
      viewport: { x: 0, y: 0, zoom: 1 },
    };
    const transaction = {
      canvasVersion: { upsert: vi.fn().mockResolvedValue({ id: 'version-current' }) },
      run: { create: vi.fn().mockResolvedValue({
        id: 'run-downstream', projectId: 'project-1', canvasId: 'canvas-1', mode: 'NODE', targetNodeId: 'video',
        status: 'QUEUED', progress: 0, attempt: 1, errorCategory: null, errorMessage: null, createdAt: now, updatedAt: now,
        nodeRuns: [{ id: 'node-run-video', nodeId: 'video' }],
      }) },
      assetReference: { createMany: vi.fn() },
    };
    const prisma = {
      run: { findFirst: vi.fn().mockResolvedValue(null) },
      agentProjectLock: { findUnique: vi.fn().mockResolvedValue(null) },
      canvas: { findFirst: vi.fn().mockResolvedValue({ id: 'canvas-1', revision: 9, graph, project: { id: 'project-1' } }) },
      nodeRun: { findMany: vi.fn().mockResolvedValue([{
        id: 'node-run-keyframe-active', nodeId: 'keyframe', status: 'RUNNING', input: { prompt: '雨夜车内' }, output: null,
        startedAt: now, finishedAt: null, artifacts: [], run: { status: 'RUNNING' },
      }]) },
      autoDlConfig: { findUnique: vi.fn().mockResolvedValue({ id: 'autodl-1', enabled: true, apiTokenHint: '***1234' }) },
      $transaction: vi.fn((callback: (client: typeof transaction) => unknown) => callback(transaction)),
    };

    await new RunsService(prisma as never, {} as never).create('user-1', { projectId: 'project-1', mode: 'NODE', targetNodeId: 'video' });

    const createInput = transaction.run.create.mock.calls[0]![0].data;
    expect(createInput.inputSnapshot).toEqual(expect.objectContaining({
      upstreamRunDependencies: [{ nodeId: 'keyframe', nodeRunId: 'node-run-keyframe-active' }],
    }));
    expect(createInput.nodeRuns.create).toEqual([{ nodeId: 'video', nodeType: 'generate.video' }]);
  });

  it('reuses the newest successful ancestor across canvas versions', async () => {
    const now = new Date('2026-08-26T08:30:00.000Z');
    const previousGraph = {
      nodes: [
        { id: 'input-node', type: 'input.text', name: '需求', position: { x: 0, y: 0 }, config: { text: '15 秒篮球视频' } },
        { id: 'prompt-node', type: 'generate.text', name: '优化后', position: { x: 240, y: 0 }, config: { ...textSelection, prompt: '{{node:input-node}}' } },
        { id: 'video-node', type: 'generate.video', name: '视频生成', position: { x: 480, y: 0 }, config: { provider: 'comfyui', comfyUiConfigId: 'cfg-1', prompt: '{{node:prompt-node}}' } },
      ],
      edges: [
        { id: 'input-prompt', source: 'input-node', target: 'prompt-node' },
        { id: 'prompt-video', source: 'prompt-node', target: 'video-node' },
      ],
      viewport: { x: 0, y: 0, zoom: 1 },
    };
    const graph = {
      ...previousGraph,
      nodes: previousGraph.nodes.map((node) => node.id === 'prompt-node'
        ? { ...node, name: '最终视频提示词', position: { x: 320, y: 80 }, width: 420, height: 240 }
        : node),
    };
    const cached = {
      id: 'previous-prompt-run', nodeId: 'prompt-node', status: 'SUCCEEDED', input: { prompt: '15 秒篮球视频' },
      output: { kind: 'text', text: '最终提示词正文' }, startedAt: now, finishedAt: now,
      artifacts: [{ id: 'old-artifact', assetId: null, kind: 'TEXT', name: '优化后.txt', mimeType: 'text/plain', textContent: '最终提示词正文', jsonContent: null }],
      run: { canvasVersionId: 'version-old', canvasVersion: { graph: previousGraph } },
    };
    const newest = {
      ...cached,
      id: 'newest-prompt-run',
      output: { kind: 'text', text: '最近一次成功提示词' },
      run: {
        canvasVersionId: 'version-changed-input',
        canvasVersion: {
          graph: {
            ...previousGraph,
            nodes: previousGraph.nodes.map((node) => node.id === 'prompt-node'
              ? { ...node, config: { ...node.config, prompt: '已经修改过的提示词' } }
              : node),
          },
        },
      },
    };
    const transaction = {
      canvasVersion: { upsert: vi.fn().mockResolvedValue({ id: 'version-new' }) },
      nodeRun: {
        findMany: vi.fn().mockResolvedValue([newest, cached]),
      },
      run: {
        create: vi.fn().mockResolvedValue({
          id: 'run-video', projectId: 'project-1', mode: 'NODE', targetNodeId: 'video-node', status: 'QUEUED', progress: 50, attempt: 1,
          errorCategory: null, errorMessage: null, createdAt: now, updatedAt: now,
          nodeRuns: [{ id: 'new-prompt-run', nodeId: 'prompt-node' }, { id: 'new-video-run', nodeId: 'video-node' }],
        }),
      },
      artifact: { createMany: vi.fn().mockResolvedValue({ count: 1 }) },
      assetReference: { createMany: vi.fn().mockResolvedValue({ count: 0 }) },
    };
    const prisma = {
      run: { findFirst: vi.fn().mockResolvedValue(null) },
      agentProjectLock: { findUnique: vi.fn().mockResolvedValue(null) },
      canvas: { findFirst: vi.fn().mockResolvedValue({ id: 'canvas-1', revision: 8, graph, project: { id: 'project-1' } }) },
      nodeRun: transaction.nodeRun,
      textProviderConfig: { findMany: vi.fn().mockResolvedValue([textProviderConfig]) },
      comfyUiConfig: { findMany: vi.fn().mockResolvedValue([{ id: 'cfg-1', name: '工作站', serverUrl: 'http://127.0.0.1:8189', workflow: { '1': { class_type: 'SaveVideo', inputs: {} } } }]) },
      asset: { findMany: vi.fn().mockResolvedValue([]) },
      $transaction: vi.fn((callback: (client: typeof transaction) => unknown) => callback(transaction)),
    };
    const service = new RunsService(prisma as never, {} as never);

    await service.create('user-1', { projectId: 'project-1', mode: 'NODE', targetNodeId: 'video-node' });

    expect(transaction.run.create.mock.calls[0]![0].data.nodeRuns.create).toEqual([
      { nodeId: 'input-node', nodeType: 'input.text' },
      expect.objectContaining({ nodeId: 'prompt-node', provider: 'cache', status: 'SUCCEEDED', output: { kind: 'text', text: '最近一次成功提示词' } }),
      { nodeId: 'video-node', nodeType: 'generate.video' },
    ]);
  });

  it('reuses the latest text, image and video ancestors while only scheduling the downstream target', async () => {
    const now = new Date('2026-08-26T09:00:00.000Z');
    const graph = {
      nodes: [
        { id: 'text-node', type: 'generate.text', name: '提示词', position: { x: 0, y: 0 }, config: { ...textSelection, prompt: '优化' } },
        { id: 'image-node', type: 'generate.image', name: '画面', position: { x: 220, y: 0 }, config: { prompt: '{{node:text-node}}', size: '16:9', resolution: '1k', imageAssetIds: [] } },
        { id: 'video-node', type: 'generate.video', name: '成片', position: { x: 440, y: 0 }, config: { provider: 'comfyui', comfyUiConfigId: 'cfg-1', prompt: '{{node:image-node}}', durationSeconds: 15, aspectRatio: '16:9', resolution: '1080p' } },
        { id: 'output-node', type: 'output', name: '输出', position: { x: 660, y: 0 }, config: {} },
      ],
      edges: [
        { id: 'text-image', source: 'text-node', target: 'image-node' },
        { id: 'image-video', source: 'image-node', target: 'video-node' },
        { id: 'video-output', source: 'video-node', target: 'output-node' },
      ],
      viewport: { x: 0, y: 0, zoom: 1 },
    };
    const candidates = [
      { id: 'old-text', nodeId: 'text-node', status: 'SUCCEEDED', input: null, output: { kind: 'text', text: '电影感球场' }, startedAt: now, finishedAt: now, artifacts: [{ assetId: null, kind: 'TEXT', name: '提示词.txt', mimeType: 'text/plain', textContent: '电影感球场', jsonContent: null }] },
      { id: 'old-image', nodeId: 'image-node', status: 'SUCCEEDED', input: null, output: { kind: 'assets', assetIds: ['asset-image'] }, startedAt: now, finishedAt: now, artifacts: [{ assetId: 'asset-image', kind: 'IMAGE', name: '篮球画面.png', mimeType: 'image/png', textContent: null, jsonContent: null }] },
      { id: 'old-video', nodeId: 'video-node', status: 'SUCCEEDED', input: null, output: { kind: 'assets', assetIds: ['asset-video'], durationSeconds: 15 }, startedAt: now, finishedAt: now, artifacts: [{ assetId: 'asset-video', kind: 'VIDEO', name: '篮球成片.mp4', mimeType: 'video/mp4', textContent: null, jsonContent: null }] },
    ];
    const transaction = {
      canvasVersion: { upsert: vi.fn().mockResolvedValue({ id: 'version-new' }) },
      nodeRun: { findMany: vi.fn().mockResolvedValue(candidates) },
      asset: { findMany: vi.fn().mockResolvedValue([{ id: 'asset-image' }, { id: 'asset-video' }]) },
      run: { create: vi.fn().mockResolvedValue({
        id: 'run-output', projectId: 'project-1', mode: 'NODE', targetNodeId: 'output-node', status: 'QUEUED', progress: 75, attempt: 1,
        errorCategory: null, errorMessage: null, createdAt: now, updatedAt: now,
        nodeRuns: [{ id: 'new-text', nodeId: 'text-node' }, { id: 'new-image', nodeId: 'image-node' }, { id: 'new-video', nodeId: 'video-node' }, { id: 'new-output', nodeId: 'output-node' }],
      }) },
      artifact: { createMany: vi.fn().mockResolvedValue({ count: 3 }) },
      assetReference: { createMany: vi.fn().mockResolvedValue({ count: 2 }) },
    };
    const prisma = {
      run: { findFirst: vi.fn().mockResolvedValue(null) },
      agentProjectLock: { findUnique: vi.fn().mockResolvedValue(null) },
      canvas: { findFirst: vi.fn().mockResolvedValue({ id: 'canvas-1', revision: 9, graph, project: { id: 'project-1' } }) },
      nodeRun: transaction.nodeRun,
      $transaction: vi.fn((callback: (client: typeof transaction) => unknown) => callback(transaction)),
    };

    await new RunsService(prisma as never, {} as never).create('user-1', { projectId: 'project-1', mode: 'NODE', targetNodeId: 'output-node' });

    const creates = transaction.run.create.mock.calls[0]![0].data.nodeRuns.create;
    expect(creates).toEqual([
      expect.objectContaining({ nodeId: 'text-node', status: 'SUCCEEDED', provider: 'cache', output: { kind: 'text', text: '电影感球场' } }),
      expect.objectContaining({ nodeId: 'image-node', status: 'SUCCEEDED', provider: 'cache', output: { kind: 'assets', assetIds: ['asset-image'] } }),
      expect.objectContaining({ nodeId: 'video-node', status: 'SUCCEEDED', provider: 'cache', output: { kind: 'assets', assetIds: ['asset-video'], durationSeconds: 15 } }),
      { nodeId: 'output-node', nodeType: 'output' },
    ]);
    expect(transaction.run.create.mock.calls[0]![0].data.progress).toBe(0);
    expect(transaction.asset.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ id: { in: ['asset-image', 'asset-video'] }, status: 'READY' }) }));
  });

  it('materializes a copied result snapshot as a cached upstream run without duplicating its asset', async () => {
    const now = new Date('2026-08-26T10:00:00.000Z');
    const transaction = {
      canvasVersion: { upsert: vi.fn().mockResolvedValue({ id: 'version-copy' }) },
      nodeRun: { findMany: vi.fn().mockResolvedValue([]) },
      asset: { findMany: vi.fn().mockResolvedValue([{ id: 'asset-copy' }]) },
      run: { create: vi.fn().mockResolvedValue({
        id: 'run-copy', projectId: 'project-1', mode: 'NODE', targetNodeId: 'output-node', status: 'QUEUED', progress: 50, attempt: 1,
        errorCategory: null, errorMessage: null, createdAt: now, updatedAt: now,
        nodeRuns: [{ id: 'copy-cache-run', nodeId: 'image-copy' }, { id: 'output-run', nodeId: 'output-node' }],
      }) },
      artifact: { createMany: vi.fn().mockResolvedValue({ count: 1 }) },
      assetReference: { createMany: vi.fn().mockResolvedValue({ count: 1 }) },
    };
    const prisma = {
      run: { findFirst: vi.fn().mockResolvedValue(null) },
      agentProjectLock: { findUnique: vi.fn().mockResolvedValue(null) },
      canvas: { findFirst: vi.fn().mockResolvedValue({ id: 'canvas-1', revision: 2, graph: copiedImageGraph, project: { id: 'project-1' } }) },
      nodeRun: transaction.nodeRun,
      $transaction: vi.fn((callback: (client: typeof transaction) => unknown) => callback(transaction)),
    };

    await new RunsService(prisma as never, {} as never).create('user-1', { projectId: 'project-1', mode: 'NODE', targetNodeId: 'output-node' });

    expect(transaction.run.create.mock.calls[0]![0].data.nodeRuns.create).toEqual([
      expect.objectContaining({ nodeId: 'image-copy', status: 'SUCCEEDED', provider: 'cache', output: { kind: 'assets', assetIds: ['asset-copy'] } }),
      { nodeId: 'output-node', nodeType: 'output' },
    ]);
    expect(transaction.artifact.createMany).toHaveBeenCalledWith({ data: [expect.objectContaining({ nodeRunId: 'copy-cache-run', assetId: 'asset-copy', name: '篮球少年.png' })] });
    expect(transaction.assetReference.createMany).toHaveBeenCalledWith({ data: [{ assetId: 'asset-copy', runId: 'run-copy', nodeId: 'image-copy' }] });
  });

  it('reports an unavailable copied upstream asset instead of rerunning a paid node', async () => {
    const transaction = {
      canvasVersion: { upsert: vi.fn().mockResolvedValue({ id: 'version-copy' }) },
      nodeRun: { findMany: vi.fn().mockResolvedValue([]) },
      asset: { findMany: vi.fn().mockResolvedValue([]) },
      run: { create: vi.fn() },
    };
    const prisma = {
      run: { findFirst: vi.fn().mockResolvedValue(null) },
      agentProjectLock: { findUnique: vi.fn().mockResolvedValue(null) },
      canvas: { findFirst: vi.fn().mockResolvedValue({ id: 'canvas-1', revision: 2, graph: copiedImageGraph, project: { id: 'project-1' } }) },
      nodeRun: transaction.nodeRun,
      $transaction: vi.fn((callback: (client: typeof transaction) => unknown) => callback(transaction)),
    };

    await expect(new RunsService(prisma as never, {} as never).create('user-1', { projectId: 'project-1', mode: 'NODE', targetNodeId: 'output-node' })).rejects.toMatchObject({
      code: 'UPSTREAM_OUTPUT_UNAVAILABLE',
      message: '上游产物不可用，请重新运行对应节点',
      details: { assetIds: ['asset-copy'] },
    });
    expect(transaction.run.create).not.toHaveBeenCalled();
  });

  it('returns node diagnostics and a signed image artifact URL', async () => {
    const createdAt = new Date('2026-08-25T12:00:00.000Z');
    const prisma = {
      run: {
        findFirst: vi.fn().mockResolvedValue({
          id: 'run-1', projectId: 'project-1', mode: 'NODE', targetNodeId: 'image-node', status: 'FAILED', progress: 100, attempt: 1,
          errorCategory: 'APIMART_NOT_CONFIGURED', errorMessage: 'APIMart 尚未配置', createdAt, updatedAt: createdAt,
          nodeRuns: [{
            id: 'node-run-1', nodeId: 'image-node', nodeType: 'generate.image', status: 'FAILED', attempt: 1, provider: 'apimart',
            input: { prompt: '西装定妆照', generationCount: 4 }, output: { kind: 'assets', assetIds: ['asset-1'], _completedDraws: 1 }, errorCategory: 'APIMART_NOT_CONFIGURED', errorMessage: 'APIMart 尚未配置',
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
    expect(detail.nodeRuns[0]?.mediaProgress).toEqual({ completed: 1, requested: 4, remaining: 3 });
    expect(detail.artifacts[0]).toMatchObject({ name: '定妆图.png', url: 'https://r2.test/output' });
    expect(assets.createAccessUrl).toHaveBeenCalledWith('user-1', 'asset-1');
  });

  it('retries from the previous attempt while preserving completed nodes and partial media draws', async () => {
    const createdAt = new Date('2026-09-05T01:00:00.000Z');
    const graph = {
      nodes: [
        { id: 'prompt-node', type: 'input.text', name: '提示词', position: { x: 0, y: 0 }, config: { text: '镜头推进' } },
        {
          id: 'video-node', type: 'generate.video', name: '三连抽', position: { x: 240, y: 0 },
          config: { provider: 'comfyui', comfyUiConfigId: 'cfg-1', prompt: '{{node:prompt-node}}', generationCount: 3 },
        },
      ],
      edges: [{ id: 'prompt-video', source: 'prompt-node', target: 'video-node' }],
      viewport: { x: 0, y: 0, zoom: 1 },
    };
    const previousNodes = [
      {
        id: 'prompt-attempt-1', nodeId: 'prompt-node', nodeType: 'input.text', status: 'SUCCEEDED', attempt: 1,
        provider: null, providerTaskId: null, input: { text: '镜头推进' }, output: { kind: 'text', text: '镜头推进' },
        errorCategory: null, errorMessage: null, startedAt: createdAt, finishedAt: createdAt, artifacts: [],
      },
      {
        id: 'video-attempt-1', nodeId: 'video-node', nodeType: 'generate.video', status: 'FAILED', attempt: 1,
        provider: 'comfyui', providerTaskId: 'comfy-draw-2', input: { generationCount: 3 },
        output: { kind: 'assets', assetIds: ['video-1'], generationCount: 3, _completedDraws: 1 },
        errorCategory: 'COMFYUI_STATUS_QUERY_FAILED', errorMessage: '第二抽查询失败', startedAt: createdAt, finishedAt: createdAt,
        artifacts: [{
          id: 'artifact-1', assetId: 'video-1', kind: 'VIDEO', name: '三连抽-01.mp4', mimeType: 'video/mp4',
          textContent: null, jsonContent: null,
        }],
      },
    ];
    const queuedDetail = {
      id: 'run-retry', projectId: 'project-1', canvasId: 'canvas-1', mode: 'NODE', targetNodeId: 'video-node',
      status: 'QUEUED', progress: 0, attempt: 2, errorCategory: null, errorMessage: null, createdAt, updatedAt: createdAt,
      nodeRuns: [], artifacts: [],
    };
    const transaction = {
      run: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
      nodeRun: { create: vi.fn(({ data }: { data: { nodeId: string } }) => Promise.resolve({ id: `${data.nodeId}-attempt-2` })) },
      artifact: { createMany: vi.fn().mockResolvedValue({ count: 1 }) },
    };
    const prisma = {
      run: { findFirst: vi.fn().mockResolvedValueOnce({
        id: 'run-retry', status: 'FAILED', attempt: 1, mode: 'NODE', targetNodeId: 'video-node', canvasVersion: { graph }, nodeRuns: previousNodes,
      }).mockResolvedValueOnce(queuedDetail) },
      $transaction: vi.fn((callback: (client: typeof transaction) => unknown) => callback(transaction)),
    };
    const service = new RunsService(prisma as never, {} as never);

    await service.retry('user-1', 'run-retry');

    expect(transaction.run.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'run-retry', userId: 'user-1', attempt: 1, status: 'FAILED' }, data: expect.objectContaining({ status: 'QUEUED', attempt: 2, progress: 0 }),
    }));
    expect(transaction.nodeRun.create).toHaveBeenNthCalledWith(1, { data: expect.objectContaining({
      nodeId: 'prompt-node', attempt: 2, status: 'SUCCEEDED', provider: 'cache', output: { kind: 'text', text: '镜头推进' },
    }) });
    expect(transaction.nodeRun.create).toHaveBeenNthCalledWith(2, { data: expect.objectContaining({
      nodeId: 'video-node', attempt: 2, status: 'WAITING', provider: 'comfyui', providerTaskId: 'comfy-draw-2',
      output: { kind: 'assets', assetIds: ['video-1'], generationCount: 3, _completedDraws: 1 },
    }) });
    expect(transaction.artifact.createMany).toHaveBeenCalledWith({ data: [expect.objectContaining({
      nodeRunId: 'video-node-attempt-2', assetId: 'video-1', kind: 'VIDEO',
    })] });
  });

  it('does not retry a provider submission that requires manual review', async () => {
    const graph = {
      nodes: [{ id: 'video-node', type: 'generate.video', name: '视频', position: { x: 0, y: 0 }, config: { provider: 'comfyui', comfyUiConfigId: 'cfg-1', prompt: '' } }],
      edges: [], viewport: { x: 0, y: 0, zoom: 1 },
    };
    const prisma = {
      run: { findFirst: vi.fn().mockResolvedValue({ id: 'run-review', status: 'NEEDS_REVIEW', attempt: 1, canvasVersion: { graph }, nodeRuns: [] }) },
      $transaction: vi.fn(),
    };

    await expect(new RunsService(prisma as never, {} as never).retry('user-1', 'run-review')).rejects.toMatchObject({
      code: 'RUN_RETRY_REQUIRES_REVIEW', status: 409,
    });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('does not repeat a deterministic H3 binding failure with the unchanged run snapshot', async () => {
    const graph = {
      nodes: [{ id: 'video-node', type: 'generate.video', name: '视频', position: { x: 0, y: 0 }, config: { provider: 'autodl', prompt: '<Picture 5>' } }],
      edges: [], viewport: { x: 0, y: 0, zoom: 1 },
    };
    const prisma = {
      run: { findFirst: vi.fn().mockResolvedValue({
        id: 'run-invalid-binding', status: 'FAILED', attempt: 1, canvasVersion: { graph },
        nodeRuns: [{
          id: 'node-run-invalid-binding', nodeId: 'video-node', nodeType: 'generate.video', status: 'FAILED', attempt: 1,
          provider: null, providerTaskId: null, input: null, output: null,
          errorCategory: 'MINIMAX_H3_REFERENCE_BINDING_INVALID', errorMessage: '缺少 <Picture 5>', artifacts: [],
        }],
      }) },
      $transaction: vi.fn(),
    };

    await expect(new RunsService(prisma as never, {} as never).retry('user-1', 'run-invalid-binding')).rejects.toMatchObject({
      code: 'RUN_RETRY_REQUIRES_REVIEW', status: 409,
      message: expect.stringContaining('发起一次新运行'),
    });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('returns the latest durable runtime for every canvas node beyond the run-list preview window', async () => {
    const createdAt = new Date('2026-09-03T11:12:10.000Z');
    const successful = {
      id: 'node-run-old', nodeId: 'image-node', nodeType: 'generate.image', status: 'SUCCEEDED', attempt: 1, provider: 'apimart',
      input: null, output: { assetIds: ['asset-old'] }, errorCategory: null, errorMessage: null,
      startedAt: createdAt, finishedAt: createdAt, updatedAt: createdAt, createdAt,
      run: { id: 'run-old', createdAt },
      artifacts: [{
        id: 'artifact-old', nodeRunId: 'node-run-old', assetId: 'asset-old', kind: 'IMAGE', name: '已生成图片.png', mimeType: 'image/png',
        textContent: null, jsonContent: null, createdAt,
      }],
    };
    const prisma = { asset: { findMany: vi.fn().mockResolvedValue([{ id: 'asset-new', sourceNodeRun: { nodeId: 'image-node' } }, { id: 'asset-old', sourceNodeRun: { nodeId: 'image-node' } }]) }, nodeRun: { findMany: vi.fn().mockResolvedValueOnce([]).mockResolvedValueOnce([successful]) } };
    const service = new RunsService(prisma as never, {} as never);

    const runtimes = await (service as unknown as { listNodeRuntimes: (userId: string, canvasId: string) => Promise<unknown[]> }).listNodeRuntimes('user-1', 'canvas-1');

    expect(runtimes).toEqual([expect.objectContaining({
      id: 'node-run-old', nodeId: 'image-node', status: 'SUCCEEDED', output: { assetIds: ['asset-old'] }, candidateAssetIds: ['asset-old', 'asset-new'],
      artifacts: [expect.objectContaining({ id: 'artifact-old', assetId: 'asset-old', name: '已生成图片.png' })],
    })]);
  });

  it('exposes the delayed-result timestamp without exposing private provider credentials', async () => {
    const now = new Date('2026-09-16T09:00:00.000Z');
    const runtime = {
      id: 'node-run-waiting', nodeId: 'video-node', nodeType: 'generate.video', status: 'RUNNING', attempt: 1, provider: 'autodl',
      input: null, output: { kind: 'assets', assetIds: [], _autoDlCompletedAt: now.toISOString(), _autoDlToken: 'private-token', _completedDraws: 0 },
      errorCategory: null, errorMessage: null, startedAt: now, finishedAt: null, updatedAt: now, createdAt: now, artifacts: [],
    };
    const prisma = { asset: { findMany: vi.fn().mockResolvedValue([]) }, nodeRun: { findMany: vi.fn().mockResolvedValueOnce([runtime]).mockResolvedValueOnce([]) } };
    const runtimes = await new RunsService(prisma as never, {} as never).listNodeRuntimes('user-1', 'canvas-1');
    expect(runtimes[0]?.output).toEqual({ kind: 'assets', assetIds: [], providerCompletedAt: now.toISOString() });
  });

  it('does not let an older active runtime hide a newer successful result', async () => {
    const oldCreatedAt = new Date('2026-09-04T03:03:27.000Z');
    const newCreatedAt = new Date('2026-09-04T03:41:07.000Z');
    const stale = {
      id: 'node-run-stale', nodeId: 'video-node', nodeType: 'generate.video', status: 'RUNNING', attempt: 1, provider: 'autodl',
      input: null, output: null, errorCategory: null, errorMessage: null,
      startedAt: oldCreatedAt, finishedAt: null, updatedAt: oldCreatedAt, createdAt: oldCreatedAt,
      artifacts: [],
    };
    const successful = {
      ...stale,
      id: 'node-run-success', status: 'SUCCEEDED', output: { kind: 'assets', assetIds: ['video-new'] },
      startedAt: newCreatedAt, finishedAt: newCreatedAt, updatedAt: newCreatedAt, createdAt: newCreatedAt,
    };
    const prisma = { asset: { findMany: vi.fn().mockResolvedValue([]) }, nodeRun: { findMany: vi.fn().mockResolvedValueOnce([stale]).mockResolvedValueOnce([successful]) } };
    const service = new RunsService(prisma as never, {} as never);

    const runtimes = await service.listNodeRuntimes('user-1', 'canvas-1');

    expect(runtimes).toEqual([expect.objectContaining({
      id: 'node-run-success', nodeId: 'video-node', status: 'SUCCEEDED', output: { kind: 'assets', assetIds: ['video-new'] },
    })]);
  });

  it('streams the latest visible canvas artifacts as a node-grouped ZIP', async () => {
    const createdAt = new Date('2026-09-04T03:41:07.000Z');
    const graph = {
      nodes: [
        { id: 'image-node', type: 'generate.image', name: '镜头/关键帧', position: { x: 0, y: 0 }, config: { prompt: '雨夜街道', size: '16:9', resolution: '1k', imageAssetIds: [] } },
        {
          id: 'text-node', type: 'generate.text', name: '分镜文案', position: { x: 240, y: 0 }, config: { ...textSelection, prompt: '写分镜' },
          resultSnapshot: {
            output: { kind: 'text', text: '第一镜：雨夜。' }, capturedAt: createdAt.toISOString(),
            artifacts: [{ assetId: null, kind: 'TEXT', name: '分镜', mimeType: 'text/plain', textContent: '第一镜：雨夜。', jsonContent: null, createdAt: createdAt.toISOString() }],
          },
        },
      ],
      edges: [], viewport: { x: 0, y: 0, zoom: 1 },
    };
    const successful = {
      id: 'node-run-image', nodeId: 'image-node', nodeType: 'generate.image', status: 'SUCCEEDED', attempt: 1, provider: 'apimart',
      input: null, output: { kind: 'assets', assetIds: ['asset-image'] }, errorCategory: null, errorMessage: null,
      startedAt: createdAt, finishedAt: createdAt, updatedAt: createdAt, createdAt,
      artifacts: [{ id: 'artifact-image', nodeRunId: 'node-run-image', assetId: 'asset-image', kind: 'IMAGE', name: '关键帧.png', mimeType: 'image/png', textContent: null, jsonContent: null, createdAt }],
    };
    const runningWithoutArtifacts = {
      ...successful,
      id: 'node-run-text', nodeId: 'text-node', nodeType: 'generate.text', status: 'RUNNING', output: null,
      artifacts: [], createdAt: new Date('2026-09-04T03:42:07.000Z'), updatedAt: new Date('2026-09-04T03:42:07.000Z'), finishedAt: null,
    };
    const prisma = {
      canvas: { findFirst: vi.fn().mockResolvedValue({ id: 'canvas-1', name: '默认场景', graph }) },
      nodeRun: { findMany: vi.fn().mockResolvedValueOnce([runningWithoutArtifacts]).mockResolvedValueOnce([successful]) },
    };
    let materializedDirectory = '';
    const assets = {
      materializeReadyAssets: vi.fn(async (_userId: string, _assetIds: string[], directory: string) => {
        materializedDirectory = directory;
        const filePath = path.join(directory, 'asset-image.png');
        await writeFile(filePath, Buffer.from('image-content'));
        return [{ id: 'asset-image', kind: 'image', name: '关键帧.png', mimeType: 'image/png', filePath }];
      }),
    };
    const service = new RunsService(prisma as never, assets as never);

    const prepared = await service.prepareCanvasArtifactArchive('user-1', 'canvas-1');
    const chunks: Buffer[] = [];
    const destination = new PassThrough();
    destination.on('data', (chunk: Buffer) => chunks.push(chunk));
    await prepared.writeTo(destination);
    const entries = await readZipEntries(Buffer.concat(chunks));

    expect(prepared.fileName).toMatch(/^默认场景-全部产物-\d{8}-\d{6}\.zip$/);
    expect(entries.get('01-镜头关键帧/关键帧.png')?.toString()).toBe('image-content');
    expect(entries.get('02-分镜文案/分镜.txt')?.toString()).toBe('第一镜：雨夜。');
    expect(assets.materializeReadyAssets).toHaveBeenCalledWith('user-1', ['asset-image'], expect.stringContaining('uvb-canvas-archive-'));
    await expect(access(materializedDirectory)).rejects.toThrow();
    expect(prisma.canvas.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'canvas-1', deletedAt: null, project: { userId: 'user-1', deletedAt: null } },
    }));
  });

  it('owns an archive output failure while finalization is still running', async () => {
    const createdAt = new Date('2026-09-04T03:41:07.000Z');
    const graph = {
      nodes: [{
        id: 'text-node', type: 'generate.text', name: '分镜文案', position: { x: 0, y: 0 }, config: { ...textSelection, prompt: '写分镜' },
        resultSnapshot: {
          output: { kind: 'text', text: '第一镜：雨夜。' }, capturedAt: createdAt.toISOString(),
          artifacts: [{ assetId: null, kind: 'TEXT', name: '分镜', mimeType: 'text/plain', textContent: '第一镜：雨夜。', jsonContent: null, createdAt: createdAt.toISOString() }],
        },
      }],
      edges: [], viewport: { x: 0, y: 0, zoom: 1 },
    };
    const prisma = {
      canvas: { findFirst: vi.fn().mockResolvedValue({ id: 'canvas-1', name: '默认场景', graph }) },
      nodeRun: { findMany: vi.fn().mockResolvedValueOnce([]).mockResolvedValueOnce([]) },
    };
    const service = new RunsService(prisma as never, { materializeReadyAssets: vi.fn() } as never);
    const prepared = await service.prepareCanvasArtifactArchive('user-1', 'canvas-1');
    const failure = Object.assign(new Error('Premature close'), { code: 'ERR_STREAM_PREMATURE_CLOSE' });
    const destination = new Writable({
      write(_chunk, _encoding, callback) { setImmediate(() => callback(failure)); },
    });

    await expect(prepared.writeTo(destination)).rejects.toBe(failure);
  });

  it('rejects archive download when the canvas has no visible artifacts', async () => {
    const prisma = {
      canvas: { findFirst: vi.fn().mockResolvedValue({ id: 'canvas-1', name: '空场景', graph: { nodes: [], edges: [], viewport: { x: 0, y: 0, zoom: 1 } } }) },
      nodeRun: { findMany: vi.fn().mockResolvedValueOnce([]).mockResolvedValueOnce([]) },
    };
    const service = new RunsService(prisma as never, { materializeReadyAssets: vi.fn() } as never);

    await expect(service.prepareCanvasArtifactArchive('user-1', 'canvas-1')).rejects.toMatchObject({
      code: 'CANVAS_ARTIFACTS_EMPTY', status: 404,
    });
  });

  it('asks for one confirmation before generating with H3 prompt warnings, then freezes the confirmed run', async () => {
    const now = new Date();
    const graph = {
      nodes: [{
        id: 'video', type: 'generate.video', name: '视频生成', position: { x: 0, y: 0 }, config: {
          provider: 'autodl', autoDlModel: 'minimax_h3_z0901', durationSeconds: 8, aspectRatio: '16:9', resolution: '768p',
          promptOptimization: { targetModel: 'minimax-h3' },
          prompt: '成年女主在房间里抬头看向窗外，镜头缓慢推进。',
        },
      }],
      edges: [], viewport: { x: 0, y: 0, zoom: 1 },
    };
    const tx = {
      canvasVersion: { upsert: vi.fn().mockResolvedValue({ id: 'version' }) },
      run: { create: vi.fn().mockResolvedValue({ id: 'run', projectId: 'project', canvasId: 'canvas', mode: 'NODE', targetNodeId: 'video', status: 'QUEUED', progress: 0, attempt: 1, errorCategory: null, errorMessage: null, createdAt: now, updatedAt: now, nodeRuns: [{ id: 'nr', nodeId: 'video' }] }) },
    };
    const prisma = {
      canvas: { findFirst: vi.fn().mockResolvedValue({ id: 'canvas', revision: 1, graph, project: { id: 'project' } }) },
      run: { findFirst: vi.fn().mockResolvedValue(null) },
      autoDlConfig: { findUnique: vi.fn().mockResolvedValue({ id: 'autodl', enabled: true, apiTokenHint: null }) },
      $transaction: (work: (client: typeof tx) => unknown) => work(tx),
    };
    const service = new RunsService(prisma as never, {} as never);

    await expect(service.create('user', { projectId: 'project', mode: 'NODE', targetNodeId: 'video' })).rejects.toMatchObject({
      code: 'H3_PREFLIGHT_WARNING_CONFIRMATION_REQUIRED',
      status: 409,
      details: { warnings: [expect.objectContaining({
        nodeId: 'video', nodeName: '视频生成', code: 'H3_PROMPT_AUDIT_FAILED',
        message: '提示词必须包含顺序正确的六个 H3 字段，且不能有额外前缀',
      })] },
    });
    expect(tx.run.create).not.toHaveBeenCalled();

    await service.create('user', { projectId: 'project', mode: 'NODE', targetNodeId: 'video', acknowledgeH3Warnings: true });
    expect(tx.run.create.mock.calls[0]![0].data.inputSnapshot.acknowledgedH3Warnings).toEqual([{
      nodeId: 'video', code: 'H3_PROMPT_AUDIT_FAILED', message: '提示词必须包含顺序正确的六个 H3 字段，且不能有额外前缀',
    }]);
  });
});
