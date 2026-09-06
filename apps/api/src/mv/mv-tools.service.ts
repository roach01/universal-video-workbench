import { MvMusicAnalysisService } from './mv-music-analysis.service.js';
import { Injectable, HttpStatus, Optional } from '@nestjs/common';
import { z } from 'zod';
import { canvasGraphSchema, projectProductionContextSchema, type CanvasNode } from '@uvb/contracts';
import { PrismaService } from '../prisma/prisma.service.js';
import { RunsService } from '../runs/runs.service.js';
import { MusicSourceService } from '../assets/music-source.service.js';
import { MediaProcessingService } from '../assets/media-processing.service.js';
import { DomainError } from '../common/domain-error.js';
import { MvReviewService } from './mv-review.service.js';
import { AgentSessionStore } from '../agent-sessions/agent-session.store.js';
export const mvToolSchemas = {
  mv_music_search: z.object({ query: z.string().min(1).max(200) }).strict(),
  mv_music_import: z.object({ songId: z.string().regex(/^\d+$/), title: z.string().min(1).max(200), durationMs: z.number().int().positive() }).strict(),
  mv_music_analyze: z.object({ assetId: z.string().min(1), view: z.enum(['summary', 'signal']).default('summary') }).strict(),
  mv_bind_audio: z.object({ assetId: z.string().min(1), requestId: z.string().min(1).max(128) }).strict(),
  mv_audio_inspect: z.object({ assetId: z.string().min(1), view: z.enum(['summary', 'waveform']).default('summary') }).strict(),
  mv_generate: z.object({ nodeId: z.string().min(1) }).strict(),
  mv_run_status: z.object({ runId: z.string().min(1), view: z.enum(['summary', 'input']).default('summary') }).strict(),
  mv_review: z.object({ nodeId: z.string().min(1), assetId: z.string().min(1) }).strict(),
  mv_export: z.object({ audioAssetId: z.string().min(1) }).strict(),
};
export const mvToolDescriptions: Record<keyof typeof mvToolSchemas, string> = {
  mv_music_search: '检索歌曲候选及版本、时长；尚未确认音频可下载。',
  mv_music_import: '下载公开可用的完整原曲并测量时长及哈希；拒绝试听、网页和时长不匹配的文件。歌曲选择来自 music_search。',
  mv_music_analyze: '解码当前原曲并绑定母版哈希保存。默认返回测量摘要，明确需要整曲RMS、起音候选和能量变化数组时传view=signal。Astra不支持音频感知；不识别主副歌、人声或歌词，不提供已核验节拍与口型，不得据能量推测音乐语义。相同母版复用分析，不调用模型。',
  mv_bind_audio: '把已核验的原曲素材绑定到当前画布的原曲节点，供工作台试听、时间轴和导出使用。仅引用既有素材，不重新下载。先调用此工具，再规划歌曲；重复同一母版不会新增节点。',
  mv_audio_inspect: '读取实际音频时长、哈希与采样信息，默认返回摘要；明确需要完整波形时指定 view=waveform。波形起音不能当作确定的拍点或逐字口型。',
  mv_generate: '运行本画布一个图片或 H3 768p 视频节点。仅项目已授权的预算范围可执行，失败不会自动重生。先完成可检查的分镜及提示词。',
  mv_run_status: '默认只返回状态、候选素材ID与错误摘要。明确检查最终提交输入时传 view=input；不要重复读取冻结画布或频繁轮询。',
  mv_review: '仅用户要求智能审片时调用，默认用户初审不调用。隔离的 Astra high 审查当前节点候选的实际图片或每半秒视频抽帧，比较参考素材、动作因果和 MV 节奏。通过时服务端采纳该候选，未通过时保留并返回明确问题。不产生图片/视频重生费用。抽帧不能验证逐字口型，演唱须人工复核。',
  mv_export: '将已采纳且审片通过的镜头按 editMapping 合成为完整 MV，使用原曲母版。',
};
@Injectable()
export class MvToolsService {
  private readonly reservations = new Map<string, Promise<unknown>>();
  constructor(private readonly prisma: PrismaService, private readonly runs: RunsService, private readonly music: MusicSourceService, private readonly media: MediaProcessingService, private readonly reviews: MvReviewService, @Optional() private readonly listening?: MvMusicAnalysisService, @Optional() private readonly store?: AgentSessionStore) {}
  async musicEvidence(userId: string, sessionId: string) { return this.listening?.latest(userId, sessionId) ?? null; }
  async deliveryStatus(userId: string, sessionId: string): Promise<{ complete: boolean; readyForUserReview?: boolean; message: string }> {
    const session = await this.prisma.agentSession.findFirst({ where: { id: sessionId, userId }, include: { canvas: { include: { project: true } } } });
    if (!session?.canvas) return { complete: false, message: 'MV 画布不存在' };
    const exports = await this.prisma.asset.findMany({ where: { userId, sourceProjectId: session.projectId, kind: 'VIDEO', status: 'READY', deletedAt: null }, select: { metadata: true } });
    const complete = exports.some(({ metadata }) => {
      const data = metadata as { mvExport?: { canvasId: string; revision: number } } | null;
      return data?.mvExport?.canvasId === session.canvas!.id && data.mvExport.revision === session.canvas!.revision;
    });
    if (!complete && session.canvas.project && projectProductionContextSchema.parse(session.canvas.project.productionContext ?? {}).mvReviewMode !== 'agent') {
      const edit = await this.prisma.agentArtifact.findFirst({ where: { sessionId, kind: 'EDIT_PLAN', status: 'ACCEPTED' }, orderBy: { createdAt: 'desc' }, select: { content: true } });
      const slots = (edit?.content as { shots?: { range: { startMs: number; endMs: number } }[] } | null)?.shots;
      const videos = canvasGraphSchema.parse(session.canvas.graph).nodes.filter((n): n is Extract<CanvasNode, { type: 'generate.video' }> => n.type === 'generate.video' && !n.disabled && Boolean(n.config.editMapping)).sort((a, b) => a.config.editMapping!.timelineStartMs - b.config.editMapping!.timelineStartMs);
      const readyForUserReview = Boolean(slots?.length && videos.length === slots.length && videos.every((n, i) => n.config.mv && n.config.editMapping?.timelineStartMs === slots[i]!.range.startMs && n.config.editMapping?.timelineEndMs === slots[i]!.range.endMs));
      if (readyForUserReview) return { complete: false, readyForUserReview: true, message: '全片规划和视频节点已落画布；节点独立生成，等待用户初审，尚未交付成片。' };
    }
    return { complete, message: complete ? '当前画布已有经过完整原曲合成校验的导出文件' : '当前画布尚未完成完整 MV 导出。继续生成、审片和 mv_export；提交节点不等于完成成片。' };
  }
  async execute(userId: string, sessionId: string, name: keyof typeof mvToolSchemas, raw: unknown): Promise<unknown> {
    const args = mvToolSchemas[name].parse(raw) as Record<string, string | number>;
    const session = await this.prisma.agentSession.findFirst({ where: { id: sessionId, userId }, include: { canvas: { include: { project: true } } } });
    if (!session?.canvas) throw new DomainError('AGENT_SESSION_NOT_FOUND', 'MV 会话不存在');
    const projectId = session.projectId;
    if (name === 'mv_bind_audio') {
      if (!this.store || !session.directorThreadId) throw new DomainError('MV_SESSION_NOT_ACTIVE', '原曲绑定需要活动导演会话');
      const source = await this.prisma.asset.findFirst({ where: { id: String(args.assetId), userId, kind: 'AUDIO', status: 'READY', deletedAt: null } });
      if (!source) throw new DomainError('AUDIO_NOT_FOUND', '原曲不存在');
      const graph = canvasGraphSchema.parse(session.canvas.graph);
      const existing = graph.nodes.find(node => node.id === 'mv-master-audio' || (node.type === 'asset.reference' && node.config.mediaRole === 'master-audio'));
      if (existing?.type === 'asset.reference' && existing.config.assetIds[0] === source.id) return { assetId: source.id, nodeId: existing.id, alreadyBound: true };
      const node = { id: existing?.id ?? 'mv-master-audio', type: 'asset.reference' as const, name: '原曲母版', position: existing?.position ?? { x: 80, y: -240 }, config: { assetIds: [source.id], mediaRole: 'master-audio' as const } };
      return this.store.applyOperations({ userId, sessionId, threadId: session.directorThreadId, lease: session.lease }, { requestId: String(args.requestId), operations: [{ type: existing ? 'node.update' : 'node.add', node }] });
    }
    if (name === 'mv_music_search') return this.music.search(String(args.query));
    if (name === 'mv_music_import') return this.audioSummary(await this.music.import(userId, projectId, String(args.songId), String(args.title), Number(args.durationMs)), undefined);
    if (name === 'mv_music_analyze') {
      if (!this.listening) throw new DomainError('MV_ANALYSIS_UNAVAILABLE', '原曲信号分析服务不可用');
      const analysis = await this.listening.analyze(userId, sessionId, String(args.assetId));
      return args.view === 'signal' ? analysis : this.analysisSummary(analysis);
    }
    if (name === 'mv_audio_inspect') {
      const probe = await this.media.inspect(userId, String(args.assetId));
      return args.view === 'waveform' ? probe : this.audioSummary(probe, String(args.assetId));
    }
    if (name === 'mv_review') return this.reviews.review(userId, sessionId, String(args.nodeId), String(args.assetId));
    if (name === 'mv_run_status') {
      const result = await this.runs.detail(userId, String(args.runId));
      if (result.projectId !== projectId) throw new DomainError('MV_RUN_SCOPE_INVALID', '只能查看当前项目任务');
      return args.view === 'input' ? result : this.runSummary(result);
    }
    if (name === 'mv_export') return this.media.exportMv(userId, session.canvas.id, String(args.audioAssetId));
    const previous = this.reservations.get(projectId);
    const task = (async () => {
      if (previous) await previous.catch(() => undefined);
      const currentCanvas = await this.prisma.canvas.findFirst({ where: { id: session.canvas!.id, projectId, deletedAt: null }, include: { project: true } });
      if (!currentCanvas) throw new DomainError('CANVAS_NOT_FOUND', 'MV 画布不存在');
      const policy = projectProductionContextSchema.parse(currentCanvas.project.productionContext ?? {}).mvExecution;
      if (!policy?.enabled) throw new DomainError('MV_EXECUTION_NOT_AUTHORIZED', '项目尚未授权自动生成预算', HttpStatus.CONFLICT);
      const graph = canvasGraphSchema.parse(currentCanvas.graph);
      const target = graph.nodes.find((node) => node.id === args.nodeId);
      if (!target || (target.type !== 'generate.video' && target.type !== 'generate.image')) throw new DomainError('MV_GENERATION_TARGET_INVALID', '只能生成本画布中的图片或视频节点');
      if (target.type === 'generate.video' && (target.config.provider !== 'autodl' || target.config.resolution !== '768p' || !target.config.mv)) throw new DomainError('MV_VIDEO_POLICY_INVALID', '自动 MV 视频必须具备分镜资料且使用 H3 768p');
      const existing = await this.prisma.run.findMany({ where: { projectId, userId }, select: {
        inputSnapshot: true,
        nodeRuns: { select: { nodeId: true, provider: true } },
      } });
      let videoSeconds = 0; let imageCount = 0;
      for (const run of existing) {
        const snapshot = run.inputSnapshot as { graph?: unknown } | null;
        const parsed = canvasGraphSchema.safeParse(snapshot?.graph);
        if (!parsed.success) continue;
        // Every snapshot contains the whole canvas, even for THROUGH runs.
        // NodeRuns are the frozen execution set; cached upstreams cost nothing.
        // Keep queued reservations and uncertain/failed attempts charged.
        const executions = new Set(run.nodeRuns.filter(nodeRun => nodeRun.provider !== 'cache').map(nodeRun => nodeRun.nodeId));
        for (const node of parsed.data.nodes) {
          if (!executions.has(node.id)) continue;
          if (node.type === 'generate.video') videoSeconds += node.config.durationSeconds * (node.config.generationCount ?? 1);
          if (node.type === 'generate.image') imageCount += node.config.generationCount ?? 1;
        }
      }
      const requested = target.config.generationCount ?? 1;
      if ((target.type === 'generate.video' && videoSeconds + target.config.durationSeconds * requested > policy.maxVideoSeconds) || (target.type === 'generate.image' && imageCount + requested > policy.maxImageCount)) throw new DomainError('MV_EXECUTION_BUDGET_REACHED', '已达到本项目授权的生成额度，已生成素材均保留');
      return this.runs.create(userId, { projectId, canvasId: session.canvas!.id, mode: 'NODE', targetNodeId: target.id });
    })();
    this.reservations.set(projectId, task);
    try { return this.runSummary(await task); } finally { if (this.reservations.get(projectId) === task) this.reservations.delete(projectId); }
  }

