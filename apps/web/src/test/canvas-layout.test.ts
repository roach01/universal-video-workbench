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

const imageResultNode = (id: string): WorkflowNode => ({
  id,
  type: 'workbench',
  position: { x: 0, y: 0 },
  width: 248,
  height: 328,
  data: {
    name: id,
    kind: 'IMAGE API',
    glyph: 'T2I',
    summary: '图片产物',
    nodeType: 'generate.image',
    config: { prompt: id, size: '9:16', resolution: '1k', imageAssetIds: [] },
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

  it('keeps generated media nodes at the configured aspect-ratio size before and after output', () => {
    const before = imageResultNode('before');
    const after: WorkflowNode = {
      ...imageResultNode('after'),
      data: {
        ...imageResultNode('after').data,
        resultSnapshot: {
          output: { kind: 'assets', assetIds: ['asset-1'] },
          artifacts: [{ assetId: 'asset-1', kind: 'IMAGE', name: '结果.png', mimeType: 'image/png', textContent: null, jsonContent: null, createdAt: '2026-09-01T00:00:00.000Z' }],
          capturedAt: '2026-09-01T00:00:00.000Z',
        },
      },
    };

    expect(canvasNodeSize(before)).toEqual({ width: 200, height: 356 });
    expect(canvasNodeSize(after)).toEqual(canvasNodeSize(before));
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

  it('wraps a dense layer of generated artifacts into columns without overlap', () => {
    const outputs = Array.from({ length: 10 }, (_, index) => imageResultNode(`image-${index + 1}`));
    const nodes: CanvasFlowNode[] = [contentNode('source'), ...outputs, contentNode('sink')];
    const edges = outputs.flatMap((node) => [
      { id: `source-${node.id}`, source: 'source', target: node.id },
      { id: `${node.id}-sink`, source: node.id, target: 'sink' },
    ]);

    const laidOut = layoutCanvasNodes(nodes, edges);
    const placedOutputs = outputs.map((node) => laidOut.find((item) => item.id === node.id)!);
    const xCounts = new Map<number, number>();
    for (const node of placedOutputs) {
      const x = Math.round(node.position.x);
      xCounts.set(x, (xCounts.get(x) ?? 0) + 1);
    }

    expect(xCounts.size).toBeGreaterThan(1);
    expect(Math.max(...xCounts.values())).toBeLessThanOrEqual(4);
    for (let index = 0; index < placedOutputs.length; index += 1) {
      const current = placedOutputs[index]!;
      const currentSize = canvasNodeSize(current);
      for (const other of placedOutputs.slice(index + 1)) {
        const otherSize = canvasNodeSize(other);
        const separate = current.position.x + currentSize.width <= other.position.x
          || other.position.x + otherSize.width <= current.position.x
          || current.position.y + currentSize.height <= other.position.y
          || other.position.y + otherSize.height <= current.position.y;
        expect(separate).toBe(true);
      }
    }
    const sink = laidOut.find((node) => node.id === 'sink')!;
    expect(sink.position.x).toBeGreaterThan(Math.max(...placedOutputs.map((node) => node.position.x + canvasNodeSize(node).width)));
  });
});
