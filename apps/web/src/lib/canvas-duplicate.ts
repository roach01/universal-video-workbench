import type { Edge } from '@xyflow/react';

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
