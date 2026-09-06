import type { CanvasGraph } from '@uvb/contracts';

/** The Director explicitly requests full node bodies; ordinary inspections carry metadata only. */
export function canvasInspectionGraph(graph: CanvasGraph, detailedNodeIds: string[] = []) {
  const detailed = new Set(detailedNodeIds);
  return {
    ...graph,
    nodes: graph.nodes.map(node => detailed.has(node.id) ? node : {
      id: node.id, type: node.type, name: node.name, position: node.position,
      stableKey: node.stableKey, productionSource: node.productionSource,
      selectedOutputAssetId: node.selectedOutputAssetId,
      ...(node.mediaReview ? { mediaReview: { assetId: node.mediaReview.assetId, status: node.mediaReview.status } } : {}),
      config: Object.fromEntries(Object.entries(node.config).filter(([key]) => ['assetIds', 'provider', 'model', 'modelId', 'imageModelId', 'imageProviderConfigId', 'comfyUiConfigId', 'comfyUiMode', 'durationSeconds', 'aspectRatio', 'resolution', 'generationCount', 'productionRole', 'editMapping'].includes(key))),
      ...(node.resultSnapshot ? { resultSnapshot: { artifacts: node.resultSnapshot.artifacts.map(artifact => ({ assetId: artifact.assetId, kind: artifact.kind, name: artifact.name })) } } : {}),
      contentOmitted: true,
    }),
    detailAccess: '默认不返回剧本、分镜正文或提示词。明确需要某节点正文时调用 canvas.inspect({nodeIds:[节点ID]})；剧本/分镜原稿用 production.inspectPlan({artifactIds:[产物ID]})。',
  };
}
