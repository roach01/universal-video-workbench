import { canvasGraphSchema } from '@uvb/contracts';
import { describe, expect, it, vi } from 'vitest';
import { MvToolsService, mvToolSchemas } from '../src/mv/mv-tools.service.js';

describe('MV generation reservations', () => {
  function setup(maxVideoSeconds = 15, maxImageCount = 2) {
    const graph = canvasGraphSchema.parse({ nodes: [
      { id: 'video', type: 'generate.video', name: 'shot', position: { x: 0, y: 0 }, config: { provider: 'autodl', resolution: '768p', prompt: 'action', durationSeconds: 5, mv: { takeId: 'take', mode: 'story' } } },
      { id: 'image', type: 'generate.image', name: 'anchor', position: { x: 0, y: 0 }, config: { prompt: 'reference' } },
      { id: 'unrelated-video', type: 'generate.video', name: 'other shot', position: { x: 0, y: 0 }, config: { prompt: 'other', durationSeconds: 15 } },
      { id: 'unrelated-image', type: 'generate.image', name: 'other anchor', position: { x: 0, y: 0 }, config: { prompt: 'other', generationCount: 4 } },
    ], edges: [], viewport: { x: 0, y: 0, zoom: 1 } });
    const canvas = { id: 'canvas', graph, project: { productionContext: { mvExecution: { enabled: true, maxVideoSeconds, maxImageCount } } } };
    const existing: { mode: string; status: string; inputSnapshot: { graph: unknown }; nodeRuns: { nodeId: string; provider: string | null }[] }[] = [];
    const prisma = { agentSession: { findFirst: vi.fn().mockResolvedValue({ projectId: 'project', canvas }) }, canvas: { findFirst: vi.fn().mockResolvedValue(canvas) }, run: { findMany: vi.fn().mockImplementation(async () => [...existing]) } };
    const runs = { create: vi.fn().mockImplementation(async (_user, input) => {
      existing.push({ mode: input.mode, status: 'QUEUED', inputSnapshot: { graph: structuredClone(graph) }, nodeRuns: [{ nodeId: input.targetNodeId, provider: null }] });
      return { id: `run-${existing.length}`, projectId: 'project', status: 'QUEUED' };
    }) };
    return { graph, existing, prisma, runs, service: new MvToolsService(prisma as never, runs as never, {} as never, {} as never, {} as never) };
  }

  it.each(['NODE', 'THROUGH', 'ALL'])('counts the frozen %s execution set, excluding unrelated nodes and cached inputs', async (mode) => {
    const { graph, existing, runs, service } = setup();
    existing.push(
      { mode, status: 'SUCCEEDED', inputSnapshot: { graph: structuredClone(graph) }, nodeRuns: [{ nodeId: 'video', provider: 'autodl' }, { nodeId: 'image', provider: 'cache' }] },
      { mode, status: 'QUEUED', inputSnapshot: { graph: structuredClone(graph) }, nodeRuns: [{ nodeId: 'video', provider: null }, { nodeId: 'image', provider: 'cache' }] },
    );
    await expect(service.execute('owner', 'session', 'mv_generate', { nodeId: 'video' })).resolves.toMatchObject({ status: 'QUEUED' });
    expect(runs.create).toHaveBeenCalledTimes(1);
    // The new queued reservation fills the limit, regardless of completion status.
    await expect(service.execute('owner', 'session', 'mv_generate', { nodeId: 'video' })).rejects.toMatchObject({ code: 'MV_EXECUTION_BUDGET_REACHED' });
    await expect(service.execute('owner', 'session', 'mv_generate', { nodeId: 'image' })).resolves.toMatchObject({ status: 'QUEUED' });
    expect(runs.create).toHaveBeenCalledTimes(2);
  });

  it('retains uncertain failed attempts and frozen image draw counts when current settings change', async () => {
    const { graph, existing, runs, service } = setup(15, 2);
    const frozen = structuredClone(graph);
    const image = frozen.nodes.find(n => n.type === 'generate.image' && n.id === 'image')!;
    if (image.type !== 'generate.image') throw new Error('image fixture');
    image.config.generationCount = 2;
    existing.push({ mode: 'THROUGH', status: 'FAILED', inputSnapshot: { graph: frozen }, nodeRuns: [{ nodeId: 'image', provider: 'image-api' }] });
    await expect(service.execute('owner', 'session', 'mv_generate', { nodeId: 'image' })).rejects.toMatchObject({ code: 'MV_EXECUTION_BUDGET_REACHED' });
    expect(runs.create).not.toHaveBeenCalled();
  });

  it('serializes concurrent Agent requests against newly reserved work', async () => {
    const { runs, service } = setup(5);
    const results = await Promise.allSettled([0, 1].map(() => service.execute('owner', 'session', 'mv_generate', { nodeId: 'video' })));
    expect(results.map(result => result.status)).toEqual(['fulfilled', 'rejected']);
    expect(results[1]).toMatchObject({ reason: { code: 'MV_EXECUTION_BUDGET_REACHED' } });
    expect(runs.create).toHaveBeenCalledTimes(1);
  });
});