  private runSummary(run: unknown) {
    const value = run as Record<string, unknown>;
    const nodes = Array.isArray(value.nodeRuns) ? value.nodeRuns as Record<string, unknown>[] : [];
    const artifacts = Array.isArray(value.artifacts) ? value.artifacts as Record<string, unknown>[] : [];
    return {
      id: value.id, status: value.status, progress: value.progress, targetNodeId: value.targetNodeId,
      errorCode: value.errorCode, errorMessage: value.errorMessage,
      nodeRuns: nodes.map(n => ({ id: n.id, nodeId: n.nodeId, status: n.status, providerTaskId: n.providerTaskId, errorCategory: n.errorCategory, errorMessage: n.errorMessage })),
      artifacts: artifacts.map(a => ({ assetId: a.assetId, kind: a.kind, name: a.name })),
      quality: '待用户初审，生成成功不代表质量通过',
      detailAccess: { tool: 'mv_run_status', arguments: { runId: value.id, view: 'input' } },
    };
  }

  private analysisSummary(analysis: unknown) {
    const { signal, ...facts } = analysis as Record<string, unknown> & { signal: Record<string, unknown> };
    const { envelope, attackCandidates, energyChanges, ...method } = signal;
    return {
      ...facts,
      signal: {
        ...method,
        envelopeSampleCount: Array.isArray(envelope) ? envelope.length : 0,
        attackCandidateCount: Array.isArray(attackCandidates) ? attackCandidates.length : 0,
        energyChangeCount: Array.isArray(energyChanges) ? energyChanges.length : 0,
      },
      detailAccess: { tool: 'mv_music_analyze', arguments: { assetId: facts.assetId, view: 'signal' } },
    };
  }

  // Keep the full waveform in media storage and the explicit inspection view,
  // rather than repeating thousands of floats in every director tool response.
  private audioSummary<T extends { peaks: number[]; assetId?: string }>(probe: T, assetId: string | undefined) {
    const { peaks, ...facts } = probe;
    return { ...facts, waveform: { sampleCount: peaks.length, availableVia: { tool: 'mv_audio_inspect', arguments: { assetId: assetId ?? probe.assetId, view: 'waveform' } } } };
  }
}
