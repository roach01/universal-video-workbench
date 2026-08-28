import { describe, expect, it } from 'vitest';
import { applyCanvasOperationBatch, applyNormalizedCanvasOperations, type CanvasGraph } from '../src/index.js';

const emptyGraph: CanvasGraph = {
  nodes: [],
  edges: [],
  groups: [],
  viewport: { x: 0, y: 0, zoom: 1 },
};

describe('canvas agent operations', () => {
  it('maps temporary node and edge ids to server-generated ids', () => {
    const ids = ['node-a', 'node-b', 'edge-a'];
    const result = applyCanvasOperationBatch(emptyGraph, {
      requestId: 'request-1',
      operations: [
        {
          type: 'node.add',
          node: { id: 'tmp-input', type: 'input.text', name: '故事梗概', position: { x: 0, y: 0 }, config: { text: '雨夜追逐' } },
        },
        {
          type: 'node.add',
          node: { id: 'tmp-output', type: 'output', name: '成片', position: { x: 320, y: 0 }, config: {} },
        },
        {
          type: 'edge.connect',
          edge: { id: 'tmp-edge', source: 'tmp-input', target: 'tmp-output' },
        },
      ],
    }, { createId: () => ids.shift()! });

    expect(result.idMap).toEqual({ 'tmp-input': 'node-a', 'tmp-output': 'node-b', 'tmp-edge': 'edge-a' });
    expect(result.graph.edges).toEqual([{ id: 'edge-a', source: 'node-a', target: 'node-b' }]);
    expect(result.operations).toEqual([
      expect.objectContaining({ type: 'node.add', node: expect.objectContaining({ id: 'node-a' }) }),
      expect.objectContaining({ type: 'node.add', node: expect.objectContaining({ id: 'node-b' }) }),
      { type: 'edge.connect', edge: { id: 'edge-a', source: 'node-a', target: 'node-b' } },
    ]);
  });

  it('replays server-normalized operations without replacing their real ids', () => {
    const graph = applyNormalizedCanvasOperations(emptyGraph, [
      { type: 'node.add', node: { id: 'real-node', type: 'output', name: '输出', position: { x: 10, y: 20 }, config: {} } },
    ]);

    expect(graph.nodes).toEqual([{ id: 'real-node', type: 'output', name: '输出', position: { x: 10, y: 20 }, config: {} }]);
  });

  it('preserves absolute node positions while grouping and ungrouping', () => {
    const source: CanvasGraph = {
      ...emptyGraph,
      nodes: [{ id: 'node-a', type: 'output', name: '输出', position: { x: 340, y: 260 }, config: {} }],
    };
    const grouped = applyCanvasOperationBatch(source, {
      requestId: 'group-position',
      operations: [{
        type: 'group.create',
        group: { id: 'tmp-group', name: '场景', position: { x: 100, y: 80 }, width: 600, height: 400 },
        nodeIds: ['node-a'],
      }],
    }, { createId: () => 'group-real' }).graph;
    expect(grouped.nodes[0]).toMatchObject({ groupId: 'group-real', position: { x: 240, y: 180 } });

    const ungrouped = applyCanvasOperationBatch(grouped, {
      requestId: 'ungroup-position',
      operations: [{ type: 'group.remove', groupId: 'group-real' }],
    }).graph;
    expect(ungrouped.nodes[0]).toMatchObject({ position: { x: 340, y: 260 } });
    expect(ungrouped.nodes[0]).not.toHaveProperty('groupId');
  });

  it('rejects an operation batch that would introduce a cycle', () => {
    const graph: CanvasGraph = {
      ...emptyGraph,
      nodes: [
        { id: 'a', type: 'input.text', name: 'A', position: { x: 0, y: 0 }, config: { text: '' } },
        { id: 'b', type: 'output', name: 'B', position: { x: 320, y: 0 }, config: {} },
      ],
      edges: [{ id: 'a-to-b', source: 'a', target: 'b' }],
    };

    expect(() => applyCanvasOperationBatch(graph, {
      requestId: 'request-cycle',
      operations: [{ type: 'edge.connect', edge: { id: 'tmp-edge', source: 'b', target: 'a' } }],
    }, { createId: () => 'b-to-a' })).toThrow('画布操作会产生循环依赖');
  });

  it('rejects an edge that references a missing node', () => {
    expect(() => applyCanvasOperationBatch(emptyGraph, {
      requestId: 'request-dangling',
      operations: [{ type: 'edge.connect', edge: { id: 'tmp-edge', source: 'missing', target: 'also-missing' } }],
    }, { createId: () => 'edge-real' })).toThrow('画布操作包含悬空连线');
  });

  it('returns the current graph without applying a repeated request id', () => {
    const result = applyCanvasOperationBatch(emptyGraph, {
      requestId: 'request-repeated',
      operations: [{ type: 'node.add', node: { id: 'tmp', type: 'output', name: '输出', position: { x: 0, y: 0 }, config: {} } }],
    }, {
      createId: () => { throw new Error('重复请求不应生成 ID'); },
      appliedRequestIds: new Set(['request-repeated']),
    });

    expect(result).toMatchObject({ applied: false, graph: emptyGraph, operations: [], idMap: {} });
  });

  it('applies update, delete, disconnect, group, ungroup, move and automatic layout operations', () => {
    const graph: CanvasGraph = {
      ...emptyGraph,
      nodes: [
        { id: 'a', type: 'input.text', name: 'A', position: { x: 0, y: 0 }, config: { text: 'brief' } },
        { id: 'b', type: 'generate.text', name: 'B', position: { x: 100, y: 100 }, config: { prompt: 'draft' } },
        { id: 'c', type: 'output', name: 'C', position: { x: 200, y: 200 }, config: {} },
      ],
      edges: [
        { id: 'a-b', source: 'a', target: 'b' },
        { id: 'b-c', source: 'b', target: 'c' },
      ],
    };
    const updatedB = { ...graph.nodes[1]!, name: '脚本' };
    const result = applyCanvasOperationBatch(graph, {
      requestId: 'request-mutations',
      operations: [
        { type: 'node.update', node: updatedB },
        { type: 'canvas.move', nodes: [{ nodeId: 'b', position: { x: 180, y: 40 } }], groups: [] },
        { type: 'group.create', group: { id: 'tmp-group', name: '创作', position: { x: 0, y: 0 }, width: 720, height: 360 }, nodeIds: ['a', 'b'] },
        { type: 'group.remove', groupId: 'tmp-group' },
        { type: 'edge.disconnect', edgeId: 'b-c' },
        { type: 'node.delete', nodeId: 'c' },
        { type: 'canvas.layout', direction: 'RIGHT', origin: { x: 10, y: 20 }, layerGap: 300, nodeGap: 160 },
      ],
    }, { createId: () => 'group-real' });

    expect(result.graph.nodes).toMatchObject([
      { id: 'a', position: { x: 10, y: 20 } },
      { id: 'b', name: '脚本', position: { x: 310, y: 20 } },
    ]);
    expect(result.graph.edges).toEqual([{ id: 'a-b', source: 'a', target: 'b' }]);
    expect(result.graph.groups).toEqual([]);
    expect(result.idMap).toMatchObject({ 'tmp-group': 'group-real' });
    expect(result.operations.map((operation) => operation.type)).toEqual([
      'node.update', 'canvas.move', 'group.create', 'group.remove', 'edge.disconnect', 'node.delete', 'canvas.layout',
    ]);
  });
});
