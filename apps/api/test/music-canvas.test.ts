import { afterEach, describe, expect, it, vi } from 'vitest';
import { MusicCanvasService } from '../src/canvas-agent/music-canvas.service.js';
import type { CanvasAgentToolContext } from '../src/canvas-agent/canvas-agent-tools.service.js';
import { canvasDatabase } from './helpers/canvas-database.js';

const song = { source: 'LRCLIB', recordId: 42, title: '测试歌曲', artist: '测试歌手', album: '测试专辑', durationSeconds: 30,
  instrumental: false, hasLyrics: true, hasTimedLyrics: true, sourceUrl: 'https://lrclib.net/api/get/42', plainLyrics: '原创测试文字', syncedLyrics: '[00:01.00]原创测试文字', timing: 'recording-specific-lyric-timestamps', note: '' };
const candidate = { provider: 'netease', id: '12', title: song.title, artist: song.artist, durationMs: 30_000 };

describe('song materials on the canvas', () => {
  let db: Awaited<ReturnType<typeof canvasDatabase>>;
  afterEach(async () => { await db?.close(); });
  async function setup() {
    db = await canvasDatabase();
    const session = await db.prisma.canvasAgentSession.create({ data: { userId: db.userId, canvasId: db.canvasId, status: 'RUNNING', brain: {}, selection: [] } });
    const context: CanvasAgentToolContext = { userId: db.userId, projectId: db.projectId, canvasId: db.canvasId, sessionId: session.id, epoch: session.epoch, threadId: 'root', callId: 'lyrics', selectedNodeIds: [], supportsVision: false };
    const lookup = { lyrics: vi.fn().mockResolvedValue(song) };
    const audio = { search: vi.fn().mockResolvedValue([]), import: vi.fn(), importUrl: vi.fn(), reference: vi.fn(async (_user, assetId: string) => ({ assetId })) };
    const service = new MusicCanvasService(db.prisma, db.service, lookup as never, audio as never);
    const graph = async () => (await db.service.getById(db.userId, db.projectId, db.canvasId)).graph;
    const asset = async (id = 'audio', name = '原曲.wav') => db.prisma.asset.create({ data: { id, userId: db.userId, kind: 'AUDIO', status: 'READY', originalName: name, mimeType: 'audio/wav', size: 1000, r2Key: id } });
    return { service, lookup, audio, context, graph, asset };
  }

  it('persists lyrics with provenance, audio references and a group in one revision', async () => {
    const { service, audio, context, graph, asset, lookup } = await setup();
    await asset(); audio.search.mockResolvedValue([candidate]); audio.import.mockResolvedValue({ assetId: 'audio' });
    const result = await service.add({ recordId: 42 }, context);
    const value = await graph();
    expect(result.changeSet.revision).toBe(1);
    expect(value.nodes).toHaveLength(2); expect(value.groups).toHaveLength(1);
    expect(value.nodes.find(node => node.id === result.nodes.lyrics)?.config).toMatchObject({ text: expect.stringContaining(song.syncedLyrics) });
    expect(value.nodes.find(node => node.id === result.nodes.lyrics)?.config).toMatchObject({ text: expect.stringContaining(song.sourceUrl) });
    expect(value.nodes.find(node => node.id === result.nodes.audio)?.config).toMatchObject({ assetIds: ['audio'], mediaRole: 'master-audio' });
    expect(await db.prisma.assetReference.count({ where: { canvasId: db.canvasId, assetId: 'audio' } })).toBe(1);
    lookup.lyrics.mockRejectedValue(new Error('provider went offline'));
    const replay = await service.add({ recordId: 42 }, context);
    expect(replay).toEqual(result); expect(audio.import).toHaveBeenCalledTimes(1);
  });

  it('leaves an honest empty audio node, then fills it without replacing edited lyrics or moving nodes', async () => {
    const { service, audio, context, graph, asset } = await setup();
    const first = await service.add({ recordId: 42 }, context);
    expect((await graph()).nodes.find(node => node.id === first.nodes.audio)?.config).toMatchObject({ assetIds: [], content: { template: expect.stringContaining('音频待导入') } });
    await db.service.applyOperations(db.userId, db.projectId, db.canvasId, { requestId: 'human-edit', baseRevision: 1, operations: [
      { type: 'node.update', nodeId: first.nodes.lyrics, name: '我的歌词注释', content: [{ type: 'text', text: '保留人工修改' }], position: { x: 800, y: 900 } },
    ] }, context);
    const editedLyrics = (await graph()).nodes.find(node => node.id === first.nodes.lyrics);
    await asset();
    await service.add({ recordId: 42, audioAssetId: 'audio' }, { ...context, callId: 'fill' });
    const current = await graph();
    expect(current.nodes).toHaveLength(2); expect(current.groups).toHaveLength(1);
    expect(current.nodes.find(node => node.id === first.nodes.lyrics)).toEqual(editedLyrics);
    expect(current.nodes.find(node => node.id === first.nodes.audio)?.config).toMatchObject({ assetIds: ['audio'] });
    await service.add({ recordId: 42 }, { ...context, callId: 'read-again', threadId: 'child' });
    expect(await graph()).toEqual(current); expect(audio.reference).toHaveBeenCalledTimes(1);
  });

  it('shares stable node identities between concurrent collaborators', async () => {
    const { service, context, graph } = await setup();
    const [one, two] = await Promise.all([
      service.add({ recordId: 42 }, { ...context, callId: 'one' }),
      service.add({ recordId: 42 }, { ...context, callId: 'two', threadId: 'child' }),
    ]);
    expect(one.nodes).toEqual(two.nodes);
    expect((await graph()).nodes).toHaveLength(2); expect((await graph()).groups).toHaveLength(1);
  });

  it.each(['WAITING', 'STOPPED'] as const)('blocks materialization when the team is %s, including a late download', async status => {
    const { service, context, audio, graph } = await setup();
    audio.search.mockImplementationOnce(async () => {
      await db.prisma.canvasAgentSession.update({ where: { id: context.sessionId }, data: { status } });
      return [];
    });
    await expect(service.add({ recordId: 42 }, context)).rejects.toMatchObject({ code: 'CANVAS_AGENT_PAUSED' });
    expect((await graph()).nodes).toHaveLength(0);
    await expect(service.add({ recordId: 42 }, context)).rejects.toMatchObject({ code: 'CANVAS_AGENT_PAUSED' });
    expect(audio.search).toHaveBeenCalledTimes(1);
  });

  it('does not import ambiguous recordings, other artists or a preview-length match', async () => {
    const { service, context, audio, graph } = await setup();
    audio.search.mockResolvedValue([candidate, { ...candidate, id: 'duplicate' }, { ...candidate, artist: '另一歌手' }, { ...candidate, durationMs: 5000 }]);
    await service.add({ recordId: 42 }, context);
    expect(audio.import).not.toHaveBeenCalled();
    expect((await graph()).nodes.find(node => node.type === 'asset.reference')?.config).toMatchObject({ assetIds: [] });
  });

  it('preserves lyrics when the audio provider fails, and propagates missing-lyrics failures without an empty group', async () => {
    const { service, context, audio, graph, lookup } = await setup();
    audio.search.mockRejectedValue(new Error('offline'));
    await service.add({ recordId: 42 }, context);
    expect((await graph()).nodes).toHaveLength(2);
    const before = await graph(); lookup.lyrics.mockRejectedValue(new Error('lyrics offline'));
    await expect(service.add({ recordId: 43 }, { ...context, callId: 'another-song' })).rejects.toThrow('lyrics offline');
    expect(await graph()).toEqual(before);
  });
});
