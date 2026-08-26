import { describe, expect, it } from 'vitest';
import type { Edge } from '@xyflow/react';
import { copyCanvasSelection, duplicateConnectedEdges, pasteCanvasSelection } from '../lib/canvas-duplicate';
import type { CanvasFlowNode, WorkflowGroupNode, WorkflowNode } from '../types';

const contentNode = (id: string, parentId?: string): WorkflowNode => ({
  id,
  type: 'workbench',
  position: { x: 10, y: 20 },
  ...(parentId ? { parentId, extent: 'parent' as const } : {}),
  data: { name: id, kind: 'INPUT', glyph: 'TXT', summary: id, nodeType: 'input.text', config: { text: id } },
});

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

  it('copies and pastes selected nodes with their internal and external relationships', () => {
    const nodes: CanvasFlowNode[] = [contentNode('source'), contentNode('selected-a'), contentNode('selected-b'), contentNode('target')];
    const edges: Edge[] = [
      { id: 'incoming', source: 'source', target: 'selected-a' },
      { id: 'internal', source: 'selected-a', target: 'selected-b' },
      { id: 'outgoing', source: 'selected-b', target: 'target' },
    ];
    const clipboard = copyCanvasSelection(nodes, edges, ['selected-a', 'selected-b']);
    const ids = ['copy-a', 'copy-b'];
    const pasted = pasteCanvasSelection(clipboard, () => ids.shift()!, 32);

    expect(pasted.nodes.map((node) => node.id)).toEqual(['copy-a', 'copy-b']);
    expect(pasted.nodes.map((node) => node.position)).toEqual([{ x: 42, y: 52 }, { x: 42, y: 52 }]);
    expect(pasted.edges.map(({ source, target }) => ({ source, target }))).toEqual([
      { source: 'source', target: 'copy-a' },
      { source: 'copy-a', target: 'copy-b' },
      { source: 'copy-b', target: 'target' },
    ]);
  });

  it('copies a selected group together with its children and remaps their parent', () => {
    const group: WorkflowGroupNode = { id: 'group', type: 'group', position: { x: 0, y: 0 }, style: { width: 320, height: 200 }, data: { name: '分组', childCount: 1 } };
    const clipboard = copyCanvasSelection([group, contentNode('child', 'group')], [], ['group']);
    const ids = ['group-copy', 'child-copy'];
    const pasted = pasteCanvasSelection(clipboard, () => ids.shift()!, 24);

    expect(pasted.nodes).toHaveLength(2);
    expect(pasted.nodes.find((node) => node.id === 'child-copy')?.parentId).toBe('group-copy');
  });
});
