import { describe, expect, it, vi } from 'vitest';
import { RunsService } from '../src/runs/runs.service.js';
import { resolveMvLipSyncPilotGate } from '../src/mv/mv-lip-sync-pilots.js';

vi.mock('../src/mv/h3-preflight.js', () => ({
  isManagedH3Node: (node: { type: string }) => node.type === 'generate.video',
  preflightH3CanvasNode: (_graph: unknown, nodeId: string) => ({ errors: [], compiledPrompt: `compiled-${nodeId}`, waitingForReferences: true }),
}));
vi.mock('../src/mv/mv-lip-sync-pilots.js', async (original) => ({
  ...await original<object>(),
  resolveMvLipSyncPilotGate: vi.fn().mockResolvedValue({ enabled: true, pilotNodeIds: ['pilot1', 'pilot2'], blockedNodeIds: ['third'], reason: 'PILOTS_AWAITING_REVIEW' }),
}));
function setup() {
  const now = new Date();
  const graph = { nodes: ['pilot1', 'pilot2', 'third', 'story', 'tail-dependent'].map((id, index) => ({ id, type: 'generate.video', name: id, position: { x: index * 300, y: 0 }, config: { provider: 'autodl', resolution: '768p', prompt: 'authored', durationSeconds: 5, mv: { takeId: id, mode: id.startsWith('pilot') || id === 'third' ? 'performance' : 'story' } } })), edges: [{ id: 'tail', source: 'third', target: 'tail-dependent' }], viewport: { x: 0, y: 0, zoom: 1 } };
  const create = vi.fn().mockResolvedValue({ id: 'run', status: 'QUEUED', createdAt: now, updatedAt: now, nodeRuns: graph.nodes.map(node => ({ id: `nr-${node.id}`, nodeId: node.id })) });
  const tx = { run: { create }, canvasVersion: { upsert: vi.fn().mockResolvedValue({ id: 'version' }) } };
  const prisma = {
    run: { findFirst: vi.fn().mockResolvedValue(null) },
    agentProjectLock: { findUnique: vi.fn().mockResolvedValue(null) },
    canvas: { findFirst: vi.fn().mockResolvedValue({ id: 'canvas', revision: 1, graph, project: { id: 'project', productionContext: { mvExecution: { enabled: true, maxImageCount: 20, maxVideoSeconds: 100 } } } }) },
    nodeRun: { findMany: vi.fn().mockResolvedValue([]) },
    autoDlConfig: { findUnique: vi.fn().mockResolvedValue({ id: 'config', enabled: true }) },
    $transaction: (work: (client: typeof tx) => unknown) => work(tx),
  };
  return { service: new RunsService(prisma as never, {} as never), create };
}
describe('pilot run scope', () => {
  it('queues the two pilots and independent story while excluding later lip sync and only its dependent branch', async () => {
    const { service, create } = setup();
    await service.create('user', { projectId: 'project', mode: 'ALL' });
    expect(vi.mocked(resolveMvLipSyncPilotGate)).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ canvasId: 'canvas' }));
    const submission = create.mock.calls[0]![0];
    expect(submission.data.nodeRuns.create.map((node: { nodeId: string }) => node.nodeId)).toEqual(['pilot1', 'pilot2', 'story']);
    expect(submission.data.inputSnapshot.graph.nodes.find((node: { id: string }) => node.id === 'story').config.prompt).toBe('compiled-story');
  });
  it('reports a targeted review requirement instead of creating an empty run for the third lip-sync shot', async () => {
    const { service, create } = setup();
    await expect(service.create('user', { projectId: 'project', mode: 'NODE', targetNodeId: 'third' })).rejects.toMatchObject({ code: 'MV_LIP_SYNC_PILOT_REVIEW_REQUIRED' });
    expect(create).not.toHaveBeenCalled();
  });
});
