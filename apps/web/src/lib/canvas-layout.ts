import dagre from '@dagrejs/dagre';
import type { Edge, XYPosition } from '@xyflow/react';
import { isWorkflowGroup, isWorkflowNode, type CanvasFlowNode, type WorkflowNode } from '../types';

const GROUP_HEADER = 48;
const GROUP_PADDING = 22;
const DEFAULT_GROUP_WIDTH = 360;
const DEFAULT_GROUP_HEIGHT = 220;
export const IMAGE_RESULT_NODE_SIZE = { width: 248, height: 328 } as const;
export const VIDEO_RESULT_NODE_SIZE = { width: 320, height: 288 } as const;

export function canvasNodeSize(node: CanvasFlowNode): { width: number; height: number } {
  if (isWorkflowGroup(node)) {
    return {
      width: node.width ?? numericDimension(node.style?.width) ?? DEFAULT_GROUP_WIDTH,
      height: node.height ?? numericDimension(node.style?.height) ?? DEFAULT_GROUP_HEIGHT,
    };
  }
  const explicitWidth = node.width ?? numericDimension(node.style?.width);
  const explicitHeight = node.height ?? numericDimension(node.style?.height);
  const measuredWidth = node.measured?.width;
  const measuredHeight = node.measured?.height;
  const hasImageResult = node.data.nodeType === 'generate.image'
    && node.data.resultSnapshot?.artifacts.some((artifact) => artifact.kind === 'IMAGE');
  const fallback = hasImageResult
    ? IMAGE_RESULT_NODE_SIZE
    : node.data.previewAsset
    ? { width: 232, height: node.data.previewAsset.kind === 'audio' ? 126 : 188 }
    : node.data.nodeType === 'input.text' ? { width: 248, height: 164 } : { width: 216, height: 98 };
  return {
    width: explicitWidth ?? measuredWidth ?? fallback.width,
    height: explicitHeight ?? measuredHeight ?? fallback.height,
  };
}

export function layoutCanvasNodes(nodes: CanvasFlowNode[], edges: Edge[]): CanvasFlowNode[] {
  const contentNodes = nodes.filter(isWorkflowNode);
  let groups = nodes.filter(isWorkflowGroup).map((group) => ({ ...group, style: { ...group.style } }));
  let content = contentNodes.map((node) => ({ ...node }));

  for (const group of groups) {
    const children = content.filter((node) => node.parentId === group.id);
    if (!children.length) continue;
    const childIds = new Set(children.map((node) => node.id));
    const positions = layoutSet(children, edges.filter((edge) => childIds.has(edge.source) && childIds.has(edge.target)));
    let maxRight = 0;
    let maxBottom = 0;
    content = content.map((node) => {
      if (node.parentId !== group.id) return node;
      const size = canvasNodeSize(node);
      const placed = positions.get(node.id) ?? node.position;
      const position = { x: placed.x + GROUP_PADDING, y: placed.y + GROUP_HEADER };
      maxRight = Math.max(maxRight, position.x + size.width);
      maxBottom = Math.max(maxBottom, position.y + size.height);
      return { ...node, position };
    });
    const width = Math.max(280, maxRight + GROUP_PADDING);
    const height = Math.max(160, maxBottom + GROUP_PADDING);
    groups = groups.map((current) => current.id === group.id ? { ...current, style: { ...current.style, width, height } } : current);
  }

  const representative = new Map(content.map((node) => [node.id, node.parentId ?? node.id]));
  const topLevelNodes: CanvasFlowNode[] = [...groups, ...content.filter((node) => !node.parentId)];
  const seenEdges = new Set<string>();
  const topLevelEdges = edges.flatMap((edge) => {
    const source = representative.get(edge.source) ?? edge.source;
    const target = representative.get(edge.target) ?? edge.target;
    const key = `${source}:${target}`;
    if (source === target || seenEdges.has(key)) return [];
    seenEdges.add(key);
    return [{ ...edge, source, target }];
  });
  const topPositions = layoutSet(topLevelNodes, topLevelEdges);
  groups = groups.map((group) => ({ ...group, position: topPositions.get(group.id) ?? group.position }));
  content = content.map((node) => node.parentId ? node : { ...node, position: topPositions.get(node.id) ?? node.position });

  return [...groups, ...content];
}

function layoutSet(nodes: CanvasFlowNode[], edges: Edge[]): Map<string, XYPosition> {
  if (!nodes.length) return new Map();
  const graph = new dagre.graphlib.Graph().setDefaultEdgeLabel(() => ({}));
  graph.setGraph({ rankdir: 'LR', ranksep: 92, nodesep: 44, marginx: 0, marginy: 0 });
  for (const node of nodes) graph.setNode(node.id, canvasNodeSize(node));
  const ids = new Set(nodes.map((node) => node.id));
  for (const edge of edges) {
    if (ids.has(edge.source) && ids.has(edge.target)) graph.setEdge(edge.source, edge.target);
  }
  dagre.layout(graph);
  return new Map(nodes.map((node) => {
    const point = graph.node(node.id) as { x: number; y: number };
    const size = canvasNodeSize(node);
    return [node.id, { x: point.x - size.width / 2, y: point.y - size.height / 2 }];
  }));
}

function numericDimension(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') {
    const parsed = Number.parseFloat(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

export function groupDimensions(nodes: WorkflowNode[]): { position: XYPosition; width: number; height: number } {
  const left = Math.min(...nodes.map((node) => node.position.x));
  const top = Math.min(...nodes.map((node) => node.position.y));
  const right = Math.max(...nodes.map((node) => node.position.x + canvasNodeSize(node).width));
  const bottom = Math.max(...nodes.map((node) => node.position.y + canvasNodeSize(node).height));
  return {
    position: { x: left - GROUP_PADDING, y: top - GROUP_HEADER },
    width: right - left + GROUP_PADDING * 2,
    height: bottom - top + GROUP_HEADER + GROUP_PADDING,
  };
}
