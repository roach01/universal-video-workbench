import { HttpStatus } from '@nestjs/common';
import { z } from 'zod';
import { DomainError } from '../common/domain-error.js';
import { externalHttpFailure, externalNetworkFailure } from '../common/external-request-error.js';

const LRCLIB_SEARCH_URL = 'https://lrclib.net/api/search';
const LRCLIB_HOME_URL = 'https://lrclib.net/';
const LRCAPI_SEARCH_URL = 'https://api.lrc.cx/jsonapi';
const LRCAPI_HOME_URL = 'https://docs.lrc.cx/docs/legacy/lyrics/';
const NETEASE_SEARCH_URL = 'https://music.163.com/api/search/get/web';
const NETEASE_LYRIC_URL = 'https://music.163.com/api/song/lyric';
const NETEASE_HOME_URL = 'https://music.163.com/';
const MAX_LYRICS_LENGTH = 200_000;
const PROVIDER_TIMEOUT_MS = 10_000;
const LRCAPI_TIMEOUT_MS = 30_000;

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

const neteaseArtistSchema = z.object({ name: z.string().max(500) }).passthrough();
const neteaseAlbumSchema = z.object({ name: z.string().max(500) }).passthrough();
const neteaseSongSchema = z.object({
  id: z.union([z.number().int().nonnegative(), z.string().min(1).max(100)]),
  name: z.string().max(500),
  artists: z.array(neteaseArtistSchema).max(30).optional(),
  ar: z.array(neteaseArtistSchema).max(30).optional(),
  album: neteaseAlbumSchema.optional(),
  al: neteaseAlbumSchema.optional(),
  duration: z.number().nonnegative().optional(),
  durationMs: z.number().nonnegative().optional(),
  dt: z.number().nonnegative().optional(),
}).passthrough();
const neteaseSearchSchema = z.object({
  result: z.object({ songs: z.array(neteaseSongSchema).max(100).optional() }).passthrough().optional(),
}).passthrough();
const neteaseLyricsSchema = z.object({
  lrc: z.object({ lyric: z.string().max(MAX_LYRICS_LENGTH).optional() }).passthrough().optional(),
  nolyric: z.boolean().optional(),
  uncollected: z.boolean().optional(),
}).passthrough();

const lrcApiTrackSchema = z.object({
  id: z.union([z.number().int().nonnegative(), z.string().min(1).max(500)]).optional(),
  title: z.string().max(500),
  artist: z.string().max(500).nullable().optional(),
  album: z.string().max(500).nullable().optional(),
  duration: z.number().nonnegative().optional(),
  lrc: z.string().max(MAX_LYRICS_LENGTH).nullable().optional(),
  lyrics: z.string().max(MAX_LYRICS_LENGTH).nullable().optional(),
}).passthrough();

export type LyricsLookupInput = z.infer<typeof lyricsLookupInputSchema>;
type LyricsProviderName = 'LRCLIB' | 'LrcAPI' | 'NetEase Cloud Music';

interface LyricsTrack {
  provider: LyricsProviderName;
  providerId: number | string;
  homepage: string;
  sourceUrl: string;
  trackName: string;
  artistName: string;
  albumName: string;
  duration: number;
  instrumental: boolean;
  plainLyrics?: string | null;
  syncedLyrics?: string | null;
}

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
    const timedPrefix = rawLine.match(/^\s*((?:\[\d{1,3}:[0-5]?\d(?:[.:]\d{1,3})?\])+)(.*)$/);
    if (!timedPrefix) continue;
    const matches = [...(timedPrefix[1] ?? '').matchAll(/\[(\d{1,3}):([0-5]?\d)(?:[.:](\d{1,3}))?\]/g)];
    if (!matches.length) continue;
    const text = (timedPrefix[2] ?? '').trim();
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

function titleLooksInstrumental(value: string): boolean {
  return /(?:伴奏|纯音乐|instrumental|karaoke|off\s*vocal)/iu.test(value);
}

