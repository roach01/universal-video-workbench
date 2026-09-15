import { describe, expect, it, vi } from 'vitest';
import { canvasGraphSchema } from '@uvb/contracts';
import { assertMvReferencesReviewed } from '../src/mv/mv-reference-review.js';
import { RunExecutorService } from '../src/worker/run-executor.service.js';
import { mvReviewHash } from '../src/projects/canvas.service.js';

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
    const prisma = { asset: { findMany: vi.fn().mockResolvedValue([{ id: 'candidate', sourceRunId: 'paid-run' }]) }, auditLog: { findFirst: vi.fn() }, canvas: { findFirst: vi.fn() } };
    await expect(assertMvReferencesReviewed(prisma as never, 'user', ['candidate'], graph, true, 'canvas')).resolves.toBeUndefined();
    expect(prisma.auditLog.findFirst).not.toHaveBeenCalled();
    expect(prisma.canvas.findFirst).not.toHaveBeenCalled();
    await expect(assertMvReferencesReviewed(prisma as never, 'user', ['missing'], graph, true)).rejects.toMatchObject({ code: 'MV_REFERENCE_UNAVAILABLE' });
  });
  function userRejectionFixture() {
    const current = canvasGraphSchema.parse({ ...graph, nodes: [
      { id: 'source', type: 'generate.image', name: 'identity', position: { x: 0, y: 0 }, config: { prompt: 'person' }, selectedOutputAssetId: 'candidate' },
      { id: 'ref', type: 'asset.reference', name: 'reconnected candidate', position: { x: 100, y: 0 }, config: { assetIds: ['candidate'] } },
    ] });
    const productionContext = { visualStyle: 'film' };
    const sceneContext = { location: 'station' };
    current.nodes[0]!.mediaReview = { assetId: 'candidate', status: 'rejected', graphHash: mvReviewHash(current, 'source', productionContext, sceneContext), findings: [], note: '人物不是小伟', reviewedAt: '2026-09-06T00:00:00.123Z' };
    const data = { nodeId: 'source', ...current.nodes[0]!.mediaReview };
    const prisma = {
      asset: { findMany: vi.fn().mockResolvedValue([{ id: 'candidate', kind: 'IMAGE', sourceRunId: 'run' }]) },
      canvas: { findFirst: vi.fn().mockResolvedValue({ graph: current, project: { productionContext }, productionContext: sceneContext }) },
      auditLog: { findFirst: vi.fn().mockResolvedValue({ data }) },
    };
    return { current, data, prisma, productionContext, sceneContext };
  }
  it('manual mode blocks only a current user-rejected actual asset, even when reconnected by an alias', async () => {
    const { current, prisma } = userRejectionFixture();
    await expect(assertMvReferencesReviewed(prisma as never, 'user', ['candidate'], current, true, 'canvas')).rejects.toMatchObject({
      code: 'MV_REFERENCE_REJECTED', details: { assetIds: ['candidate'], references: [{ assetId: 'candidate', nodeId: 'source', reason: '人物不是小伟' }] },
    });
    expect(prisma.auditLog.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { userId: 'user', action: 'MV_USER_REVIEW', entityType: 'Canvas', entityId: 'canvas', data: { path: '$.nodeId', equals: 'source' } } }));
  });
  it('keeps an attributable rejection effective after execution limits are added and then increased', async () => {
    const { current, prisma, productionContext, data } = userRejectionFixture();
    const originalReview = structuredClone(current.nodes[0]!.mediaReview);
    const originalAudit = structuredClone(data);
    for (const maxImageCount of [4, 65]) {
      Object.assign(productionContext, { mvExecution: { enabled: true, maxVideoSeconds: 700, maxImageCount } });
      await expect(assertMvReferencesReviewed(prisma as never, 'user', ['candidate'], current, true, 'canvas')).rejects.toMatchObject({ code: 'MV_REFERENCE_REJECTED' });
      expect(current.nodes[0]!.mediaReview).toEqual(originalReview);
      expect(data).toEqual(originalAudit);
    }
  });

  it('preserves matching legacy rejection and audit hashes without rewriting either', async () => {
    const { current, prisma, productionContext, data } = userRejectionFixture();
    if (current.nodes[0]?.type === 'generate.image') current.nodes[0].config.resolution = '1k';
    Object.assign(productionContext, { mvExecution: { enabled: true, maxVideoSeconds: 60, maxImageCount: 4 } });
    // Captured with the original execution-inclusive hash for this fixture.
    const legacyHash = '210d6ee597132603c9487606aaaf357a9e915db840507ba95d0dc171666d01ce';
    current.nodes[0]!.mediaReview!.graphHash = legacyHash;
    data.graphHash = legacyHash;
    await expect(assertMvReferencesReviewed(prisma as never, 'user', ['candidate'], current, true, 'canvas')).rejects.toMatchObject({ code: 'MV_REFERENCE_REJECTED' });
    expect(current.nodes[0]!.mediaReview!.graphHash).toBe(legacyHash);
    expect(data.graphHash).toBe(legacyHash);
  });
  it('enforces the manual rejection on the H3 worker path before provider resolution', async () => {
    const { current, prisma } = userRejectionFixture();
    const video = canvasGraphSchema.parse({ ...graph, nodes: [{ id: 'video', type: 'generate.video', name: 'trial', position: { x: 200, y: 0 }, config: { provider: 'autodl', autoDlModel: 'minimax_h3_image_audio_to_video_v2_15s', resolution: '768p', durationSeconds: 5, aspectRatio: '16:9', prompt: '{{node:ref}} A person walks.', mv: { takeId: 'take', mode: 'story' } } }] }).nodes[0]!;
    current.nodes.push(video);
    current.edges.push({ id: 'edge', source: 'ref', target: 'video', referenceRole: 'subject' });
    const provider = { submit: vi.fn() }; const config = { resolve: vi.fn() };
    const executor = new RunExecutorService(prisma as never, {} as never, {} as never, {} as never, { getOrThrow: () => 1 } as never, {} as never, undefined, config as never, provider as never);
    const run = executor as unknown as { executeAutoDlVideo: (...args: unknown[]) => Promise<unknown> };
    await expect(run.executeAutoDlVideo({ canvasId: 'canvas', userId: 'user', inputSnapshot: { production: { project: { mvReviewMode: 'manual' } } } }, video, { id: 'node-run' }, [{ nodeId: 'ref', status: 'SUCCEEDED', output: { kind: 'assets', assetIds: ['candidate'] } }], current, 'worker', '', async () => {})).rejects.toMatchObject({ code: 'MV_REFERENCE_REJECTED' });
    expect(config.resolve).not.toHaveBeenCalled();
    expect(provider.submit).not.toHaveBeenCalled();
  });
  it.each(['different-asset', 'changed-prompt', 'changed-selection', 'changed-context', 'old-audit-hash', 'old-audit-time', 'legacy-audit', 'model-only', 'later-selected', 'later-accepted'] as const)('manual mode ignores an inapplicable rejection: %s', async kind => {
    const { current, data, prisma } = userRejectionFixture();
    const snapshot = structuredClone(current);
    if (kind === 'different-asset') current.nodes[0]!.mediaReview!.assetId = 'older-image';
    if (kind === 'changed-prompt' && current.nodes[0]?.type === 'generate.image') current.nodes[0].config.prompt = 'revised person';
    if (kind === 'changed-selection') current.nodes[0]!.selectedOutputAssetId = 'new-image';
    if (kind === 'changed-context') prisma.canvas.findFirst.mockResolvedValue({ graph: current, project: { productionContext: { visualStyle: 'digital' } }, productionContext: { location: 'station' } });
    if (kind === 'old-audit-hash') data.graphHash = 'old';
    if (kind === 'old-audit-time') data.reviewedAt = '2026-09-05T00:00:00.123Z';
    if (kind === 'legacy-audit') { delete data.graphHash; delete data.reviewedAt; }
    if (kind === 'model-only') prisma.auditLog.findFirst.mockResolvedValue(null as never);
    if (kind === 'later-selected') prisma.auditLog.findFirst.mockResolvedValue({ data: { ...data, status: 'selected' } } as never);
    if (kind === 'later-accepted') current.nodes[0]!.mediaReview!.status = 'accepted';
    await expect(assertMvReferencesReviewed(prisma as never, 'user', ['candidate'], snapshot, true, 'canvas')).resolves.toBeUndefined();
  });
  it('checks the live original graph instead of comparing a compiler-expanded Run graph', async () => {
    const { current, prisma } = userRejectionFixture();
    const compiled = structuredClone(current);
    if (compiled.nodes[0]?.type === 'generate.image') compiled.nodes[0].config.prompt = 'Expanded production context\nperson';
    compiled.nodes.push(canvasGraphSchema.parse({ ...graph, nodes: [{ id: 'planned', type: 'generate.video', name: 'future slot', position: { x: 300, y: 0 }, config: { prompt: '' } }] }).nodes[0]!);
    await expect(assertMvReferencesReviewed(prisma as never, 'user', ['candidate'], compiled, true, 'canvas')).rejects.toMatchObject({ code: 'MV_REFERENCE_REJECTED' });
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
