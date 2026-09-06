import { describe, expect, it } from 'vitest';
import { canvasNodeSchema } from '@uvb/contracts';
import { mvCoverage } from '../lib/mv-coverage';

function shot(id: string, start: number, end: number) {
  return canvasNodeSchema.parse({ id, name: id, type: 'generate.video', position: { x: 0, y: 0 }, selectedOutputAssetId: 'take-1', mediaReview: { assetId: 'take-1', status: 'accepted' }, config: { durationSeconds: 10, editMapping: { timelineStartMs: start, timelineEndMs: end, sourceStartMs: 0, sourceEndMs: end - start } } });
}
describe('MV usable coverage', () => {
  it('does not double count overlapping edits and locates uncovered intervals', () => {
    const result = mvCoverage([shot('a', 1000, 5000), shot('b', 3000, 7000), { ...shot('draft', 7000, 10000), disabled: true }]);
    expect(result).toEqual({ totalMs: 10000, coveredMs: 6000, gaps: [{ startMs: 0, endMs: 1000 }, { startMs: 7000, endMs: 10000 }] });
  });
  it('does not treat generation success or review of a different candidate as usable footage', () => {
    const unreviewed = { ...shot('a', 0, 5000), mediaReview: undefined };
    const changed = { ...shot('b', 5000, 10000), selectedOutputAssetId: 'take-2' };
    expect(mvCoverage([unreviewed, changed]).coveredMs).toBe(0);
  });
});
