import { describe, expect, it } from 'vitest';
import { applyCanvasChanges, applyCanvasOperations, canvasGraphSchema, CanvasEditConflict, diffCanvasGraphs, type CanvasOperation } from '../src/index.js';

const empty = () => canvasGraphSchema.parse({ nodes: [], edges: [], groups: [], viewport: { x: 0, y: 0, zoom: 1 } });
function build(operations: CanvasOperation[]) {
  let next = 0;
  return applyCanvasOperations(empty(), operations, () => 'id-' + ++next);
}
const source = () => build([{ type: 'node.create', ref: 'text', nodeType: 'input.text', content: [{ type: 'text', text: '原文' }], position: { x: 0, y: 0 } }]).graph;

describe('canvas operations', () => {
  it('creates referenced image nodes in one batch without changing existing nodes', () => {
    const initial = source();
    let next = 10;
    const result = applyCanvasOperations(initial, [
      { type: 'node.create', ref: 'a', nodeType: 'generate.image', content: [{ type: 'text', text: '基于' }, { type: 'reference', nodeId: 'id-1' }], parameters: { size: '16:9' } },
      { type: 'node.create', ref: 'b', nodeType: 'generate.image', content: [{ type: 'reference', nodeId: 'a' }] },
      { type: 'canvas.layout' },
    ], () => 'id-' + ++next);
    expect(result.graph.nodes[0]).toEqual(initial.nodes[0]);
    const image = result.graph.nodes[1]!;
    expect(image.type).toBe('generate.image');
    expect(image.config.content?.mentions).toEqual(['id-1']);
    expect(image.config.content?.html).toContain('data-id="id-1"');
    expect(result.graph.edges).toContainEqual(expect.objectContaining({ source: result.idMap.a, target: result.idMap.b }));
    expect(initial.nodes).toHaveLength(1);
  });

  it('rebases a text edit and a concurrent move, but rejects competing text edits', () => {
    const initial = source();
    const text = applyCanvasOperations(initial, [{ type: 'node.update', nodeId: 'id-1', content: [{ type: 'text', text: '新文' }] }], () => 'unused').graph;
    const moved = applyCanvasOperations(initial, [{ type: 'node.update', nodeId: 'id-1', position: { x: 450, y: 20 } }], () => 'unused').graph;
    const merged = applyCanvasChanges(moved, diffCanvasGraphs(initial, text));
    expect(merged.nodes[0]!.position).toEqual({ x: 450, y: 20 });
    expect(merged.nodes[0]!.config.content?.template).toBe('新文');
    const other = applyCanvasOperations(initial, [{ type: 'node.update', nodeId: 'id-1', content: [{ type: 'text', text: '人工修改' }] }], () => 'unused').graph;
    expect(() => applyCanvasChanges(other, diffCanvasGraphs(initial, text))).toThrow(CanvasEditConflict);
    expect(applyCanvasChanges(merged, diffCanvasGraphs(initial, text))).toEqual(merged);
  });

  it('duplicates a connected selection and rewrites its references', () => {
    const initial = build([
      { type: 'node.create', ref: 'a', nodeType: 'input.text' },
      { type: 'node.create', ref: 'b', nodeType: 'generate.image', content: [{ type: 'reference', nodeId: 'a' }] },
    ]);
    let next = 30;
    const result = applyCanvasOperations(initial.graph, [{ type: 'node.duplicate', nodeIds: [initial.idMap.a!, initial.idMap.b!], refs: ['copy-a', 'copy-b'] }], () => 'id-' + ++next);
    const copy = result.graph.nodes.find(node => node.id === result.idMap['copy-b'])!;
    expect(copy.config.content?.mentions).toEqual([result.idMap['copy-a']]);
    expect(result.graph.edges.filter(edge => edge.target === copy.id)).toEqual([expect.objectContaining({ source: result.idMap['copy-a'] })]);
  });

  it('converts deleted references to readable names and removes incident edges', () => {
    const initial = build([
      { type: 'node.create', ref: 'a', nodeType: 'input.text', name: '人物描述' },
      { type: 'node.create', ref: 'b', nodeType: 'generate.image', content: [{ type: 'text', text: '参考：' }, { type: 'reference', nodeId: 'a' }] },
    ]);
    const result = applyCanvasOperations(initial.graph, [{ type: 'node.delete', nodeIds: [initial.idMap.a!] }], () => 'unused');
    expect(result.graph.nodes[0]!.config.content?.template).toBe('参考：人物描述');
    expect(result.graph.nodes[0]!.config.content?.mentions).toEqual([]);
    expect(result.graph.edges).toEqual([]);
  });

  it('keeps absolute positions while grouping and ungrouping', () => {
    const initial = source();
    const grouped = applyCanvasOperations(initial, [{ type: 'group.create', ref: 'group', name: '片段', nodeIds: ['id-1'] }], () => 'group-1').graph;
    const restored = applyCanvasOperations(grouped, [{ type: 'group.ungroup', groupId: 'group-1' }], () => 'unused').graph;
    expect(restored.nodes[0]!.position).toEqual(initial.nodes[0]!.position);
    expect(restored.nodes[0]!.groupId).toBeUndefined();
  });

  it('rejects structural mistakes and server-owned fields without mutating the source', () => {
    const initial = source();
    expect(() => applyCanvasOperations(initial, [{ type: 'edge.connect', source: 'id-1', target: 'id-1' }], () => 'edge')).toThrow('循环');
    expect(() => applyCanvasOperations(initial, [{ type: 'node.update', nodeId: 'id-1', parameters: { productionContext: {} } }], () => 'edge')).toThrow('参数不可编辑');
    expect(initial).toEqual(source());
  });

  it('allows draft nodes with missing generation settings', () => {
    const result = build([{ type: 'node.create', ref: 'image', nodeType: 'generate.image', content: [{ type: 'text', text: '' }] }]);
    expect(result.graph.nodes[0]!.config.content?.template).toBe('');
  });

  it('keeps existing node dimensions and group geometry when only text changes', () => {
    const initial = canvasGraphSchema.parse({ nodes: [{ id: 'image', type: 'generate.image', name: '图片', width: 340, height: 340, groupId: 'group', position: { x: 24, y: 48 }, config: { prompt: '原提示词' } }], edges: [], groups: [{ id: 'group', name: '分组', position: { x: 80, y: 80 }, width: 600, height: 500 }], viewport: { x: 0, y: 0, zoom: 1 } });
    const edited = applyCanvasOperations(initial, [{ type: 'node.update', nodeId: 'image', content: [{ type: 'text', text: '新提示词' }] }], () => 'unused').graph;
    expect(edited.groups).toEqual(initial.groups);
    expect(edited.nodes[0]).toMatchObject({ width: 340, height: 340, position: initial.nodes[0]!.position });
    const resized = applyCanvasOperations(initial, [{ type: 'node.update', nodeId: 'image', parameters: { size: '16:9' } }], () => 'unused').graph;
    expect(resized.nodes[0]!.width! / resized.nodes[0]!.height!).toBeCloseTo(16 / 9, 1);
  });

  it('remaps video frame sources in aliases and copies without mutating the input operations', () => {
    const operations: CanvasOperation[] = [
      { type: 'node.create', ref: 'video', nodeType: 'generate.video' },
      { type: 'node.create', ref: 'frame', nodeType: 'asset.reference', parameters: { videoFrame: { sourceNodeId: 'video', selection: { position: 'first' } } } },
    ];
    const before = structuredClone(operations), original = build(operations);
    expect(operations).toEqual(before);
    expect(original.graph.nodes[1]).toMatchObject({ config: { videoFrame: { sourceNodeId: original.idMap.video } } });
    let sequence = 50;
    const copied = applyCanvasOperations(original.graph, [{ type: 'node.duplicate', nodeIds: [original.idMap.video!, original.idMap.frame!], refs: ['copy-video', 'copy-frame'] }], () => 'id-' + ++sequence);
    expect(copied.graph.nodes.find(node => node.id === copied.idMap['copy-frame'])).toMatchObject({ config: { videoFrame: { sourceNodeId: copied.idMap['copy-video'] } } });
  });

  it('reports the operation and parameter field for invalid draft settings', () => {
    expect(() => build([{ type: 'node.create', ref: 'a', nodeType: 'generate.image', parameters: { generationCount: -1 } }])).toThrow(/operations\[0\].*generationCount/s);
  });
});
