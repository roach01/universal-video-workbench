import { describe, expect, it } from 'vitest';
import { summarizeProductionScript } from '../src/production-summary.js';
import type { ProductionArtifactV1 } from '../src/production-plan.js';

function edit(version: number, status: 'ACCEPTED' | 'DRAFT' | 'INVALIDATED', shotIds: string[]): ProductionArtifactV1 {
  return { id: `edit-${version}`, kind: 'EDIT_PLAN', artifactVersion: version, status,
    content: { shots: shotIds.map((shotId, i) => ({ shotId, range: { startMs: i * 5000, endMs: (i + 1) * 5000 } })), totalDurationMs: shotIds.length * 5000 } } as ProductionArtifactV1;
}
describe('production script summary', () => {
  it('does not let a rejected or redundant newer draft hide its accepted baseline', () => {
    expect(summarizeProductionScript([edit(1, 'ACCEPTED', ['one']), edit(2, 'INVALIDATED', ['one', 'two'])])).toMatchObject({ plannedSegments: 1, durationMs: 5000 });
  });
  it('shows a current draft but retains invalidated history only when there is no active version', () => {
    expect(summarizeProductionScript([edit(1, 'ACCEPTED', ['one']), edit(2, 'DRAFT', ['one', 'two'])])).toMatchObject({ plannedSegments: 2, durationMs: 10000 });
    expect(summarizeProductionScript([edit(1, 'INVALIDATED', ['one']), edit(2, 'INVALIDATED', ['one', 'two'])])).toMatchObject({ plannedSegments: 2, durationMs: 10000 });
  });
  it('keeps accepted MV metadata independent from a newer draft and never guesses from prose', () => {
    const accepted = edit(1, 'ACCEPTED', ['one', 'two']);
    const draft = edit(2, 'DRAFT', ['one', 'two', 'three']);
    if (accepted.kind !== 'EDIT_PLAN' || draft.kind !== 'EDIT_PLAN') throw new Error('fixture');
    accepted.content.shots[0]!.mv = { mode: 'performance', storyTime: '十一年前' };
    accepted.content.shots[1]!.entryReason = 'performance: past';
    draft.content.shots[0]!.mv = { mode: 'story', storyTime: '十一年后' };
    expect(summarizeProductionScript([accepted, draft]).acceptedMvPlan).toEqual({
      editArtifactId: accepted.id, totalDurationMs: 10000, slots: [
        { shotId: 'one', startMs: 0, endMs: 5000, mode: 'performance', storyTime: '十一年前' },
        { shotId: 'two', startMs: 5000, endMs: 10000 },
      ],
    });
  });
  it('fills legacy edit metadata only from an accepted photography plan at the same edit range', () => {
    const accepted = edit(1, 'ACCEPTED', ['one', 'two']);
    const shots = [
      { id: 'photo-one', kind: 'SHOT_PLAN', status: 'ACCEPTED', artifactVersion: 1, content: { shotId: 'one', editRange: { startMs: 0, endMs: 5000 }, mv: { mode: 'performance', storyTime: '十一年前' } } },
      { id: 'photo-draft', kind: 'SHOT_PLAN', status: 'DRAFT', artifactVersion: 2, content: { shotId: 'one', editRange: { startMs: 0, endMs: 5000 }, mv: { mode: 'story', storyTime: '十一年后' } } },
      { id: 'photo-two-old', kind: 'SHOT_PLAN', status: 'ACCEPTED', artifactVersion: 1, content: { shotId: 'two', editRange: { startMs: 8000, endMs: 13000 }, mv: { mode: 'story', storyTime: '现在' } } },
    ] as ProductionArtifactV1[];
    expect(summarizeProductionScript([accepted, ...shots]).acceptedMvPlan?.slots).toEqual([
      { shotId: 'one', startMs: 0, endMs: 5000, mode: 'performance', storyTime: '十一年前' },
      { shotId: 'two', startMs: 5000, endMs: 10000 },
    ]);
  });
});
