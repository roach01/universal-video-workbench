import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { canvasGraphSchema, canvasOperationBatchSchema } from '@uvb/contracts';
import { PrismaService } from '../prisma/prisma.service.js';
import { AssetsService } from '../assets/assets.service.js';
import { mediaCommand } from '../assets/media-processing.service.js';
import { CodexAgentRuntime } from '../codex/codex-agent-runtime.js';
import type { JsonValue } from '../codex/generated/serde_json/JsonValue.js';
import { AgentSessionStore } from '../agent-sessions/agent-session.store.js';
import { mvReviewHash } from '../projects/canvas.service.js';
import { hashProductionValue } from '../agent-production/production-hash.js';
import { DomainError } from '../common/domain-error.js';
import { imageReviewEvidence } from './image-review-evidence.js';

const visualReviewSchema = z.object({
  verdict: z.enum(['PASS', 'REVIEW', 'REGENERATE']),
  observations: z.array(z.string().min(1)).min(1).max(24),
  findings: z.array(z.object({ startMs: z.number().nonnegative(), endMs: z.number().nonnegative(), issue: z.string().min(1) }).strict()).max(24),
  motionPacing: z.enum(['natural', 'too_slow', 'too_fast', 'not_applicable', 'uncertain']),
  narrativeReadable: z.boolean(),
  limitations: z.array(z.string()).min(1).max(12),
}).strict();

export function reviewSampleTimes(durationMs: number, range?: { sourceStartMs: number; sourceEndMs: number }): number[] {
  const times = new Set<number>();
  for (let t = 0; t < durationMs; t += 500) times.add(t);
  times.add(Math.max(0, durationMs - 100));
  if (range) {
    times.add(range.sourceStartMs);
    times.add(Math.min(durationMs - 100, Math.max(range.sourceStartMs, range.sourceEndMs - 100)));
  }
  return [...times].filter(t => t >= 0 && t < durationMs).sort((a, b) => a - b).slice(0, 36);
}

/** The Director requests a review; an isolated reviewer sees real frames, then the server records its decision. */
@Injectable()
export class MvReviewService {
  constructor(private readonly prisma: PrismaService, private readonly assets: AssetsService, private readonly runtime: CodexAgentRuntime, private readonly store: AgentSessionStore) {}

