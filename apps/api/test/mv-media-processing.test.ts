import { describe, expect, it } from 'vitest';
import { mkdtemp, rm, copyFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { canvasGraphSchema } from '@uvb/contracts';
import { MediaProcessingService, mediaCommand } from '../src/assets/media-processing.service.js';
import { mvReviewHash } from '../src/projects/canvas.service.js';

describe('MV media invariants', () => {
  it('extracts actual first, requested and cut-tail frames and shares concurrent cached extraction', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'uvb-frame-test-'));
    try {
      const sourcePath = path.join(directory, 'take.mp4');
      await mediaCommand('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=64x64:rate=10:duration=2', '-c:v', 'libx264', sourcePath]);
      const cached = new Map<string, { id: string }>();
      const prisma = { project: { findFirst: async () => ({ id: 'project' }) }, asset: { findFirst: async ({ where }: { where: { originalName?: string } }) => where.originalName ? cached.get(where.originalName) ?? null : { id: 'take' } } };
      let writes = 0;
      const assets = { materializeReadyAssets: async () => [{ filePath: sourcePath }], storeGeneratedFile: async ({ filePath, name }: { filePath: string; name: string }) => {
        const probe = JSON.parse((await mediaCommand('ffprobe', ['-v', 'error', '-show_streams', '-of', 'json', filePath])).stdout);
        expect(probe.streams[0]).toMatchObject({ codec_name: 'png', width: 64, height: 64 });
        const asset = { id: `frame-${++writes}` }; cached.set(name, asset); return asset;
      } };
      const service = new MediaProcessingService(prisma as never, assets as never);
      expect((await service.extractVideoFrame('user', 'project', 'take', { position: 'first' })).frame).toMatchObject({ frameIndex: 0, timeMs: 0 });
      const tails = await Promise.all([0, 1].map(() => service.extractVideoFrame('user', 'project', 'take', { position: 'last', timeMs: 1000 })));
      expect(tails[0]!.frame).toMatchObject({ frameIndex: 9, timeMs: 900 });
      expect(tails[0]!.asset.id).toBe(tails[1]!.asset.id);
      expect((await service.extractVideoFrame('user', 'project', 'take', { position: 'at', timeMs: 950 })).frame).toMatchObject({ frameIndex: 10, timeMs: 1000 });
      expect((await service.extractVideoFrame('user', 'project', 'take', { position: 'last' })).frame).toMatchObject({ frameIndex: 19, timeMs: 1900 });
      expect(writes).toBe(4);
      await expect(service.extractVideoFrame('user', 'project', 'take', { position: 'at', timeMs: 2000 })).rejects.toMatchObject({ code: 'VIDEO_FRAME_RANGE_INVALID' });
    } finally { await rm(directory, { recursive: true, force: true }); }
  });
  it('invalidates review on upstream identity and prompt changes, but preserves layout edits', () => {
    const graph = canvasGraphSchema.parse({ nodes: [
      { id: 'cast', type: 'asset.reference', name: 'cast', position: { x: 0, y: 0 }, config: { assetIds: ['person-a'] } },
      { id: 'shot', type: 'generate.video', name: 'shot', position: { x: 100, y: 0 }, config: { provider: 'autodl', prompt: 'walk' } },
    ], edges: [{ id: 'e', source: 'cast', target: 'shot' }], viewport: { x: 0, y: 0, zoom: 1 } });
    const hash = mvReviewHash(graph, 'shot', {}, {});
    graph.nodes[0]!.position.x = 900;
    expect(mvReviewHash(graph, 'shot', {}, {})).toBe(hash);
    const cast = graph.nodes[0]!;
    if (cast.type === 'asset.reference') cast.config.assetIds = ['person-b'];
    expect(mvReviewHash(graph, 'shot', {}, {})).not.toBe(hash);
  });
  it('cuts a measured two-second WAV, caches it, and rejects out-of-range or replaced masters', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'uvb-media-test-'));
    try {
      const sourcePath = path.join(directory, 'master.wav');
      await mediaCommand('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=4', sourcePath]);
      const source = { id: 'song', kind: 'AUDIO', metadata: null };
      let cached: unknown = null;
      const prisma = { project: { findFirst: async () => ({ id: 'project' }) }, asset: {
        findFirst: async ({ where }: { where: { originalName?: string } }) => where.originalName ? cached : source,
        update: async ({ data }: { data: { metadata: never } }) => { source.metadata = data.metadata; },
      } };
      const assets = { materializeReadyAssets: async () => [{ id: 'song', filePath: sourcePath }], storeGeneratedFile: async ({ filePath }: { filePath: string }) => {
        await copyFile(filePath, path.join(directory, 'slice.wav')); cached = { id: 'slice' }; return cached;
      } };
      const service = new MediaProcessingService(prisma as never, assets as never);
      const probe = await service.inspect('user', 'song');
      expect(probe.durationMs).toBe(4000);
      expect(probe.peaks.some((peak) => peak > 0)).toBe(true);
      const spec = { assetId: 'song', startMs: 1000, endMs: 3000, sourceHash: probe.sourceHash };
      expect((await service.slice('user', 'project', spec)).asset.id).toBe('slice');
      expect((await service.slice('user', 'project', spec)).asset.id).toBe('slice');
      const output = JSON.parse((await mediaCommand('ffprobe', ['-v', 'error', '-show_format', '-of', 'json', path.join(directory, 'slice.wav')])).stdout);
      expect(Number(output.format.duration)).toBe(2);
      await expect(service.slice('user', 'project', { ...spec, endMs: 5000 })).rejects.toMatchObject({ code: 'AUDIO_RANGE_INVALID' });
      await expect(service.slice('user', 'project', { ...spec, sourceHash: 'different' })).rejects.toMatchObject({ code: 'AUDIO_VERSION_CHANGED' });
    } finally { await rm(directory, { recursive: true, force: true }); }
  });
  it('exports reviewed ranges from one reusable take against the measured master and blocks stale approval', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'uvb-export-test-'));
    try {
      const audioPath = path.join(directory, 'master.wav');
      const videoPath = path.join(directory, 'take.mp4');
      await mediaCommand('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=4.1', audioPath]);
      await mediaCommand('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=red:size=320x180:rate=24:duration=4.5', '-c:v', 'libx264', videoPath]);
      const graph = canvasGraphSchema.parse({ nodes: [0, 1].map((i) => ({ id: `shot-${i}`, name: `shot-${i}`, type: 'generate.video', position: { x: 0, y: 0 }, selectedOutputAssetId: 'take', config: { provider: 'autodl', prompt: 'red', durationSeconds: 5, editMapping: { timelineStartMs: i * 2050, timelineEndMs: (i + 1) * 2050, sourceStartMs: 100 + i * 2050, sourceEndMs: 100 + (i + 1) * 2050 } } })), edges: [], viewport: { x: 0, y: 0, zoom: 1 } });
      for (const node of graph.nodes) node.mediaReview = { assetId: 'take', status: 'accepted', graphHash: mvReviewHash(graph, node.id, {}, {}), findings: [], note: '' };
      const prisma = {
        canvas: { findFirst: async () => ({ graph, projectId: 'project', name: 'MV', revision: 1, productionContext: {} }) },
        project: { findUniqueOrThrow: async () => ({ productionContext: { mvExecution: { enabled: true, maxVideoSeconds: 700, maxImageCount: 65 } } }) },
        asset: { findFirst: async () => ({ id: 'song', metadata: {} }), update: async () => ({}) },
      };
      const assets = {
        materializeReadyAssets: async (_user: string, ids: string[]) => [...new Set(ids)].map((id) => ({ id, filePath: id === 'song' ? audioPath : videoPath })),
        storeGeneratedFile: async ({ filePath }: { filePath: string }) => { await copyFile(filePath, path.join(directory, 'final.mp4')); return { id: 'exported' }; },
        createAccessUrl: async () => ({ url: 'https://example.test/final.mp4' }),
      };
      const service = new MediaProcessingService(prisma as never, assets as never);
      expect((await service.exportMv('user', 'canvas', 'song')).assetId).toBe('exported');
      const final = JSON.parse((await mediaCommand('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', path.join(directory, 'final.mp4')])).stdout);
      expect(Math.abs(Number(final.format.duration) - 4.1)).toBeLessThan(0.1);
      expect(final.streams.find((stream: { codec_type: string }) => stream.codec_type === 'video')).toMatchObject({ width: 1344, height: 768 });
      const audio = final.streams.find((stream: { codec_type: string }) => stream.codec_type === 'audio');
      expect(audio).toMatchObject({ codec_name: 'aac', sample_rate: '48000' });
      expect(Math.abs(Number(audio.duration) - 4.1)).toBeLessThan(0.05);
      const second = graph.nodes[1]!;
      if (second.type !== 'generate.video') throw new Error('Expected a video shot');
      const mapping = { ...second.config.editMapping! };
      // The nominal request is 5 seconds; the actual returned take is 4.5.
      // This mapping fits the request but must fail against measured footage.
      second.config.editMapping = { ...mapping, sourceStartMs: 2600, sourceEndMs: 4650 };
      second.mediaReview!.graphHash = mvReviewHash(graph, second.id, {}, {});
      await expect(service.exportMv('user', 'canvas', 'song')).rejects.toMatchObject({ code: 'MV_SOURCE_RANGE_INVALID' });
      second.config.editMapping = { ...mapping, timelineEndMs: 3950, sourceEndMs: 4050 };
      second.mediaReview!.graphHash = mvReviewHash(graph, second.id, {}, {});
      await expect(service.exportMv('user', 'canvas', 'song')).rejects.toMatchObject({ code: 'MV_DURATION_MISMATCH' });
      second.config.editMapping = mapping;
      second.mediaReview!.graphHash = mvReviewHash(graph, second.id, {}, {});
      const first = graph.nodes[0]!;
      if (first.type === 'generate.video') first.config.prompt = 'changed';
      await expect(service.exportMv('user', 'canvas', 'song')).rejects.toMatchObject({ code: 'MV_REVIEW_STALE' });
    } finally { await rm(directory, { recursive: true, force: true }); }
  }, 20_000);
});
