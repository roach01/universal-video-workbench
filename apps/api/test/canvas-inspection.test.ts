import { expect, it } from 'vitest';
import { canvasGraphSchema } from '@uvb/contracts';
import { canvasInspectionGraph } from '../src/agent-sessions/canvas-inspection.js';

it('omits creative bodies by default and returns only explicitly requested node details', () => {
  const graph = canvasGraphSchema.parse({ nodes: [
    { id: 'script', type: 'input.text', name: 'MV 剧本', position: { x: 0, y: 0 }, config: { text: '剧本秘密正文' } },
    { id: 'video', type: 'generate.video', name: '片段 1', position: { x: 400, y: 0 }, config: { prompt: '完整H3提示词正文', durationSeconds: 5 } },
  ], edges: [], viewport: { x: 0, y: 0, zoom: 1 } });
  const before = structuredClone(graph);
  const summary = canvasInspectionGraph(graph);
  expect(JSON.stringify(summary)).not.toContain('剧本秘密正文');
  expect(JSON.stringify(summary)).not.toContain('完整H3提示词正文');
  expect(summary.nodes[1]?.config).toMatchObject({ durationSeconds: 5 });
  const detailed = canvasInspectionGraph(graph, ['video']);
  expect(JSON.stringify(detailed)).toContain('完整H3提示词正文');
  expect(JSON.stringify(detailed)).not.toContain('剧本秘密正文');
  expect(canvasInspectionGraph(graph, ['script']).nodes[0]).toEqual(graph.nodes[0]);
  expect(graph).toEqual(before);
});
