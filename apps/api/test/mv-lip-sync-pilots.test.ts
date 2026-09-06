import { describe, expect, it, vi } from 'vitest';
import { canvasGraphSchema } from '@uvb/contracts';
import { resolveMvLipSyncPilotGate, assertMvLipSyncPilotAccess, mvLipSyncBlockedExecutionIds } from '../src/mv/mv-lip-sync-pilots.js';
import { mvReviewHash } from '../src/projects/canvas.service.js';

const input = { userId: 'user', projectId: 'project', canvasId: 'canvas' };
function fixture() {
  const graph = canvasGraphSchema.parse({ nodes: [
    ...['p3', 'p1', 'p2'].map(id => ({ id, type: 'generate.video', name: id, position: { x: 0, y: 0 }, config: {
      prompt: 'Original audio drives visible mouth movement.', provider: 'autodl', resolution: '768p',
      mv: { takeId: id, mode: 'performance', performerCharacterId: 'actor' },
      editMapping: { timelineStartMs: Number(id[1]) * 6000, timelineEndMs: Number(id[1]) * 6000 + 6000, sourceStartMs: 0, sourceEndMs: 6000 },
    } })),
    { id: 'story', type: 'generate.video', name: 'story', position: { x: 0, y: 0 }, config: { prompt: 'Walk into the room.', mv: { takeId: 'story', mode: 'story' } } },
    { id: 'dependent', type: 'asset.reference', name: 'tail', position: { x: 0, y: 0 }, config: { assetIds: [] } },
  ], edges: [{ id: 'e', source: 'p3', target: 'dependent' }], viewport: { x: 0, y: 0, zoom: 1 } });
  const project = { id: 'project', userId: 'user', updatedAt: new Date('2026-09-06T00:00:00Z'), productionContext: { mvExecution: { enabled: true, maxVideoSeconds: 700, maxImageCount: 65 } } as Record<string, unknown> };
  const canvas = { id: 'canvas', projectId: 'project', project, graph, productionContext: {} };
  const prisma = {
    canvas: { findFirst: vi.fn().mockImplementation(async () => structuredClone(canvas)) },
    project: { updateMany: vi.fn().mockImplementation(async ({ where, data }) => {
      if (where.updatedAt.getTime() !== project.updatedAt.getTime()) return { count: 0 };
      Object.assign(project, data); return { count: 1 };
    }) },
  };
  const gate = () => resolveMvLipSyncPilotGate(prisma as never, input);
  const accept = (id: string) => {
    const node = graph.nodes.find(item => item.id === id)!;
    node.selectedOutputAssetId = `candidate-${id}`;
    node.mediaReview = { status: 'accepted', assetId: node.selectedOutputAssetId, graphHash: mvReviewHash(graph, id, project.productionContext, canvas.productionContext), findings: [], note: '' };
  };
  return { graph, project, canvas, prisma, gate, accept };
}