  async review(userId: string, sessionId: string, nodeId: string, assetId: string) {
    const session = await this.prisma.agentSession.findFirst({ where: { id: sessionId, userId }, include: { canvas: { include: { project: true } } } });
    if (!session?.canvas || !session.directorThreadId || !['RUNNING', 'PLANNING'].includes(session.status)) throw new DomainError('MV_REVIEW_SESSION_INVALID', '审片必须由当前活动导演会话发起');
    const canvas = session.canvas;
    const graph = canvasGraphSchema.parse(canvas.graph);
    const node = graph.nodes.find(n => n.id === nodeId);
    if (!node || (node.type !== 'generate.image' && node.type !== 'generate.video')) throw new DomainError('MV_REVIEW_TARGET_INVALID', '审片目标必须是当前画布的生成节点');
    const asset = await this.prisma.asset.findFirst({
      where: { id: assetId, userId, status: 'READY', deletedAt: null, sourceNodeRun: { nodeId, run: { canvasId: canvas.id } } },
      include: { sourceNodeRun: { select: { input: true } } },
    });
    if (!asset || asset.kind !== (node.type === 'generate.video' ? 'VIDEO' : 'IMAGE')) throw new DomainError('MV_REVIEW_ASSET_INVALID', '候选产物不属于这个生成节点');
    const beforeHash = mvReviewHash(graph, nodeId, canvas.project.productionContext, canvas.productionContext);
    const frozen = (asset.sourceNodeRun?.input as { generationInputSnapshot?: { providerPrompt?: string; mediaAssetIds?: { image?: string[] }; inputHash?: string } } | null)?.generationInputSnapshot;
    const referenceIds = frozen?.mediaAssetIds?.image ?? graph.edges.filter(e => e.target === nodeId).flatMap(e => {
      const source = graph.nodes.find(n => n.id === e.source);
      if (!source) return [];
      if (source.selectedOutputAssetId) return [source.selectedOutputAssetId];
      return source.type === 'asset.reference' ? source.config.assetIds : [];
    });
    const refs = await this.prisma.asset.findMany({ where: { id: { in: [...new Set(referenceIds)] }, userId, kind: 'IMAGE', status: 'READY', deletedAt: null }, select: { id: true, originalName: true } });
    const missingRefs = [...new Set(referenceIds)].filter(id => !refs.some(ref => ref.id === id));
    if (missingRefs.length) throw new DomainError('MV_REVIEW_REFERENCES_MISSING', '实际生成使用的参考图已不可读取，不能省略后继续审片');
    if (referenceIds.length > 16) throw new DomainError('MV_REVIEW_REFERENCE_LIMIT', '实际参考图超过单次审片容量，未静默截断参考证据');
    const orderedRefs = referenceIds.map(id => refs.find(ref => ref.id === id)!);
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'uvb-mv-review-'));
    let threadId: string | undefined;
    const startedAt = Date.now();
    let output = '';
    let eventQueue = Promise.resolve();
    const emit = (type: 'agent.progress' | 'agent.text.delta' | 'agent.usage', payload: Record<string, unknown>) => {
      eventQueue = eventQueue.then(() => this.store.appendSessionEvent(userId, sessionId, session.lease, type,
        JSON.parse(JSON.stringify({ role: 'subagent', agentId: threadId, ...payload })) as Prisma.InputJsonValue));
      return eventQueue;
    };
    let pendingText = '';
    let pendingTurnId: string | undefined;
    let lastTextFlush = Date.now();
    const flushText = () => {
      if (!pendingText) return eventQueue;
      const delta = pendingText;
      pendingText = '';
      lastTextFlush = Date.now();
      return emit('agent.text.delta', { delta, channel: 'message', turnId: pendingTurnId });
    };
    try {
      const [file] = await this.assets.materializeReadyAssets(userId, [assetId], directory);
      const imageUrls = await Promise.all(orderedRefs.map(ref => this.assets.createProviderReference(userId, ref.id)));
      let durationMs = 0;
      let times: number[] = [];
      let stillEvidence: Awaited<ReturnType<typeof imageReviewEvidence>> | undefined;
      if (node.type === 'generate.video') {
        const probe = JSON.parse((await mediaCommand('ffprobe', ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', file!.filePath])).stdout) as { format: { duration: string }; streams: Array<{ codec_type: string }> };
        durationMs = Math.round(Number(probe.format.duration) * 1000);
        if (!Number.isFinite(durationMs) || durationMs <= 0 || durationMs > 16_000 || !probe.streams.some(s => s.codec_type === 'video')) throw new DomainError('MV_REVIEW_DURATION_INVALID', '视频不是有效的 H3 短母片');
        if (node.config.editMapping && node.config.editMapping.sourceEndMs > durationMs + 50) throw new DomainError('MV_REVIEW_RANGE_INVALID', '实际视频时长不足以覆盖计划取用区间');
        times = reviewSampleTimes(durationMs, node.config.editMapping);
        for (const [i, time] of times.entries()) {
          const frame = path.join(directory, `frame-${i}.jpg`);
          await mediaCommand('ffmpeg', ['-v', 'error', '-nostdin', '-ss', String(time / 1000), '-i', file!.filePath, '-frames:v', '1', '-vf', 'scale=960:-2', '-q:v', '3', frame]);
          imageUrls.push(`data:image/jpeg;base64,${(await fs.readFile(frame)).toString('base64')}`);
        }
      } else {
        stillEvidence = await imageReviewEvidence(file!.filePath, directory);
        imageUrls.push(await this.assets.createProviderReference(userId, assetId));
        if (stillEvidence.compositeUrl) imageUrls.push(stillEvidence.compositeUrl);
      }
      const setting = await this.prisma.agentProviderSetting.findUnique({ where: { userId } });
      threadId = await this.runtime.startThread({ userId, modelId: 'gpt-6-astra', reasoningEffort: 'high', threadMode: 'production-leaf', runtimeProfile: { type: 'chatgpt', proxyUrl: setting?.proxyUrl ?? null }, baseInstructions: '你是独立 MV 产物审片员。只依据实际给出的参考图与按时间排序的生成视频抽帧/图片作判断。不调用工具，不修改剧情，不以提示词质量代替实际画面质量，不把抽帧当作连续播放或音频证据。' });
      const { content: _richText, ...reviewConfig } = node.config;
      const taskPrompt = JSON.stringify({
          task: node.type === 'generate.image'
            ? '审查此静态图片是否完成当前节点的身份、服装、场景、道具或构图职责；对照真实参考核对固定结构、人数、手部和空间可执行性。不要要求静态锚点已经完成视频动作；motionPacing 为 not_applicable，findings 的 startMs 与 endMs 均填 0。只把清楚可见的问题列入 findings，不确定则 REVIEW。'
            : '检查人物身份、衣着、人数、手和关键道具、遮挡/接触、空间方向、动作因果与正常速度下的 MV 节奏。观察必须是图片可见事实。每半秒抽帧能够判断明显停滞/漂移，但不能验证所有中间帧或口型。只审计划 sourceRange 是否可用；范围外问题在 observations 中写明可裁掉。PASS 仅限关键行动和反应清楚、人物道具稳定且没有显著拖沓；拿不准用 REVIEW。不要因为场景漂亮而忽略事件没发生。',
          referenceImages: orderedRefs.map((ref, i) => ({ image: i + 1, name: ref.originalName })),
          evidenceRule: '没有已知比例尺或标定参照时，不能凭单张图片断言精确厘米数或毫米误差，更不能仅据此要求重生；如确实影响剧情则标注无法验证。固定部件数量、人物身份、左右关系、明显结构穿帮和动作所需空间仍须按实际可见证据严格核对。非剧情性的装饰尺寸差异不应单独成为无限重生理由；用户明确要求的真人写实质感仍须核对。',
          ...(node.type === 'generate.image' ? { imageAcceptance: {
            usage: ['character.turnaround', 'character-costume.turnaround', 'prop.turnaround'].includes(node.config.productionRole ?? '')
              ? 'identity_reference' : node.config.productionRole === 'shot.keyframe' ? 'shot_keyframe' : node.config.productionRole === 'scene.anchor' ? 'scene_layout' : 'image_deliverable',
            findingsRule: 'findings只记录影响当前节点职责的可见缺陷，或必须补证才能判断可用性的关键疑点，并说明具体影响。非阻塞偏差写入observations；不应仅因存在建议就返回REVIEW。只有职责已满足且没有阻塞findings时才可PASS；此规则不要求默认通过。',
            referenceRule: '仅当usage为identity_reference时：这张图用于清晰识别人物、服装或道具，不是视频首帧。原稿中近似的占幅、留白、非叙事性摆放偏差，若主体完整无裁切、关键结构可辨、背景干净且能稳定作为参考，应记为非阻塞观察。若遮挡、裁切、背景混淆或缺少必要视角导致身份/结构无法核验，仍须REVIEW或REGENERATE。用户明确锁定的构图数值、文字区和交付要求不可降级。',
            compositionRule: 'scene_layout、shot_keyframe及image_deliverable仍按各自空间布局、镜头构图和交付要求严格核验；不能套用身份参考图的近似构图容差。',
          } } : {}),
          generatedImages: node.type === 'generate.video' ? times.map((timeMs, i) => ({ image: orderedRefs.length + i + 1, timeMs })) : [
            { image: orderedRefs.length + 1, view: 'original' },
            ...(stillEvidence?.compositeUrl ? [{ image: orderedRefs.length + 2, view: 'display_composite', background: '#DCDCDC', sameAsset: true }] : []),
          ],
          ...(stillEvidence ? { imageAlpha: stillEvidence.facts, transparencyRule: '透明通道已由实际像素测量。original是原始产物；如附有display_composite，它仅把同一产物显示在中性灰底以核验可见边缘，没有修改原素材或生成新背景。不能把查看器黑底、完全透明像素中不可见的RGB噪点或合成底色当成原图缺陷；仍须核对实际可见边缘和结构。合成视图也不能证明原图已具备要求的不透明背景，若该背景对节点职责必要，须明确指出原图透明的事实，不能据显示合成自动PASS。' } : {}),
          durationMs, intendedNode: { name: node.name, config: reviewConfig, productionContext: node.productionContext }, providerPrompt: frozen?.providerPrompt ?? null,
          limitations: node.type === 'generate.image'
            ? '仅审静态图片，不验证连续动作、音频、口型或成片衔接。尚未进行视频/表演验收不构成静态图的拒绝理由；必须在limitations中保留后续验收范围。'
            : '没有监听生成音频或原曲，没有进行逐字口型校验。performance 必须为 REVIEW，不能自动采纳。跨镜最终剪辑衔接需要成片复核。',
        });
      await this.store.appendSessionEvent(userId, sessionId, session.lease, 'agent.started', {
        role: 'subagent', agentId: threadId, parentThreadId: session.directorThreadId, name: '画面与节奏审片',
        task: `审查 ${node.name} 的实际候选`, modelId: 'gpt-6-astra', reasoningEffort: 'high',
        input: { taskPrompt, tools: [], availableAssetIds: [assetId, ...orderedRefs.map(ref => ref.id)],
          nodeId, assetId, mediaType: asset.kind, referenceCount: orderedRefs.length, sampleTimesMs: times,
          ...(stillEvidence ? { imageAlpha: stillEvidence.facts, displayComposite: Boolean(stillEvidence.compositeUrl) } : {}) },
      });
      await emit('agent.progress', { name: '画面与节奏审片', state: 'ready',
        message: `已载入 ${orderedRefs.length} 张参考图及${node.type === 'generate.video' ? ` ${times.length} 张实际抽帧` : ' 1 张生成图片'}，正在核对可见画面。` });
      const result = await this.runtime.runTurn({ userId, threadId, reasoningEffort: 'high', imageUrls,
        timeoutMs: node.type === 'generate.image' ? 180_000 : 480_000,
        outputSchema: z.toJSONSchema(visualReviewSchema) as JsonValue, message: taskPrompt,
        onDelta: (delta, channel, context) => {
          if (channel !== 'message') return;
          output += delta;
          pendingText += delta;
          pendingTurnId = context.turnId;
          if (pendingText.length >= 384 || Date.now() - lastTextFlush >= 250) return flushText();
        },
        onUsage: usage => emit('agent.usage', { ...usage }),
      });
      output = result.text;
      await flushText();
      await eventQueue;
      if (result.status !== 'completed') throw new DomainError('MV_REVIEW_INTERRUPTED', result.error ?? '实际产物审查没有完成');
      const review = visualReviewSchema.parse(JSON.parse(result.text));
      if (node.type === 'generate.image') review.findings = review.findings.map(finding => ({ ...finding, startMs: 0, endMs: 0 }));
      else if (review.findings.some(finding => finding.endMs <= finding.startMs || finding.endMs > durationMs)) throw new DomainError('MV_REVIEW_FINDING_RANGE_INVALID', '审片问题时间范围超出实际视频或为空');
      if (node.type === 'generate.video' && node.config.mv?.mode === 'performance') review.verdict = 'REVIEW';
      if (review.verdict === 'PASS' && (review.findings.length || (node.type === 'generate.video' && (!review.narrativeReadable || ['too_slow', 'too_fast', 'uncertain'].includes(review.motionPacing))))) review.verdict = 'REVIEW';
      const current = await this.prisma.canvas.findUniqueOrThrow({ where: { id: canvas.id }, include: { project: true } });
      const latestGraph = canvasGraphSchema.parse(current.graph);
      if (beforeHash !== mvReviewHash(latestGraph, nodeId, current.project.productionContext, current.productionContext)) throw new DomainError('MV_REVIEW_STALE', '审片期间该镜头输入已变化，结果未采纳');
      const target = latestGraph.nodes.find(n => n.id === nodeId)!;
      const accepted = review.verdict === 'PASS';
      if (accepted) target.selectedOutputAssetId = assetId;
      const graphHash = mvReviewHash(latestGraph, nodeId, current.project.productionContext, current.productionContext);
      target.mediaReview = { assetId, status: accepted ? 'accepted' : review.verdict === 'REGENERATE' ? 'rejected' : 'pending', graphHash, ...(frozen?.inputHash ? { inputHash: frozen.inputHash } : {}), findings: review.findings, reviewedAt: new Date().toISOString(), note: [...review.observations, ...review.limitations].join('\n') };
      await this.store.applyOperations({ userId, sessionId, threadId: session.directorThreadId, lease: session.lease }, canvasOperationBatchSchema.parse({ requestId: `mv-review-${hashProductionValue({ assetId, beforeHash, review }).slice(0, 24)}`, operations: [{ type: 'node.update', node: target }] }));
      await this.prisma.auditLog.create({ data: { userId, action: 'MV_MEDIA_REVIEW', entityType: 'Asset', entityId: assetId, data: { sessionId, nodeId, graphHash, sampleTimesMs: times, reviewerModel: 'gpt-6-astra', review } } });
      await this.store.appendSessionEvent(userId, sessionId, session.lease, 'agent.completed', { role: 'subagent', agentId: threadId, name: '画面与节奏审片', durationMs: Date.now() - startedAt, output: { nodeId, assetId, accepted, review } });
      return { assetId, nodeId, accepted, review, sampleTimesMs: times, instruction: accepted ? '该候选已按实际画面抽帧审查采纳；继续相邻镜头及全片衔接验证。' : '候选已保留但未通过采纳。依据具体问题修订或请求复核，禁止宣称质量通过；此工具不会重生。' };
    } catch (error) {
      await flushText().catch(() => undefined);
      if (threadId) await this.store.appendSessionEvent(userId, sessionId, session.lease, 'agent.failed', { role: 'subagent', agentId: threadId, name: '画面与节奏审片', durationMs: Date.now() - startedAt, outputFormat: 'json', output, message: error instanceof Error ? error.message.slice(0, 1000) : '审片失败' }).catch(() => undefined);
      throw error;
    } finally {
      if (threadId) await this.runtime.detachThreadTree(userId, threadId).catch(() => undefined);
      await fs.rm(directory, { recursive: true, force: true });
    }
  }
}
