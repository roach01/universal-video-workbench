import { HttpStatus } from '@nestjs/common';
import { z } from 'zod';
import { DomainError } from '../common/domain-error.js';
import { externalHttpFailure, externalNetworkFailure } from '../common/external-request-error.js';

const LRCLIB_SEARCH_URL = 'https://lrclib.net/api/search';
const LRCLIB_HOME_URL = 'https://lrclib.net/';
const MAX_LYRICS_LENGTH = 200_000;

export const lyricsLookupInputSchema = z.object({
  trackName: z.string().trim().min(1).max(200),
  artistName: z.string().trim().min(1).max(200).optional(),
  albumName: z.string().trim().min(1).max(200).optional(),
  durationSeconds: z.number().positive().max(7_200).optional(),
}).strict();

const lrclibTrackSchema = z.object({
  id: z.number().int().nonnegative(),
  trackName: z.string().max(500),
  artistName: z.string().max(500),
  albumName: z.string().max(500),
  duration: z.number().nonnegative(),
  instrumental: z.boolean(),
  plainLyrics: z.string().max(MAX_LYRICS_LENGTH).nullable().optional(),
  syncedLyrics: z.string().max(MAX_LYRICS_LENGTH).nullable().optional(),
}).passthrough();

type LyricsLookupInput = z.infer<typeof lyricsLookupInputSchema>;
type LrclibTrack = z.infer<typeof lrclibTrackSchema>;

export interface TimedLyricsCue {
  index: number;
  startSeconds: number;
  endSeconds: number;
  startTime: string;
  endTime: string;
  text: string;
}