function lyricsLookInstrumental(value: string): boolean {
  const normalizedValue = value.replace(/\[[^\]]+\]/g, '').replace(/\s+/g, '');
  return /^(?:纯音乐(?:,|，)?请欣赏|此歌曲为没有填词的纯音乐|instrumental)$/iu.test(normalizedValue);
}

function plainLyricsFromLrc(lrc: string): string {
  return lrc.replaceAll('\r\n', '\n').split('\n').flatMap((line) => {
    const withoutTimestamps = line.replace(/\[(?:\d{1,3}):(?:[0-5]?\d)(?:[.:]\d{1,3})?\]/g, '').trim();
    if (!withoutTimestamps || /^\[(?:ar|al|ti|by|offset|re|ve):/iu.test(withoutTimestamps)) return [];
    return [withoutTimestamps];
  }).join('\n').trim();
}

function metadataScore(track: LyricsTrack, input: LyricsLookupInput, includeLyrics = true): number {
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
  if (input.durationSeconds !== undefined && track.duration > 0) {
    const difference = Math.abs(track.duration - input.durationSeconds);
    score += difference <= 2 ? 35 : difference <= 5 ? 20 : difference <= 15 ? 5 : -Math.min(40, Math.round(difference));
  }
  if (!titleLooksInstrumental(input.trackName) && track.instrumental) score -= 80;
  if (includeLyrics) {
    if (track.syncedLyrics) score += 40;
    else if (track.plainLyrics) score += 5;
    else score -= 25;
  }
  if (track.provider === 'LRCLIB') score += 2;
  return score;
}

function matchConfidence(track: LyricsTrack, input: LyricsLookupInput, ambiguous: boolean): 'high' | 'medium' | 'low' {
  if (ambiguous) return 'low';
  const expectedTrack = normalized(input.trackName);
  const actualTrack = normalized(track.trackName);
  const exactTrack = actualTrack === expectedTrack;
  const relatedTrack = exactTrack || actualTrack.includes(expectedTrack) || expectedTrack.includes(actualTrack);
  const exactArtist = Boolean(input.artistName && normalized(track.artistName) === normalized(input.artistName));
  const durationClose = input.durationSeconds === undefined || track.duration <= 0 || Math.abs(track.duration - input.durationSeconds) <= 3;
  if (exactTrack && exactArtist && durationClose) return 'high';
  if (relatedTrack && exactArtist && durationClose) return 'medium';
  if (exactTrack && (exactArtist || (input.durationSeconds !== undefined && durationClose))) return 'medium';
  return 'low';
}

function distinctVersion(left: LyricsTrack, right: LyricsTrack): boolean {
  return normalized(left.trackName) !== normalized(right.trackName)
    || normalized(left.artistName) !== normalized(right.artistName)
    || normalized(left.albumName) !== normalized(right.albumName)
    || Math.abs(left.duration - right.duration) > 2;
}

function publicTrack(track: LyricsTrack, score: number) {
  return {
    provider: track.provider,
    id: track.providerId,
    trackName: track.trackName,
    artistName: track.artistName,
    albumName: track.albumName,
    durationSeconds: track.duration,
    instrumental: track.instrumental,
    hasSyncedLyrics: Boolean(track.syncedLyrics),
    sourceUrl: track.sourceUrl,
    score,
  };
}

async function responseBody(response: Response): Promise<string> {
  try { return (await response.text()).slice(0, 4_000); } catch { return ''; }
}

async function providerJson(
  provider: LyricsProviderName,
  operation: string,
  url: URL,
  headers: HeadersInit,
  timeoutMs = PROVIDER_TIMEOUT_MS,
): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(url, {
      method: 'GET',
      headers,
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    throw new Error(externalNetworkFailure(provider, operation, error));
  }
  if (!response.ok) throw new Error(externalHttpFailure(provider, operation, response.status, await responseBody(response)));
  try { return await response.json(); } catch (error) {
    throw new Error(`${provider} ${operation}返回了无效 JSON：${error instanceof Error ? error.message : '未知错误'}`);
  }
}

function parseLrclibPayload(payload: unknown): LyricsTrack[] {
  if (!Array.isArray(payload)) return [];
  return payload.slice(0, 20).flatMap((candidate) => {
    const parsed = lrclibTrackSchema.safeParse(candidate);
    if (!parsed.success) return [];
    const track = parsed.data;
    return [{
      provider: 'LRCLIB' as const,
      providerId: track.id,
      homepage: LRCLIB_HOME_URL,
      sourceUrl: `${LRCLIB_HOME_URL}api/get/${track.id}`,
      trackName: track.trackName,
      artistName: track.artistName,
      albumName: track.albumName,
      duration: track.duration,
      instrumental: track.instrumental,
      plainLyrics: track.plainLyrics ?? null,
      syncedLyrics: track.syncedLyrics ?? null,
    }];
  });
}

async function searchLrclib(input: LyricsLookupInput): Promise<LyricsTrack[]> {
  const structuredUrl = new URL(LRCLIB_SEARCH_URL);
  structuredUrl.searchParams.set('track_name', input.trackName);
  if (input.artistName) structuredUrl.searchParams.set('artist_name', input.artistName);
  if (input.albumName) structuredUrl.searchParams.set('album_name', input.albumName);
  if (input.durationSeconds !== undefined) structuredUrl.searchParams.set('duration', String(Math.round(input.durationSeconds)));
  const headers = { Accept: 'application/json', 'Lrclib-Client': 'UniversalVideoWorkbench/0.2.0' };
  const structured = parseLrclibPayload(await providerJson('LRCLIB', '歌词检索', structuredUrl, headers));
  if (structured.length) return structured;

  const keywordUrl = new URL(LRCLIB_SEARCH_URL);
  keywordUrl.searchParams.set('q', [input.trackName, input.artistName, input.albumName].filter(Boolean).join(' '));
  return parseLrclibPayload(await providerJson('LRCLIB', '歌词关键词检索', keywordUrl, headers));
}

function lrcTimelineDurationSeconds(lrc: string): number {
  const cues = parseSyncedLyrics(lrc).cues;
  if (cues.length) return cues.at(-1)!.startSeconds + 4;
  const totalMilliseconds = Number(lrc.match(/^\s*\[total:(\d+)\]\s*$/im)?.[1] ?? 0);
  return Number.isFinite(totalMilliseconds) && totalMilliseconds > 0 ? totalMilliseconds / 1_000 : 0;
}

function parseLrcApiPayload(payload: unknown, sourceUrl: string): LyricsTrack[] {
  if (!Array.isArray(payload)) return [];
  return payload.slice(0, 30).flatMap((candidate, index) => {
    const parsed = lrcApiTrackSchema.safeParse(candidate);
    if (!parsed.success) return [];
    const item = parsed.data;
    const lrc = (item.lrc ?? item.lyrics ?? '').trim();
    if (!lrc) return [];
    const plainLyrics = plainLyricsFromLrc(lrc);
    const hasSyncedLyrics = parseSyncedLyrics(lrc).cues.length > 0;
    const instrumental = titleLooksInstrumental(item.title) || lyricsLookInstrumental(plainLyrics);
    const rawDuration = item.duration ?? 0;
    const explicitDuration = rawDuration > 7_200 ? rawDuration / 1_000 : rawDuration;
    return [{
      provider: 'LrcAPI' as const,
      providerId: item.id ?? `${item.title}:${item.artist ?? ''}:${index}`,
      homepage: LRCAPI_HOME_URL,
      sourceUrl,
      trackName: item.title,
      artistName: item.artist ?? '',
      albumName: item.album ?? '',
      duration: explicitDuration || lrcTimelineDurationSeconds(lrc),
      instrumental,
      plainLyrics: instrumental ? null : plainLyrics || null,
      syncedLyrics: !instrumental && hasSyncedLyrics ? lrc : null,
    }];
  });
}

async function searchLrcApi(input: LyricsLookupInput): Promise<LyricsTrack[]> {
  const url = new URL(LRCAPI_SEARCH_URL);
  url.searchParams.set('title', input.trackName);
  if (input.artistName) url.searchParams.set('artist', input.artistName);
  if (input.albumName) url.searchParams.set('album', input.albumName);
  const payload = await providerJson('LrcAPI', '同步歌词检索与下载', url, {
    Accept: 'application/json',
    'User-Agent': 'UniversalVideoWorkbench/0.2.0',
  }, LRCAPI_TIMEOUT_MS);
  return parseLrcApiPayload(payload, url.toString());
}

function neteaseDurationSeconds(song: z.infer<typeof neteaseSongSchema>): number {
  const raw = song.duration ?? song.durationMs ?? song.dt ?? 0;
  return raw > 7_200 ? raw / 1_000 : raw;
}

function neteaseTrack(song: z.infer<typeof neteaseSongSchema>): LyricsTrack {
  const artists = song.artists ?? song.ar ?? [];
  return {
    provider: 'NetEase Cloud Music',
    providerId: song.id,
    homepage: NETEASE_HOME_URL,
    sourceUrl: `${NETEASE_HOME_URL}#/song?id=${encodeURIComponent(String(song.id))}`,
    trackName: song.name,
    artistName: artists.map((artist) => artist.name).filter(Boolean).join(' / '),
    albumName: song.album?.name ?? song.al?.name ?? '',
    duration: neteaseDurationSeconds(song),
    instrumental: titleLooksInstrumental(song.name),
  };
}

async function fetchNeteaseLyrics(track: LyricsTrack): Promise<LyricsTrack> {
  const url = new URL(NETEASE_LYRIC_URL);
  url.searchParams.set('id', String(track.providerId));
  url.searchParams.set('lv', '-1');
  url.searchParams.set('kv', '-1');
  url.searchParams.set('tv', '-1');
  const parsed = neteaseLyricsSchema.parse(await providerJson('NetEase Cloud Music', '歌词下载', url, {
    Accept: 'application/json',
    Referer: NETEASE_HOME_URL,
    'User-Agent': 'Mozilla/5.0 (compatible; UniversalVideoWorkbench/0.2.0)',
  }));
  const lrc = parsed.lrc?.lyric?.trim() ?? '';
  const plainLyrics = plainLyricsFromLrc(lrc);
  const cues = lrc ? parseSyncedLyrics(lrc, track.duration).cues : [];
  const instrumental = track.instrumental || parsed.nolyric === true || lyricsLookInstrumental(plainLyrics);
  return {
    ...track,
    instrumental,
    plainLyrics: instrumental ? null : plainLyrics || null,
    syncedLyrics: !instrumental && cues.length ? lrc : null,
  };
}

async function searchNetease(input: LyricsLookupInput): Promise<LyricsTrack[]> {
  const url = new URL(NETEASE_SEARCH_URL);
  url.searchParams.set('type', '1');
  url.searchParams.set('limit', '20');
  url.searchParams.set('offset', '0');
  url.searchParams.set('total', 'true');
  url.searchParams.set('s', [input.trackName, input.artistName, input.albumName].filter(Boolean).join(' '));
  const parsed = neteaseSearchSchema.parse(await providerJson('NetEase Cloud Music', '歌曲检索', url, {
    Accept: 'application/json',
    Referer: NETEASE_HOME_URL,
    'User-Agent': 'Mozilla/5.0 (compatible; UniversalVideoWorkbench/0.2.0)',
  }));
  const candidates = (parsed.result?.songs ?? []).map(neteaseTrack)
    .sort((left, right) => metadataScore(right, input, false) - metadataScore(left, input, false))
    .slice(0, 8);
  const downloaded = await Promise.allSettled(candidates.map(fetchNeteaseLyrics));
  const tracks = downloaded.flatMap((result) => result.status === 'fulfilled' ? [result.value] : []);
  if (candidates.length && !tracks.length) throw new Error('NetEase Cloud Music 候选歌词全部下载失败');
  return tracks.filter((track) => track.instrumental || track.syncedLyrics || track.plainLyrics);
}

function resultFromCandidates(
  input: LyricsLookupInput,
  candidates: LyricsTrack[],
  attemptedProviders: LyricsProviderName[],
  providerErrors: string[],
) {
  const retrievedAt = new Date().toISOString();
  if (!candidates.length) {
    return {
      status: 'not_found' as const,
      source: { provider: 'multi-source', attemptedProviders, retrievedAt },
      query: input,
      ...(providerErrors.length ? { providerErrors } : {}),
      usageNote: '已检索 LRCLIB、LrcAPI 与网易云音乐，仍未找到候选歌词。请让用户提供 LRC/SRT/歌词，或在没有歌词秒点的前提下继续做待音频落位的预案。',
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
  const source = {
    provider: best.track.provider,
    homepage: best.track.homepage,
    recordUrl: best.track.sourceUrl,
    attemptedProviders,
    retrievedAt,
  };
  const common = {
    source,
    query: input,
    evidenceStatus: 'candidate' as const,
    confidence,
    ambiguous,
    match,
    alternatives,
    ...(providerErrors.length ? { providerErrors } : {}),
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
      download: { formats: ['txt'], suggestedBaseName: `${best.track.artistName} - ${best.track.trackName}` },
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
    download: { formats: ['lrc', 'srt', 'txt'], suggestedBaseName: `${best.track.artistName} - ${best.track.trackName}` },
    usageNote: '歌词已由工具下载。这些秒点是第三方逐行歌词起唱点候选，不是鼓点网格。先核对曲名、歌手、版本和时长；低置信或版本接近时先让用户确认，再用于剧情转折、高潮与口型规划。',
  };
}

export async function lookupTimedLyrics(rawInput: unknown) {
  const input = lyricsLookupInputSchema.parse(rawInput);
  const attemptedProviders: LyricsProviderName[] = [];
  const providerErrors: string[] = [];
  let candidates: LyricsTrack[] = [];

  attemptedProviders.push('LRCLIB');
  try {
    candidates = await searchLrclib(input);
  } catch (error) {
    providerErrors.push(error instanceof Error ? error.message : 'LRCLIB 歌词检索失败');
  }
  const lrclibResult = resultFromCandidates(input, candidates, attemptedProviders, providerErrors);
  if (lrclibResult.status === 'found' && lrclibResult.confidence === 'high' && !lrclibResult.ambiguous) return lrclibResult;

  attemptedProviders.push('LrcAPI');
  try {
    candidates = [...candidates, ...await searchLrcApi(input)];
  } catch (error) {
    providerErrors.push(error instanceof Error ? error.message : 'LrcAPI 同步歌词检索失败');
  }
  const lrcApiResult = resultFromCandidates(input, candidates, attemptedProviders, providerErrors);
  if (lrcApiResult.status === 'found' && lrcApiResult.confidence === 'high' && !lrcApiResult.ambiguous) return lrcApiResult;

  attemptedProviders.push('NetEase Cloud Music');
  try {
    candidates = [...candidates, ...await searchNetease(input)];
  } catch (error) {
    providerErrors.push(error instanceof Error ? error.message : 'NetEase Cloud Music 歌词检索失败');
  }
  if (!candidates.length && providerErrors.length === attemptedProviders.length) {
    throw new DomainError(
      'LYRICS_LOOKUP_ALL_PROVIDERS_FAILED',
      `歌词检索源均不可用：${providerErrors.join('；')}`,
      HttpStatus.BAD_GATEWAY,
    );
  }
  return resultFromCandidates(input, candidates, attemptedProviders, providerErrors);
}
