import { selectedReferenceAssetIds, type CanvasGraph } from '@uvb/contracts';
import { selectVideoInputNodeIds } from '../runs/run-selection.js';
interface VideoInputState { nodeId: string; output: unknown; }
function assetIdsFromOutput(output: unknown): string[] { return output && typeof output === 'object' && 'assetIds' in output && Array.isArray(output.assetIds) ? output.assetIds.filter((id): id is string => typeof id === 'string') : []; }
export function resolveVideoInputSources(
  nodeId: string,
  renderedPrompt: string,
  graph: CanvasGraph,
  upstream: VideoInputState[],
  options: { deduplicateAssets?: boolean } = {},
): Array<{ nodeId: string; assetIds: string[] }> {
  const states = new Map(upstream.map((state) => [state.nodeId, state]));
  const seenAssetIds = new Set<string>();
  return selectVideoInputNodeIds(graph, nodeId, renderedPrompt, (sourceId) => assetIdsFromOutput(states.get(sourceId)?.output).length > 0)
    .flatMap((sourceId) => {
      const source = graph.nodes.find((candidate) => candidate.id === sourceId);
      if (!source) return [];
      const staticAssetIds = source.type === 'asset.reference' ? source.config.assetIds : [];
      const assetIds = selectedReferenceAssetIds([...new Set([...staticAssetIds, ...assetIdsFromOutput(states.get(source.id)?.output)])], source.selectedOutputAssetId).filter((assetId) => {
        if (options.deduplicateAssets === false) return true;
        if (seenAssetIds.has(assetId)) return false;
        seenAssetIds.add(assetId);
        return true;
      });
      return assetIds.length ? [{ nodeId: sourceId, assetIds }] : [];
    });
}
