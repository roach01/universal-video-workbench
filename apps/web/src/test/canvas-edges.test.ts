import type { Edge } from '@xyflow/react';
import { describe, expect, it } from 'vitest';
import { connectReferenceEdge, removeCanvasEdges } from '../lib/canvas-edges';

const edges: Edge[] = [
  { id: 'edge-a', source: 'node-a', target: 'node-c' },
  { id: 'edge-b', source: 'node-b', target: 'node-c' },
];

describe('canvas edge operations', () => {
  it('removes only selected edge ids', () => {
    expect(removeCanvasEdges(edges, ['edge-a'])).toEqual([edges[1]]);
  });

  it('connects a replacement reference once', () => {
    const connected = connectReferenceEdge([], 'node-a', 'node-c', 'edge-reference');
    expect(connected).toEqual([{ id: 'edge-reference', source: 'node-a', target: 'node-c', animated: false }]);
    expect(connectReferenceEdge(connected, 'node-a', 'node-c', 'duplicate')).toBe(connected);
  });
});
