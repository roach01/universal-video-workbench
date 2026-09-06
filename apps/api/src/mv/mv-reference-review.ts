import { canvasGraphSchema, type CanvasGraph } from '@uvb/contracts';
import type { PrismaService } from '../prisma/prisma.service.js';
import { DomainError } from '../common/domain-error.js';
import { mvReviewHash } from '../projects/canvas.service.js';

/** Manual review is optional, but a current, attributable user rejection is not. */
async function assertNoCurrentUserRejection(
  prisma: Pick<PrismaService, 'canvas' | 'auditLog'>,
  userId: string,
  assetIds: string[],
  graph: CanvasGraph,
  canvasId?: string,
) {
  const rejectedIds = new Set(graph.nodes.flatMap(node => node.mediaReview?.status === 'rejected' && assetIds.includes(node.mediaReview.assetId) ? [node.mediaReview.assetId] : []));
  // Keep the unreviewed fast path free of additional queries. Historical reviews
  // without a canvas/provenance cannot establish a current user rejection.
  if (!canvasId || !rejectedIds.size) return;
  const canvas = await prisma.canvas.findFirst({
    where: { id: canvasId, deletedAt: null, project: { userId, deletedAt: null } },
    include: { project: { select: { productionContext: true } } },
  });
  if (!canvas) return;
  const current = canvasGraphSchema.parse(canvas.graph);
  const rejected: Array<{ assetId: string; nodeId: string; reason: string }> = [];
  for (const node of current.nodes) {
    const review = node.mediaReview;
    if (review?.status !== 'rejected' || !rejectedIds.has(review.assetId) || !review.graphHash || !review.reviewedAt) continue;
    const graphHash = mvReviewHash(current, node.id, canvas.project.productionContext, canvas.productionContext);
    if (review.graphHash !== graphHash) continue;
    const latest = await prisma.auditLog.findFirst({
      where: { userId, action: 'MV_USER_REVIEW', entityType: 'Canvas', entityId: canvasId, data: { path: '$.nodeId', equals: node.id } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], select: { data: true },
    });
    const data = latest?.data as { nodeId?: string; assetId?: string; status?: string; graphHash?: string; reviewedAt?: string } | null | undefined;
    if (data?.nodeId !== node.id || data.assetId !== review.assetId || data.status !== 'rejected' || data.graphHash !== graphHash || data.reviewedAt !== review.reviewedAt) continue;
    rejected.push({ assetId: review.assetId, nodeId: node.id, reason: review.note.trim() || review.findings.map(finding => finding.issue).join('；') || '用户已否决此候选' });
  }
  if (rejected.length) throw new DomainError('MV_REFERENCE_REJECTED', `参考素材已被用户否决：${rejected.map(item => `${item.assetId}（${item.reason}）`).join('、')}。请更换参考候选或重新选择可用素材。未提交付费视频。`, 422, { assetIds: [...new Set(rejected.map(item => item.assetId))], references: rejected });
}

/** Validate actual media IDs, including candidates reconnected as asset.reference. */
export async function assertMvReferencesReviewed(prisma: Pick<PrismaService, 'asset' | 'auditLog' | 'canvas'>, userId: string, assetIds: string[], graph: CanvasGraph, manualReview = false, canvasId?: string) {
  const ids = [...new Set(assetIds)];
  if (!ids.length) return;
  const assets = await prisma.asset.findMany({ where: { id: { in: ids }, userId, status: 'READY', deletedAt: null }, select: { id: true, sourceRunId: true, sourceNodeRunId: true } });
  const blocked = ids.filter(id => !assets.some(asset => asset.id === id));
  if (manualReview) {
    if (blocked.length) throw new DomainError('MV_REFERENCE_UNAVAILABLE', `参考素材不存在或尚未就绪：${blocked.join('、')}`, 422, { assetIds: blocked });
    await assertNoCurrentUserRejection(prisma, userId, ids, graph, canvasId);
    return;
  }
  for (const asset of assets) {
    if (graph.nodes.some(node => node.mediaReview?.assetId === asset.id && node.mediaReview.status !== 'accepted')) { blocked.push(asset.id); continue; }
    // Uploaded/imported originals need no generation-candidate review. Generated
    // assets retain provenance even if the source node is removed or reconnected.
    if (!asset.sourceRunId && !asset.sourceNodeRunId) continue;
    const latest = await prisma.auditLog.findFirst({ where: { userId, action: 'MV_MEDIA_REVIEW', entityType: 'Asset', entityId: asset.id }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], select: { data: true } });
    const data = latest?.data as { review?: { verdict?: string } } | null | undefined;
    if (data?.review?.verdict !== 'PASS') blocked.push(asset.id);
  }
  if (blocked.length) throw new DomainError('MV_REFERENCE_REVIEW_REQUIRED', `参考素材尚未通过实际审片：${blocked.join('、')}。先在原生成节点调用 mv_review；改为直接素材引用不能绕过验收。未提交付费视频。`, 422, { assetIds: blocked });
}
