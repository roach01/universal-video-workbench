import type { CanvasGraph } from '@uvb/contracts';
import type { PrismaService } from '../prisma/prisma.service.js';
import { DomainError } from '../common/domain-error.js';

/** Validate actual media IDs, including candidates reconnected as asset.reference. */
export async function assertMvReferencesReviewed(prisma: Pick<PrismaService, 'asset' | 'auditLog'>, userId: string, assetIds: string[], graph: CanvasGraph, manualReview = false) {
  const ids = [...new Set(assetIds)];
  if (!ids.length) return;
  const assets = await prisma.asset.findMany({ where: { id: { in: ids }, userId, status: 'READY', deletedAt: null }, select: { id: true, sourceRunId: true, sourceNodeRunId: true } });
  const blocked = ids.filter(id => !assets.some(asset => asset.id === id));
  for (const asset of assets) {
    if (manualReview) continue;
    if (graph.nodes.some(node => node.mediaReview?.assetId === asset.id && node.mediaReview.status !== 'accepted')) { blocked.push(asset.id); continue; }
    // Uploaded/imported originals need no generation-candidate review. Generated
    // assets retain provenance even if the source node is removed or reconnected.
    if (!asset.sourceRunId && !asset.sourceNodeRunId) continue;
    const latest = await prisma.auditLog.findFirst({ where: { userId, action: 'MV_MEDIA_REVIEW', entityType: 'Asset', entityId: asset.id }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], select: { data: true } });
    const data = latest?.data as { review?: { verdict?: string } } | null | undefined;
    if (data?.review?.verdict !== 'PASS') blocked.push(asset.id);
  }
  if (blocked.length && manualReview) throw new DomainError('MV_REFERENCE_UNAVAILABLE', `参考素材不存在或尚未就绪：${blocked.join('、')}`, 422, { assetIds: blocked });
  if (blocked.length) throw new DomainError('MV_REFERENCE_REVIEW_REQUIRED', `参考素材尚未通过实际审片：${blocked.join('、')}。先在原生成节点调用 mv_review；改为直接素材引用不能绕过验收。未提交付费视频。`, 422, { assetIds: blocked });
}
