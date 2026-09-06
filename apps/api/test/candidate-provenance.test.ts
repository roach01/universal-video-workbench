import { describe, expect, it, vi } from 'vitest';
import { RunsService } from '../src/runs/runs.service.js';

function setup() {
  const snapshot = { providerPrompt: 'frozen prompt', inputHash: 'hash-old', mediaAssetIds: { audio: ['submitted-wav'] },
    audioSlice: { assetId: 'original', derivedAssetId: 'submitted-wav', startMs: 97000, endMs: 105000 }, secret: 'must not leak' };
  const source = { id: 'original-node-run', run: { userId: 'user' }, input: { generationInputSnapshot: snapshot, _autoDlToken: 'never-return' } };
  const prisma = { asset: { findFirst: vi.fn().mockResolvedValueOnce({ id: 'candidate', sourceNodeRun: source }).mockResolvedValueOnce({ id: 'submitted-wav' }) } };
  const assets = { createAccessUrl: vi.fn().mockResolvedValue({ url: '/submitted.wav' }) };
  return { snapshot, source, prisma, assets, service: new RunsService(prisma as never, assets as never) };
}
describe('candidate frozen audio provenance', () => {
  it('returns the candidate source run and submitted derived WAV instead of the latest canvas config', async () => {
    const { service, prisma, assets } = setup();
    const result = await service.candidateProvenance('user', 'candidate');
    expect(prisma.asset.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'candidate', userId: 'user', kind: 'VIDEO', status: 'READY', deletedAt: null } }));
    expect(result.nodeRunId).toBe('original-node-run');
    expect(result.generationInputSnapshot?.inputHash).toBe('hash-old');
    expect(result.generationInputSnapshot).not.toHaveProperty('secret');
    expect(result.audioPreview).toEqual({ assetId: 'submitted-wav', sourceAssetId: 'original', url: '/submitted.wav', sourceStartMs: 97000, sourceEndMs: 105000, durationMs: 8000 });
    expect(assets.createAccessUrl).toHaveBeenCalledWith('user', 'submitted-wav');
  });
  it('prefers the per-asset snapshot when later draws changed the source NodeRun input', async () => {
    const { service, source, prisma, snapshot } = setup();
    const ownSnapshot = { ...snapshot, inputHash: 'candidate-a-hash', providerPrompt: 'candidate-a-prompt', audioSlice: { ...snapshot.audioSlice, derivedAssetId: 'candidate-a-wav' }, mediaAssetIds: { audio: ['candidate-a-wav'] } };
    prisma.asset.findFirst.mockReset().mockResolvedValueOnce({ id: 'candidate', sourceNodeRun: source, metadata: { generationInputSnapshot: ownSnapshot } }).mockResolvedValueOnce({ id: 'candidate-a-wav' });
    const result = await service.candidateProvenance('user', 'candidate');
    expect(result.generationInputSnapshot?.inputHash).toBe('candidate-a-hash');
    expect(result.audioPreview?.assetId).toBe('candidate-a-wav');
  });
  it('does not fabricate an audio preview when the slice is absent from the final submission manifest', async () => {
    const { service, snapshot, assets } = setup(); snapshot.mediaAssetIds.audio = ['different-wav'];
    const result = await service.candidateProvenance('user', 'candidate');
    expect(result.audioPreview).toBeNull(); expect(result.audioUnavailableReason).toBeTruthy();
    expect(assets.createAccessUrl).not.toHaveBeenCalled();
  });
  it('does not disclose provenance from a different owner and keeps missing audio explicit', async () => {
    const { service, source, assets } = setup(); source.run.userId = 'someone-else';
    const result = await service.candidateProvenance('user', 'candidate');
    expect(result.nodeRunId).toBeNull(); expect(result.generationInputSnapshot).toBeNull();
    expect(assets.createAccessUrl).not.toHaveBeenCalled();
    const other = setup(); other.prisma.asset.findFirst.mockReset().mockResolvedValueOnce({ id: 'candidate', sourceNodeRun: other.source }).mockResolvedValueOnce(null);
    expect((await other.service.candidateProvenance('user', 'candidate')).audioUnavailableReason).toContain('已不可用');
  });
});
