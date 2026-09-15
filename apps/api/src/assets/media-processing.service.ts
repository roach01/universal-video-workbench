import { Injectable, HttpStatus } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { type AudioSliceSpec, type VideoFrameSelection, videoFrameSelectionSchema, canvasGraphSchema, canonicalJsonStringify, selectCoverArtifact } from '@uvb/contracts';
import { PrismaService } from '../prisma/prisma.service.js';
import { AssetsService } from './assets.service.js';
import { DomainError } from '../common/domain-error.js';

const execute = promisify(execFile);
export async function mediaCommand(program: 'ffmpeg' | 'ffprobe', args: string[]) {
  try { return await execute(program, args, { timeout: 300_000, maxBuffer: 16 * 1024 * 1024 }); }
  catch (error) { throw new DomainError('MEDIA_PROCESSING_FAILED', error instanceof Error && 'code' in error && error.code === 'ENOENT' ? '服务器缺少 ffmpeg/ffprobe，请重建包含媒体处理依赖的镜像' : '媒体处理失败，请检查文件、选区和编解码格式', HttpStatus.UNPROCESSABLE_ENTITY); }
}

@Injectable()
export class MediaProcessingService {
  private readonly pending = new Map<string, Promise<unknown>>();
  constructor(private readonly prisma: PrismaService, private readonly assets: AssetsService) {}

