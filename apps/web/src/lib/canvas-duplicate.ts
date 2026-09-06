import type { Edge } from '@xyflow/react';
import type { CanvasNodeResultSnapshot } from '@uvb/contracts';
import cloneDeep from 'lodash-es/cloneDeep';
import { isWorkflowGroup, isWorkflowNode, type CanvasFlowNode, type NodeRuntime } from '../types';

export interface CanvasClipboard {
  nodes: CanvasFlowNode[];
  edges: Edge[];
}

export function resultSnapshotFromRuntime(runtime: NodeRuntime | undefined): CanvasNodeResultSnapshot | undefined {
  if (!runtime || runtime.status !== 'SUCCEEDED' || runtime.output === null) return undefined;
  return {
    output: cloneDeep(runtime.output),
    artifacts: runtime.artifacts.map((artifact) => ({
      assetId: artifact.assetId,
      kind: artifact.kind,
      name: artifact.name,
      mimeType: artifact.mimeType,
      textContent: artifact.textContent,
      jsonContent: cloneDeep(artifact.jsonContent),
      createdAt: artifact.createdAt,
    })),
    capturedAt: runtime.finishedAt ?? runtime.updatedAt,
  };
}

export function duplicateConnectedEdges(edges: Edge[], originalNodeId: string, duplicateNodeId: string): Edge[] {
  let sequence = 0;
  return edges.flatMap((edge) => {
    if (edge.source !== originalNodeId && edge.target !== originalNodeId) return [];
    sequence += 1;
    const { stableKey: _managedKey, ...copy } = edge as Edge & { stableKey?: string };
    return [{
      ...copy,
      id: `e-${duplicateNodeId}-${sequence}`,
      source: edge.source === originalNodeId ? duplicateNodeId : edge.source,
      target: edge.target === originalNodeId ? duplicateNodeId : edge.target,
      selected: false,
    }];
  });
}

export function copyCanvasSelection(
  nodes: CanvasFlowNode[],
  edges: Edge[],
  selectedIds: string[],
  runtimeByNode: ReadonlyMap<string, NodeRuntime> = new Map(),
): CanvasClipboard {
  const includedIds = new Set(selectedIds);
  for (const node of nodes) {
    if (isWorkflowGroup(node) && includedIds.has(node.id)) {
      for (const child of nodes) {
        if (child.parentId === node.id) includedIds.add(child.id);
      }
    }
  }
  return cloneDeep({
    nodes: nodes.filter((node) => includedIds.has(node.id)).map((node): CanvasFlowNode => {
      if (!isWorkflowNode(node)) return node;
      const runtime = runtimeByNode.get(node.id) ?? node.data.runtime;
      const resultSnapshot = resultSnapshotFromRuntime(runtime) ?? node.data.resultSnapshot;
      const { runtime: _runtime, ...data } = node.data;
      return { ...node, data: { ...data, ...(resultSnapshot ? { resultSnapshot } : {}) } };
    }),
    edges: edges.filter((edge) => includedIds.has(edge.source) || includedIds.has(edge.target)),
  });
}

export function pasteCanvasSelection(clipboard: CanvasClipboard, createId: () => string, offset: number): CanvasClipboard {
  const idMap = new Map(clipboard.nodes.map((node) => [node.id, createId()]));
  const nodes = cloneDeep(clipboard.nodes).map((node): CanvasFlowNode => {
    const id = idMap.get(node.id)!;
    const copiedParentId = node.parentId ? idMap.get(node.parentId) : undefined;
    const positionOffset = copiedParentId ? 0 : offset;
    const copy = {
      ...node,
      id,
      position: { x: node.position.x + positionOffset, y: node.position.y + positionOffset },
      selected: true,
      ...(copiedParentId ? { parentId: copiedParentId } : {}),
      data: { ...node.data, name: `${node.data.name} 副本` },
    } as CanvasFlowNode;
    if (!isWorkflowNode(copy)) return copy;

    const remapTokenString = (value: unknown) => typeof value === 'string'
      ? value.replace(/\{\{node:([^{}]+)\}\}/g, (token, nodeId: string) => `{{node:${idMap.get(nodeId) ?? nodeId}}}`)
      : value;
    const remapTokenValue = (value: unknown): unknown => {
      if (typeof value === 'string') return remapTokenString(value);
      if (Array.isArray(value)) return value.map(remapTokenValue);
      if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, remapTokenValue(item)]));
      return value;
    };
    const config = { ...copy.data.config };
    if (config.videoFrame && typeof config.videoFrame === 'object' && 'sourceNodeId' in config.videoFrame && typeof config.videoFrame.sourceNodeId === 'string') {
      config.videoFrame = { ...config.videoFrame, sourceNodeId: idMap.get(config.videoFrame.sourceNodeId) ?? config.videoFrame.sourceNodeId };
    }
    for (const key of ['text', 'prompt', 'input']) if (key in config) config[key] = remapTokenString(config[key]);
    if (config.content && typeof config.content === 'object') {
      const content = { ...(config.content as Record<string, unknown>) };
      content.template = remapTokenString(content.template);
      content.html = typeof content.html === 'string' ? content.html.replace(/data-id=(['"])([^'"]+)\1/g, (attribute, quote: string, nodeId: string) => `data-id=${quote}${idMap.get(nodeId) ?? nodeId}${quote}`) : content.html;
      if (Array.isArray(content.mentions)) content.mentions = content.mentions.map((nodeId) => typeof nodeId === 'string' ? idMap.get(nodeId) ?? nodeId : nodeId);
      config.content = content;
    }
    if (config.referenceRoles && typeof config.referenceRoles === 'object') {
      config.referenceRoles = Object.fromEntries(Object.entries(config.referenceRoles as Record<string, unknown>).map(([nodeId, role]) => [idMap.get(nodeId) ?? nodeId, role]));
    }
    const resultSnapshot = copy.data.resultSnapshot ? {
      ...copy.data.resultSnapshot,
      output: remapTokenValue(copy.data.resultSnapshot.output),
      artifacts: copy.data.resultSnapshot.artifacts.map((artifact) => ({
        ...artifact,
        textContent: artifact.textContent === null ? null : String(remapTokenString(artifact.textContent)),
        jsonContent: remapTokenValue(artifact.jsonContent),
      })),
    } : undefined;
    const { stableKey: _managedKey, productionSource: _productionSource, ...copiedData } = copy.data;
    return { ...copy, data: { ...copiedData, config, ...(resultSnapshot ? { resultSnapshot } : {}) } };
  });
  const edges = cloneDeep(clipboard.edges).map((edge, index) => {
    const { stableKey: _managedKey, ...copy } = edge as Edge & { stableKey?: string };
    const source = idMap.get(edge.source) ?? edge.source;
    const target = idMap.get(edge.target) ?? edge.target;
    return { ...copy, id: `e-${source}-${target}-${index + 1}`, source, target, selected: false };
  });
  return { nodes, edges };
}
