import type { CanvasFlowNode, WorkflowNode } from '../types';
import { describe, expect, it, vi } from 'vitest';
import { decorateCanvasNodes } from '../lib/canvas-render';

const makeNode = (id: string, x: number): WorkflowNode => ({
  id,
  type: 'workbench',
  position: { x, y: 0 },
  data: {
    name: id,
    kind: 'INPUT',
    glyph: 'TXT',
    summary: 'input.text',
    nodeType: 'input.text',
    config: { text: id },
  },
});

describe('canvas render decoration', () => {
  it('preserves untouched node objects while one node moves', () => {
    const firstSource: CanvasFlowNode[] = [makeNode('moving', 0), makeNode('still', 240)];
    const options = {
      runtimeByNode: new Map(),
      mentionNames: { moving: 'moving', still: 'still' },
      mentionSources: {},
      onRename: vi.fn(),
      onRun: vi.fn(),
    };
    const first = decorateCanvasNodes(firstSource, new Map(), options);
    const secondSource: CanvasFlowNode[] = [
      { ...firstSource[0]!, position: { x: 80, y: 20 } },
      firstSource[1]!,
    ];

    const second = decorateCanvasNodes(secondSource, first.cache, options);

    expect(second.nodes[0]).not.toBe(first.nodes[0]);
    expect(second.nodes[0]!.data).toBe(first.nodes[0]!.data);
    expect(second.nodes[1]).toBe(first.nodes[1]);
    expect(second.nodes[1]!.data).toBe(first.nodes[1]!.data);
  });
});
