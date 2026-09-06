import { describe, expect, it } from 'vitest';
import type { ProductionArtifactV1 } from '@uvb/contracts';
import { materializeArtifactReuse } from '../src/agent-production/artifact-reuse.js';

const ref = { sourceArtifactId: 'original', sourceContentHash: 'a'.repeat(64) };
const reuse = { ...ref, reason: 'New edit changes only costing; all actions and crop boundaries remain identical.' };
const content = { shotId: 'S022', notes: '完整原文\nKeep exact punctuation: <Picture 1>.', nested: { range: [0, 3000] } };
const source = { id: ref.sourceArtifactId, kind: 'SHOT_PLAN', contentHash: ref.sourceContentHash, content } as unknown as ProductionArtifactV1;

describe('expert artifact revalidation', () => {
  it('copies all original content and supports mixed fresh and reaffirmed output', () => {
    const result = materializeArtifactReuse(JSON.stringify({ artifacts: [{ content: { shotId: 'S023' } }], reuseArtifacts: [reuse] }), [ref], [source], 'SHOT_PLAN');
    expect(JSON.parse(result.raw)).toEqual({ artifacts: [{ content: { shotId: 'S023' } }, { content }] });
    expect(result.reused).toEqual([reuse]);
    expect(JSON.parse(materializeArtifactReuse(JSON.stringify({ artifacts: null, reuseArtifacts: [reuse] }), [ref], [source], 'SHOT_PLAN').raw).artifacts).toEqual([{ content }]);
  });
  it.each(['unassigned', 'hash', 'kind', 'duplicate', 'empty'] as const)('rejects invalid reuse: %s', mode => {
    const output = { artifacts: null, reuseArtifacts: mode === 'empty' ? null : mode === 'duplicate' ? [reuse, reuse] : [reuse] };
    expect(() => materializeArtifactReuse(JSON.stringify(output), mode === 'unassigned' ? [] : [ref], [{ ...source, ...(mode === 'hash' ? { contentHash: 'b'.repeat(64) } : {}) }], mode === 'kind' ? 'STORY' : 'SHOT_PLAN')).toThrow();
  });
  it('accepts fresh-only output when the optional reuse branch is null', () => {
    const result = materializeArtifactReuse(JSON.stringify({ artifacts: [{ content }], reuseArtifacts: null }), [ref], [source], 'SHOT_PLAN');
    expect(JSON.parse(result.raw)).toEqual({ artifacts: [{ content }] });
    expect(result.reused).toEqual([]);
  });
});
