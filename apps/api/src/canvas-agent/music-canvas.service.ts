import { HttpStatus, Injectable } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { applyCanvasOperations, diffCanvasGraphs, type CanvasChangeSet, type CanvasOperation } from '@uvb/contracts';
import { z } from 'zod';
import { DomainError } from '../common/domain-error.js';
import { MusicSourceService } from '../assets/music-source.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { CanvasService } from '../projects/canvas.service.js';
import { MusicLookupService, songCanvasSchema } from './music-lookup.service.js';
import type { CanvasAgentToolContext } from './canvas-agent-tools.service.js';

const normalize = (value: string) => value.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
function materializationResult(nodes: { lyrics: string; audio: string }, changeSet: CanvasChangeSet) {
  const created = changeSet.changes.find(change => change.entity === 'node' && change.id === nodes.audio && !change.path.length)?.after as { config?: { assetIds?: string[] } } | undefined;
  const replaced = changeSet.changes.find(change => change.entity === 'node' && change.id === nodes.audio && change.path.join('.') === 'config.assetIds')?.after as string[] | undefined;
  const assetIds = created?.config?.assetIds ?? replaced;
  return { nodes, changeSet, audio: assetIds ? { status: assetIds.length ? 'ready' : 'missing', assetId: assetIds[0] ?? null } : { status: 'unchanged' },
    note: '新增或补齐的素材见 changeSet。未改动的节点请用 canvas_inspect 查看现状；音频节点绑定了 assetIds 才表示已导入音频，获取记录不代表已完成节拍或人声分析。后续分镜引用返回的真实节点 ID。' };
}

@Injectable()
export class MusicCanvasService {
  constructor(private readonly prisma: PrismaService, private readonly canvas: CanvasService,
    private readonly lyrics: MusicLookupService, private readonly audio: MusicSourceService) {}

