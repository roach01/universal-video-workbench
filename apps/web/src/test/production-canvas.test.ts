import { expect, it } from 'vitest';
import { canvasGraphSchema, summarizeProductionScript, type ProductionArtifactV1 } from '@uvb/contracts';
import { productionCanvasProjection } from '../lib/production-canvas';
import { toCanvasGraph, toWorkflowNode } from '../components/WorkflowCanvas';

const evidence = [
  { id: 'edit', kind: 'EDIT_PLAN', artifactVersion: 3, status: 'ACCEPTED', content: { totalDurationMs: 6000, rhythmNotes: '不应泄漏的剧本细节', shots: ['S001', 'S002', 'S003'].map((shotId, i) => ({ shotId, range: { startMs: i * 2000, endMs: (i + 1) * 2000 }, entryReason: `切入${shotId}` })) } },
  { id: 'old', kind: 'SHOT_PLAN', artifactVersion: 1, status: 'INVALIDATED', content: { shotId: 'S001', editRange: { startMs: 0, endMs: 2000 }, generationDurationMs: 5000, narrativePurpose: '旧版本' } },
  { id: 'latest', kind: 'SHOT_PLAN', artifactVersion: 2, status: 'INVALIDATED', content: { shotId: 'S001', editRange: { startMs: 0, endMs: 2000 }, generationDurationMs: 5000, narrativePurpose: '保留分镜全文' } },
  { id: 'current', kind: 'SHOT_PLAN', artifactVersion: 2, status: 'ACCEPTED', content: { shotId: 'S002', editRange: { startMs: 2000, endMs: 4000 }, generationDurationMs: 6000, narrativePurpose: '当前分镜' } },
] as unknown as ProductionArtifactV1[];

it('keeps the script beside the canvas start as more video rows arrive', () => {
  const graph = canvasGraphSchema.parse({ nodes: [{ id: 'master', type: 'asset.reference', name: 'audio', position: { x: 80, y: -240 }, config: { assetIds: ['song'] } }], edges: [], viewport: { x: 0, y: 0, zoom: 1 } });
  const summary = summarizeProductionScript(evidence);
  const first = productionCanvasProjection(graph, summary)[0]!;
  graph.nodes.push({ ...graph.nodes[0]!, id: 'last-row', position: { x: 1800, y: 10000 } });
  expect(productionCanvasProjection(graph, summary)[0]!.position).toEqual(first.position);
  expect(first.position.y).toBe(-240);
  expect(first.position.x + first.width!).toBeLessThan(80);
});

it('bounds an unresized text source and preserves explicit sizes and full text', () => {
  const node = canvasGraphSchema.parse({ nodes: [{ id: 'overview', name: '制作概览', type: 'input.text', position: { x: 0, y: 0 }, config: { text: '完整原稿'.repeat(1000) } }], edges: [], viewport: { x: 0, y: 0, zoom: 1 } }).nodes[0]!;
  expect(toWorkflowNode(node, []).height).toBe(164);
  expect(toWorkflowNode({ ...node, height: 360 }, []).height).toBe(360);
  expect(toWorkflowNode(node, []).data.config.text).toBe('完整原稿'.repeat(1000));
});

it('renders one metadata-only script node regardless of storyboard count and never changes production data', () => {
  const graph = canvasGraphSchema.parse({ nodes: [{ id: 'video', stableKey: 'shot:S002', name: '实际视频', type: 'generate.video', position: { x: 20, y: 40 }, config: {}, productionSource: { planId: 'plan', planHash: 'a'.repeat(64), compilerVersion: '1', artifactRefs: [{ artifactId: 'current', contentHash: 'b'.repeat(64) }] } }], edges: [], viewport: { x: 0, y: 0, zoom: 1 } });
  const before = structuredClone(graph);
  const summary = summarizeProductionScript([...evidence].reverse());
  expect(summary).toMatchObject({ plannedSegments: 3, writtenSegments: 2, staleSegments: 1, generationDurationMs: 11000, minGenerationDurationMs: 5000 });
  const projection = productionCanvasProjection(graph, summary);
  expect(projection).toHaveLength(1);
  expect(JSON.stringify(projection)).not.toMatch(/切入|当前分镜|旧版本|保留分镜全文|不应泄漏/);
  expect(projection[0]).toMatchObject({ draggable: false, connectable: false, deletable: false, data: { title: 'MV 剧本' } });
  expect(graph).toEqual(before);
  const roundtrip = toCanvasGraph(graph.nodes.map(node => toWorkflowNode(node, [])), [], graph.viewport);
  expect(roundtrip.nodes).toHaveLength(1);
  expect(roundtrip.nodes[0]?.productionSource).toEqual(graph.nodes[0]?.productionSource);
  expect(roundtrip.nodes[0]?.stableKey).toBe('shot:S002');
});
