import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { DomainError } from '../common/domain-error.js';

export const songSearchSchema = z.object({
  query: z.string().trim().min(1).max(200).optional(),
  title: z.string().trim().min(1).max(200).optional(),
  artist: z.string().trim().min(1).max(200).optional(),
  album: z.string().trim().min(1).max(200).optional(),
}).strict().refine(value => value.query || value.title, '请提供歌名或搜索关键词');
export const songLyricsSchema = z.object({ recordId: z.number().int().positive() }).strict();
export const songCanvasSchema = songLyricsSchema.extend({
  audioAssetId: z.string().min(1).max(128).optional(),
  audioUrl: z.url().max(4000).optional(),
}).strict().refine(value => !(value.audioAssetId && value.audioUrl), '已有音频和下载地址只能选择一种');
const trackSchema = z.object({
  id: z.number().int().positive(), trackName: z.string(), artistName: z.string(), albumName: z.string(),
  duration: z.number().nonnegative(), instrumental: z.boolean(),
  plainLyrics: z.string().nullable(), syncedLyrics: z.string().nullable(),
});
type Track = z.infer<typeof trackSchema>;
const metadata = (track: Track) => ({ recordId: track.id, title: track.trackName, artist: track.artistName, album: track.albumName,
  durationSeconds: track.duration, instrumental: track.instrumental, hasLyrics: Boolean(track.plainLyrics || track.syncedLyrics), hasTimedLyrics: Boolean(track.syncedLyrics),
  sourceUrl: 'https://lrclib.net/api/get/' + track.id });

@Injectable()
export class MusicLookupService {
  private readonly cache = new Map<string, { expires: number; data: unknown }>();
  private readonly pending = new Map<string, Promise<unknown>>();
  private queue: Promise<unknown> = Promise.resolve();
  private nextRequestAt = 0;
  private retryAt = 0;

  async search(input: z.infer<typeof songSearchSchema>) {
    const query = input.title ? new URLSearchParams({ track_name: input.title, ...(input.artist ? { artist_name: input.artist } : {}), ...(input.album ? { album_name: input.album } : {}) }) : new URLSearchParams({ q: input.query! });
    const tracks = z.array(trackSchema).parse(await this.request('/api/search?' + query));
    return { source: 'LRCLIB', matches: tracks.map(metadata),
      note: tracks.length ? '按歌手、专辑和时长核对版本；无法确定时向用户提问，再用 recordId 读取歌词。' : '未找到匹配记录。可用其他歌名、歌手或专辑关键词重试；不要编造歌词。' };
  }

  async lyrics(recordId: number) {
    const track = trackSchema.parse(await this.request('/api/get/' + recordId));
    return { source: 'LRCLIB', ...metadata(track), plainLyrics: track.plainLyrics, syncedLyrics: track.syncedLyrics,
      timing: track.syncedLyrics ? 'recording-specific-lyric-timestamps' : 'unavailable',
      note: '歌词与时间标签来自所选录音版本；时间标签不等同于实际音频节拍分析。没有原音频也可以先做内容分段，精确卡点需匹配录音。' };
  }

  private request(path: string): Promise<unknown> {
    const cached = this.cache.get(path);
    if (cached && cached.expires > Date.now()) return Promise.resolve(cached.data);
    const existing = this.pending.get(path);
    if (existing) return existing;
    const work = this.queue.then(async () => {
      if (this.retryAt > Date.now()) throw new DomainError('MUSIC_LOOKUP_RATE_LIMITED', '歌词来源暂时限流，请稍后再查', 429, { retryAt: new Date(this.retryAt).toISOString() });
      const wait = this.nextRequestAt - Date.now();
      if (wait > 0) await new Promise(resolve => setTimeout(resolve, wait));
      try {
        const response = await fetch('https://lrclib.net' + path, {
          headers: { 'User-Agent': 'UniversalVideoWorkbench/0.2 (https://github.com/roach01/universal-video-workbench)' },
          signal: AbortSignal.timeout(10_000),
        });
        if (response.status === 429) {
          const retry = response.headers.get('retry-after') ?? '60';
          this.retryAt = Math.max(Date.now() + 1_000, /^\d+$/.test(retry) ? Date.now() + Number(retry) * 1_000 : Date.parse(retry) || Date.now() + 60_000);
          throw new DomainError('MUSIC_LOOKUP_RATE_LIMITED', '歌词来源暂时限流，请稍后再查', 429, { retryAt: new Date(this.retryAt).toISOString() });
        }
        if (response.status === 404) throw new DomainError('SONG_LYRICS_NOT_FOUND', '该歌词版本不存在，请重新搜索歌曲', 404);
        if (!response.ok) throw new Error('HTTP ' + response.status);
        const data: unknown = await response.json();
        // Validate before caching so a malformed upstream response can be retried.
        if (path.startsWith('/api/search?')) z.array(trackSchema).parse(data); else trackSchema.parse(data);
        if (this.cache.size >= 100) this.cache.delete(this.cache.keys().next().value!);
        this.cache.set(path, { data, expires: Date.now() + 60 * 60_000 });
        return data;
      } catch (error) {
        if (error instanceof DomainError) throw error;
        throw new DomainError('MUSIC_LOOKUP_UNAVAILABLE', '歌词来源暂时不可用，请稍后重试；不要将查询失败当作歌曲不存在', 502);
      } finally { this.nextRequestAt = Date.now() + 300; }
    });
    this.queue = work.catch(() => undefined);
    this.pending.set(path, work);
    void work.finally(() => this.pending.delete(path)).catch(() => undefined);
    return work;
  }
}