describe('MV audio tool context', () => {
  it('binds an owned master with the director lease and reuses an existing binding', async () => {
    const graph = canvasGraphSchema.parse({ nodes: [], edges: [], viewport: { x: 0, y: 0, zoom: 1 } });
    const session = { projectId: 'project', directorThreadId: 'director', lease: 4, canvas: { graph } };
    const prisma = { agentSession: { findFirst: vi.fn().mockResolvedValue(session) }, asset: { findFirst: vi.fn().mockResolvedValue({ id: 'song' }) } };
    const store = { applyOperations: vi.fn().mockImplementation(async (_binding, input) => { graph.nodes.push(input.operations[0].node); return { revision: 1 }; }) };
    const service = new MvToolsService(prisma as never, {} as never, {} as never, {} as never, {} as never, undefined, store as never);
    await service.execute('owner', 'session', 'mv_bind_audio', { assetId: 'song', requestId: 'bind-song' });
    expect(store.applyOperations).toHaveBeenCalledWith({ userId: 'owner', sessionId: 'session', threadId: 'director', lease: 4 }, expect.objectContaining({ requestId: 'bind-song' }));
    expect(graph.nodes[0]).toMatchObject({ id: 'mv-master-audio', config: { assetIds: ['song'], mediaRole: 'master-audio' } });
    expect(await service.execute('owner', 'session', 'mv_bind_audio', { assetId: 'song', requestId: 'bind-again' })).toMatchObject({ alreadyBound: true });
    expect(store.applyOperations).toHaveBeenCalledTimes(1);
    prisma.asset.findFirst.mockResolvedValue(null as never);
    await expect(service.execute('owner', 'session', 'mv_bind_audio', { assetId: 'foreign', requestId: 'bad' })).rejects.toMatchObject({ code: 'AUDIO_NOT_FOUND' });
  });
  const probe = {
    durationMs: 217574, sourceHash: 'actual-master-hash', sampleRate: 44100,
    channels: 2, width: null, height: null,
    peaks: Array.from({ length: 1200 }, (_, index) => Math.sin(index) ** 2),
  };
  function setup() {
    const prisma = { agentSession: { findFirst: vi.fn().mockResolvedValue({ projectId: 'project', canvas: {} }) } };
    const music = { import: vi.fn().mockResolvedValue({ assetId: 'master', ...structuredClone(probe) }) };
    const media = { inspect: vi.fn().mockResolvedValue(structuredClone(probe)) };
    return { prisma, music, media, service: new MvToolsService(prisma as never, {} as never, music as never, media as never, {} as never) };
  }

  it('releases a fully planned manual MV for user review, without claiming a film exists or completing a partial plan', async () => {
    const graph = canvasGraphSchema.parse({ nodes: [{ id: 'video', type: 'generate.video', name: 'shot', position: { x: 0, y: 0 }, config: { prompt: 'action', durationSeconds: 5, mv: { takeId: 'take', mode: 'story' }, editMapping: { timelineStartMs: 0, timelineEndMs: 5000, sourceStartMs: 0, sourceEndMs: 5000 } } }], edges: [], viewport: { x: 0, y: 0, zoom: 1 } });
    const session = { projectId: 'project', canvas: { id: 'canvas', revision: 3, graph, project: { productionContext: {} } } };
    const prisma = { agentSession: { findFirst: vi.fn().mockResolvedValue(session) }, asset: { findMany: vi.fn().mockResolvedValue([]) }, agentArtifact: { findFirst: vi.fn().mockResolvedValue({ content: { shots: [{ range: { startMs: 0, endMs: 5000 } }] } }) } };
    const service = new MvToolsService(prisma as never, {} as never, {} as never, {} as never, {} as never);
    expect(await service.deliveryStatus('owner', 'session')).toMatchObject({ complete: false, readyForUserReview: true });
    prisma.agentArtifact.findFirst.mockResolvedValue({ content: { shots: [{ range: { startMs: 0, endMs: 5000 } }, { range: { startMs: 5000, endMs: 10000 } }] } });
    expect((await service.deliveryStatus('owner', 'session')).readyForUserReview).not.toBe(true);
    session.canvas.project.productionContext = { mvReviewMode: 'agent' };
    expect((await service.deliveryStatus('owner', 'session')).readyForUserReview).not.toBe(true);
  });

  it('summarizes generation status and retains full input only on explicit request', async () => {
    const { prisma, music, media } = setup();
    const result = { id: 'run', projectId: 'project', status: 'SUCCEEDED', inputSnapshot: { graph: { prompt: 'large input'.repeat(1000) } }, nodeRuns: [{ id: 'nr', nodeId: 'n', status: 'SUCCEEDED', input: { prompt: 'full body' } }], artifacts: [{ assetId: 'a', kind: 'IMAGE', name: 'candidate', jsonContent: { large: true } }] };
    const runs = { detail: vi.fn().mockResolvedValue(result) };
    const service = new MvToolsService(prisma as never, runs as never, music as never, media as never, {} as never);
    const summary = await service.execute('owner', 'session', 'mv_run_status', { runId: 'run' });
    expect(summary).toMatchObject({ id: 'run', status: 'SUCCEEDED', artifacts: [{ assetId: 'a', kind: 'IMAGE' }] });
    expect(JSON.stringify(summary).length).toBeLessThan(700);
    expect(summary).not.toHaveProperty('inputSnapshot');
    expect(await service.execute('owner', 'session', 'mv_run_status', { runId: 'run', view: 'input' })).toEqual(result);
    runs.detail.mockResolvedValue({ ...result, projectId: 'someone-else' });
    await expect(service.execute('owner', 'session', 'mv_run_status', { runId: 'run' })).rejects.toMatchObject({ code: 'MV_RUN_SCOPE_INVALID' });
  });

  it('keeps import and repeated inspection compact while retaining exact master facts and an explicit detail route', async () => {
    const { service, music, media } = setup();
    const imported = await service.execute('owner', 'session', 'mv_music_import', { songId: '123', title: 'Song', durationMs: 217574 });
    const inspected = await service.execute('owner', 'session', 'mv_audio_inspect', { assetId: 'master' });
    const { peaks: _peaks, ...facts } = probe;
    for (const result of [imported, inspected]) {
      expect(result).toMatchObject({ ...facts, waveform: { sampleCount: 1200, availableVia: { tool: 'mv_audio_inspect', arguments: { assetId: 'master', view: 'waveform' } } } });
      expect(result).not.toHaveProperty('peaks');
      expect(JSON.stringify(result).length).toBeLessThan(500);
    }
    expect(imported).toHaveProperty('assetId', 'master');
    expect(music.import).toHaveBeenCalledWith('owner', 'project', '123', 'Song', 217574);
    expect(media.inspect).toHaveBeenCalledWith('owner', 'master');
  });

  it('returns measured analysis counts by default and every original signal sample on explicit request', async () => {
    const { prisma, music, media } = setup();
    const analysis = { assetId: 'master', sourceHash: 'real-hash', durationMs: 217574, audioPerceived: false, semanticAnalysis: false, beatGridVerified: false, lipSyncVerified: false, reused: true, limitations: ['Signals are not verified music semantics'], signal: { method: 'pcm_rms_energy.v1', sampleRate: 16000, envelope: Array.from({ length: 218 }, (_, i) => ({ startMs: i * 1000, rmsDbFS: -i / 10 })), attackCandidates: [{ timeMs: 1032, riseDb: 3 }], energyChanges: [{ timeMs: 11000, changeDb: 5 }] } };
    const listening = { analyze: vi.fn().mockResolvedValue(structuredClone(analysis)) };
    const service = new MvToolsService(prisma as never, {} as never, music as never, media as never, {} as never, listening as never);
    const summary = await service.execute('owner', 'session', 'mv_music_analyze', { assetId: 'master' });
    expect(summary).toMatchObject({ assetId: 'master', sourceHash: 'real-hash', durationMs: 217574, semanticAnalysis: false, beatGridVerified: false, signal: { envelopeSampleCount: 218, attackCandidateCount: 1, energyChangeCount: 1 }, detailAccess: { tool: 'mv_music_analyze', arguments: { assetId: 'master', view: 'signal' } } });
    expect(summary).not.toHaveProperty('signal.envelope');
    expect(JSON.stringify(summary).length).toBeLessThan(800);
    expect(await service.execute('owner', 'session', 'mv_music_analyze', { assetId: 'master', view: 'signal' })).toEqual(analysis);
    prisma.agentSession.findFirst.mockResolvedValue(null as never);
    await expect(service.execute('other-owner', 'session', 'mv_music_analyze', { assetId: 'master', view: 'signal' })).rejects.toMatchObject({ code: 'AGENT_SESSION_NOT_FOUND' });
    expect(listening.analyze).toHaveBeenCalledTimes(2);
  });

  it('returns every original waveform sample unchanged when explicitly requested, even after summary reads', async () => {
    const { service, media } = setup();
    await service.execute('owner', 'session', 'mv_audio_inspect', { assetId: 'master' });
    const detailed = await service.execute('owner', 'session', 'mv_audio_inspect', { assetId: 'master', view: 'waveform' });
    expect(detailed).toEqual(probe);
    expect(media.inspect).toHaveBeenCalledTimes(2);
    expect(mvToolSchemas.mv_audio_inspect.parse({ assetId: 'master' }).view).toBe('summary');
  });

  it('keeps session authorization ahead of both summary and waveform reads', async () => {
    const { service, prisma, media } = setup();
    prisma.agentSession.findFirst.mockResolvedValue(null as never);
    for (const view of ['summary', 'waveform']) {
      await expect(service.execute('other-owner', 'session', 'mv_audio_inspect', { assetId: 'master', view })).rejects.toMatchObject({ code: 'AGENT_SESSION_NOT_FOUND' });
    }
    expect(media.inspect).not.toHaveBeenCalled();
  });
});
