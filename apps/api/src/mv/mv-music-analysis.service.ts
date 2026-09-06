import { Injectable } from '@nestjs/common';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { canvasGraphSchema } from '@uvb/contracts';
import { PrismaService } from '../prisma/prisma.service.js';
import { AssetsService } from '../assets/assets.service.js';
import { MediaProcessingService, mediaCommand } from '../assets/media-processing.service.js';
import { DomainError } from '../common/domain-error.js';
import { measureAudioSignal } from './audio-signal-analysis.js';

const analysisSchema = z.object({
  schemaVersion: z.literal('mv-audio-signal.v1'),
  sessionId: z.string().optional(), assetId: z.string(), sourceHash: z.string(),
  durationMs: z.number().positive(), analyzedAt: z.string(),
  audioPerceived: z.literal(false), semanticAnalysis: z.literal(false),
  beatGridVerified: z.literal(false), lipSyncVerified: z.literal(false),
  signal: z.object({
    method: z.literal('pcm_rms_energy.v1'), sampleRate: z.number(), decodedDurationMs: z.number(), analysisFrameMs: z.number(), envelopeFrameMs: z.number(),
    envelope: z.array(z.object({ startMs: z.number(), endMs: z.number(), rmsDbFS: z.number() })),
    attackCandidates: z.array(z.object({ timeMs: z.number(), riseDb: z.number(), rmsDbFS: z.number() })),
    energyChanges: z.array(z.object({ timeMs: z.number(), changeDb: z.number(), beforeDbFS: z.number(), afterDbFS: z.number() })),
    candidateSelection: z.string(),
  }),
  limitations: z.array(z.string()),
});

/** Measure the selected master locally. Astra receives evidence, never unsupported audio inputs. */
@Injectable()
export class MvMusicAnalysisService {
  private readonly pending = new Map<string, Promise<unknown>>();
  constructor(private readonly prisma: PrismaService, private readonly assets: AssetsService, private readonly media: MediaProcessingService) {}

  async latest(userId: string, sessionId: string, requestedAssetId?: string) {
    const session = await this.prisma.agentSession.findFirst({ where: { id: sessionId, userId }, include: { canvas: true } });
    if (!session?.canvas) return null;
    const graph = canvasGraphSchema.parse(session.canvas.graph);
    const linkedIds = graph.nodes.flatMap(node => node.type === 'asset.reference' ? node.config.assetIds : []);
    // Reference-only compilation binds images before the master gets a canvas node.
    // Existing audio bindings still take precedence, including unavailable/deleted audio.
    const linkedAudio = linkedIds.length ? await this.prisma.asset.findMany({ where: { id: { in: linkedIds }, userId, kind: 'AUDIO' }, select: { id: true } }) : [];
    const linkedAudioIds = linkedAudio.map(asset => asset.id);
    if (requestedAssetId && linkedAudioIds.length && !linkedAudioIds.includes(requestedAssetId)) return null;
    const queryIds = requestedAssetId ? [requestedAssetId] : linkedAudioIds;
    const entries = await this.prisma.auditLog.findMany({ where: { userId, action: 'MV_MUSIC_ANALYSIS', entityType: 'Asset', ...(queryIds.length ? { entityId: { in: queryIds } } : {}) }, orderBy: { createdAt: 'desc' }, take: 100, select: { data: true } });
    const evidence = entries.flatMap(entry => {
      const parsed = analysisSchema.safeParse(entry.data);
      if (!parsed.success || (requestedAssetId && parsed.data.assetId !== requestedAssetId)) return [];
      if (linkedAudioIds.length) return linkedAudioIds.includes(parsed.data.assetId) ? [parsed.data] : [];
      // Only an explicitly selected master on an empty canvas may reuse another session's cache.
      return (!graph.nodes.length && requestedAssetId) || parsed.data.sessionId === sessionId ? [parsed.data] : [];
    });
    const ids = [...new Set(evidence.map(analysis => analysis.assetId))];
    if (!ids.length) return null;
    const audio = await this.prisma.asset.findMany({ where: { id: { in: ids }, userId, kind: 'AUDIO', status: 'READY', deletedAt: null }, select: { id: true, metadata: true } });
    for (const analysis of evidence) {
      const source = audio.find(asset => asset.id === analysis.assetId);
      const probe = (source?.metadata as { mediaProbe?: { sourceHash?: string; durationMs?: number } } | null)?.mediaProbe;
      if (probe?.sourceHash === analysis.sourceHash && probe.durationMs === analysis.durationMs) return analysis;
    }
    return null;
  }

