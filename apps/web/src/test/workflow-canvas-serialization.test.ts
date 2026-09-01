import { describe, expect, it } from 'vitest';
import type { CanvasFlowNode } from '../types';
import { toCanvasGraph } from '../components/WorkflowCanvas';

describe('WorkflowCanvas serialization', () => {
  it('clamps oversized node dimensions to the canvas schema limits', () => {
    const node = {
      id: 'long-text',
      type: 'workbench',
      position: { x: 0, y: 0 },
      width: 720,
      height: 11_666,
      measured: { width: 720, height: 11_666 },
      data: {
        name: '超长文本',
        kind: 'INPUT',
        glyph: 'TXT',
        nodeType: 'input.text',
        config: { text: '很长的内容' },
        summary: 'input.text',
        output: { port: 'output', kind: 'text', file: '超长文本.out' },
      },
    } as CanvasFlowNode;

    const serialized = toCanvasGraph([node], [], { x: 0, y: 0, zoom: 1 });

    expect(serialized.nodes[0]).toMatchObject({ width: 720, height: 1_600 });
  });
});
