import { describe, expect, it } from 'vitest';
import { applyCanvasOperationBatch, applyNormalizedCanvasOperations, canvasMutationBatchSchema, productionVariablesSchema, type CanvasGraph } from '../src/index.js';

const emptyGraph: CanvasGraph = {
  nodes: [],
  edges: [],
  groups: [],
  viewport: { x: 0, y: 0, zoom: 1 },
};

describe('canvas agent operations', () => {
  it('keeps node creation out of the existing-canvas mutation contract', () => {
    expect(canvasMutationBatchSchema.safeParse({
      requestId: 'create-through-wrong-tool',
      operations: [{
        type: 'node.add',
        node: { id: 'tmp-input', type: 'input.text', name: '故事梗概', position: { x: 0, y: 0 }, config: { text: '雨夜追逐' } },
      }],
    }).success).toBe(false);
    expect(canvasMutationBatchSchema.safeParse({
      requestId: 'update-existing-node',
      operations: [{
        type: 'node.update',
        node: { id: 'node-1', type: 'input.text', name: '故事梗概', position: { x: 0, y: 0 }, config: { text: '雨夜追逐' } },
      }],
    }).success).toBe(true);
  });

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

  it('resolves a newly created node into a group within the same atomic batch', () => {
    const ids = ['node-real', 'group-real'];
    const result = applyCanvasOperationBatch(emptyGraph, {
      requestId: 'create-and-group',
      operations: [
        {
          type: 'node.add',
          node: { id: 'tmp-node', type: 'input.text', name: '镜头概览', position: { x: 340, y: 260 }, config: { text: '推门进入房间' } },
        },
        {
          type: 'group.create',
          group: { id: 'tmp-group', name: '镜头 01', position: { x: 100, y: 80 }, width: 520, height: 360 },
          nodeIds: ['tmp-node'],
        },
      ],
    }, { createId: () => ids.shift()! });

    expect(result.idMap).toEqual({ 'tmp-node': 'node-real', 'tmp-group': 'group-real' });
    expect(result.graph.groups).toEqual([{ id: 'group-real', name: '镜头 01', position: { x: 100, y: 80 }, width: 520, height: 360 }]);
    expect(result.graph.nodes[0]).toMatchObject({ id: 'node-real', groupId: 'group-real', position: { x: 240, y: 180 } });
  });

  it('rewrites temporary node IDs inside authored @ references', () => {
    const ids = ['keyframe-real', 'video-real', 'edge-real'];
    const result = applyCanvasOperationBatch({
      nodes: [{
        id: 'anchor-real', type: 'generate.image', name: '人物穿装三视图', position: { x: 0, y: 0 },
        config: { prompt: '人物穿装三视图', size: '16:9', resolution: '2k', imageAssetIds: [], productionRole: 'character-costume.turnaround', continuityKey: 'character:bai:red-shirt' },
      }],
      edges: [],
      groups: [],
      viewport: { x: 0, y: 0, zoom: 1 },
    }, {
      requestId: 'create-video-with-references',
      operations: [
        {
          type: 'node.add',
          node: {
            id: 'tmp-keyframe', type: 'generate.image', name: '镜头 01 关键帧', position: { x: 300, y: 0 },
            config: { prompt: '{{node:anchor-real}} 场景中的人物', content: { html: '<p><span data-type="mention" data-id="anchor-real"></span> 场景中的人物</p>', template: '{{node:anchor-real}} 场景中的人物', mentions: ['anchor-real'] }, size: '9:16', resolution: '2k', imageAssetIds: [], productionRole: 'shot.keyframe', continuityKeys: ['character:bai:red-shirt'] },
          },
        },
        {
          type: 'node.add',
          node: {
            id: 'tmp-video', type: 'generate.video', name: '镜头 01 视频', position: { x: 600, y: 0 },
            config: {
              prompt: '{{node:tmp-keyframe}} {{node:anchor-real}} 镜头缓慢推进',
              content: {
                html: '<p><span data-type="mention" data-id="tmp-keyframe"></span> <span data-type="mention" data-id="anchor-real"></span> 镜头缓慢推进</p>',
                template: '{{node:tmp-keyframe}} {{node:anchor-real}} 镜头缓慢推进',
                mentions: ['tmp-keyframe', 'anchor-real'],
              },
              provider: 'libtv', libtvModel: 'seedance-2.5', aspectRatio: '9:16', resolution: '1080p', durationSeconds: 5, productionRole: 'shot.video',
            },
          },
        },
        { type: 'edge.connect', edge: { id: 'tmp-edge', source: 'tmp-keyframe', target: 'tmp-video' } },
      ],
    }, { createId: () => ids.shift()! });

    const video = result.graph.nodes.find((node) => node.id === 'video-real');
    expect(video?.config).toMatchObject({
      prompt: '{{node:keyframe-real}} {{node:anchor-real}} 镜头缓慢推进',
      content: {
        template: '{{node:keyframe-real}} {{node:anchor-real}} 镜头缓慢推进',
        mentions: ['keyframe-real', 'anchor-real'],
      },
    });
    expect(video?.config.content?.html).toContain('data-id="keyframe-real"');
    expect(result.operations[1]).toMatchObject({ type: 'node.add', node: { id: 'video-real', config: { content: { mentions: ['keyframe-real', 'anchor-real'] } } } });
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

  it('patches one node or group production field without clearing sibling fields', () => {
    const source: CanvasGraph = {
      ...emptyGraph,
      groups: [{
        id: 'group-1', name: '共享镜头', position: { x: 0, y: 0 }, width: 640, height: 360,
        productionContext: productionVariablesSchema.parse({ purpose: '建立危险感', camera: '固定机位' }),
      }],
      nodes: [{
        id: 'node-1', type: 'generate.image', name: '关键帧', groupId: 'group-1', position: { x: 20, y: 20 },
        productionContext: productionVariablesSchema.parse({ action: '沿车道奔跑', dialogue: '无对白' }),
        config: { prompt: '人物奔跑', size: '1:1', resolution: '1k', imageAssetIds: [] },
      }],
    };

    const result = applyCanvasOperationBatch(source, {
      requestId: 'patch-production-context',
      operations: [
        { type: 'group.update', groupId: 'group-1', productionContext: { camera: '缓慢跟拍' } },
        { type: 'node.context.update', nodeId: 'node-1', productionContext: { action: '突然停下' } },
      ],
    });

    expect(result.graph.groups?.[0]?.productionContext).toMatchObject({ purpose: '建立危险感', camera: '缓慢跟拍' });
    expect(result.graph.nodes[0]?.productionContext).toMatchObject({ action: '突然停下', dialogue: '无对白' });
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

  it.each(['first-frame', 'last-frame'] as const)('preserves %s intent when connecting ComfyUI references', referenceRole => {
    const ids = ['image-real', 'video-real', 'edge-real'];
    const result = applyCanvasOperationBatch(emptyGraph, {
      requestId: 'create-comfy-omni-reference',
      operations: [
        { type: 'node.add', node: { id: 'tmp-image', type: 'generate.image', name: '关键画面', position: { x: 0, y: 0 }, config: { prompt: '关键画面', size: '1:1', resolution: '1k', imageAssetIds: [] } } },
        { type: 'node.add', node: { id: 'tmp-video', type: 'generate.video', name: '视频', position: { x: 320, y: 0 }, config: { prompt: '', provider: 'comfyui', libtvModel: 'seedance-2.5', aspectRatio: '16:9', resolution: '480p', durationSeconds: 5 } } },
        { type: 'edge.connect', edge: { id: 'tmp-edge', source: 'tmp-image', target: 'tmp-video', referenceRole } },
      ],
    }, { createId: () => ids.shift()! });

    expect(result.graph.edges).toEqual([{ id: 'edge-real', source: 'image-real', target: 'video-real', referenceRole }]);
    expect(result.operations[2]).toEqual({ type: 'edge.connect', edge: { id: 'edge-real', source: 'image-real', target: 'video-real', referenceRole } });
  });

  it('auto-connects missing Agent edges from node references without duplicating existing pairs', () => {
    const source: CanvasGraph = {
      ...emptyGraph,
      nodes: [{
        id: 'scene-anchor', type: 'generate.image', name: '地下车库', position: { x: 0, y: 0 },
        config: { prompt: '地下车库', productionRole: 'scene.anchor', size: '16:9', resolution: '2k', imageAssetIds: [] },
      }],
    };
    const ids = ['video-real', 'edge-real'];
    const result = applyCanvasOperationBatch(source, {
      requestId: 'agent-add-referenced-video',
      operations: [{
        type: 'node.add',
        node: {
          id: 'tmp-video', type: 'generate.video', name: '地库脱身', position: { x: 320, y: 0 },
          config: { provider: 'autodl', libtvModel: 'seedance-2.5', prompt: '{{node:scene-anchor}} the subjects enter the garage.', durationSeconds: 6, aspectRatio: '16:9', resolution: '768p' },
        },
      }],
    }, { createId: () => ids.shift()!, autoConnectReferences: true });

    expect(result.graph.edges).toEqual([{ id: 'edge-real', source: 'scene-anchor', target: 'video-real', referenceRole: 'scene' }]);
    expect(result.operations.at(-1)).toEqual({ type: 'edge.connect', edge: { id: 'edge-real', source: 'scene-anchor', target: 'video-real', referenceRole: 'scene' } });
  });

  it('wraps dense generated layers and keeps large result nodes from overlapping', () => {
    const images: CanvasGraph['nodes'] = Array.from({ length: 10 }, (_, index) => ({
      id: `image-${index + 1}`,
      type: 'generate.image' as const,
      name: `图片 ${index + 1}`,
      position: { x: 0, y: 0 },
      width: 248,
      height: 328,
      config: { prompt: `镜头 ${index + 1}`, size: '9:16' as const, resolution: '1k' as const, imageAssetIds: [] },
    }));
    const graph: CanvasGraph = {
      ...emptyGraph,
      nodes: [
        { id: 'source', type: 'input.text', name: '剧本', position: { x: 0, y: 0 }, width: 248, height: 164, config: { text: '十个镜头' } },
        ...images,
        { id: 'sink', type: 'output', name: '成片', position: { x: 0, y: 0 }, width: 216, height: 98, config: {} },
      ],
      edges: images.flatMap((node) => [
        { id: `source-${node.id}`, source: 'source', target: node.id },
        { id: `${node.id}-sink`, source: node.id, target: 'sink' },
      ]),
    };

    const result = applyCanvasOperationBatch(graph, {
      requestId: 'layout-dense-artifacts',
      operations: [{ type: 'canvas.layout', direction: 'RIGHT', origin: { x: 10, y: 20 }, layerGap: 300, nodeGap: 160 }],
    });
    const placed = result.graph.nodes.filter((node) => node.id.startsWith('image-'));
    const xCounts = new Map<number, number>();
    for (const node of placed) xCounts.set(node.position.x, (xCounts.get(node.position.x) ?? 0) + 1);

    expect(xCounts.size).toBeGreaterThan(1);
    expect(Math.max(...xCounts.values())).toBeLessThanOrEqual(4);
    for (let index = 0; index < placed.length; index += 1) {
      const current = placed[index]!;
      for (const other of placed.slice(index + 1)) {
        const separate = current.position.x + current.width! <= other.position.x
          || other.position.x + other.width! <= current.position.x
          || current.position.y + current.height! <= other.position.y
          || other.position.y + other.height! <= current.position.y;
        expect(separate).toBe(true);
      }
    }
    const sink = result.graph.nodes.find((node) => node.id === 'sink')!;
    expect(sink.position.x).toBeGreaterThan(Math.max(...placed.map((node) => node.position.x + node.width!)));
  });
});
