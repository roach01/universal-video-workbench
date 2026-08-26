import type { Edge } from '@xyflow/react';

export function removeCanvasEdges(edges: Edge[], edgeIds: Iterable<string>): Edge[] {
  const ids = new Set(edgeIds);
  return ids.size ? edges.filter((edge) => !ids.has(edge.id)) : edges;
}

export function connectReferenceEdge(edges: Edge[], source: string, target: string, id: string): Edge[] {
  if (source === target || edges.some((edge) => edge.source === source && edge.target === target)) return edges;
  return [...edges, { id, source, target, animated: false }];
}
