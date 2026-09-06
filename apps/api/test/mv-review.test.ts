import { describe, expect, it, vi } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { canvasGraphSchema } from '@uvb/contracts';
import { MvReviewService, reviewSampleTimes } from '../src/mv/mv-review.service.js';
import { MvToolsService } from '../src/mv/mv-tools.service.js';
import { mediaCommand } from '../src/assets/media-processing.service.js';
import type { RunCodexAgentTurn } from '../src/codex/codex-agent-runtime.js';
import { imageReviewEvidence } from '../src/mv/image-review-evidence.js';

describe('MV actual-media review', () => {
  it.each([false, true])('measures real alpha pixels and preserves the source asset (transparent=%s)', async transparent => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'uvb-alpha-test-'));
    try {
      const source = path.join(directory, 'source.png');
      await mediaCommand('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', transparent
        ? 'color=c=black@0:s=16x16,format=rgba,drawbox=x=0:y=0:w=8:h=16:color=red:t=fill:replace=1'
        : 'color=c=red:s=16x16,format=rgba', '-frames:v', '1', source]);
      const original = await fs.readFile(source);
      const evidence = await imageReviewEvidence(source, directory);
      expect(evidence.facts).toEqual({ alphaMin: transparent ? 0 : 255, alphaMax: 255, hasTransparency: transparent });
      expect(await fs.readFile(source)).toEqual(original);
      if (transparent) {
        expect(evidence.compositeUrl).toMatch(/^data:image\/png;base64,/);
        const composite = path.join(directory, 'candidate-on-neutral-background.png');
        expect((await imageReviewEvidence(composite, directory)).facts).toEqual({ alphaMin: 255, alphaMax: 255, hasTransparency: false });
      } else expect(evidence.compositeUrl).toBeNull();
    } finally { await fs.rm(directory, { recursive: true, force: true }); }
  });
  it('samples throughout the take and includes the actual selected edit boundaries', () => {
    const times = reviewSampleTimes(6583, { sourceStartMs: 625, sourceEndMs: 5625 });
    expect(times).toEqual(expect.arrayContaining([0, 500, 625, 5500, 5525, 6483, 6500]));
    expect(times.every(t => t < 6583)).toBe(true);
    expect(reviewSampleTimes(15_000).length).toBeLessThanOrEqual(36);
  });

  it.each(['story', 'performance', 'stale'] as const)('reads real video frames and enforces %s acceptance', async mode => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'uvb-review-test-'));
    try {
      const video = path.join(directory, 'take.mp4');
      await mediaCommand('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=24:duration=1', '-c:v', 'libx264', video]);
      const graph = canvasGraphSchema.parse({ nodes: [{ id: 'shot', name: 'shot', type: 'generate.video', position: { x: 0, y: 0 }, config: { provider: 'autodl', prompt: 'action', durationSeconds: 5, mv: { takeId: 'T01', mode: mode === 'performance' ? 'performance' : 'story' }, editMapping: { timelineStartMs: 0, timelineEndMs: 800, sourceStartMs: 100, sourceEndMs: 900 } } }], edges: [], viewport: { x: 0, y: 0, zoom: 1 } });
      const canvas = { id: 'canvas', projectId: 'project', graph, project: { productionContext: {} }, productionContext: {} };
      const current = structuredClone(canvas);
      if (mode === 'stale' && current.graph.nodes[0]?.type === 'generate.video') current.graph.nodes[0].config.prompt = 'changed';
      const prisma = {
        agentSession: { findFirst: vi.fn().mockResolvedValue({ canvas, directorThreadId: 'director', status: 'RUNNING', lease: 2 }) },
        asset: { findFirst: vi.fn().mockResolvedValue({ kind: 'VIDEO', sourceNodeRun: { input: {} } }), findMany: vi.fn().mockResolvedValue([]) },
        agentProviderSetting: { findUnique: vi.fn().mockResolvedValue(null) },
        canvas: { findUniqueOrThrow: vi.fn().mockResolvedValue(current) },
        auditLog: { create: vi.fn().mockResolvedValue({}) },
      };
      const assets = { materializeReadyAssets: vi.fn().mockResolvedValue([{ filePath: video }]) };
      const runtime = {
        startThread: vi.fn().mockResolvedValue('reviewer'), detachThreadTree: vi.fn().mockResolvedValue(undefined),
        runTurn: vi.fn().mockImplementation(async (input: RunCodexAgentTurn) => {
          await input.onDelta?.('private reasoning', 'reasoning', { turnId: 'turn' });
          await input.onDelta?.('public review', 'message', { turnId: 'turn' });
          await input.onUsage?.({ turnId: 'turn', totalTokens: 20, inputTokens: 10, cachedInputTokens: 0, outputTokens: 10, reasoningOutputTokens: 2, cumulativeTotalTokens: 20, modelContextWindow: 1000 });
          return { status: 'completed', text: JSON.stringify({ verdict: 'PASS', observations: ['visible test frame'], findings: [], motionPacing: 'natural', narrativeReadable: true, limitations: ['frame sampling only'] }) };
        }),
      };
      const store = { applyOperations: vi.fn().mockResolvedValue({}), appendSessionEvent: vi.fn().mockResolvedValue({}) };
      const service = new MvReviewService(prisma as never, assets as never, runtime as never, store as never);
      if (mode === 'stale') {
        await expect(service.review('u', 's', 'shot', 'take')).rejects.toMatchObject({ code: 'MV_REVIEW_STALE' });
        expect(store.applyOperations).not.toHaveBeenCalled();
      } else {
        const result = await service.review('u', 's', 'shot', 'take');
        expect(result.accepted).toBe(mode === 'story');
        expect(result.review.verdict).toBe(mode === 'story' ? 'PASS' : 'REVIEW');
        expect(store.applyOperations).toHaveBeenCalledWith(expect.objectContaining({ lease: 2, threadId: 'director' }), expect.objectContaining({ operations: [expect.objectContaining({ node: expect.objectContaining({ mediaReview: expect.objectContaining({ status: mode === 'story' ? 'accepted' : 'pending' }) }) })] }));
      }
      const input = runtime.runTurn.mock.calls[0]![0] as { imageUrls: string[] };
      expect(input.imageUrls.length).toBeGreaterThan(2);
      expect(input.imageUrls.every(url => url.startsWith('data:image/jpeg;base64,'))).toBe(true);
      expect(prisma.asset.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ sourceNodeRun: { nodeId: 'shot', run: { canvasId: 'canvas' } } }) }));
      expect(runtime.detachThreadTree).toHaveBeenCalledWith('u', 'reviewer');
      const events = store.appendSessionEvent.mock.calls.map(call => ({ type: call[3], payload: call[4] }));
      expect(events.find(event => event.type === 'agent.started')?.payload.input).toMatchObject({
        taskPrompt: runtime.runTurn.mock.calls[0]![0].message, nodeId: 'shot', assetId: 'take', tools: [], availableAssetIds: ['take'],
      });
      expect(events.some(event => event.type === 'agent.usage' && event.payload.agentId === 'reviewer')).toBe(true);
      expect(events.find(event => event.type === 'agent.text.delta')?.payload.delta).toBe('public review');
      expect(JSON.stringify(events)).not.toContain('private reasoning');
      expect(events.findIndex(event => event.type === 'agent.text.delta')).toBeLessThan(events.findIndex(event => event.type === (mode === 'stale' ? 'agent.failed' : 'agent.completed')));
    } finally { await fs.rm(directory, { recursive: true, force: true }); }
  });

  it('requires an export for the current project, canvas and revision before completion', async () => {
    const findMany = vi.fn().mockResolvedValue([{ metadata: { mvExport: { canvasId: 'canvas', revision: 1 } } }]);
    const prisma = { agentSession: { findFirst: vi.fn().mockResolvedValue({ projectId: 'project', canvas: { id: 'canvas', revision: 2 } }) }, asset: { findMany } };
    const service = new MvToolsService(prisma as never, {} as never, {} as never, {} as never, {} as never);
    expect((await service.deliveryStatus('u', 's')).complete).toBe(false);
    findMany.mockResolvedValue([{ metadata: { mvExport: { canvasId: 'canvas', revision: 2 } } }]);
    expect((await service.deliveryStatus('u', 's')).complete).toBe(true);
    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ userId: 'u', sourceProjectId: 'project', status: 'READY' }) }));
  });

  it.each([
    { role: 'prop.turnaround', usage: 'identity_reference', blocking: false },
    { role: 'prop.turnaround', usage: 'identity_reference', blocking: true },
    { role: 'shot.keyframe', usage: 'shot_keyframe', blocking: true },
    { role: 'scene.anchor', usage: 'scene_layout', blocking: true },
  ])('keeps $role findings blocking and advisory observations separate (blocking=$blocking)', async ({ role, usage, blocking }) => {
    const graph = canvasGraphSchema.parse({ nodes: [{ id: 'image', name: '参考图', type: 'generate.image', position: { x: 0, y: 0 }, config: { prompt: '主体完整入画，约六成占幅', productionRole: role } }], edges: [], viewport: { x: 0, y: 0, zoom: 1 } });
    const canvas = { id: 'canvas', graph, project: { productionContext: {} }, productionContext: {} };
    const prisma = {
      agentSession: { findFirst: vi.fn().mockResolvedValue({ canvas, directorThreadId: 'director', status: 'RUNNING', lease: 2 }) },
      asset: { findFirst: vi.fn().mockResolvedValue({ kind: 'IMAGE', sourceNodeRun: { input: {} } }), findMany: vi.fn().mockResolvedValue([]) },
      agentProviderSetting: { findUnique: vi.fn().mockResolvedValue(null) }, canvas: { findUniqueOrThrow: vi.fn().mockResolvedValue(canvas) }, auditLog: { create: vi.fn() },
    };
    const assets = {
      materializeReadyAssets: vi.fn(async (_userId: string, _assetIds: string[], directory: string) => {
        const filePath = path.join(directory, 'candidate.ppm');
        await fs.writeFile(filePath, 'P3\n2 2\n255\n255 0 0 255 0 0 255 0 0 255 0 0\n');
        return [{ filePath }];
      }), createProviderReference: vi.fn().mockResolvedValue('https://media.test/candidate'),
    };
    const review = { verdict: 'PASS', observations: ['主体完整、关键结构清楚；占幅偏大但不影响参考身份识别。'], findings: blocking ? [{ startMs: 0, endMs: 0, issue: '必要结构被裁切，无法确认参考身份或镜头空间。' }] : [], motionPacing: 'not_applicable', narrativeReadable: true, limitations: ['仅静态图，动作与口型待视频阶段核验。'] };
    const runtime = { startThread: vi.fn().mockResolvedValue('reviewer'), detachThreadTree: vi.fn().mockResolvedValue(undefined), runTurn: vi.fn().mockResolvedValue({ status: 'completed', text: JSON.stringify(review) }) };
    const store = { applyOperations: vi.fn(), appendSessionEvent: vi.fn().mockResolvedValue(undefined) };
    const result = await new MvReviewService(prisma as never, assets as never, runtime as never, store as never).review('u', 's', 'image', 'candidate');
    expect(result.accepted).toBe(!blocking);
    expect(result.review.verdict).toBe(blocking ? 'REVIEW' : 'PASS');
    expect(result.review.findings).toEqual(review.findings);
    const prompt = JSON.parse((runtime.runTurn.mock.calls[0]![0] as RunCodexAgentTurn).message);
    expect(prompt.imageAcceptance.usage).toBe(usage);
    expect(prompt.imageAcceptance.referenceRule).toContain('用户明确锁定');
    expect(prompt.imageAcceptance.compositionRule).toContain('不能套用');
    expect(prompt.limitations).not.toContain('performance 必须为 REVIEW');
    const target = store.applyOperations.mock.calls[0]![1].operations[0].node;
    expect(target.selectedOutputAssetId).toBe(blocking ? undefined : 'candidate');
  });

  it.each([false, true])('records still-image findings and preserves a failed public draft (failure=%s)', async fail => {
    const graph = canvasGraphSchema.parse({ nodes: [{ id: 'image', name: '定装图', type: 'generate.image', position: { x: 0, y: 0 }, config: { prompt: 'photographic wardrobe' } }], edges: [], viewport: { x: 0, y: 0, zoom: 1 } });
    const canvas = { id: 'canvas', graph, project: { productionContext: {} }, productionContext: {} };
    const referenceIds = fail ? [] : ['identity', 'wardrobe', 'location', 'bag', 'critical-key'];
    const prisma = {
      agentSession: { findFirst: vi.fn().mockResolvedValue({ canvas, directorThreadId: 'director', status: 'RUNNING', lease: 2 }) },
      asset: { findFirst: vi.fn().mockResolvedValue({ kind: 'IMAGE', sourceNodeRun: { input: { generationInputSnapshot: { mediaAssetIds: { image: referenceIds } } } } }), findMany: vi.fn().mockResolvedValue([...referenceIds].reverse().map(id => ({ id, originalName: id }))) },
      agentProviderSetting: { findUnique: vi.fn().mockResolvedValue(null) }, canvas: { findUniqueOrThrow: vi.fn().mockResolvedValue(canvas) }, auditLog: { create: vi.fn() },
    };
    const assets = {
      materializeReadyAssets: vi.fn(async (_userId: string, _assetIds: string[], directory: string) => {
        const filePath = path.join(directory, 'candidate.png');
        await mediaCommand('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=black@0:s=16x16,format=rgba,drawbox=x=0:y=0:w=8:h=16:color=red:t=fill:replace=1', '-frames:v', '1', filePath]);
        return [{ filePath }];
      }),
      createProviderReference: vi.fn(async (_userId: string, id: string) => id === 'candidate' ? 'https://media.test/image?signed=private-token' : `https://media.test/${id}`),
    };
    const review = { verdict: 'REGENERATE', observations: ['包带可见'], findings: [{ startMs: 0, endMs: 0, issue: '包带左右反了' }], motionPacing: 'not_applicable', narrativeReadable: true, limitations: ['仅静态图'] };
    const runtime = {
      startThread: vi.fn().mockResolvedValue('reviewer'), detachThreadTree: vi.fn(),
      runTurn: vi.fn().mockImplementation(async (input: RunCodexAgentTurn) => {
        await input.onDelta?.('hidden', 'reasoning', { turnId: 'turn' });
        await input.onDelta?.('{"verdict":', 'message', { turnId: 'turn' });
        if (fail) throw new Error('model timeout');
        return { status: 'completed', text: JSON.stringify(review) };
      }),
    };
    runtime.detachThreadTree.mockResolvedValue(undefined);
    const store = { applyOperations: vi.fn(), appendSessionEvent: vi.fn().mockResolvedValue(undefined) };
    const service = new MvReviewService(prisma as never, assets as never, runtime as never, store as never);
    if (fail) {
      await expect(service.review('u', 's', 'image', 'candidate')).rejects.toThrow('model timeout');
      expect(store.applyOperations).not.toHaveBeenCalled();
      expect(store.appendSessionEvent).toHaveBeenCalledWith('u', 's', 2, 'agent.failed', expect.objectContaining({ output: '{"verdict":', outputFormat: 'json' }));
    } else {
      expect(await service.review('u', 's', 'image', 'candidate')).toMatchObject({ accepted: false, review });
      expect(store.applyOperations).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ operations: [expect.objectContaining({ node: expect.objectContaining({ mediaReview: expect.objectContaining({ status: 'rejected', findings: review.findings }) }) })] }));
    }
    expect(JSON.stringify(store.appendSessionEvent.mock.calls)).not.toMatch(/hidden|private-token/);
    const invocation = runtime.runTurn.mock.calls[0]![0] as RunCodexAgentTurn;
    expect(invocation.imageUrls).toEqual([...referenceIds.map(id => `https://media.test/${id}`), 'https://media.test/image?signed=private-token', expect.stringMatching(/^data:image\/png;base64,/)]);
    expect(JSON.parse(invocation.message)).toMatchObject({
      imageAlpha: { hasTransparency: true, alphaMin: 0, alphaMax: 255 },
      referenceImages: referenceIds.map((name, index) => ({ image: index + 1, name })),
      generatedImages: [{ image: referenceIds.length + 1, view: 'original' }, { image: referenceIds.length + 2, view: 'display_composite', background: '#DCDCDC', sameAsset: true }],
    });
    expect(JSON.stringify(store.appendSessionEvent.mock.calls)).not.toContain('data:image/png;base64,');
    expect(runtime.detachThreadTree).toHaveBeenCalledWith('u', 'reviewer');
    if (!fail) {
      prisma.asset.findMany.mockResolvedValue(referenceIds.slice(0, 4).map(id => ({ id, originalName: id })));
      await expect(service.review('u', 's', 'image', 'candidate')).rejects.toMatchObject({ code: 'MV_REVIEW_REFERENCES_MISSING' });
      expect(runtime.runTurn).toHaveBeenCalledTimes(1);
      expect(store.applyOperations).toHaveBeenCalledTimes(1);
    }
  });
});
