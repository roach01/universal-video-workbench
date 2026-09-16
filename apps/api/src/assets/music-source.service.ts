import { Injectable, HttpStatus } from '@nestjs/common';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PrismaService } from '../prisma/prisma.service.js';
import { AssetsService } from './assets.service.js';
import { MediaProcessingService } from './media-processing.service.js';
import { DomainError } from '../common/domain-error.js';
import { fileTypeFromFile } from 'file-type';

@Injectable()
export class MusicSourceService {
  private readonly pending = new Map<string, Promise<{ assetId: string }>>();
  constructor(private readonly prisma: PrismaService, private readonly assets: AssetsService, private readonly media: MediaProcessingService) {}
  async search(query: string) {
    const url = new URL('https://music.163.com/api/search/get/web');
    url.searchParams.set('s', query); url.searchParams.set('type', '1'); url.searchParams.set('limit', '12');
    const response = await fetch(url, { headers: { Referer: 'https://music.163.com/' }, signal: AbortSignal.timeout(15_000) });
    if (!response.ok) throw new DomainError('MUSIC_SEARCH_FAILED', '歌曲检索暂时不可用');
    const body = await response.json() as { code?: number; result?: { songs?: Array<{ id: number; name: string; duration: number; artists?: Array<{ name: string }>; album?: { name?: string } }> } };
    if (body.code && body.code !== 200) throw new DomainError('MUSIC_SEARCH_FAILED', '歌曲检索暂时不可用');
    return (body.result?.songs ?? []).map((song) => ({ provider: 'netease', id: String(song.id), title: song.name, artist: song.artists?.map((a) => a.name).join(' / ') ?? '', album: song.album?.name ?? '', durationMs: song.duration, sourceUrl: `https://music.163.com/#/song?id=${song.id}`, audioAvailability: 'unverified' }));
  }
  async import(userId: string, projectId: string, songId: string, title: string, expectedDurationMs: number) {
    if (!/^\d+$/.test(songId)) throw new DomainError('MUSIC_ID_INVALID', '歌曲编号无效');
    const key = `${userId}:${projectId}:netease:${songId}:${expectedDurationMs}`;
    const inFlight = this.pending.get(key);
    if (inFlight) return inFlight;
    const work = this.importSong(userId, projectId, songId, title, expectedDurationMs);
    this.pending.set(key, work);
    try { return await work; } finally { this.pending.delete(key); }
  }

