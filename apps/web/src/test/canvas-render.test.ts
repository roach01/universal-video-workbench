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

  it('hydrates a copied result snapshot as a successful cached runtime', () => {
    const source: WorkflowNode = {
      ...makeNode('copied-image', 0),
      data: {
        ...makeNode('copied-image', 0).data,
        nodeType: 'generate.image',
        resultSnapshot: {
          output: { kind: 'assets', assetIds: ['asset-1'] },
          artifacts: [{
            assetId: 'asset-1', kind: 'IMAGE', name: '篮球少年.png', mimeType: 'image/png',
            textContent: null, jsonContent: null, createdAt: '2026-08-27T01:00:00.000Z',
          }],
          capturedAt: '2026-08-27T01:00:00.000Z',
        },
      },
    };

    const rendered = decorateCanvasNodes([source], new Map(), {
      runtimeByNode: new Map(),
      assetUrls: new Map([['asset-1', 'https://signed.example/basketball.png']]),
      mentionNames: {},
      mentionSources: {},
      onRename: vi.fn(),
      onRun: vi.fn(),
    }).nodes[0] as WorkflowNode;

    expect(rendered.data.runtime).toMatchObject({ status: 'SUCCEEDED', provider: 'cache', output: { kind: 'assets', assetIds: ['asset-1'] } });
    expect(rendered.data.runtime?.artifacts[0]).toMatchObject({ assetId: 'asset-1', url: 'https://signed.example/basketball.png' });
    expect(rendered.data.output).toEqual({ port: 'output', kind: 'image', file: '篮球少年.png' });
  });
});
