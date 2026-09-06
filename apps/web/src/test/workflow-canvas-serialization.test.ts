import { describe, expect, it } from 'vitest';
import type { CanvasFlowNode } from '../types';
import { toCanvasGraph } from '../components/WorkflowCanvas';
import type { Edge } from '@xyflow/react';

describe('WorkflowCanvas serialization', () => {
  it('preserves compiler edge identity across canvas saves without persisting React Flow UI state', () => {
    const edge = { id: 'compiled-edge', stableKey: 'production:edge:identity', source: 'a', target: 'b', selected: true, data: { referenceRole: 'subject', hovered: true } };
    const graph = toCanvasGraph([], [edge as Edge], { x: 4, y: 5, zoom: 0.8 });
    expect(graph.edges).toEqual([{ id: edge.id, stableKey: edge.stableKey, source: 'a', target: 'b', referenceRole: 'subject' }]);
    expect(edge).toHaveProperty('selected', true);
  });
  it('preserves freely resized node dimensions', () => {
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

    expect(serialized.nodes[0]).toMatchObject({ width: 720, height: 11_666 });
  });

  it('canonicalizes legacy ComfyUI frame roles and timed prompt anchors to omni-reference semantics', () => {
    const reference = {
      id: 'reference', type: 'workbench', position: { x: 0, y: 0 }, width: 232, height: 180,
      data: { name: '镜头关键画面', kind: 'MEDIA', glyph: 'REF', nodeType: 'asset.reference', config: { assetIds: ['asset-1'] }, summary: 'asset.reference', output: { port: 'output', kind: 'image', file: '关键画面.png' } },
    } as CanvasFlowNode;
    const prompt = '{{node:reference}} For the target video, at 0.00 seconds into the target video, <Picture 1> (from [Shot 1]) is fully referenced.';
    const video = {
      id: 'video', type: 'workbench', position: { x: 300, y: 0 }, width: 320, height: 180,
      data: { name: '视频生成', kind: 'VIDEO API', glyph: 'VID', nodeType: 'generate.video', config: { provider: 'comfyui', comfyUiConfigId: 'cfg-1', prompt, content: { html: `<p>${prompt}</p>`, template: prompt, mentions: ['reference'] }, aspectRatio: '16:9', resolution: '720p', durationSeconds: 10 }, summary: 'generate.video', output: { port: 'output', kind: 'video', file: '视频生成.mp4' } },
    } as CanvasFlowNode;

    const serialized = toCanvasGraph([reference, video], [{ id: 'reference-video', source: 'reference', target: 'video', data: { referenceRole: 'first-frame' } }], { x: 0, y: 0, zoom: 1 });

    expect(serialized.edges[0]).toMatchObject({ referenceRole: 'keyframe' });
    expect(serialized.nodes[1]).toMatchObject({ config: { prompt: expect.stringContaining('不绑定起始或结束时刻'), content: { template: expect.stringContaining('不绑定起始或结束时刻') } } });
  });
});