describe('persistent lip-sync pilots', () => {
  it('does not expire accepted pilot reviews when execution limits increase', async () => {
    const { gate, accept, graph, project } = fixture();
    await gate(); accept('p1'); accept('p2');
    const reviews = graph.nodes.filter(node => ['p1', 'p2'].includes(node.id)).map(node => structuredClone(node.mediaReview));
    project.productionContext.mvExecution = { enabled: true, maxVideoSeconds: 1400, maxImageCount: 130 };
    await expect(gate()).resolves.toMatchObject({ reason: 'PILOTS_ACCEPTED', blockedNodeIds: [] });
    expect(graph.nodes.filter(node => ['p1', 'p2'].includes(node.id)).map(node => node.mediaReview)).toEqual(reviews);
  });
  it('locks the first two timeline IDs exactly once and blocks only later performance branches', async () => {
    const { graph, project, prisma, gate } = fixture();
    const first = await gate();
    expect(first).toMatchObject({ pilotNodeIds: ['p1', 'p2'], blockedNodeIds: ['p3'], reason: 'PILOTS_AWAITING_REVIEW' });
    expect(project.productionContext.mvLipSyncPilotNodeIds).toEqual(['p1', 'p2']);
    expect(mvLipSyncBlockedExecutionIds(graph, first)).toEqual(new Set(['p3', 'dependent']));
    graph.nodes.reverse();
    const third = graph.nodes.find(node => node.id === 'p3')!;
    if (third.type === 'generate.video') third.config.editMapping!.timelineStartMs = 0;
    await expect(gate()).resolves.toMatchObject({ pilotNodeIds: ['p1', 'p2'], blockedNodeIds: ['p3'] });
    expect(prisma.project.updateMany).toHaveBeenCalledTimes(1);
    await expect(assertMvLipSyncPilotAccess(prisma as never, { ...input, nodeId: 'p3' })).rejects.toMatchObject({ code: 'MV_LIP_SYNC_PILOT_REVIEW_REQUIRED' });
    await expect(assertMvLipSyncPilotAccess(prisma as never, { ...input, nodeId: 'story' })).resolves.toBeUndefined();
  });

  it('does not submit the sole available lip-sync shot or lock a story-only run', async () => {
    const { canvas, prisma, gate } = fixture();
    await resolveMvLipSyncPilotGate(prisma as never, { ...input, targetNodeIds: ['story'] });
    expect(prisma.project.updateMany).not.toHaveBeenCalled();
    canvas.graph.nodes = canvas.graph.nodes.filter(node => !['p2', 'p3'].includes(node.id));
    canvas.graph.edges = [];
    await expect(gate()).resolves.toMatchObject({ pilotNodeIds: [], blockedNodeIds: ['p1'], reason: 'PILOTS_NEED_PLANNING' });
    expect(prisma.project.updateMany).not.toHaveBeenCalled();
  });

  it.each(['accepted', 'pending', 'wrong-candidate', 'stale-hash', 'changed-prompt', 'missing-pilot'] as const)('requires both current candidates with current review hashes: %s', async mode => {
    const { gate, graph, accept } = fixture();
    await gate(); accept('p1'); accept('p2');
    const first = graph.nodes.find(node => node.id === 'p1')!;
    if (mode === 'pending') first.mediaReview!.status = 'pending';
    if (mode === 'wrong-candidate') first.selectedOutputAssetId = 'other';
    if (mode === 'stale-hash') first.mediaReview!.graphHash = 'old';
    if (mode === 'changed-prompt' && first.type === 'generate.video') first.config.prompt = 'A different performance.';
    if (mode === 'missing-pilot') graph.nodes.splice(graph.nodes.indexOf(first), 1);
    const result = await gate();
    expect(result.blockedNodeIds).toEqual(mode === 'accepted' ? [] : ['p3']);
    expect(result.reason).toBe(mode === 'accepted' ? 'PILOTS_ACCEPTED' : 'PILOTS_AWAITING_REVIEW');
  });

  it('uses the winning persisted selection after a concurrent CAS instead of replacing it', async () => {
    const { project, prisma, gate } = fixture();
    prisma.project.updateMany.mockImplementationOnce(async () => {
      project.productionContext.mvLipSyncPilotNodeIds = ['p2', 'p3'];
      project.updatedAt = new Date(project.updatedAt.getTime() + 1);
      return { count: 0 };
    });
    await expect(gate()).resolves.toMatchObject({ pilotNodeIds: ['p2', 'p3'], blockedNodeIds: ['p1'] });
    expect(prisma.project.updateMany).toHaveBeenCalledTimes(1);
  });

  it('leaves projects outside authorized manual MV generation unchanged', async () => {
    const { project, prisma, gate } = fixture();
    project.productionContext.mvReviewMode = 'agent';
    await expect(gate()).resolves.toMatchObject({ enabled: false, blockedNodeIds: [] });
    expect(prisma.project.updateMany).not.toHaveBeenCalled();
  });
});
