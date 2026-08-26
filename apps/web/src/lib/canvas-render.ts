import type { ReferencePreview, CanvasFlowNode, NodeRuntime, WorkflowNode } from '../types';
import { isWorkflowGroup } from '../types';

interface CanvasRenderOptions {
  runtimeByNode: ReadonlyMap<string, NodeRuntime>;
  mentionNames: Record<string, string>;
  mentionSources: Record<string, ReferencePreview>;
  onRename: (nodeId: string, name: string) => void;
  onRun: (nodeId: string) => void;
}

interface CanvasRenderCacheEntry {
  source: CanvasFlowNode;
  runtime?: NodeRuntime | undefined;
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
} as const;

export function decorateCanvasNodes(
  nodes: CanvasFlowNode[],
  previousCache: CanvasRenderCache,
  options: CanvasRenderOptions,
): { nodes: CanvasFlowNode[]; cache: CanvasRenderCache } {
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

    const runtime = options.runtimeByNode.get(node.id);
    const previousWorkflow = previous && !isWorkflowGroup(previous.rendered) ? previous : undefined;
    if (previous
      && previous.source === node
      && previous.runtime === runtime
      && previous.mentionNames === options.mentionNames
      && previous.mentionSources === options.mentionSources
      && previous.onRename === options.onRename
      && previous.onRun === options.onRun) {
      cache.set(node.id, previous);
      return previous.rendered;
    }

    const artifact = runtime?.artifacts[0];
    const outputKind = artifact ? artifactOutputKind[artifact.kind] : undefined;
    const canReuseData = previousWorkflow
      && previousWorkflow.source.data === node.data
      && previousWorkflow.runtime === runtime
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
