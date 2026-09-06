import { describe, expect, it, vi } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { canvasGraphSchema } from '@uvb/contracts';
import { mediaCommand } from '../src/assets/media-processing.service.js';
import { MvMusicAnalysisService } from '../src/mv/mv-music-analysis.service.js';
import { measureAudioSignal } from '../src/mv/audio-signal-analysis.js';

function pcm(seconds: number, amplitude: (t: number) => number) {
  const samples = Buffer.alloc(seconds * 16000 * 4);
  for (let i = 0; i < samples.length / 4; i++) samples.writeFloatLE(amplitude(i / 16000) * Math.sin(2 * Math.PI * 400 * i / 16000), i * 4);
  return samples;
}

describe('actual master signal evidence', () => {
  it('retains this session master evidence after reference-only compilation without adopting another session track', async () => {
    const analysis = {
      schemaVersion: 'mv-audio-signal.v1', sessionId: 's', assetId: 'song', sourceHash: 'hash', durationMs: 1000,
      analyzedAt: '2026-09-06T00:00:00Z', audioPerceived: false, semanticAnalysis: false, beatGridVerified: false, lipSyncVerified: false,
      signal: measureAudioSignal(pcm(1, () => 0.5), 16000, 1000), limitations: ['signal only'],
    };
    const graph = canvasGraphSchema.parse({ nodes: [{ id: 'portrait', name: 'portrait', type: 'asset.reference', position: { x: 0, y: 0 }, config: { assetIds: ['portrait'] } }], edges: [], viewport: { x: 0, y: 0, zoom: 1 } });
    const session = { status: 'RUNNING', directorThreadId: 'director', lease: 2, canvas: { graph } };
    const song = { id: 'song', kind: 'AUDIO', status: 'READY', deletedAt: null as Date | null, metadata: { mediaProbe: { sourceHash: 'hash', durationMs: 1000 } } };
    const other = { ...song, id: 'other' };
    const prisma = {
      agentSession: { findFirst: vi.fn().mockResolvedValue(session) },
      asset: {
        findFirst: vi.fn().mockResolvedValue(song),
        findMany: vi.fn(async ({ where }: { where: { id: { in: string[] }; kind: string; status?: string; deletedAt?: null } }) => [song, other].filter(asset => where.id.in.includes(asset.id) && asset.kind === where.kind && (!where.status || asset.status === where.status) && (where.deletedAt !== null || asset.deletedAt === null))),
      },
      auditLog: { findMany: vi.fn().mockResolvedValue([{ data: { ...analysis, sessionId: 'other-session', assetId: 'other' } }, { data: analysis }]), create: vi.fn() },
    };
    const assets = { materializeReadyAssets: vi.fn() };
    const media = { inspect: vi.fn().mockResolvedValue({ sourceHash: 'hash', durationMs: 1000 }) };
    const service = new MvMusicAnalysisService(prisma as never, assets as never, media as never);
    expect(await service.latest('u', 's')).toEqual(analysis);
    expect(await service.analyze('u', 's', 'song')).toMatchObject({ ...analysis, reused: true });
    expect(assets.materializeReadyAssets).not.toHaveBeenCalled();
    await expect(service.analyze('u', 's', 'other')).rejects.toMatchObject({ code: 'MV_AUDIO_SCOPE_INVALID' });
    song.metadata.mediaProbe.sourceHash = 'changed';
    expect(await service.latest('u', 's')).toBeNull();
    song.metadata.mediaProbe.sourceHash = 'hash';
    song.deletedAt = new Date();
    expect(await service.latest('u', 's')).toBeNull();
    song.deletedAt = null;
    // Binding a different audio source takes precedence over the old session evidence.
    session.canvas.graph.nodes[0] = { ...graph.nodes[0]!, config: { assetIds: ['other'] } } as typeof graph.nodes[number];
    expect(await service.latest('u', 's', 'song')).toBeNull();
    expect(await service.latest('u', 's')).toMatchObject({ assetId: 'other' });
    other.deletedAt = new Date();
    expect(await service.latest('u', 's')).toBeNull();
    expect(prisma.asset.findMany.mock.calls.every(([query]) => (query.where as { userId?: string }).userId === 'u')).toBe(true);
  });

  it('binds an explicitly reused empty-canvas cache to the current session without re-decoding', async () => {
    const analysis = { schemaVersion: 'mv-audio-signal.v1', sessionId: 'old-session', assetId: 'song', sourceHash: 'hash', durationMs: 1000, analyzedAt: '2026-09-06T00:00:00Z', audioPerceived: false, semanticAnalysis: false, beatGridVerified: false, lipSyncVerified: false, signal: measureAudioSignal(pcm(1, () => 0.5), 16000, 1000), limitations: ['signal only'] };
    const graph = canvasGraphSchema.parse({ nodes: [], edges: [], viewport: { x: 0, y: 0, zoom: 1 } });
    const prisma = {
      agentSession: { findFirst: vi.fn().mockResolvedValue({ status: 'RUNNING', directorThreadId: 'director', lease: 2, canvas: { graph } }) },
      asset: { findFirst: vi.fn().mockResolvedValue({ id: 'song' }), findMany: vi.fn().mockResolvedValue([{ id: 'song', metadata: { mediaProbe: { sourceHash: 'hash', durationMs: 1000 } } }]) },
      auditLog: { findMany: vi.fn().mockResolvedValue([{ data: analysis }]), create: vi.fn() },
    };
    const assets = { materializeReadyAssets: vi.fn() };
    const service = new MvMusicAnalysisService(prisma as never, assets as never, { inspect: vi.fn().mockResolvedValue({ sourceHash: 'hash', durationMs: 1000 }) } as never);
    expect(await service.latest('u', 's')).toBeNull();
    expect(await service.analyze('u', 's', 'song')).toMatchObject({ sessionId: 's', reused: true, analyzedAt: analysis.analyzedAt });
    expect(prisma.auditLog.create).toHaveBeenCalledWith({ data: { userId: 'u', action: 'MV_MUSIC_ANALYSIS', entityType: 'Asset', entityId: 'song', data: { ...analysis, sessionId: 's' } } });
    expect(assets.materializeReadyAssets).not.toHaveBeenCalled();
  });
  it('measures RMS for a known tone without inventing beats or semantics', () => {
    const result = measureAudioSignal(pcm(3, () => 0.5), 16000, 3000);
    expect(result.envelope).toHaveLength(3);
    expect(result.envelope[0]!.rmsDbFS).toBeCloseTo(-9, 1);
    expect(result.attackCandidates).toEqual([]);
    expect(result.energyChanges).toEqual([]);
    expect(result).not.toHaveProperty('bpm');
    expect(result).not.toHaveProperty('sections');
  });

  it('locates synthetic energy attacks within a frame and keeps silent input empty', () => {
    const result = measureAudioSignal(pcm(6, t => t >= 2 && t < 4 ? 0.8 : 0.01), 16000, 6000);
    expect(result.attackCandidates.some(point => Math.abs(point.timeMs - 2000) <= 20)).toBe(true);
    expect(result.energyChanges.some(point => point.changeDb > 20)).toBe(true);
    const silent = measureAudioSignal(pcm(4, () => 0), 16000, 4000);
    expect(silent.attackCandidates).toEqual([]);
    expect(silent.energyChanges).toEqual([]);
    expect(silent.envelope.every(point => point.rmsDbFS === -100)).toBe(true);
  });

  it('rejects corrupted or mismatched PCM instead of saving plausible timestamps', () => {
    expect(() => measureAudioSignal(pcm(1, () => 1), 16000, 2000)).toThrow('duration');
    const invalid = pcm(1, () => 1); invalid.writeFloatLE(NaN, 0);
    expect(() => measureAudioSignal(invalid, 16000, 1000)).toThrow('Non-finite');
    expect(() => measureAudioSignal(Buffer.alloc(5), 16000, 1000)).toThrow('Invalid');
  });

  it.each(['success', 'empty', 'stale', 'removed'] as const)('decodes a real media file and handles %s without a model call', async mode => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'uvb-music-test-'));
    try {
      const source = path.join(directory, 'master.wav');
      await mediaCommand('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', source]);
      const graph = canvasGraphSchema.parse({ nodes: [{ id: 'master', name: 'master', type: 'asset.reference', position: { x: 0, y: 0 }, config: { assetIds: ['song'] } }], edges: [], viewport: { x: 0, y: 0, zoom: 1 } });
      const session = { status: 'RUNNING', directorThreadId: 'director', lease: 2, canvas: { graph: mode === 'empty' ? { ...graph, nodes: [] } : graph } };
      let calls = 0;
      const prisma = {
        agentSession: { findFirst: vi.fn(async () => { calls++; return calls === 3 && mode === 'stale' ? { ...session, lease: 3 } : calls === 3 && mode === 'removed' ? { ...session, canvas: { graph: { ...graph, nodes: [] } } } : session; }) },
        asset: { findFirst: vi.fn().mockResolvedValue({ id: 'song' }), findMany: vi.fn().mockResolvedValue([{ id: 'song', metadata: { mediaProbe: { sourceHash: 'hash', durationMs: 1000 } } }]) },
        auditLog: { findMany: vi.fn().mockResolvedValue([]), create: vi.fn().mockResolvedValue({}) },
      };
      const assets = { materializeReadyAssets: vi.fn().mockResolvedValue([{ filePath: source }]) };
      const media = { inspect: vi.fn().mockResolvedValue({ sourceHash: 'hash', durationMs: 1000 }) };
      const service = new MvMusicAnalysisService(prisma as never, assets as never, media as never);
      if (mode === 'success' || mode === 'empty') {
        const result = await service.analyze('u', 's', 'song');
        expect(result).toMatchObject({ schemaVersion: 'mv-audio-signal.v1', assetId: 'song', sourceHash: 'hash', audioPerceived: false, semanticAnalysis: false, beatGridVerified: false, lipSyncVerified: false, signal: { decodedDurationMs: 1000 } });
        expect(prisma.auditLog.create).toHaveBeenCalledOnce();
        const saved = prisma.auditLog.create.mock.calls[0]![0].data.data;
        expect(saved.signal.envelope[0].rmsDbFS).toBeLessThan(-10);
        prisma.auditLog.findMany.mockResolvedValue([{ data: saved }]);
        const cached = await service.analyze('u', 's', 'song');
        expect(cached).toMatchObject({ reused: true });
        expect(assets.materializeReadyAssets).toHaveBeenCalledOnce();
        prisma.asset.findMany.mockResolvedValue([{ id: 'song', metadata: { mediaProbe: { sourceHash: 'changed', durationMs: 1000 } } }]);
        expect(await service.latest('u', 's')).toBeNull();
      } else {
        await expect(service.analyze('u', 's', 'song')).rejects.toMatchObject({ code: 'MV_ANALYSIS_STALE' });
        expect(prisma.auditLog.create).not.toHaveBeenCalled();
      }
      if (mode !== 'empty') await expect(service.analyze('u', 's', 'other-song')).rejects.toMatchObject({ code: 'MV_AUDIO_SCOPE_INVALID' });
      else {
        prisma.asset.findFirst.mockResolvedValue(null);
        await expect(service.analyze('u', 's', 'foreign-song')).rejects.toMatchObject({ code: 'AUDIO_NOT_FOUND' });
      }
    } finally { await fs.rm(directory, { recursive: true, force: true }); }
  });
});