  private async importSong(userId: string, projectId: string, songId: string, title: string, expectedDurationMs: number) {
    if (!await this.prisma.project.findFirst({ where: { id: projectId, userId, deletedAt: null }, select: { id: true } })) throw new DomainError('PROJECT_NOT_FOUND', '项目不存在', HttpStatus.NOT_FOUND);
    const previous = await this.prisma.asset.findMany({ where: { userId, sourceProjectId: projectId, kind: 'AUDIO', status: 'READY', deletedAt: null, originalName: `${title}.mp3` } });
    const cached = previous.find(asset => {
      const data = asset.metadata as { musicSource?: { provider: string; songId: string }; mediaProbe?: { durationMs: number } } | null;
      return data?.musicSource?.provider === 'netease' && data.musicSource.songId === songId && data.mediaProbe && Math.abs(data.mediaProbe.durationMs - expectedDurationMs) <= 2000;
    });
    if (cached) return { assetId: cached.id };
    let url = new URL(`https://music.163.com/song/media/outer/url?id=${songId}.mp3`);
    let response: Response | undefined;
    for (let hop = 0; hop < 5; hop++) {
      if (!['http:', 'https:'].includes(url.protocol) || !(url.hostname === 'music.163.com' || url.hostname.endsWith('.music.126.net')) || url.username || url.password) throw new DomainError('MUSIC_SOURCE_INVALID', '歌曲来源跳转到了不支持的地址');
      response = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(30_000) });
      if (response.status >= 300 && response.status < 400 && response.headers.get('location')) { await response.body?.cancel(); url = new URL(response.headers.get('location')!, url); continue; }
      break;
    }
    if (!response?.ok || !response.headers.get('content-type')?.startsWith('audio/')) { await response?.body?.cancel(); throw new DomainError('MUSIC_AUDIO_UNAVAILABLE', '该版本没有可下载的完整音频，请选择其他版本或导入原曲文件'); }
    return this.saveResponse(response, userId, projectId, title, expectedDurationMs, { provider: 'netease', songId, sourceUrl: `https://music.163.com/#/song?id=${songId}` });
  }

  async importUrl(userId: string, projectId: string, sourceUrl: string, title: string, expectedDurationMs: number) {
    const initial = new URL(sourceUrl);
    if (!['http:', 'https:'].includes(initial.protocol) || initial.username || initial.password) throw new DomainError('MUSIC_SOURCE_INVALID', '请提供 HTTP(S) 音频下载地址');
    if (!await this.prisma.project.findFirst({ where: { id: projectId, userId, deletedAt: null }, select: { id: true } })) throw new DomainError('PROJECT_NOT_FOUND', '项目不存在', HttpStatus.NOT_FOUND);
    const key = JSON.stringify([userId, projectId, sourceUrl, expectedDurationMs]);
    const inFlight = this.pending.get(key);
    if (inFlight) return inFlight;
    const work = (async () => {
      const previous = await this.prisma.asset.findMany({ where: { userId, sourceProjectId: projectId, kind: 'AUDIO', status: 'READY', deletedAt: null, originalName: { startsWith: title } } });
      const cached = previous.find(asset => {
        const data = asset.metadata as { musicSource?: { sourceUrl: string }; mediaProbe?: { durationMs: number } } | null;
        return data?.musicSource?.sourceUrl === sourceUrl && data.mediaProbe && Math.abs(data.mediaProbe.durationMs - expectedDurationMs) <= 2000;
      });
      if (cached) return { assetId: cached.id };
      const response = await fetch(sourceUrl, { signal: AbortSignal.timeout(30_000) });
      if (!response.ok) { await response.body?.cancel(); throw new DomainError('MUSIC_AUDIO_UNAVAILABLE', '音频下载地址暂时不可用'); }
      return this.saveResponse(response, userId, projectId, title, expectedDurationMs, { provider: 'url', sourceUrl });
    })();
    this.pending.set(key, work);
    try { return await work; } finally { this.pending.delete(key); }
  }

  async reference(userId: string, assetId: string, expectedDurationMs: number) {
    const asset = await this.prisma.asset.findFirst({ where: { id: assetId, userId, kind: 'AUDIO', status: 'READY', deletedAt: null } });
    if (!asset) throw new DomainError('AUDIO_NOT_FOUND', '指定音频不存在或尚未就绪');
    const probe = await this.media.inspect(userId, assetId);
    if (Math.abs(probe.durationMs - expectedDurationMs) > 2000) throw new DomainError('MUSIC_VERSION_MISMATCH', '音频与歌词版本时长不符，请确认是否为剪辑版或其他录音');
    return { assetId };
  }

  private async saveResponse(response: Response, userId: string, projectId: string, title: string, expectedDurationMs: number, source: { provider: string; sourceUrl: string; songId?: string }) {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'uvb-song-'));
    try {
      const chunks: Uint8Array[] = []; let size = 0;
      if (!response.body) throw new DomainError('MUSIC_AUDIO_UNAVAILABLE', '歌曲下载为空');
      for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) { size += chunk.length; if (size > 30 * 1024 * 1024) throw new DomainError('MUSIC_AUDIO_TOO_LARGE', '歌曲文件超过 30 MB'); chunks.push(chunk); }
      const filePath = path.join(directory, 'source.mp3'); await fs.writeFile(filePath, Buffer.concat(chunks));
      const detected = await fileTypeFromFile(filePath);
      if (!detected?.mime.startsWith('audio/')) throw new DomainError('MUSIC_AUDIO_UNAVAILABLE', '下载内容不是可识别的音频文件，未作为原曲导入');
      const asset = await this.assets.storeGeneratedFile({ userId, projectId, name: `${title}.${detected.ext}`, mimeType: detected.mime, filePath, sourceType: 'UPLOAD', metadata: { musicSource: { ...source, expectedDurationMs, importedAt: new Date().toISOString() } } });
      const probe = await (async () => {
        try {
          const measured = await this.media.inspect(userId, asset.id);
          if (Math.abs(measured.durationMs - expectedDurationMs) > 2000) throw new DomainError('MUSIC_VERSION_MISMATCH', '音频与候选时长不符，未采纳为原曲');
          return measured;
        } catch (error) {
          await this.prisma.asset.update({ where: { id: asset.id }, data: { status: 'FAILED', failureReason: error instanceof Error ? error.message : '无法验证音频' } });
          throw error;
        }
      })();
      return { assetId: asset.id, ...probe, ...(await this.assets.createAccessUrl(userId, asset.id)) };
    } finally {
      if (path.dirname(directory) !== path.resolve(os.tmpdir()) || !path.basename(directory).startsWith('uvb-song-')) throw new Error('Unexpected music temporary directory');
      await fs.rm(directory, { recursive: true, force: true });
    }
  }
}
