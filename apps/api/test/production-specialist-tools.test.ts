import { describe, expect, it } from 'vitest';
import { checkProductionTimeline, specialistToolNames, specialistToolSchemas } from '../src/agent-sessions/production-specialist-tools.js';

describe('production specialist tools', () => {
  it('accepts exact master coverage including an irregular final segment', () => {
    const segments = Array.from({ length: 29 }, (_, i) => ({ id: `s${i}`, startMs: i * 7_500, endMs: i === 28 ? 217_574 : (i + 1) * 7_500 }));
    expect(checkProductionTimeline({ totalDurationMs: 217_574, segments })).toMatchObject({ valid: true, segmentCount: 29 });
  });
  it('identifies gaps, overlaps, backwards ranges, duplicate ids and short footage', () => {
    const result = checkProductionTimeline({ totalDurationMs: 20_000, segments: [
      { id: 'a', startMs: 500, endMs: 4_500 }, { id: 'a', startMs: 4_000, endMs: 3_000 },
    ] });
    expect(result.valid).toBe(false);
    expect(result.issues.map(issue => issue.path)).toEqual(['segments.0.startMs', 'segments.0.endMs', 'segments.1.id', 'segments.1.startMs', 'segments.1.endMs', 'totalDurationMs']);
    expect(specialistToolSchemas.production_timeline_check.safeParse({ totalDurationMs: 5_000, segments: [{ id: 'a', startMs: 0.1, endMs: 5_000 }] }).success).toBe(false);
  });
  it('gives roles relevant verification tools without generation or delegation', () => {
    expect(specialistToolNames('EDITOR', true)).toContain('mv_music_analyze');
    expect(specialistToolNames('PROMPT_AUTHOR', true)).toContain('production_capabilities');
    expect(specialistToolNames('PROMPT_AUTHOR', true)).not.toContain('mv_music_analyze');
    for (const role of ['STORY_EDITOR', 'EDITOR', 'CONTINUITY_DESIGNER', 'CINEMATOGRAPHER', 'PROMPT_AUTHOR', 'CRITIC', 'MEDIA_QC'] as const) {
      expect(specialistToolNames(role, true)).not.toContain('mv_generate');
      expect(specialistToolNames(role, true)).not.toContain('canvas_create');
    }
  });
});