  async add(input: z.infer<typeof songCanvasSchema>, context: CanvasAgentToolContext) {
    const { userId, projectId, canvasId } = context;
    const current = await this.canvas.getById(userId, projectId, canvasId);
    const prefix = 'song-' + digest(canvasId + ':lrclib:' + input.recordId).slice(0, 24);
    const nodes = { lyrics: prefix + '-lyrics', audio: prefix + '-audio' };
    const groupId = prefix + '-group';
    const requestId = digest('music_add_to_canvas:' + context.sessionId + ':' + context.epoch + ':' + context.threadId + ':' + context.callId + ':' + JSON.stringify(input));
    const previous = await this.prisma.canvasMutation.findUnique({ where: { canvasId_requestId: { canvasId, requestId } } });
    if (previous) return materializationResult(nodes, previous.result as unknown as CanvasChangeSet);
    const active = await this.prisma.canvasAgentSession.count({ where: { id: context.sessionId, userId, canvasId, epoch: context.epoch, status: 'RUNNING' } });
    if (!active) throw new DomainError('CANVAS_AGENT_PAUSED', '团队正在等待回答或已停止，请等待用户继续', HttpStatus.CONFLICT);
    const song = await this.lyrics.lyrics(input.recordId);

    const existingAudio = current.graph.nodes.find(node => node.id === nodes.audio);
    if (existingAudio && existingAudio.type !== 'asset.reference') throw new DomainError('MUSIC_NODE_CHANGED', '歌曲音频节点类型已修改，请先检查画布');
    let assetId = existingAudio?.config.assetIds[0];
    let notice = '音频与歌词需要核对录音版本。时间标签不是节拍、高潮或伴奏分析。';
    if (!assetId || input.audioAssetId || input.audioUrl) {
      try {
        if (input.audioAssetId) {
          assetId = (await this.audio.reference(userId, input.audioAssetId, song.durationSeconds * 1000)).assetId;
        } else if (input.audioUrl) {
          assetId = (await this.audio.importUrl(userId, projectId, input.audioUrl, `${song.artist} - ${song.title}`, song.durationSeconds * 1000)).assetId;
        } else {
          // Reuse a reference already on this canvas before consulting an external source.
          const onCanvasIds = current.graph.nodes.flatMap(node => node.type === 'asset.reference' ? node.config.assetIds : []);
          const library = await this.prisma.asset.findMany({ where: { userId, kind: 'AUDIO', status: 'READY', deletedAt: null, originalName: { contains: song.title } }, take: 50 });
          const matches = library.filter(asset => {
            const name = normalize(asset.originalName);
            return name.includes(normalize(song.title)) && Boolean(song.artist) && name.includes(normalize(song.artist));
          });
          const onCanvas = matches.filter(asset => onCanvasIds.includes(asset.id));
          if (onCanvas.length === 1) assetId = (await this.audio.reference(userId, onCanvas[0]!.id, song.durationSeconds * 1000)).assetId;
          else if (matches.length === 1) assetId = (await this.audio.reference(userId, matches[0]!.id, song.durationSeconds * 1000)).assetId;
          else {
            const candidates = (await this.audio.search(`${song.title} ${song.artist}`)).filter(item => normalize(item.title) === normalize(song.title)
              && normalize(item.artist) === normalize(song.artist) && Math.abs(item.durationMs - song.durationSeconds * 1000) <= 2000);
            if (candidates.length === 1) {
              const candidate = candidates[0]!;
              assetId = (await this.audio.import(userId, projectId, candidate.id, `${song.artist} - ${song.title}`, song.durationSeconds * 1000)).assetId;
            } else notice = candidates.length ? '找到多个相同录音候选，未自动选择。请在此节点选择已确认的音频，或提供完整音频直链。'
              : '暂未找到歌名、歌手和时长一致的可下载音频。请在此节点选择原曲文件，或提供完整音频直链。';
          }
        }
      } catch (error) {
        if (input.audioAssetId) throw error;
        // A missing audio source must not discard successfully retrieved lyrics.
        notice = error instanceof DomainError ? error.message : '音频来源暂时不可用，请稍后重试或在此节点导入原曲文件。';
      }
    }
    if (existingAudio?.config.assetIds.length && assetId && assetId !== existingAudio.config.assetIds[0]) {
      throw new DomainError('MUSIC_AUDIO_ALREADY_BOUND', '音频节点已有素材；更换版本请明确使用 canvas_apply 修改该节点');
    }

    const title = `${song.title} · ${song.artist}`;
    const source = `歌曲：${song.title}\n歌手：${song.artist}\n专辑：${song.album}\n版本时长：${song.durationSeconds} 秒\n歌词来源：${song.sourceUrl}`;
    const lyricText = `《${song.title}》${song.syncedLyrics ? ' · LRC 歌词' : ' · 歌词'}\n\n${song.syncedLyrics || song.plainLyrics || (song.instrumental ? '该版本标记为纯音乐。' : '此来源暂无歌词。')}\n\n${source}\n${song.syncedLyrics ? '时间标签来自该录音版本，不代表已对齐音频节拍。' : '此来源未提供时间标签。'}`;
    if (lyricText.length > 20_000) throw new DomainError('MUSIC_LYRICS_TOO_LONG', '歌词超过单节点容量，未截断保存，请分段添加歌词');
    const operations: CanvasOperation[] = [];
    const ids: string[] = [];
    const absolutePositions = current.graph.nodes.map(node => {
      const group = current.graph.groups?.find(item => item.id === node.groupId);
      return { x: node.position.x + (group?.position.x ?? 0), y: node.position.y + (group?.position.y ?? 0), width: node.width ?? 260 };
    });
    const x = Math.max(0, ...absolutePositions.map(node => node.x + node.width), ...(current.graph.groups ?? []).map(group => group.position.x + group.width)) + 100;
    const y = Math.min(0, ...absolutePositions.map(node => node.y));
    if (!current.graph.nodes.some(node => node.id === nodes.lyrics)) {
      operations.push({ type: 'node.create', ref: 'lyrics', nodeType: 'input.text', name: ('歌词｜' + title).slice(0, 120), content: [{ type: 'text', text: lyricText }], position: { x: x + 320, y } });
      ids.push(nodes.lyrics);
    }
    const audioContent = `首次获取记录：${assetId ? '已获取音频，可播放、引用或选择音频片段。' : '音频待导入，歌词已保存。'}\n${notice}\n\n${source}\n当前是否已导入以本节点的音频素材为准。歌词分段可先作为草稿；精确卡点、节奏与伴奏判断须基于实际音频。`;
    if (!existingAudio) {
      operations.push({ type: 'node.create', ref: 'audio', nodeType: 'asset.reference', name: ('原曲音频｜' + title).slice(0, 120),
        parameters: { assetIds: assetId ? [assetId] : [], mediaRole: 'master-audio' }, content: [{ type: 'text', text: audioContent }], position: { x, y } });
      ids.push(nodes.audio);
    } else if (!existingAudio.config.assetIds.length && assetId) {
      operations.push({ type: 'node.update', nodeId: nodes.audio, parameters: { assetIds: [assetId] } });
    }
    // Existing content, names, positions and grouping belong to the user after import.
    if (!current.graph.groups?.some(group => group.id === groupId) && !existingAudio && !current.graph.nodes.some(node => node.id === nodes.lyrics)) {
      operations.push({ type: 'group.create', ref: 'song', name: ('歌曲素材｜' + title).slice(0, 120), nodeIds: ['audio', 'lyrics'] });
      ids.push(groupId);
    }
    const applied = applyCanvasOperations(current.graph, operations, () => ids.shift()!);
    const changeSet = await this.canvas.commit(userId, projectId, canvasId, {
      requestId, baseRevision: current.revision, changes: diffCanvasGraphs(current.graph, applied.graph),
    }, context);
    return materializationResult(nodes, changeSet);
  }
}
