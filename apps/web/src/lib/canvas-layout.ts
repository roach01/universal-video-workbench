import dagre from '@dagrejs/dagre';
import type { Edge, XYPosition } from '@xyflow/react';
import { generatedMediaNodeDimensions, type CanvasNode } from '@uvb/contracts';
import { isWorkflowGroup, isWorkflowNode, type CanvasFlowNode, type WorkflowNode } from '../types';

const GROUP_HEADER = 48;
const GROUP_PADDING = 22;
const DEFAULT_GROUP_WIDTH = 360;
const DEFAULT_GROUP_HEIGHT = 220;
const RANK_GAP = 92;
const NODE_GAP = 44;
const DENSE_LAYER_THRESHOLD = 4;
const DENSE_LAYER_MAX_ROWS = 4;
const DENSE_LAYER_TARGET_ASPECT = 1.25;
export function generatedNodeSize(nodeType: CanvasNode['type'], config: Record<string, unknown>): { width: number; height: number } | null {
  if (nodeType === 'generate.image') return generatedMediaNodeDimensions(config.size === 'auto' ? '1:1' : typeof config.size === 'string' ? config.size : '1:1');
  if (nodeType === 'generate.video') return generatedMediaNodeDimensions(typeof config.aspectRatio === 'string' ? config.aspectRatio : '16:9');
  return null;
}

export function canvasNodeSize(node: CanvasFlowNode): { width: number; height: number } {
  if (isWorkflowGroup(node)) {
    return {
      width: node.width ?? numericDimension(node.style?.width) ?? DEFAULT_GROUP_WIDTH,
      height: node.height ?? numericDimension(node.style?.height) ?? DEFAULT_GROUP_HEIGHT,
    };
  }
  const generatedSize = generatedNodeSize(node.data.nodeType, node.data.config);
  if (generatedSize) return generatedSize;
  const explicitWidth = node.width ?? numericDimension(node.style?.width);
  const explicitHeight = node.height ?? numericDimension(node.style?.height);
  const measuredWidth = node.measured?.width;
  const measuredHeight = node.measured?.height;
  const fallback = node.data.previewAsset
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
  graph.setGraph({ rankdir: 'LR', ranksep: RANK_GAP, nodesep: NODE_GAP, marginx: 0, marginy: 0 });
  for (const node of nodes) graph.setNode(node.id, canvasNodeSize(node));
  const ids = new Set(nodes.map((node) => node.id));
  for (const edge of edges) {
    if (ids.has(edge.source) && ids.has(edge.target)) graph.setEdge(edge.source, edge.target);
  }
  dagre.layout(graph);

  const layers = new Map<number, LayerItem[]>();
  for (const node of nodes) {
    const point = graph.node(node.id) as { x: number; y: number; rank?: number; order?: number };
    const rank = point.rank ?? point.x;
    const items = layers.get(rank) ?? [];
    items.push({ node, size: canvasNodeSize(node), order: point.order ?? point.y });
    layers.set(rank, items);
  }
  const packedLayers = [...layers.entries()]
    .sort(([left], [right]) => left - right)
    .map(([, items]) => packLayer(items.sort((left, right) => left.order - right.order)));
  const canvasHeight = Math.max(...packedLayers.map((layer) => layer.height));
  const positions = new Map<string, XYPosition>();
  let x = 0;
  for (const layer of packedLayers) {
    const y = (canvasHeight - layer.height) / 2;
    for (const item of layer.items) positions.set(item.id, { x: x + item.position.x, y: y + item.position.y });
    x += layer.width + RANK_GAP;
  }
  return positions;
}

interface LayerItem {
  node: CanvasFlowNode;
  size: { width: number; height: number };
  order: number;
}

interface PackedLayer {
  width: number;
  height: number;
  items: Array<{ id: string; position: XYPosition }>;
}

function packLayer(items: LayerItem[]): PackedLayer {
  const rows = items.length > DENSE_LAYER_THRESHOLD ? denseLayerRows(items) : items.length;
  const columns = Array.from({ length: Math.ceil(items.length / rows) }, (_, index) => items.slice(index * rows, (index + 1) * rows));
  const columnSizes = columns.map((column) => ({
    width: Math.max(...column.map((item) => item.size.width)),
    height: column.reduce((total, item) => total + item.size.height, 0) + NODE_GAP * Math.max(0, column.length - 1),
  }));
  const width = columnSizes.reduce((total, column) => total + column.width, 0) + NODE_GAP * Math.max(0, columns.length - 1);
  const height = Math.max(...columnSizes.map((column) => column.height));
  const placed: PackedLayer['items'] = [];
  let x = 0;
  columns.forEach((column, columnIndex) => {
    const columnSize = columnSizes[columnIndex]!;
    let y = (height - columnSize.height) / 2;
    for (const item of column) {
      placed.push({ id: item.node.id, position: { x: x + (columnSize.width - item.size.width) / 2, y } });
      y += item.size.height + NODE_GAP;
    }
    x += columnSize.width + NODE_GAP;
  });
  return { width, height, items: placed };
}

function denseLayerRows(items: LayerItem[]): number {
  const maxRows = Math.min(DENSE_LAYER_MAX_ROWS, Math.ceil(items.length / 2));
  const maxWidth = Math.max(...items.map((item) => item.size.width));
  const maxHeight = Math.max(...items.map((item) => item.size.height));
  let bestRows = 2;
  let bestScore = Number.POSITIVE_INFINITY;
  for (let rows = 2; rows <= maxRows; rows += 1) {
    const columns = Math.ceil(items.length / rows);
    const width = columns * maxWidth + (columns - 1) * NODE_GAP;
    const height = rows * maxHeight + (rows - 1) * NODE_GAP;
    const emptyRatio = (columns * rows - items.length) / (columns * rows);
    const score = Math.abs(Math.log((width / height) / DENSE_LAYER_TARGET_ASPECT)) + emptyRatio * 0.08;
    if (score < bestScore) {
      bestRows = rows;
      bestScore = score;
    }
  }
  return bestRows;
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
