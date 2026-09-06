import { describe, expect, it } from 'vitest';
import { summarizeProductionScript } from '../src/production-summary.js';
import type { ProductionArtifactV1 } from '../src/production-plan.js';

function edit(version: number, status: 'ACCEPTED' | 'DRAFT' | 'INVALIDATED', shotIds: string[]): ProductionArtifactV1 {
  return { id: `edit-${version}`, kind: 'EDIT_PLAN', artifactVersion: version, status,
    content: { shots: shotIds.map(shotId => ({ shotId })), totalDurationMs: shotIds.length * 5000 } } as ProductionArtifactV1;
}
describe('production script summary', () => {
  it('does not let a rejected or redundant newer draft hide its accepted baseline', () => {
    expect(summarizeProductionScript([edit(1, 'ACCEPTED', ['one']), edit(2, 'INVALIDATED', ['one', 'two'])])).toMatchObject({ plannedSegments: 1, durationMs: 5000 });
  });
  it('shows a current draft but retains invalidated history only when there is no active version', () => {
    expect(summarizeProductionScript([edit(1, 'ACCEPTED', ['one']), edit(2, 'DRAFT', ['one', 'two'])])).toMatchObject({ plannedSegments: 2, durationMs: 10000 });
    expect(summarizeProductionScript([edit(1, 'INVALIDATED', ['one']), edit(2, 'INVALIDATED', ['one', 'two'])])).toMatchObject({ plannedSegments: 2, durationMs: 10000 });
  });
});
