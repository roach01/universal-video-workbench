import { afterEach, describe, expect, it, vi } from 'vitest';
import { lookupTimedLyrics, parseSyncedLyrics } from '../src/agent-sessions/lyrics-lookup.js';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('lyrics lookup', () => {
  it('converts synchronized LRC into ordered cues and SRT while respecting offset and blank boundaries', () => {
    const result = parseSyncedLyrics([
      '[offset:500]',
      '[00:01.00]第一句',
      '[00:03.00][00:05.00]重复句',
      '[00:07.00]',
      '[00:09.25]最后一句',
    ].join('\n'), 12);

    expect(result.cues).toEqual([
      expect.objectContaining({ index: 1, startSeconds: 1.5, endSeconds: 3.5, text: '第一句' }),
      expect.objectContaining({ index: 2, startSeconds: 3.5, endSeconds: 5.5, text: '重复句' }),
      expect.objectContaining({ index: 3, startSeconds: 5.5, endSeconds: 7.5, text: '重复句' }),
      expect.objectContaining({ index: 4, startSeconds: 9.75, endSeconds: 12, text: '最后一句' }),
    ]);
    expect(result.srt).toContain('00:00:01,500 --> 00:00:03,500');
    expect(result.srt).toContain('4\n00:00:09,750 --> 00:00:12,000\n最后一句');
  });

  it('queries LRCLIB with track metadata and returns timed candidate lyrics', async () => {
    const responsePayload = [
      {
        id: 2,
        trackName: '同名歌曲 (Live)',
        artistName: '歌手甲',
        albumName: '现场版',
        duration: 250,
        instrumental: false,
        plainLyrics: '现场歌词',
        syncedLyrics: '[00:02.00]现场歌词',
      },
      {
        id: 1,
        trackName: '同名歌曲',
        artistName: '歌手甲',
        albumName: '录音室版',
        duration: 200,
        instrumental: false,
        plainLyrics: '第一句\n第二句',
        syncedLyrics: '[00:01.00]第一句\n[00:04.50]第二句',
      },
      {
        id: 3,
        trackName: '同名歌曲',
        artistName: '另一位歌手',
        albumName: '另一版本',
        duration: 210,
        instrumental: false,
        plainLyrics: '另一版本歌词',
        syncedLyrics: '[00:03.00]另一版本歌词',
      },
    ];
    const fetchMock = vi.fn().mockImplementation(async () => new Response(JSON.stringify(responsePayload), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }));
    vi.stubGlobal('fetch', fetchMock);

    const result = await lookupTimedLyrics({
      trackName: '同名歌曲',
      artistName: '歌手甲',
      albumName: '录音室版',
      durationSeconds: 200,
    });

    expect(fetchMock).toHaveBeenCalledOnce();
    const requestUrl = new URL(String(fetchMock.mock.calls[0]?.[0]));
    expect(requestUrl.origin + requestUrl.pathname).toBe('https://lrclib.net/api/search');
    expect(requestUrl.searchParams.get('track_name')).toBe('同名歌曲');
    expect(requestUrl.searchParams.get('artist_name')).toBe('歌手甲');
    expect(requestUrl.searchParams.get('duration')).toBe('200');
    expect(result).toMatchObject({
      status: 'found',
      confidence: 'high',
      cueCount: 2,
      match: { id: 1, albumName: '录音室版', durationSeconds: 200 },
      timingSource: 'line-synced-lrc',
    });
    if (result.status !== 'found') throw new Error('expected synchronized lyrics');
    expect(result.cues[0]).toMatchObject({ startSeconds: 1, endSeconds: 4.5, text: '第一句' });
    expect(result.srt).toContain('00:00:04,500 --> 00:00:08,500');

    await expect(lookupTimedLyrics({ trackName: '同名歌曲' })).resolves.toMatchObject({
      status: 'found',
      confidence: 'low',
      ambiguous: true,
    });
  });

  it('returns a non-blocking not-found result', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('[]', {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })));

    await expect(lookupTimedLyrics({ trackName: '不存在的歌' })).resolves.toMatchObject({
      status: 'not_found',
      source: { provider: 'LRCLIB' },
    });
  });
});