  async extractVideoFrame(userId: string, projectId: string, assetId: string, rawSelection: VideoFrameSelection) {
    const selection = videoFrameSelectionSchema.parse(rawSelection);
    const source = await this.prisma.asset.findFirst({ where: { id: assetId, userId, kind: 'VIDEO', status: 'READY', deletedAt: null } });
    if (!source) throw new DomainError('VIDEO_FRAME_SOURCE_INVALID', '抽帧来源必须是当前用户已就绪的视频');
    const project = await this.prisma.project.findFirst({ where: { id: projectId, userId, deletedAt: null }, select: { id: true } });
    if (!project) throw new DomainError('PROJECT_NOT_FOUND', '项目不存在');
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'uvb-video-frame-'));
    try {
      const [file] = await this.assets.materializeReadyAssets(userId, [assetId], directory);
      const sourceHash = createHash('sha256').update(await fs.readFile(file!.filePath)).digest('hex');
      const probe = JSON.parse((await mediaCommand('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_frames', '-show_entries', 'frame=best_effort_timestamp_time', '-of', 'json', file!.filePath])).stdout) as { frames: { best_effort_timestamp_time?: string }[] };
      const frames = probe.frames.map((frame, index) => ({ index, timeMs: Math.round(Number(frame.best_effort_timestamp_time) * 1000) })).filter(frame => Number.isFinite(frame.timeMs));
      const chosen = selection.position === 'first' ? frames[0] : selection.position === 'at'
        ? frames.find(frame => frame.timeMs >= selection.timeMs!)
        : frames.filter(frame => selection.timeMs === undefined || frame.timeMs < selection.timeMs).at(-1);
      if (!chosen) throw new DomainError('VIDEO_FRAME_RANGE_INVALID', '视频中没有该时间范围的实际画面');
      const key = createHash('sha256').update(canonicalJsonStringify({ projectId, sourceHash, frameIndex: chosen.index, version: 1 })).digest('hex');
      const name = `video-frame-${key}.png`;
      const cached = await this.prisma.asset.findFirst({ where: { userId, sourceProjectId: projectId, originalName: name, status: 'READY', deletedAt: null } });
      const frame = { sourceAssetId: assetId, sourceHash, frameIndex: chosen.index, timeMs: chosen.timeMs, selection };
      if (cached) return { asset: cached, frame };
      const pendingKey = `frame:${userId}:${key}`;
      const pending = this.pending.get(pendingKey);
      if (pending) return { asset: await pending as typeof source, frame };
      const job = (async () => {
        const target = path.join(directory, 'frame.png');
        await mediaCommand('ffmpeg', ['-v', 'error', '-nostdin', '-i', file!.filePath, '-map', '0:v:0', '-vf', `select=eq(n\\,${chosen.index})`, '-frames:v', '1', target]);
        return this.assets.storeGeneratedFile({ userId, projectId, name, mimeType: 'image/png', filePath: target, metadata: { videoFrame: frame } });
      })();
      this.pending.set(pendingKey, job);
      try { return { asset: await job, frame }; } finally { this.pending.delete(pendingKey); }
    } finally { await fs.rm(directory, { recursive: true, force: true }); }
  }

  async inspect(userId: string, assetId: string) {
    const asset = await this.prisma.asset.findFirst({ where: { id: assetId, userId, status: 'READY', deletedAt: null } });
    if (!asset) throw new DomainError('ASSET_NOT_FOUND', '素材不存在', HttpStatus.NOT_FOUND);
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'uvb-probe-'));
    try {
      const [file] = await this.assets.materializeReadyAssets(userId, [assetId], directory);
      const { stdout } = await mediaCommand('ffprobe', ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', file!.filePath]);
      const probe = JSON.parse(stdout) as { format: { duration?: string }; streams: Array<{ codec_type: string; width?: number; height?: number; sample_rate?: string; channels?: number }> };
      const durationMs = Math.round(Number(probe.format.duration) * 1000);
      if (!Number.isFinite(durationMs) || durationMs <= 0) throw new DomainError('MEDIA_DURATION_UNKNOWN', '无法测量媒体时长');
      const sourceHash = createHash('sha256').update(await fs.readFile(file!.filePath)).digest('hex');
      const audio = probe.streams.find((stream) => stream.codec_type === 'audio');
      const video = probe.streams.find((stream) => stream.codec_type === 'video');
      let peaks: number[] = [];
      if (audio) {
        const rawPath = path.join(directory, 'waveform.f32');
        await mediaCommand('ffmpeg', ['-v', 'error', '-nostdin', '-i', file!.filePath, '-vn', '-ac', '1', '-ar', '8000', '-f', 'f32le', rawPath]);
        const raw = await fs.readFile(rawPath);
        const samples = Math.floor(raw.length / 4);
        const bucketSize = Math.max(1, Math.ceil(samples / 1200));
        for (let i = 0; i < samples; i += bucketSize) {
          let peak = 0;
          for (let j = i; j < Math.min(samples, i + bucketSize); j++) peak = Math.max(peak, Math.abs(raw.readFloatLE(j * 4)));
          peaks.push(Math.min(1, peak));
        }
      }
      const result = { durationMs, sourceHash, sampleRate: audio ? Number(audio.sample_rate) : null, channels: audio?.channels ?? null, width: video?.width ?? null, height: video?.height ?? null, peaks };
      const metadata = asset.metadata && typeof asset.metadata === 'object' && !Array.isArray(asset.metadata) ? asset.metadata : {};
      await this.prisma.asset.update({ where: { id: assetId }, data: { metadata: { ...metadata, mediaProbe: result } } });
      return result;
    } finally { await fs.rm(directory, { recursive: true, force: true }); }
  }

  async slice(userId: string, projectId: string, spec: AudioSliceSpec) {
    const project = await this.prisma.project.findFirst({ where: { id: projectId, userId, deletedAt: null }, select: { id: true } });
    if (!project) throw new DomainError('PROJECT_NOT_FOUND', '项目不存在', HttpStatus.NOT_FOUND);
    const source = await this.prisma.asset.findFirst({ where: { id: spec.assetId, userId, kind: 'AUDIO', status: 'READY', deletedAt: null } });
    if (!source) throw new DomainError('AUDIO_NOT_FOUND', '原曲音频不存在或尚未就绪');
    const metadata = source.metadata as { mediaProbe?: { durationMs: number; sourceHash: string } } | null;
    const probe = metadata?.mediaProbe ?? await this.inspect(userId, spec.assetId);
    if (spec.sourceHash && spec.sourceHash !== probe.sourceHash) throw new DomainError('AUDIO_VERSION_CHANGED', '原曲版本变化，请重新选择音频区间');
    const length = spec.endMs - spec.startMs;
    if (spec.startMs < 0 || length < 2000 || length > 15000 || spec.endMs > probe.durationMs) throw new DomainError('AUDIO_RANGE_INVALID', '参考音频必须是原曲范围内的 2–15 秒片段');
    const key = createHash('sha256').update(canonicalJsonStringify({ userId, projectId, sourceHash: probe.sourceHash, startMs: spec.startMs, endMs: spec.endMs, codec: 'pcm-s16le-48k-stereo.v1' })).digest('hex');
    const name = `audio-slice-${key}.wav`;
    const cached = await this.prisma.asset.findFirst({ where: { userId, sourceProjectId: projectId, originalName: name, status: 'READY', deletedAt: null } });
    if (cached) return { asset: cached, sourceHash: probe.sourceHash, startMs: spec.startMs, endMs: spec.endMs };
    const inFlight = this.pending.get(key);
    if (inFlight) return await inFlight as { asset: typeof source; sourceHash: string; startMs: number; endMs: number };
    const job = (async () => {
      const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'uvb-audio-'));
      try {
        const [file] = await this.assets.materializeReadyAssets(userId, [spec.assetId], directory);
        const target = path.join(directory, 'slice.wav');
        await mediaCommand('ffmpeg', ['-v', 'error', '-nostdin', '-i', file!.filePath, '-vn', '-af', `atrim=start=${spec.startMs / 1000}:end=${spec.endMs / 1000},asetpts=PTS-STARTPTS`, '-ar', '48000', '-ac', '2', '-c:a', 'pcm_s16le', target]);
        const asset = await this.assets.storeGeneratedFile({ userId, projectId, name, mimeType: 'audio/wav', filePath: target, metadata: { audioSlice: { ...spec, sourceHash: probe.sourceHash }, durationMs: length } });
        return { asset, sourceHash: probe.sourceHash, startMs: spec.startMs, endMs: spec.endMs };
      } finally { await fs.rm(directory, { recursive: true, force: true }); }
    })();
    this.pending.set(key, job);
    try { return await job; } finally { this.pending.delete(key); }
  }

  async exportMv(userId: string, canvasId: string, audioAssetId: string) {
    const canvas = await this.prisma.canvas.findFirst({ where: { id: canvasId, deletedAt: null, project: { userId, deletedAt: null } } });
    if (!canvas) throw new DomainError('CANVAS_NOT_FOUND', '画布不存在', HttpStatus.NOT_FOUND);
    const graph = canvasGraphSchema.parse(canvas.graph);
    const master = await this.prisma.asset.findFirst({ where: { id: audioAssetId, userId, kind: 'AUDIO', status: 'READY', deletedAt: null } });
    if (!master) throw new DomainError('AUDIO_NOT_FOUND', '成片必须使用已就绪的原曲音频');
    const shots = graph.nodes.filter((node) => node.type === 'generate.video' && node.config.editMapping && !node.disabled).sort((a, b) => (a.type === 'generate.video' ? a.config.editMapping!.timelineStartMs : 0) - (b.type === 'generate.video' ? b.config.editMapping!.timelineStartMs : 0));
    if (!shots.length) throw new DomainError('MV_EDIT_PLAN_MISSING', '尚未设置成片镜头及时间范围');
    const latestResults = await this.prisma.nodeRun.findMany({
      where: { nodeId: { in: shots.map(node => node.id) }, run: { userId, projectId: canvas.projectId, canvasId } },
      orderBy: [{ createdAt: 'desc' }, { updatedAt: 'desc' }],
      distinct: ['nodeId'],
      select: { nodeId: true, artifacts: { orderBy: { createdAt: 'asc' }, select: { kind: true, assetId: true } } },
    });
    const latestByNode = new Map(latestResults.map(result => [result.nodeId, result]));
    const sourceAssetIds = new Map(shots.map(node => {
      const artifacts = latestByNode.get(node.id)?.artifacts ?? node.resultSnapshot?.artifacts ?? [];
      const assetId = selectCoverArtifact(artifacts.filter(artifact => artifact.kind === 'VIDEO' && artifact.assetId), node.coverAssetId)?.assetId;
      if (!assetId) throw new DomainError('MV_ASSET_NOT_FOUND', `${node.name} 尚无可用的生成视频`);
      return [node.id, assetId];
    }));
    let endMs = 0;
    for (const node of shots) {
      if (node.type !== 'generate.video') continue;
      const mapping = node.config.editMapping!;
      if (mapping.timelineStartMs !== endMs || mapping.timelineEndMs <= endMs || mapping.sourceEndMs <= mapping.sourceStartMs || mapping.sourceEndMs - mapping.sourceStartMs !== mapping.timelineEndMs - mapping.timelineStartMs || mapping.sourceEndMs > node.config.durationSeconds * 1000) throw new DomainError('MV_EDIT_RANGE_INVALID', `${node.name} 的成片映射存在缺口、重叠、变速或越界`);
      if (node.config.mv?.mode === 'performance') {
        const audio = node.config.audioSlice;
        if (!audio || audio.assetId !== audioAssetId || audio.startMs + mapping.sourceStartMs !== mapping.timelineStartMs) throw new DomainError('MV_AUDIO_SYNC_INVALID', `${node.name} 的演唱音频与剪辑时间轴不一致`);
      }
      endMs = mapping.timelineEndMs;
    }
    const probe = await this.inspect(userId, audioAssetId);
    if (Math.abs(endMs - probe.durationMs) > 50) throw new DomainError('MV_DURATION_MISMATCH', '剪辑必须覆盖完整原曲，允许最多一帧的舍入误差');
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'uvb-edit-'));
    try {
      const files = await this.assets.materializeReadyAssets(userId, [audioAssetId, ...sourceAssetIds.values()], directory);
      const byId = new Map(files.map((file) => [file.id, file]));
      const parts: string[] = [];
      for (const [i, node] of shots.entries()) {
        if (node.type !== 'generate.video') continue;
        const mapping = node.config.editMapping!;
        const sourceFile = byId.get(sourceAssetIds.get(node.id)!);
        if (!sourceFile) throw new DomainError('MV_ASSET_NOT_FOUND', `${node.name} 的视频素材不可用`);
        const measured = JSON.parse((await mediaCommand('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', sourceFile.filePath])).stdout) as { streams: Array<{ codec_type: string }>; format: { duration: string } };
        if (!measured.streams.some((stream) => stream.codec_type === 'video') || Number(measured.format.duration) * 1000 + 50 < mapping.sourceEndMs) throw new DomainError('MV_SOURCE_RANGE_INVALID', `${node.name} 的实际视频时长不足`);
        const frames = Math.round(mapping.timelineEndMs * 24 / 1000) - Math.round(mapping.timelineStartMs * 24 / 1000);
        const target = `part-${i}.mp4`;
        await mediaCommand('ffmpeg', ['-v', 'error', '-nostdin', '-i', sourceFile.filePath, '-an', '-vf', `trim=start=${mapping.sourceStartMs / 1000}:end=${mapping.sourceEndMs / 1000},setpts=PTS-STARTPTS,scale=1344:768:force_original_aspect_ratio=decrease,pad=1344:768:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=24,tpad=stop_mode=clone:stop_duration=0.05`, '-frames:v', String(frames), '-c:v', 'libx264', '-preset', 'fast', '-crf', '18', '-pix_fmt', 'yuv420p', '-threads', '2', path.join(directory, target)]);
        parts.push(`file '${target}'`);
      }
      await fs.writeFile(path.join(directory, 'edit.txt'), parts.join('\n'));
      const output = path.join(directory, 'mv.mp4');
      await mediaCommand('ffmpeg', ['-v', 'error', '-nostdin', '-f', 'concat', '-safe', '1', '-i', path.join(directory, 'edit.txt'), '-i', byId.get(audioAssetId)!.filePath, '-map', '0:v:0', '-map', '1:a:0', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '320k', '-t', String(endMs / 1000), '-movflags', '+faststart', output]);
      const finalProbe = JSON.parse((await mediaCommand('ffprobe', ['-v', 'error', '-show_format', '-of', 'json', output])).stdout) as { format: { duration: string } };
      if (Math.abs(Number(finalProbe.format.duration) * 1000 - probe.durationMs) > 100) throw new DomainError('MV_EXPORT_DURATION_INVALID', '合成时长与原曲不一致，已停止交付');
      const asset = await this.assets.storeGeneratedFile({ userId, projectId: canvas.projectId, name: `${canvas.name}-MV-768p.mp4`, mimeType: 'video/mp4', filePath: output, metadata: { mvExport: { canvasId, revision: canvas.revision, audioAssetId, audioHash: probe.sourceHash, durationMs: endMs, sourceAssetIds: [...sourceAssetIds.values()] } } });
      return { assetId: asset.id, ...(await this.assets.createAccessUrl(userId, asset.id)) };
    } finally { await fs.rm(directory, { recursive: true, force: true }); }
  }
}
