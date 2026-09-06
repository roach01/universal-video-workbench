import type { CanvasGraph, CanvasNode, NodeRuntimeDto } from '@uvb/contracts';
import { mvCoverage } from './mv-coverage';
import { productionRunDisabledReason } from './production-run-readiness';

export function mvDeliveryProgress(graph: CanvasGraph, runtimes: NodeRuntimeDto[], hasMaster: boolean) {
  const shots = graph.nodes.filter((node): node is Extract<CanvasNode, { type: 'generate.video' }> => node.type === 'generate.video' && node.config.productionRole !== 'camera.preview');
  const byNode = new Map(runtimes.map(runtime => [runtime.nodeId, runtime]));
  const hasOutputAssets = (output: unknown) => Boolean(output && typeof output === 'object'
    && 'assetIds' in output && Array.isArray(output.assetIds) && output.assetIds.some(id => typeof id === 'string' && id));
  const hasCandidate = (node: typeof shots[number]) => Boolean(node.selectedOutputAssetId
    || node.resultSnapshot?.artifacts.some(artifact => artifact.kind === 'VIDEO' && artifact.assetId)
    || hasOutputAssets(node.resultSnapshot?.output)
    || byNode.get(node.id)?.artifacts.some(artifact => artifact.kind === 'VIDEO' && artifact.assetId)
    || hasOutputAssets(byNode.get(node.id)?.output)
    || byNode.get(node.id)?.candidateAssetIds?.length);
  const approved = (node: typeof shots[number]) => Boolean(!node.disabled && node.selectedOutputAssetId
    && node.mediaReview?.status === 'accepted' && node.mediaReview.assetId === node.selectedOutputAssetId);
  const generated = shots.filter(hasCandidate).length;
  const reviewed = shots.filter(approved).length;
  const unplanned = shots.find(node => node.disabled || !node.config.editMapping
    || Boolean(productionRunDisabledReason(node.type, node.config)));
  const failed = shots.find(node => ['FAILED', 'BLOCKED', 'NEEDS_REVIEW', 'CANCELLED'].includes(byNode.get(node.id)?.status ?? '') && !hasCandidate(node));
  const ungenerated = shots.find(node => !hasCandidate(node));
  const unreviewed = shots.find(node => !approved(node));
  const coverage = mvCoverage(shots);
  const next = !hasMaster ? { message: '先导入完整原曲', action: '导入原曲', nodeId: null }
    : !shots.length ? { message: '由 MV 导演规划分镜', action: '打开导演', nodeId: null }
      : unplanned ? { message: `${unplanned.name}：${productionRunDisabledReason(unplanned.type, unplanned.config) || '分镜尚未就绪'}`, action: '查看分镜', nodeId: unplanned.id }
        : failed ? { message: `${failed.name}：生成受阻，检查错误后继续`, action: '查看问题', nodeId: failed.id }
          : ungenerated ? { message: `${ungenerated.name}：${['WAITING', 'SUBMITTING', 'RUNNING'].includes(byNode.get(ungenerated.id)?.status ?? '') ? '正在等待生成完成' : '等待生成'}`, action: '查看镜头', nodeId: ungenerated.id }
            : unreviewed ? { message: `${unreviewed.name}：${unreviewed.mediaReview?.status === 'rejected' ? '审片未通过，等待修复' : '选择候选并完成初审'}`, action: '去审片', nodeId: unreviewed.id }
              : coverage.gaps.length || !coverage.totalMs ? { message: '剪辑时间轴有缺口或无效区间，请检查映射', action: '检查时间轴', nodeId: shots[0]!.id }
                : { message: '所有镜头已初审，可合成完整 MV', action: '导出完整 MV', nodeId: null };
  return { total: shots.length, generated, reviewed, next, readyToExport: next.action === '导出完整 MV' };
}
