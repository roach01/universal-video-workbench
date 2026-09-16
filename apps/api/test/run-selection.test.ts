import { describe, expect, it } from 'vitest';
import type { CanvasGraph } from '@uvb/contracts';
import { selectGroupGraph, selectNodeIds } from '../src/runs/run-selection.js';

const graph: CanvasGraph = {
  nodes: [
    { id: 'a', type: 'input.text', name: 'A', position: { x: 0, y: 0 }, config: { text: 'a' } },
    { id: 'b', type: 'generate.text', name: 'B', position: { x: 0, y: 0 }, config: { textProviderConfigId: 'text-config-1', textModelId: 'deepseek-v4-flash', prompt: 'b' } },
    { id: 'c', type: 'output', name: 'C', position: { x: 0, y: 0 }, config: {} },
    { id: 'd', type: 'output', name: 'D', position: { x: 0, y: 0 }, config: {} },
  ],
  edges: [
    { id: 'ab', source: 'a', target: 'b' },
    { id: 'bc', source: 'b', target: 'c' },
    { id: 'ad', source: 'a', target: 'd' },
  ],
  viewport: { x: 0, y: 0, zoom: 1 },
};

describe('run node selection', () => {
  const groupedGraph: CanvasGraph = {
    ...graph,
    groups: [{ id: 'shots', name: '镜头组', position: { x: 0, y: 0 }, width: 600, height: 400 }],
    nodes: graph.nodes.map(node => node.id === 'c' ? { ...node, groupId: 'shots' } : node),
  };

  it('runs the group and its upstream dependencies without unrelated branches or disabled members', () => {
    const input = { ...groupedGraph, nodes: [...groupedGraph.nodes,
      { ...graph.nodes[3]!, id: 'disabled', groupId: 'shots', disabled: true },
    ] };
    expect(selectNodeIds(input, 'GROUP', undefined, 'shots')).toEqual(['a', 'b', 'c']);
    expect(selectGroupGraph(input, 'shots').edges.map(edge => edge.id)).toEqual(['ab', 'bc']);
  });

  it('ignores unrelated invalid drafts but rejects invalid dependencies inside the run scope', () => {
    const draft = { ...graph.nodes[1]!, id: 'draft', config: { prompt: '' } };
    const input = { ...groupedGraph, nodes: [...groupedGraph.nodes, draft] } as CanvasGraph;
    expect(selectNodeIds(input, 'GROUP', undefined, 'shots')).toEqual(['a', 'b', 'c']);
    expect(() => selectNodeIds({ ...input, edges: [...input.edges, { id: 'draft-c', source: 'draft', target: 'c' }] }, 'GROUP', undefined, 'shots')).toThrow('生文节点尚未选择');
    expect(() => selectNodeIds({ ...groupedGraph, edges: [...groupedGraph.edges, { id: 'ca', source: 'c', target: 'a' }] }, 'GROUP', undefined, 'shots')).toThrow('循环依赖');
  });

  it('rejects a missing group and selects nothing for an empty or fully disabled group', () => {
    expect(() => selectNodeIds(groupedGraph, 'GROUP')).toThrow('目标分组不存在');
    expect(() => selectNodeIds(groupedGraph, 'GROUP', undefined, 'missing')).toThrow('目标分组不存在');
    expect(selectNodeIds({ ...groupedGraph, nodes: groupedGraph.nodes.filter(node => node.id !== 'c') }, 'GROUP', undefined, 'shots')).toEqual([]);
    expect(selectNodeIds({ ...groupedGraph, nodes: groupedGraph.nodes.map(node => ({ ...node, disabled: true })) }, 'GROUP', undefined, 'shots')).toEqual([]);
  });

  it('selects only the target for NODE and all ancestors for THROUGH', () => {
    expect(selectNodeIds(graph, 'NODE', 'c')).toEqual(['c']);
    expect(selectNodeIds(graph, 'THROUGH', 'c')).toEqual(['a', 'b', 'c']);
  });

  it('includes directly connected static inputs when running one node', () => {
    const imageGraph: CanvasGraph = {
      nodes: [
        { id: 'asset', type: 'asset.reference', name: '参考图', position: { x: 0, y: 0 }, config: { assetIds: ['asset-1'] } },
        { id: 'image', type: 'generate.image', name: '生图', position: { x: 200, y: 0 }, config: { prompt: '生成定妆照', size: '1:1', resolution: '1k', imageAssetIds: [] } },
      ],
      edges: [{ id: 'asset-image', source: 'asset', target: 'image' }],
      viewport: { x: 0, y: 0, zoom: 1 },
    };

    expect(selectNodeIds(imageGraph, 'NODE', 'image')).toEqual(['asset', 'image']);
  });

  it('skips unavailable video branches while running the rest of the canvas', () => {
    const mixedGraph: CanvasGraph = {
      nodes: [
        { id: 'text', type: 'generate.text', name: '文案', position: { x: 0, y: 0 }, config: { textProviderConfigId: 'text-config-1', textModelId: 'deepseek-v4-flash', prompt: '写文案' } },
        { id: 'video', type: 'generate.video', name: '视频', position: { x: 0, y: 100 }, config: { provider: 'comfyui', libtvModel: 'seedance-2.5', prompt: '生成视频', aspectRatio: '16:9', resolution: '480p', durationSeconds: 5 } },
        { id: 'video-output', type: 'output', name: '视频输出', position: { x: 220, y: 100 }, config: {} },
      ],
      edges: [{ id: 'video-edge', source: 'video', target: 'video-output' }],
      viewport: { x: 0, y: 0, zoom: 1 },
    };

    expect(selectNodeIds(mixedGraph, 'ALL')).toEqual(['text']);
    expect(selectNodeIds(mixedGraph, 'BATCH')).toEqual(['text']);
    expect(selectNodeIds(mixedGraph, 'NODE', 'text')).toEqual(['text']);
  });
});
