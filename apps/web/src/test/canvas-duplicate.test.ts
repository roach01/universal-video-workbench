import { describe, expect, it } from 'vitest';
import type { Edge } from '@xyflow/react';
import { duplicateConnectedEdges } from '../lib/canvas-duplicate';

describe('duplicateConnectedEdges', () => {
  it('copies incoming, outgoing and self-loop edges while preserving their metadata', () => {
    const edges: Edge[] = [
      { id: 'incoming', source: 'source', target: 'original', sourceHandle: 'out', targetHandle: 'in', animated: true },
      { id: 'outgoing', source: 'original', target: 'target', data: { channel: 'image' } },
      { id: 'self-loop', source: 'original', target: 'original' },
      { id: 'unrelated', source: 'other-a', target: 'other-b' },
    ];

    const copies = duplicateConnectedEdges(edges, 'original', 'duplicate');

    expect(copies).toHaveLength(3);
    expect(copies.map(({ source, target }) => ({ source, target }))).toEqual([
      { source: 'source', target: 'duplicate' },
      { source: 'duplicate', target: 'target' },
      { source: 'duplicate', target: 'duplicate' },
    ]);
    expect(copies[0]).toMatchObject({ sourceHandle: 'out', targetHandle: 'in', animated: true, selected: false });
    expect(copies[1]?.data).toEqual({ channel: 'image' });
    expect(new Set(copies.map((edge) => edge.id)).size).toBe(copies.length);
    expect(copies.some((edge) => edge.id === 'incoming' || edge.id === 'outgoing' || edge.id === 'self-loop')).toBe(false);
  });
});
