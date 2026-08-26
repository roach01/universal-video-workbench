import type { Edge } from '@xyflow/react';
import cloneDeep from 'lodash-es/cloneDeep';
import { isWorkflowGroup, isWorkflowNode, type CanvasFlowNode } from '../types';

export interface CanvasClipboard {
  nodes: CanvasFlowNode[];
  edges: Edge[];
}

export function duplicateConnectedEdges(edges: Edge[], originalNodeId: string, duplicateNodeId: string): Edge[] {
  let sequence = 0;
  return edges.flatMap((edge) => {
    if (edge.source !== originalNodeId && edge.target !== originalNodeId) return [];
    sequence += 1;
    return [{
      ...edge,
      id: `e-${duplicateNodeId}-${sequence}`,
      source: edge.source === originalNodeId ? duplicateNodeId : edge.source,
      target: edge.target === originalNodeId ? duplicateNodeId : edge.target,
      selected: false,
    }];
  });
}

export function copyCanvasSelection(nodes: CanvasFlowNode[], edges: Edge[], selectedIds: string[]): CanvasClipboard {
  const includedIds = new Set(selectedIds);
  for (const node of nodes) {
    if (isWorkflowGroup(node) && includedIds.has(node.id)) {
      for (const child of nodes) {
        if (child.parentId === node.id) includedIds.add(child.id);
      }
    }
  }
  return cloneDeep({
    nodes: nodes.filter((node) => includedIds.has(node.id)),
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
    const config = { ...copy.data.config };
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
    return { ...copy, data: { ...copy.data, config } };
  });
  const edges = cloneDeep(clipboard.edges).map((edge, index) => {
    const source = idMap.get(edge.source) ?? edge.source;
    const target = idMap.get(edge.target) ?? edge.target;
    return { ...edge, id: `e-${source}-${target}-${index + 1}`, source, target, selected: false };
  });
  return { nodes, edges };
}