  async analyze(userId: string, sessionId: string, assetId: string): Promise<unknown> {
    const key = `${userId}:${sessionId}:${assetId}`;
    const existing = this.pending.get(key);
    if (existing) return existing;
    const job = this.perform(userId, sessionId, assetId);
    this.pending.set(key, job);
    try { return await job; } finally { this.pending.delete(key); }
  }

  private async perform(userId: string, sessionId: string, assetId: string) {
    const session = await this.prisma.agentSession.findFirst({ where: { id: sessionId, userId }, include: { canvas: true } });
    if (!session?.canvas || !session.directorThreadId || !['RUNNING', 'PLANNING'].includes(session.status)) throw new DomainError('MV_ANALYSIS_SESSION_INVALID', '原曲分析必须由当前活动MV会话发起');
    const graph = canvasGraphSchema.parse(session.canvas.graph);
    const containsAudio = async (value: typeof graph) => !value.nodes.length || value.nodes.some(node => node.type === 'asset.reference' && node.config.assetIds.includes(assetId))
      || (await this.latest(userId, sessionId, assetId))?.assetId === assetId;
    if (!await containsAudio(graph)) throw new DomainError('MV_AUDIO_SCOPE_INVALID', '已有画布只能分析绑定原曲或本会话已核验的原曲；空画布可读取当前用户已就绪的原曲素材');
    const asset = await this.prisma.asset.findFirst({ where: { id: assetId, userId, kind: 'AUDIO', status: 'READY', deletedAt: null }, select: { id: true } });
    if (!asset) throw new DomainError('AUDIO_NOT_FOUND', '所选原曲不可用');
    const probe = await this.media.inspect(userId, assetId);
    if (probe.durationMs > 15 * 60_000) throw new DomainError('MV_AUDIO_ANALYSIS_TOO_LONG', '当前整曲分析支持15分钟以内原曲');
    const cached = await this.latest(userId, sessionId, assetId);
    if (cached?.assetId === assetId && cached.sourceHash === probe.sourceHash) {
      const analysis = { ...cached, sessionId };
      if (cached.sessionId !== sessionId) await this.prisma.auditLog.create({ data: { userId, action: 'MV_MUSIC_ANALYSIS', entityType: 'Asset', entityId: assetId, data: analysis } });
      return { ...analysis, reused: true };
    }
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'uvb-music-signal-'));
    try {
      const [file] = await this.assets.materializeReadyAssets(userId, [assetId], directory);
      const target = path.join(directory, 'analysis.f32');
      await mediaCommand('ffmpeg', ['-v', 'error', '-nostdin', '-i', file!.filePath, '-vn', '-ar', '16000', '-ac', '1', '-f', 'f32le', target]);
      const signal = measureAudioSignal(await fs.readFile(target), 16000, probe.durationMs);
      const current = await this.prisma.agentSession.findFirst({ where: { id: sessionId, userId }, include: { canvas: true } });
      if (!current?.canvas || current.lease !== session.lease || !['RUNNING', 'PLANNING'].includes(current.status) || (graph.nodes.length > 0 && !canvasGraphSchema.parse(current.canvas.graph).nodes.length) || !await containsAudio(canvasGraphSchema.parse(current.canvas.graph))) throw new DomainError('MV_ANALYSIS_STALE', '分析期间原曲选择或会话已变化，结果未采纳');
      const analysis = analysisSchema.parse({
        schemaVersion: 'mv-audio-signal.v1', sessionId, assetId, sourceHash: probe.sourceHash, durationMs: probe.durationMs,
        analyzedAt: new Date().toISOString(), audioPerceived: false, semanticAnalysis: false, beatGridVerified: false, lipSyncVerified: false, signal,
        limitations: [
          '当前 Astra 支持文字与图像，不支持音频感知；本结果为服务端对真实母版解码后的物理信号测量，没有模型听辨。',
          'RMS能量、起音候选和能量变化不能认定主歌、副歌、人声进入、歌词位置、情绪或精确节拍；不能把候选时间当作必须切镜的鼓点。',
          '这份证据可辅助剪辑试听定位，但不得仅据能量曲线推翻故事或大批重写分镜。音乐语义、剪辑听感和逐字口型仍未核验。',
        ],
      });
      await this.prisma.auditLog.create({ data: { userId, action: 'MV_MUSIC_ANALYSIS', entityType: 'Asset', entityId: assetId, data: analysis } });
      return analysis;
    } finally { await fs.rm(directory, { recursive: true, force: true }); }
  }
}
