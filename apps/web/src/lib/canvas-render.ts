import { selectCoverArtifact, type RunDetailDto } from '@uvb/contracts';
import type { ReferencePreview, CanvasFlowNode, NodeRuntime, WorkflowNode } from '../types';
import { isWorkflowGroup } from '../types';

interface CanvasRenderOptions {
  runtimeByNode: ReadonlyMap<string, NodeRuntime>;
  assetUrls?: ReadonlyMap<string, string>;
  mentionNames: Record<string, string>;
  mentionSources: Record<string, ReferencePreview>;
  onRename: (nodeId: string, name: string) => void;
  onRun: (nodeId: string) => void;
}

interface CanvasRenderCacheEntry {
  source: CanvasFlowNode;
  runtime?: NodeRuntime | undefined;
  assetUrls?: ReadonlyMap<string, string>;
  mentionNames?: Record<string, string>;
  mentionSources?: Record<string, ReferencePreview>;
  onRename: (nodeId: string, name: string) => void;
  onRun?: (nodeId: string) => void;
  childCount?: number;
  rendered: CanvasFlowNode;
}

export type CanvasRenderCache = Map<string, CanvasRenderCacheEntry>;

const artifactOutputKind = {
  TEXT: 'text',
  JSON: 'json',
  IMAGE: 'image',
  AUDIO: 'audio',
  VIDEO: 'video',
  FILE: 'file',
} as const;
const emptyAssetUrls = new Map<string, string>();
const runtimeActivityRank: Record<NodeRuntime['status'], number> = {
  RUNNING: 2,
  SUBMITTING: 2,
  WAITING: 1,
  SUCCEEDED: 0,
  FAILED: 0,
  BLOCKED: 0,
  NEEDS_REVIEW: 0,
  CANCELLED: 0,
};

export function runtimeByNodeFromRuns(runs: RunDetailDto[]): Map<string, NodeRuntime> {
  const candidates = new Map<string, { runtime: NodeRuntime; rank: number; runCreatedAt: string }>();
  for (const run of runs) {
    for (const nodeRun of run.nodeRuns.filter((item) => item.attempt === run.attempt)) {
      const runtime = { ...nodeRun, artifacts: run.artifacts.filter((artifact) => artifact.nodeRunId === nodeRun.id) };
      const rank = runtimeActivityRank[runtime.status];
      const current = candidates.get(nodeRun.nodeId);
      if (current
        && (current.rank > rank
          || (current.rank === rank && current.runCreatedAt > run.createdAt)
          || (current.rank === rank && current.runCreatedAt === run.createdAt && current.runtime.updatedAt >= runtime.updatedAt))) continue;
      candidates.set(nodeRun.nodeId, { runtime, rank, runCreatedAt: run.createdAt });
    }
  }
  return new Map([...candidates].map(([nodeId, candidate]) => [nodeId, candidate.runtime]));
}

export function runtimeFromResultSnapshot(
  node: WorkflowNode,
  assetUrls: ReadonlyMap<string, string>,
): NodeRuntime | undefined {
  const snapshot = node.data.resultSnapshot;
  if (!snapshot) return undefined;
  const nodeRunId = `snapshot:${node.id}`;
  return {
    id: nodeRunId,
    nodeId: node.id,
    nodeType: node.data.nodeType,
    status: 'SUCCEEDED',
    attempt: 0,
    provider: 'cache',
    input: null,
    output: snapshot.output,
    errorCategory: null,
    errorMessage: null,
    diagnostic: null,
    startedAt: snapshot.capturedAt,
    finishedAt: snapshot.capturedAt,
    updatedAt: snapshot.capturedAt,
    artifacts: snapshot.artifacts.map((artifact, index) => ({
      id: `${nodeRunId}:${index}`,
      nodeRunId,
      assetId: artifact.assetId,
      kind: artifact.kind,
      name: artifact.name,
      mimeType: artifact.mimeType,
      textContent: artifact.textContent,
      jsonContent: artifact.jsonContent,
      ...(artifact.assetId && assetUrls.get(artifact.assetId) ? { url: assetUrls.get(artifact.assetId)! } : {}),
      createdAt: artifact.createdAt,
    })),
  };
}

