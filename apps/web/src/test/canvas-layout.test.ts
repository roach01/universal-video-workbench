import { describe, expect, it } from 'vitest';
import { canvasNodeSize, layoutCanvasNodes } from '../lib/canvas-layout';
import type { CanvasFlowNode, WorkflowNode } from '../types';

const contentNode = (id: string, parentId?: string): WorkflowNode => ({
  id,
  type: 'workbench',
  position: { x: 0, y: 0 },
  ...(parentId ? { parentId, extent: 'parent' as const } : {}),
  data: {
    name: id,
    kind: 'INPUT',
    glyph: 'TXT',
    summary: '内容',
    nodeType: 'input.text',
    config: { text: id },
  },
});

describe('canvas auto layout', () => {
  it('uses dimensions emitted by React Flow resizers for content nodes and groups', () => {
    expect(canvasNodeSize({ ...contentNode('resized'), width: 420, height: 260 })).toEqual({ width: 420, height: 260 });
    expect(canvasNodeSize({
      id: 'group-resized', type: 'group', position: { x: 0, y: 0 }, width: 640, height: 420,
      style: { width: 300, height: 180 }, data: { name: '分组', childCount: 0 },
    })).toEqual({ width: 640, height: 420 });
  });

  it('lays out grouped children before arranging the group with the remaining graph', () => {
    const nodes: CanvasFlowNode[] = [
      { id: 'group-1', type: 'group', position: { x: 0, y: 0 }, style: { width: 300, height: 180 }, data: { name: '分组', childCount: 2 } },
      contentNode('a', 'group-1'),
      contentNode('b', 'group-1'),
      contentNode('c'),
    ];
    const laidOut = layoutCanvasNodes(nodes, [
      { id: 'ab', source: 'a', target: 'b' },
      { id: 'bc', source: 'b', target: 'c' },
    ]);
    const group = laidOut[0];
    const a = laidOut.find((node) => node.id === 'a');
    const b = laidOut.find((node) => node.id === 'b');
    const c = laidOut.find((node) => node.id === 'c');

    expect(group?.type).toBe('group');
    expect(a?.parentId).toBe('group-1');
    expect(b?.parentId).toBe('group-1');
    expect(a?.position.y).toBeGreaterThanOrEqual(48);
    expect(b?.position.x).toBeGreaterThan(a?.position.x ?? 0);
    expect(Number(group?.style?.width)).toBeGreaterThan(400);
    expect(c?.position.x).toBeGreaterThan(group?.position.x ?? 0);
  });
});
