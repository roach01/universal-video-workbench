import dagre from '@dagrejs/dagre';
export interface CanvasLayoutRect { id: string; width: number; height: number }
const RANK_GAP = 92;
const NODE_GAP = 44;
const DENSE_LAYER_THRESHOLD = 4;
const DENSE_LAYER_MAX_ROWS = 4;
const DENSE_LAYER_TARGET_ASPECT = 1.25;

export function layoutRectangles(nodes: CanvasLayoutRect[], edges: Array<{ source: string; target: string }>): Map<string, { x: number; y: number }> {
  if (!nodes.length) return new Map();
  const graph = new dagre.graphlib.Graph().setDefaultEdgeLabel(() => ({}));
  graph.setGraph({ rankdir: 'LR', ranksep: RANK_GAP, nodesep: NODE_GAP, marginx: 0, marginy: 0 });
  for (const node of nodes) graph.setNode(node.id, { width: node.width, height: node.height });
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
    items.push({ node, size: { width: node.width, height: node.height }, order: point.order ?? point.y });
    layers.set(rank, items);
  }
  const packedLayers = [...layers.entries()]
    .sort(([left], [right]) => left - right)
    .map(([, items]) => packLayer(items.sort((left, right) => left.order - right.order)));
  const canvasHeight = Math.max(...packedLayers.map((layer) => layer.height));
  const positions = new Map<string, { x: number; y: number }>();
  let x = 0;
  for (const layer of packedLayers) {
    const y = (canvasHeight - layer.height) / 2;
    for (const item of layer.items) positions.set(item.id, { x: x + item.position.x, y: y + item.position.y });
    x += layer.width + RANK_GAP;
  }
  return positions;
}

interface LayerItem {
  node: CanvasLayoutRect;
  size: { width: number; height: number };
  order: number;
}

interface PackedLayer {
  width: number;
  height: number;
  items: Array<{ id: string; position: { x: number; y: number } }>;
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