export function decorateCanvasNodes(
  nodes: CanvasFlowNode[],
  previousCache: CanvasRenderCache,
  options: CanvasRenderOptions,
): { nodes: CanvasFlowNode[]; cache: CanvasRenderCache } {
  const assetUrls = options.assetUrls ?? emptyAssetUrls;
  const childCounts = new Map<string, number>();
  for (const node of nodes) {
    if (node.parentId) childCounts.set(node.parentId, (childCounts.get(node.parentId) ?? 0) + 1);
  }

  const cache: CanvasRenderCache = new Map();
  const renderedNodes = nodes.map((node): CanvasFlowNode => {
    const previous = previousCache.get(node.id);
    if (isWorkflowGroup(node)) {
      const childCount = childCounts.get(node.id) ?? 0;
      if (previous
        && previous.source === node
        && previous.childCount === childCount
        && previous.onRename === options.onRename) {
        cache.set(node.id, previous);
        return previous.rendered;
      }
      const data = previous
        && previous.source.data === node.data
        && previous.childCount === childCount
        && previous.onRename === options.onRename
        ? previous.rendered.data
        : { ...node.data, childCount, onRename: options.onRename };
      const rendered: CanvasFlowNode = {
        ...node,
        data: data as typeof node.data,
      };
      cache.set(node.id, { source: node, childCount, onRename: options.onRename, rendered });
      return rendered;
    }

    const previousWorkflow = previous && !isWorkflowGroup(previous.rendered) ? previous : undefined;
    const liveRuntime = options.runtimeByNode.get(node.id);
    const runtime = liveRuntime ?? (previousWorkflow
      && previousWorkflow.source.data.resultSnapshot === node.data.resultSnapshot
      && previousWorkflow.assetUrls === assetUrls
      ? previousWorkflow.runtime
      : runtimeFromResultSnapshot(node, assetUrls));
    if (previous
      && previous.source === node
      && previous.runtime === runtime
      && previous.assetUrls === assetUrls
      && previous.mentionNames === options.mentionNames
      && previous.mentionSources === options.mentionSources
      && previous.onRename === options.onRename
      && previous.onRun === options.onRun) {
      cache.set(node.id, previous);
      return previous.rendered;
    }

    const artifact = runtime ? selectCoverArtifact(runtime.artifacts, node.data.coverAssetId) : undefined;
    const outputKind = artifact ? artifactOutputKind[artifact.kind] : undefined;
    const canReuseData = previousWorkflow
      && previousWorkflow.source.data === node.data
      && previousWorkflow.runtime === runtime
      && previousWorkflow.assetUrls === assetUrls
      && previousWorkflow.mentionNames === options.mentionNames
      && previousWorkflow.mentionSources === options.mentionSources
      && previousWorkflow.onRename === options.onRename
      && previousWorkflow.onRun === options.onRun;
    const data: WorkflowNode['data'] = canReuseData ? (previousWorkflow.rendered as WorkflowNode).data : {
      ...node.data,
      ...(runtime ? { runtime } : {}),
      ...(artifact && outputKind ? { output: { port: 'output' as const, kind: outputKind, file: artifact.name } } : {}),
      mentionNames: options.mentionNames,
      mentionSources: options.mentionSources,
      onRename: options.onRename,
      onRun: options.onRun,
    };
    const rendered: CanvasFlowNode = {
      ...node,
      data,
    };
    cache.set(node.id, {
      source: node,
      runtime,
      assetUrls,
      mentionNames: options.mentionNames,
      mentionSources: options.mentionSources,
      onRename: options.onRename,
      onRun: options.onRun,
      rendered,
    });
    return rendered;
  });

  return { nodes: renderedNodes, cache };
}
