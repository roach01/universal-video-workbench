import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MusicLookupService, songSearchSchema } from '../src/canvas-agent/music-lookup.service.js';

// Invented text: tests never depend on a copyrighted lyric or a live provider.
const track = { id: 42, trackName: '测试歌曲', artistName: '测试歌手', albumName: '测试专辑', duration: 182,
  instrumental: false, plainLyrics: '示例歌词', syncedLyrics: '[00:01.00]示例歌词' };
const response = (data: unknown, status = 200, headers?: HeadersInit) => new Response(JSON.stringify(data), { status, ...(headers ? { headers } : {}) });

describe('LRCLIB music lookup', () => {
  const fetchMock = vi.fn<typeof fetch>();
  beforeEach(() => { vi.useFakeTimers(); fetchMock.mockReset(); vi.stubGlobal('fetch', fetchMock); });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  it('uses known title/artist/album instead of a broad query and returns metadata without lyrics', async () => {
    fetchMock.mockResolvedValue(response([track]));
    const result = await new MusicLookupService().search({ query: 'ignored', title: '测试 & 歌曲', artist: '歌手/合唱', album: '专辑' });
    const url = new URL(String(fetchMock.mock.calls[0]![0]));
    expect(Object.fromEntries(url.searchParams)).toEqual({ track_name: '测试 & 歌曲', artist_name: '歌手/合唱', album_name: '专辑' });
    expect(fetchMock.mock.calls[0]![1]?.headers).toMatchObject({ 'User-Agent': expect.stringContaining('UniversalVideoWorkbench/') });
    expect(result.matches).toEqual([expect.objectContaining({ recordId: 42, title: '测试歌曲', durationSeconds: 182, hasLyrics: true, hasTimedLyrics: true, sourceUrl: 'https://lrclib.net/api/get/42' })]);
    expect(result.matches[0]).not.toHaveProperty('plainLyrics');
    expect(JSON.stringify(result)).not.toContain('示例歌词');
  });

  it('deduplicates simultaneous lookups, caches results and spaces different requests', async () => {
    fetchMock.mockImplementation(async () => response([track]));
    const service = new MusicLookupService();
    const [first, same] = await Promise.all([service.search({ query: '测试' }), service.search({ query: '测试' })]);
    expect(first).toEqual(same);
    await service.search({ query: '测试' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(new URL(String(fetchMock.mock.calls[0]![0])).searchParams.get('q')).toBe('测试');
    const different = service.search({ query: '另一个' });
    await vi.advanceTimersByTimeAsync(299);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    await different;
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    await service.search({ query: '测试' });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('returns the selected recording with sourced lyric timestamps and labels missing timing', async () => {
    fetchMock.mockResolvedValueOnce(response(track)).mockResolvedValueOnce(response({ ...track, id: 43, syncedLyrics: null }));
    const service = new MusicLookupService();
    expect(await service.lyrics(42)).toMatchObject({ recordId: 42, artist: '测试歌手', plainLyrics: '示例歌词', syncedLyrics: track.syncedLyrics,
      sourceUrl: 'https://lrclib.net/api/get/42', timing: 'recording-specific-lyric-timestamps' });
    const untimed = service.lyrics(43);
    await vi.advanceTimersByTimeAsync(300);
    expect(await untimed).toMatchObject({ timing: 'unavailable', hasTimedLyrics: false });
  });

  it.each(['seconds', 'date'])('honors %s Retry-After across all queued searches without hammering the provider', async format => {
    const service = new MusicLookupService();
    const retryAt = Date.now() + 30_000;
    fetchMock.mockResolvedValueOnce(response({}, 429, { 'retry-after': format === 'seconds' ? '30' : new Date(retryAt).toUTCString() }))
      .mockResolvedValueOnce(response([track]));
    await expect(service.search({ query: '测试' })).rejects.toMatchObject({ code: 'MUSIC_LOOKUP_RATE_LIMITED', details: { retryAt: expect.any(String) } });
    await expect(service.search({ query: '另一个' })).rejects.toMatchObject({ code: 'MUSIC_LOOKUP_RATE_LIMITED' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(30_000);
    expect((await service.search({ query: '测试' })).matches).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('distinguishes empty results and nonexistent versions from an unavailable service', async () => {
    fetchMock.mockResolvedValueOnce(response([])).mockResolvedValueOnce(response({}, 404)).mockRejectedValueOnce(new DOMException('Timeout', 'TimeoutError'));
    const service = new MusicLookupService();
    expect((await service.search({ query: '不存在的歌' })).matches).toEqual([]);
    const missing = expect(service.lyrics(404)).rejects.toMatchObject({ code: 'SONG_LYRICS_NOT_FOUND' });
    await vi.advanceTimersByTimeAsync(300); await missing;
    const unavailable = expect(service.lyrics(502)).rejects.toMatchObject({ code: 'MUSIC_LOOKUP_UNAVAILABLE' });
    await vi.advanceTimersByTimeAsync(300); await unavailable;
  });

  it('does not cache malformed upstream data or claim that it means no matches', async () => {
    fetchMock.mockResolvedValueOnce(response({ bad: 'shape' })).mockResolvedValueOnce(response([track]));
    const service = new MusicLookupService();
    await expect(service.search({ query: '测试' })).rejects.toMatchObject({ code: 'MUSIC_LOOKUP_UNAVAILABLE' });
    const retry = service.search({ query: '测试' });
    await vi.advanceTimersByTimeAsync(300);
    expect((await retry).matches).toHaveLength(1);
    expect(songSearchSchema.safeParse({ artist: '只有歌手' }).success).toBe(false);
    expect(songSearchSchema.safeParse({ query: ' ' }).success).toBe(false);
  });
});
