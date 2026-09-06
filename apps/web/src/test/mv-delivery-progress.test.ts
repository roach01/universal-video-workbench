import { describe, expect, it } from 'vitest';
import { canvasGraphSchema, type NodeRuntimeDto } from '@uvb/contracts';
import { mvDeliveryProgress } from '../lib/mv-delivery-progress';

const graph = () => canvasGraphSchema.parse({ nodes: [0, 1].map(i => ({
  id: `shot-${i}`, type: 'generate.video', name: `镜头 ${i + 1}`, position: { x: 0, y: 0 },
  config: { prompt: 'A quiet action', durationSeconds: 5, editMapping: { timelineStartMs: i * 5000, timelineEndMs: (i + 1) * 5000, sourceStartMs: 0, sourceEndMs: 5000 } },
})), edges: [], viewport: { x: 0, y: 0, zoom: 1 } });

describe('film delivery progress', () => {
  it('separates a compiled plan, generated candidates and reviewed footage', () => {
    const current = graph();
    expect(mvDeliveryProgress(current, [], false).next.action).toBe('导入原曲');
    expect(mvDeliveryProgress(current, [], true)).toMatchObject({ generated: 0, reviewed: 0, readyToExport: false, next: { nodeId: 'shot-0', action: '查看镜头' } });
    current.nodes.forEach((node, i) => { node.selectedOutputAssetId = `candidate-${i}`; });
    expect(mvDeliveryProgress(current, [], true)).toMatchObject({ generated: 2, reviewed: 0, next: { action: '去审片' } });
    current.nodes.forEach((node, i) => { node.mediaReview = { assetId: `candidate-${i}`, status: 'accepted', findings: [], note: '' }; });
    expect(mvDeliveryProgress(current, [], true)).toMatchObject({ generated: 2, reviewed: 2, readyToExport: true });
    current.nodes[1]!.selectedOutputAssetId = 'new-candidate';
    expect(mvDeliveryProgress(current, [], true)).toMatchObject({ reviewed: 1, readyToExport: false, next: { nodeId: 'shot-1', action: '去审片' } });
  });

  it('points at a blocked generation and does not claim a preserved candidate was lost', () => {
    const current = graph();
    const runtime = { nodeId: 'shot-0', status: 'FAILED', artifacts: [], candidateAssetIds: [] } as unknown as NodeRuntimeDto;
    expect(mvDeliveryProgress(current, [runtime], true).next).toMatchObject({ action: '查看问题', nodeId: 'shot-0' });
    current.nodes[0]!.selectedOutputAssetId = 'kept-candidate';
    expect(mvDeliveryProgress(current, [runtime], true)).toMatchObject({ generated: 1, next: { action: '查看镜头', nodeId: 'shot-1' } });
    // A partially refreshed runtime can have persisted output IDs before its
    // media artifact list is available. The progress and candidate picker agree.
    current.nodes[0]!.selectedOutputAssetId = undefined;
    runtime.output = { assetIds: ['kept-candidate'] };
    expect(mvDeliveryProgress(current, [runtime], true)).toMatchObject({ generated: 1 });
    current.nodes[0]!.resultSnapshot = { capturedAt: '2026-09-07T00:00:00.000Z', output: { assetIds: ['kept-candidate'] }, artifacts: [] };
    expect(mvDeliveryProgress(current, [], true)).toMatchObject({ generated: 1 });
  });
});