function timestamp(seconds: number, decimalSeparator: '.' | ','): string {
  const totalMilliseconds = Math.max(0, Math.round(seconds * 1_000));
  const hours = Math.floor(totalMilliseconds / 3_600_000);
  const minutes = Math.floor((totalMilliseconds % 3_600_000) / 60_000);
  const remainingSeconds = Math.floor((totalMilliseconds % 60_000) / 1_000);
  const milliseconds = totalMilliseconds % 1_000;
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(remainingSeconds).padStart(2, '0')}${decimalSeparator}${String(milliseconds).padStart(3, '0')}`;
}

export function parseSyncedLyrics(lrc: string, durationSeconds?: number): { cues: TimedLyricsCue[]; srt: string } {
  const offsetMatch = lrc.match(/^\s*\[offset:([+-]?\d+)\]\s*$/im);
  const offsetSeconds = offsetMatch ? Number(offsetMatch[1]) / 1_000 : 0;
  const markers: Array<{ startSeconds: number; text: string; order: number }> = [];
  let order = 0;

  for (const rawLine of lrc.replaceAll('\r\n', '\n').split('\n')) {
    const matches = [...rawLine.matchAll(/\[(\d{1,3}):([0-5]?\d)(?:[.:](\d{1,3}))?\]/g)];
    if (!matches.length) continue;
    const last = matches.at(-1)!;
    const text = rawLine.slice((last.index ?? 0) + last[0].length).trim();
    for (const match of matches) {
      const fraction = match[3] ? Number(`0.${match[3]}`) : 0;
      const startSeconds = Math.max(0, Number(match[1]) * 60 + Number(match[2]) + fraction + offsetSeconds);
      if (!Number.isFinite(startSeconds)) continue;
      markers.push({ startSeconds, text, order: order++ });
    }
  }

  markers.sort((left, right) => left.startSeconds - right.startSeconds || left.order - right.order);
  const boundaries = [...new Set(markers.map((marker) => marker.startSeconds))];
  const grouped = new Map<number, string[]>();
  for (const marker of markers) {
    if (!marker.text) continue;
    const texts = grouped.get(marker.startSeconds) ?? [];
    if (!texts.includes(marker.text)) texts.push(marker.text);
    grouped.set(marker.startSeconds, texts);
  }

  const cues = boundaries.flatMap((startSeconds, boundaryIndex) => {
    const texts = grouped.get(startSeconds);
    if (!texts?.length) return [];
    const nextBoundary = boundaries[boundaryIndex + 1];
    const requestedEnd = nextBoundary
      ?? (durationSeconds && durationSeconds > startSeconds ? Math.min(durationSeconds, startSeconds + 4) : startSeconds + 4);
    const endSeconds = requestedEnd > startSeconds ? requestedEnd : startSeconds + 0.01;
    return [{
      index: 0,
      startSeconds,
      endSeconds,
      startTime: timestamp(startSeconds, '.'),
      endTime: timestamp(endSeconds, '.'),
      text: texts.join(' / '),
    }];
  }).map((cue, index) => ({ ...cue, index: index + 1 }));

  const srt = cues.map((cue) => [
    cue.index,
    `${timestamp(cue.startSeconds, ',')} --> ${timestamp(cue.endSeconds, ',')}`,
    cue.text,
  ].join('\n')).join('\n\n');
  return { cues, srt };
}

function normalized(value: string): string {
  return value.normalize('NFKC').toLocaleLowerCase().replace(/[\p{P}\p{S}\s]+/gu, '');
}

function metadataScore(track: LrclibTrack, input: LyricsLookupInput): number {
  const expectedTrack = normalized(input.trackName);
  const actualTrack = normalized(track.trackName);
  let score = actualTrack === expectedTrack ? 120
    : actualTrack.includes(expectedTrack) || expectedTrack.includes(actualTrack) ? 45 : 0;

  if (input.artistName) {
    const expectedArtist = normalized(input.artistName);
    const actualArtist = normalized(track.artistName);
    score += actualArtist === expectedArtist ? 80
      : actualArtist.includes(expectedArtist) || expectedArtist.includes(actualArtist) ? 30 : -40;
  }
  if (input.albumName) {
    const expectedAlbum = normalized(input.albumName);
    const actualAlbum = normalized(track.albumName);
    score += actualAlbum === expectedAlbum ? 25
      : actualAlbum.includes(expectedAlbum) || expectedAlbum.includes(actualAlbum) ? 10 : 0;
  }
  if (input.durationSeconds !== undefined) {
    const difference = Math.abs(track.duration - input.durationSeconds);
    score += difference <= 2 ? 35 : difference <= 5 ? 20 : difference <= 15 ? 5 : -Math.min(40, Math.round(difference));
  }
  if (track.syncedLyrics) score += 12;
  return score;
}

function matchConfidence(track: LrclibTrack, input: LyricsLookupInput, ambiguous: boolean): 'high' | 'medium' | 'low' {
  if (ambiguous) return 'low';
  const exactTrack = normalized(track.trackName) === normalized(input.trackName);
  const exactArtist = Boolean(input.artistName && normalized(track.artistName) === normalized(input.artistName));
  const durationClose = input.durationSeconds === undefined || Math.abs(track.duration - input.durationSeconds) <= 3;
  if (exactTrack && exactArtist && durationClose) return 'high';
  if (exactTrack && (exactArtist || (input.durationSeconds !== undefined && durationClose))) return 'medium';
  return 'low';
}

function distinctVersion(left: LrclibTrack, right: LrclibTrack): boolean {
  return normalized(left.trackName) !== normalized(right.trackName)
    || normalized(left.artistName) !== normalized(right.artistName)
    || normalized(left.albumName) !== normalized(right.albumName)
    || Math.abs(left.duration - right.duration) > 2;
}

function publicTrack(track: LrclibTrack, score: number) {
  return {
    id: track.id,
    trackName: track.trackName,
    artistName: track.artistName,
    albumName: track.albumName,
    durationSeconds: track.duration,
    instrumental: track.instrumental,
    hasSyncedLyrics: Boolean(track.syncedLyrics),
    score,
  };
}

async function responseBody(response: Response): Promise<string> {
  try { return (await response.text()).slice(0, 4_000); } catch { return ''; }
}

export async function lookupTimedLyrics(rawInput: unknown) {
  const input = lyricsLookupInputSchema.parse(rawInput);
  const url = new URL(LRCLIB_SEARCH_URL);
  url.searchParams.set('track_name', input.trackName);
  if (input.artistName) url.searchParams.set('artist_name', input.artistName);
  if (input.albumName) url.searchParams.set('album_name', input.albumName);
  if (input.durationSeconds !== undefined) url.searchParams.set('duration', String(Math.round(input.durationSeconds)));

  let response: Response;
  try {
    response = await fetch(url, {
      method: 'GET',
      headers: { Accept: 'application/json', 'Lrclib-Client': 'UniversalVideoWorkbench/0.2.0' },
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
    });
  } catch (error) {
    throw new DomainError('LYRICS_LOOKUP_NETWORK_FAILED', externalNetworkFailure('LRCLIB', '歌词检索', error), HttpStatus.BAD_GATEWAY);
  }
  if (!response.ok) {
    throw new DomainError(
      'LYRICS_LOOKUP_HTTP_FAILED',
      externalHttpFailure('LRCLIB', '歌词检索', response.status, await responseBody(response)),
      HttpStatus.BAD_GATEWAY,
    );
  }

  let payload: unknown;
  try { payload = await response.json(); } catch (error) {
    throw new DomainError('LYRICS_LOOKUP_INVALID_RESPONSE', `LRCLIB 歌词检索返回了无效 JSON：${error instanceof Error ? error.message : '未知错误'}`, HttpStatus.BAD_GATEWAY);
  }
  const candidates = Array.isArray(payload)
    ? payload.slice(0, 50).flatMap((candidate) => {
      const parsed = lrclibTrackSchema.safeParse(candidate);
      return parsed.success ? [parsed.data] : [];
    })
    : [];
  const source = { provider: 'LRCLIB', homepage: LRCLIB_HOME_URL, retrievedAt: new Date().toISOString() };
  if (!candidates.length) {
    return {
      status: 'not_found' as const,
      source,
      query: input,
      usageNote: '没有找到候选歌词。请让用户提供 LRC/SRT/歌词，或在没有歌词秒点的前提下继续做待音频落位的预案。',
    };
  }

  const ranked = candidates
    .map((track) => ({ track, score: metadataScore(track, input) }))
    .sort((left, right) => right.score - left.score || Number(Boolean(right.track.syncedLyrics)) - Number(Boolean(left.track.syncedLyrics)));
  const best = ranked[0]!;
  const alternatives = ranked.slice(0, 5).map(({ track, score }) => publicTrack(track, score));
  const competingVersion = ranked.slice(1).find(({ track }) => distinctVersion(best.track, track));
  const ambiguous = Boolean(competingVersion && best.score - competingVersion.score <= 12);
  const confidence = matchConfidence(best.track, input, ambiguous);
  const match = publicTrack(best.track, best.score);
  const common = {
    source,
    query: input,
    evidenceStatus: 'candidate' as const,
    confidence,
    ambiguous,
    match,
    alternatives,
  };

  if (best.track.instrumental) {
    return {
      status: 'instrumental' as const,
      ...common,
      usageNote: '该候选被标为纯音乐；不要编造歌词或口型，改用音频波形、重拍和段落能量做节奏图。',
    };
  }
  if (!best.track.syncedLyrics) {
    return {
      status: 'plain_only' as const,
      ...common,
      timingSource: 'none' as const,
      plainLyrics: best.track.plainLyrics ?? '',
      usageNote: '只找到无时间轴歌词，不能据此声称精确卡点。请让用户提供 LRC/SRT，或结合母版音频另做对齐。',
    };
  }

  const { cues, srt } = parseSyncedLyrics(best.track.syncedLyrics, best.track.duration);
  return {
    status: 'found' as const,
    ...common,
    timingSource: 'line-synced-lrc' as const,
    cueCount: cues.length,
    cues,
    lrc: best.track.syncedLyrics,
    srt,
    plainLyrics: best.track.plainLyrics ?? cues.map((cue) => cue.text).join('\n'),
    usageNote: '这些秒点是第三方逐行歌词起唱点候选，不是鼓点网格。先核对曲名、歌手、版本和时长；低置信或版本接近时先让用户确认，再用于剧情转折、高潮与口型规划。',
  };
}
