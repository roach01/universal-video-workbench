import { describe, expect, it } from 'vitest';
import { unchangedUpstreamRecovery } from '../src/agent-production/artifact-recovery.js';
import { hashProductionValue } from '../src/agent-production/production-hash.js';

function fixture() {
  const content = { nodeStableKey: 'image:prop', scene: 'Original exact image prose.' };
  const old = { id: 'old', sessionId: 'session', artifactKey: 'prompt:image:prop', kind: 'PROMPT_PACKAGE',
    status: 'INVALIDATED', acceptedAt: 'date', invalidationReason: 'SUPERSEDED_BY_NEW_VERSION', content, contentHash: hashProductionValue(content), basedOn: [] };
  const current = { ...old, id: 'current', status: 'ACCEPTED', invalidationReason: null };
  const videoContent = { nodeStableKey: 'video:one', authoredPrompt: 'Original complete six-section video.', references: [{ sourceKind: 'CANVAS_NODE', sourceId: 'image:prop' }] };
  const video = { ...old, id: 'video', artifactKey: 'prompt:video:one', invalidationReason: 'UPSTREAM_SUPERSEDED',
    content: videoContent, contentHash: hashProductionValue(videoContent), basedOn: [{ artifactId: old.id, contentHash: old.contentHash }] };
  return { old, current, video };
}

describe('unchanged upstream recovery', () => {
  it('proves metadata-only rebinding without modifying creative content or inputs', () => {
    const { old, current, video } = fixture();
    const records = [old, current, video];
    const original = structuredClone(records);
    expect(unchangedUpstreamRecovery(video, records)).toEqual({ ready: true,
      basedOn: [{ artifactId: 'current', contentHash: old.contentHash }],
      replacements: [{ fromArtifactId: 'old', toArtifactId: 'current', contentHash: old.contentHash }] });
    expect(records).toEqual(original);
  });

  it.each(['changed-content', 'tampered-hash', 'missing', 'foreign', 'not-accepted', 'ambiguous', 'new-version', 'unaccepted-original', 'wrong-reason', 'direct-reference', 'tampered-original'] as const)('rejects unsafe restoration: %s', mode => {
    const { old, current, video } = fixture();
    let records = [old, current, video];
    if (mode === 'changed-content') { current.content = { ...current.content, scene: 'Changed scene' }; current.contentHash = hashProductionValue(current.content); }
    if (mode === 'tampered-hash') current.content = { ...current.content, scene: 'Changed scene' };
    if (mode === 'missing') records = [current, video];
    if (mode === 'foreign') current.sessionId = 'foreign';
    if (mode === 'not-accepted') current.status = 'DRAFT';
    if (mode === 'ambiguous') records.push({ ...current, id: 'another' });
    if (mode === 'new-version') records.push({ ...video, id: 'new-video', status: 'DRAFT' });
    if (mode === 'unaccepted-original') video.acceptedAt = '';
    if (mode === 'wrong-reason') video.invalidationReason = 'SUPERSEDED_BY_NEW_VERSION';
    if (mode === 'direct-reference') { video.content.references = [{ sourceKind: 'ARTIFACT', sourceId: old.id }]; video.contentHash = hashProductionValue(video.content); }
    if (mode === 'tampered-original') video.content.authoredPrompt = 'Changed creative draft';
    expect(unchangedUpstreamRecovery(video, records).ready).toBe(false);
  });

  it('requires restoring dependencies first and then keeps their exact accepted IDs', () => {
    const { old, current, video } = fixture();
    const parentContent = { authoredPrompt: 'Next shot original', references: [] };
    const parent = { ...video, id: 'next-video', artifactKey: 'prompt:video:two', content: parentContent,
      contentHash: hashProductionValue(parentContent), basedOn: [{ artifactId: video.id, contentHash: video.contentHash }] };
    const records = [old, current, video, parent];
    expect(unchangedUpstreamRecovery(parent, records)).toEqual({ ready: false, code: 'PRODUCTION_RESTORE_DEPENDENCY_STALE', dependencyIds: ['video'] });
    expect(unchangedUpstreamRecovery(video, records).ready).toBe(true);
    video.status = 'ACCEPTED';
    expect(unchangedUpstreamRecovery(parent, records)).toEqual({ ready: true, basedOn: parent.basedOn, replacements: [] });
  });
});
