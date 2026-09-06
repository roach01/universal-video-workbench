import { describe, expect, it, vi } from 'vitest';
import { canvasGraphSchema } from '@uvb/contracts';
import { assertMvReferencesReviewed } from '../src/mv/mv-reference-review.js';
import { RunExecutorService } from '../src/worker/run-executor.service.js';

describe('MV actual reference acceptance', () => {
  const graph = canvasGraphSchema.parse({ nodes: [], edges: [], viewport: { x: 0, y: 0, zoom: 1 } });
  it('stops the actual H3 worker path before acquiring a provider connection or submitting video', async () => {
    const current = canvasGraphSchema.parse({ ...graph, nodes: [
      { id: 'ref', type: 'asset.reference', name: 'direct candidate', position: { x: 0, y: 0 }, config: { assetIds: ['candidate'] } },
      { id: 'video', type: 'generate.video', name: 'trial', position: { x: 200, y: 0 }, config: { provider: 'autodl', autoDlModel: 'minimax_h3_image_audio_to_video_v2_15s', resolution: '768p', durationSeconds: 5, aspectRatio: '16:9', prompt: '{{node:ref}} A person walks.', mv: { takeId: 'take', mode: 'story' } } },
    ], edges: [{ id: 'edge', source: 'ref', target: 'video', referenceRole: 'subject' }] });
    const prisma = { asset: { findMany: vi.fn().mockResolvedValue([{ id: 'candidate', kind: 'IMAGE', sourceRunId: 'paid-run', sourceNodeRunId: 'source' }]) }, auditLog: { findFirst: vi.fn().mockResolvedValue({ data: { review: { verdict: 'REGENERATE' } } }) } };
    const provider = { submit: vi.fn() }; const config = { resolve: vi.fn() };
    const executor = new RunExecutorService(prisma as never, {} as never, {} as never, {} as never, { getOrThrow: () => 1 } as never, {} as never, undefined, config as never, provider as never);
    const run = executor as unknown as { executeAutoDlVideo: (...args: unknown[]) => Promise<unknown> };
    await expect(run.executeAutoDlVideo({ userId: 'user', inputSnapshot: { production: { project: { mvReviewMode: 'agent' } } } }, current.nodes[1], { id: 'node-run' }, [{ nodeId: 'ref', status: 'SUCCEEDED', output: { kind: 'assets', assetIds: ['candidate'] } }], current, 'worker', '', async () => {})).rejects.toMatchObject({ code: 'MV_REFERENCE_REVIEW_REQUIRED' });
    expect(config.resolve).not.toHaveBeenCalled();
    expect(provider.submit).not.toHaveBeenCalled();
  });
  it('manual review does not block available candidates or spend tokens auditing them, but still refuses missing media', async () => {
    const prisma = { asset: { findMany: vi.fn().mockResolvedValue([{ id: 'candidate', sourceRunId: 'paid-run' }]) }, auditLog: { findFirst: vi.fn() } };
    await expect(assertMvReferencesReviewed(prisma as never, 'user', ['candidate'], graph, true)).resolves.toBeUndefined();
    expect(prisma.auditLog.findFirst).not.toHaveBeenCalled();
    await expect(assertMvReferencesReviewed(prisma as never, 'user', ['missing'], graph, true)).rejects.toMatchObject({ code: 'MV_REFERENCE_UNAVAILABLE' });
  });
  it.each(['REGENERATE', 'REVIEW', null])('blocks %s even if the generated image is directly referenced and its source node is gone', async verdict => {
    const prisma = { asset: { findMany: vi.fn().mockResolvedValue([{ id: 'candidate', sourceRunId: 'paid-run', sourceNodeRunId: 'source' }]) }, auditLog: { findFirst: vi.fn().mockResolvedValue(verdict ? { data: { review: { verdict } } } : null) } };
    await expect(assertMvReferencesReviewed(prisma as never, 'user', ['candidate'], graph)).rejects.toMatchObject({ code: 'MV_REFERENCE_REVIEW_REQUIRED', details: { assetIds: ['candidate'] } });
    expect(prisma.auditLog.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { userId: 'user', action: 'MV_MEDIA_REVIEW', entityType: 'Asset', entityId: 'candidate' }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }] }));
  });
  it('allows originals and accepted candidates, but never treats a missing asset as an original', async () => {
    const prisma = { asset: { findMany: vi.fn().mockResolvedValue([{ id: 'original', sourceRunId: null, sourceNodeRunId: null }, { id: 'accepted', sourceRunId: 'run', sourceNodeRunId: 'source' }]) }, auditLog: { findFirst: vi.fn().mockResolvedValue({ data: { review: { verdict: 'PASS' } } }) } };
    await expect(assertMvReferencesReviewed(prisma as never, 'user', ['original', 'accepted'], graph)).resolves.toBeUndefined();
    expect(prisma.auditLog.findFirst).toHaveBeenCalledTimes(1);
    await expect(assertMvReferencesReviewed(prisma as never, 'user', ['original', 'accepted', 'missing'], graph)).rejects.toMatchObject({ details: { assetIds: ['missing'] } });
  });
  it('honors a known pending or rejected canvas review even before audit persistence finishes', async () => {
    const current = canvasGraphSchema.parse({ ...graph, nodes: [{ id: 'source', type: 'generate.image', name: 'candidate', position: { x: 0, y: 0 }, config: { prompt: 'scene' }, mediaReview: { assetId: 'candidate', status: 'rejected', graphHash: 'a'.repeat(64), findings: [], reviewedAt: '2026-09-06T00:00:00Z' } }] });
    const prisma = { asset: { findMany: vi.fn().mockResolvedValue([{ id: 'candidate', sourceRunId: 'run' }]) }, auditLog: { findFirst: vi.fn().mockResolvedValue({ data: { review: { verdict: 'PASS' } } }) } };
    await expect(assertMvReferencesReviewed(prisma as never, 'user', ['candidate'], current)).rejects.toMatchObject({ code: 'MV_REFERENCE_REVIEW_REQUIRED' });
    expect(prisma.auditLog.findFirst).not.toHaveBeenCalled();
  });
});
