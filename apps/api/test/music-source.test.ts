import { afterEach, describe, expect, it, vi } from 'vitest';
import { MusicSourceService } from '../src/assets/music-source.service.js';

function wav() {
  const data = Buffer.alloc(44 + 16000);
  data.write('RIFF'); data.writeUInt32LE(data.length - 8, 4); data.write('WAVEfmt ', 8); data.writeUInt32LE(16, 16);
  data.writeUInt16LE(1, 20); data.writeUInt16LE(1, 22); data.writeUInt32LE(8000, 24); data.writeUInt32LE(16000, 28);
  data.writeUInt16LE(2, 32); data.writeUInt16LE(16, 34); data.write('data', 36); data.writeUInt32LE(16000, 40);
  return data;
}

describe('complete music audio import', () => {
  afterEach(() => { vi.unstubAllGlobals(); });
  function setup(durationMs = 30_000) {
    const saved: Array<{ id: string; metadata: unknown; originalName: string }> = [];
    const update = vi.fn();
    const prisma = { project: { findFirst: async () => ({ id: 'project' }) }, asset: {
      findMany: async () => saved,
      findFirst: vi.fn(async () => null), update,
    } };
    const assets = { storeGeneratedFile: vi.fn(async (input: { metadata: object; name: string }) => {
      const asset = { id: 'audio', metadata: { ...input.metadata, mediaProbe: { durationMs } }, originalName: input.name }; saved.push(asset); return asset;
    }), createAccessUrl: async () => ({ url: '/audio' }) };
    const media = { inspect: vi.fn(async () => ({ durationMs, sourceHash: 'hash', peaks: [0.2] })) };
    const service = new MusicSourceService(prisma as never, assets as never, media as never);
    const fetchMock = vi.fn(async () => new Response(wav(), { headers: { 'content-type': 'audio/wav' } }));
    vi.stubGlobal('fetch', fetchMock);
    return { service, assets, media, fetchMock, update, prisma };
  }

  it('validates the actual audio format, persists source attribution and shares repeated URL downloads', async () => {
    const { service, assets, fetchMock } = setup();
    const [one, two] = await Promise.all([
      service.importUrl('user', 'project', 'https://example.test/song.wav', '测试歌手 - 测试歌曲', 30_000),
      service.importUrl('user', 'project', 'https://example.test/song.wav', '测试歌手 - 测试歌曲', 30_000),
    ]);
    expect(one.assetId).toBe(two.assetId); expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(assets.storeGeneratedFile).toHaveBeenCalledWith(expect.objectContaining({ mimeType: 'audio/wav', sourceType: 'UPLOAD', metadata: { musicSource: expect.objectContaining({ sourceUrl: 'https://example.test/song.wav', expectedDurationMs: 30_000 }) } }));
    expect(await service.importUrl('user', 'project', 'https://example.test/song.wav', '测试歌手 - 测试歌曲', 30_000)).toMatchObject({ assetId: 'audio' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('rejects HTML downloads and preview-duration audio instead of claiming a full recording', async () => {
    const { service, fetchMock, assets, update } = setup(5000);
    fetchMock.mockResolvedValueOnce(new Response('<html>login</html>', { headers: { 'content-type': 'audio/mpeg' } }));
    await expect(service.importUrl('user', 'project', 'https://example.test/login', '测试', 30_000)).rejects.toMatchObject({ code: 'MUSIC_AUDIO_UNAVAILABLE' });
    expect(assets.storeGeneratedFile).not.toHaveBeenCalled();
    await expect(service.importUrl('user', 'project', 'https://example.test/preview', '测试', 30_000)).rejects.toMatchObject({ code: 'MUSIC_VERSION_MISMATCH' });
    expect(update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: 'FAILED' }) }));
  });

  it('does not request non-HTTP URLs, and rejects unknown or foreign library assets', async () => {
    const { service, fetchMock, media, prisma } = setup();
    await expect(service.importUrl('user', 'project', 'file:///secret', '测试', 30_000)).rejects.toMatchObject({ code: 'MUSIC_SOURCE_INVALID' });
    expect(fetchMock).not.toHaveBeenCalled();
    await expect(service.reference('user', 'foreign', 30_000)).rejects.toMatchObject({ code: 'AUDIO_NOT_FOUND' });
    expect(prisma.asset.findFirst).toHaveBeenCalledWith({ where: { id: 'foreign', userId: 'user', kind: 'AUDIO', status: 'READY', deletedAt: null } });
    expect(media.inspect).not.toHaveBeenCalled();
  });

  it('does not leave an undecodable recording marked ready for later reuse', async () => {
    const { service, media, update } = setup();
    media.inspect.mockRejectedValueOnce(new Error('decode failed'));
    await expect(service.importUrl('user', 'project', 'https://example.test/broken.wav', '测试', 30_000)).rejects.toThrow('decode failed');
    expect(update).toHaveBeenCalledWith({ where: { id: 'audio' }, data: { status: 'FAILED', failureReason: 'decode failed' } });
  });
});
