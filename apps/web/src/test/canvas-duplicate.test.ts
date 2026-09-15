import { describe, expect, it } from 'vitest';
import type { Edge } from '@xyflow/react';
import { copyCanvasSelection, duplicateConnectedEdges, pasteCanvasSelection } from '../lib/canvas-duplicate';
import { isWorkflowNode, type CanvasFlowNode, type NodeRuntime, type WorkflowGroupNode, type WorkflowNode } from '../types';

const contentNode = (id: string, parentId?: string): WorkflowNode => ({
  id,
  type: 'workbench',
  position: { x: 10, y: 20 },
  ...(parentId ? { parentId, extent: 'parent' as const } : {}),
  data: { name: id, kind: 'INPUT', glyph: 'TXT', summary: id, nodeType: 'input.text', config: { text: id } },
});

describe('duplicateConnectedEdges', () => {
  it('remaps a copied tail-frame node to the copied source video', () => {
    const source = contentNode('video');
    const frame = contentNode('frame'); frame.data.nodeType = 'asset.reference'; frame.data.config = { assetIds: [], videoFrame: { sourceNodeId: 'video', selection: { position: 'last', timeMs: 5000 } } };
    let i = 0;
    const copied = pasteCanvasSelection(copyCanvasSelection([source, frame], [{ id: 'edge', source: 'video', target: 'frame' }], ['video', 'frame']), () => `copy-${++i}`, 20);
    expect(copied.nodes[1]!.data).toMatchObject({ config: { videoFrame: { sourceNodeId: 'copy-1', selection: { position: 'last', timeMs: 5000 } } } });
    expect(copied.edges[0]).toMatchObject({ source: 'copy-1', target: 'copy-2' });
  });
  it('keeps copied media but does not copy compiler ownership onto new nodes or edges', () => {
    const node = contentNode('source');
    node.data.stableKey = 'production:node:original';
    node.data.productionSource = { planId: 'plan', planHash: 'a'.repeat(64), compilerVersion: 'v8', artifactRefs: [] };
    node.data.resultSnapshot = { output: { assetIds: ['paid-result'] }, artifacts: [], capturedAt: '2026-09-15T00:00:00.000Z' };
    node.data.coverAssetId = 'paid-result';
    const edge = { id: 'original-edge', stableKey: 'production:edge:original', source: 'source', target: 'other', data: { referenceRole: 'subject' } };
    const clipboard = copyCanvasSelection([node], [edge], ['source']);
    const pasted = pasteCanvasSelection(clipboard, () => 'copy', 20);
    expect(pasted.nodes[0]!.data).toHaveProperty('resultSnapshot', node.data.resultSnapshot);
    expect(pasted.nodes[0]!.data).toHaveProperty('coverAssetId', 'paid-result');
    expect(pasted.nodes[0]!.data).not.toHaveProperty('stableKey');
    expect(pasted.nodes[0]!.data).not.toHaveProperty('productionSource');
    expect(pasted.edges[0]).not.toHaveProperty('stableKey');
    expect(duplicateConnectedEdges([edge], 'source', 'copy')[0]).not.toHaveProperty('stableKey');
    expect(edge).toHaveProperty('stableKey', 'production:edge:original');
    expect(node.data).toHaveProperty('stableKey', 'production:node:original');
  });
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

  it('remaps prompt mentions and reference roles when their source is copied too', () => {
    const source = contentNode('source');
    const video: WorkflowNode = {
      ...contentNode('video'),
      data: {
        ...contentNode('video').data,
        nodeType: 'generate.video',
        config: {
          prompt: '拍摄 {{node:source}}',
          referenceRoles: { source: 'first-frame' },
          content: { html: '<p><span data-type="mention" data-id="source">@人物</span></p>', template: '拍摄 {{node:source}}', mentions: ['source'] },
        },
      },
    };
    const clipboard = copyCanvasSelection([source, video], [{ id: 'source-video', source: 'source', target: 'video' }], ['source', 'video']);
    const ids = ['source-copy', 'video-copy'];
    const pasted = pasteCanvasSelection(clipboard, () => ids.shift()!, 32);
    const videoCopy = pasted.nodes.find((node) => node.id === 'video-copy');

    expect(isWorkflowNode(videoCopy!) && videoCopy.data.config).toMatchObject({
      prompt: '拍摄 {{node:source-copy}}',
      referenceRoles: { 'source-copy': 'first-frame' },
      content: { template: '拍摄 {{node:source-copy}}', mentions: ['source-copy'] },
    });
  });

  it('copies dimensions, group membership, name mode and the latest product without duplicating the asset', () => {
    const node: WorkflowNode = {
      ...contentNode('image-node', 'group'),
      width: 420,
      height: 260,
      data: {
        ...contentNode('image-node').data,
        name: '图生图',
        nameMode: 'auto',
        nodeType: 'generate.image',
        config: { prompt: '{{node:source}} 篮球海报', size: '16:9', resolution: '4k', imageAssetIds: [] },
      },
    };
    const runtime: NodeRuntime = {
      id: 'node-run-1', nodeId: node.id, nodeType: 'generate.image', status: 'SUCCEEDED', attempt: 1, provider: 'apimart',
      input: { prompt: '{{node:source}} 篮球海报' }, output: { kind: 'assets', assetIds: ['asset-output'] },
      errorCategory: null, errorMessage: null, diagnostic: null, startedAt: '2026-08-27T01:00:00.000Z', finishedAt: '2026-08-27T01:01:00.000Z', updatedAt: '2026-08-27T01:01:00.000Z',
      artifacts: [{ id: 'artifact-1', nodeRunId: 'node-run-1', assetId: 'asset-output', kind: 'IMAGE', name: '篮球少年.png', mimeType: 'image/png', textContent: null, jsonContent: null, url: 'https://signed.example/output', createdAt: '2026-08-27T01:01:00.000Z' }],
    };

    const clipboard = copyCanvasSelection([node], [{ id: 'incoming', source: 'source', target: node.id, data: { referenceRole: 'subject' } }], [node.id], new Map([[node.id, runtime]]));
    const pasted = pasteCanvasSelection(clipboard, () => 'image-copy', 35);
    const copy = pasted.nodes[0];

    expect(copy).toMatchObject({ id: 'image-copy', width: 420, height: 260, parentId: 'group' });
    expect(isWorkflowNode(copy!) && copy.data).toMatchObject({
      name: '图生图 副本',
      nameMode: 'auto',
      config: { prompt: '{{node:source}} 篮球海报', size: '16:9', resolution: '4k' },
      resultSnapshot: {
        output: { kind: 'assets', assetIds: ['asset-output'] },
        artifacts: [{ assetId: 'asset-output', name: '篮球少年.png', kind: 'IMAGE' }],
      },
    });
    expect(isWorkflowNode(copy!) && copy.data.resultSnapshot?.artifacts[0]).not.toHaveProperty('url');
    expect(pasted.edges[0]).toMatchObject({ source: 'source', target: 'image-copy', data: { referenceRole: 'subject' } });
  });
});
