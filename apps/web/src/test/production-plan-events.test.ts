import { describe, expect, it } from 'vitest';
import type { AgentEventDto } from '@uvb/contracts';
import { buildProductionPanelState } from '../lib/production-plan-events';

const event = (seq: number, type: AgentEventDto['type'], payload: Record<string, unknown>): AgentEventDto => ({ seq, type, payload, createdAt: '2026-09-05T09:00:00.000Z' });
const route = event(1, 'production.routing.completed', { planId: 'p1', profile: 'STORY_TO_PRODUCTION', assignments: [{ role: 'STORY_EDITOR', required: true }, { role: 'EDITOR', required: true }] });

describe('production progress recovery', () => {
  it('merges scoped artifact reads without blanking the canvas progress and respects manual review policy', () => {
    const events = [event(1, 'production.routing.completed', { assignments: [{ role: 'CINEMATOGRAPHER', required: true }, { role: 'CRITIC', required: true }] }),
      event(2, 'tool.completed', { name: 'production.inspectPlan', result: { snapshotScope: 'full', artifacts: [
        { id: 'edit', kind: 'EDIT_PLAN', status: 'ACCEPTED', summary: { shots: [{ shotId: 'S1' }, { shotId: 'S2' }] } },
        { id: 'shot1', kind: 'SHOT_PLAN', status: 'ACCEPTED', summary: { shotId: 'S1' } },
      ] } }),
      event(3, 'tool.completed', { name: 'production.inspectPlan', result: { snapshotScope: 'partial', qualityWorkflow: { mode: 'manual' }, artifacts: [
        { id: 'shot2', kind: 'SHOT_PLAN', status: 'ACCEPTED', summary: { shotId: 'S2' } },
      ], reviews: [{ targetArtifactId: 'shot2', verdict: 'CHANGES_REQUIRED' }] } }),
    ];
    const state = buildProductionPanelState(events)!;
    expect(state.artifacts.map(a => a.id)).toEqual(['edit', 'shot1', 'shot2']);
    expect(state.roles).toMatchObject([{ role: 'CINEMATOGRAPHER', progress: { completed: 2, total: 2 } }, { role: 'CRITIC', required: false }]);
    expect(state.reviewBlocking).toBe(false);
    expect(state.artifacts[2]?.reviewVerdict).toBe('CHANGES_REQUIRED');
    expect(buildProductionPanelState([...events, event(4, 'tool.completed', { name: 'production.inspectPlan', result: { snapshotScope: 'partial', qualityWorkflow: { mode: 'agent' }, artifacts: [] } })])?.reviewBlocking).toBe(true);
  });
  it('restores adopted artifacts from an inspection and never marks a partial shot batch complete', () => {
    const events = [event(1, 'production.routing.completed', { assignments: [{ role: 'CINEMATOGRAPHER' }, { role: 'PROMPT_AUTHOR' }] }),
      event(2, 'production.role.completed', { role: 'CINEMATOGRAPHER' }),
      event(3, 'tool.completed', { name: 'production.inspectPlan', result: { artifacts: [
        { id: 'edit', kind: 'EDIT_PLAN', status: 'ACCEPTED', summary: { shots: [{ shotId: 'S1' }, { shotId: 'S2' }] } },
        { id: 'shot1', kind: 'SHOT_PLAN', status: 'ACCEPTED', summary: { shotId: 'S1' } },
        { id: 'shot2', kind: 'SHOT_PLAN', status: 'DRAFT', summary: { shotId: 'S2' } },
        { id: 'image1', kind: 'PROMPT_PACKAGE', status: 'ACCEPTED', summary: { shotId: 'S1', mediaType: 'IMAGE' } },
      ] } }),
    ];
    expect(buildProductionPanelState(events)?.roles).toMatchObject([
      { role: 'CINEMATOGRAPHER', status: 'PENDING', progress: { completed: 1, total: 2 } },
      { role: 'PROMPT_AUTHOR', status: 'PENDING', progress: { completed: 0, total: 2 } },
    ]);
    expect(buildProductionPanelState([...events, event(4, 'production.artifact.accepted', { artifactId: 'shot2', kind: 'SHOT_PLAN' })])?.roles[0]).toMatchObject({ status: 'SUCCEEDED', progress: { completed: 2, total: 2 } });
  });
  it('retains artifacts and their progress across routing revisions before the Director can inspect again', () => {
    const events = [route,
      event(2, 'tool.completed', { name: 'production.inspectPlan', result: { artifacts: [
        { id: 'story', kind: 'STORY', status: 'ACCEPTED', artifactVersion: 2 },
        { id: 'edit', kind: 'EDIT_PLAN', status: 'ACCEPTED', summary: { shots: [{ shotId: 'S1' }, { shotId: 'S2' }] } },
        { id: 'shot1', kind: 'SHOT_PLAN', status: 'ACCEPTED', summary: { shotId: 'S1' } },
      ] } }),
      event(3, 'production.role.started', { role: 'CINEMATOGRAPHER' }),
      event(4, 'production.commit.completed', { resultRevision: 10 }),
      event(5, 'production.routing.completed', { planId: 'p2', profile: 'STORY_TO_PRODUCTION', assignments: [{ role: 'STORY_EDITOR' }, { role: 'CINEMATOGRAPHER' }] }),
      event(6, 'session.status', { status: 'FAILED' }),
    ];
    expect(buildProductionPanelState(events)).toMatchObject({
      planId: 'p2', committedRevision: null,
      artifacts: [{ id: 'story', kind: 'STORY', version: 2 }, { id: 'edit' }, { id: 'shot1', shotId: 'S1' }],
      roles: [{ role: 'STORY_EDITOR', status: 'SUCCEEDED' }, { role: 'CINEMATOGRAPHER', status: 'PENDING', progress: { completed: 1, total: 2 } }],
    });
    const changedStory = [...events, event(7, 'production.artifact.invalidated', { artifactIds: ['story', 'edit', 'shot1'] })];
    expect(buildProductionPanelState(changedStory)?.artifacts).toEqual([]);
    expect(buildProductionPanelState(changedStory)?.roles[0]?.status).toBe('PENDING');
  });
  it('places a revised shot back in edit order and attaches only that version review', () => {
    const events = [route, event(2, 'tool.completed', { name: 'production.inspectPlan', result: { artifacts: [
      { id: 'edit', kind: 'EDIT_PLAN', status: 'ACCEPTED', summary: { shots: [{ shotId: 'cut-b' }, { shotId: 'cut-a' }] } },
      { id: 'later', kind: 'SHOT_PLAN', status: 'ACCEPTED', summary: { shotId: 'cut-a' } },
      { id: 'revised', kind: 'SHOT_PLAN', status: 'ACCEPTED', summary: { shotId: 'cut-b' } },
    ], reviews: [{ targetArtifactId: 'old', verdict: 'PASS' }, { targetArtifactId: 'revised', verdict: 'CHANGES_REQUIRED' }] } })];
    expect(buildProductionPanelState(events)?.artifacts).toEqual([
      { id: 'edit', kind: 'EDIT_PLAN', version: 1 },
      { id: 'revised', kind: 'SHOT_PLAN', version: 1, shotId: 'cut-b', reviewVerdict: 'CHANGES_REQUIRED' },
      { id: 'later', kind: 'SHOT_PLAN', version: 1, shotId: 'cut-a' },
    ]);
  });
  it('keeps retained whole-film artifacts complete and closes interrupted specialist work', () => {
    const events = [route,
      event(2, 'production.artifact.accepted', { artifactId: 'story2', kind: 'STORY', version: 2, restored: true }),
      event(3, 'production.role.started', { role: 'EDITOR' }),
      event(4, 'session.status', { status: 'FAILED' }),
    ];
    expect(buildProductionPanelState(events)?.roles).toEqual([{ role: 'STORY_EDITOR', required: true, status: 'SUCCEEDED' }, { role: 'EDITOR', required: true, status: 'INTERRUPTED' }]);
    expect(buildProductionPanelState([...events, event(5, 'production.role.started', { role: 'EDITOR' })])?.roles[1]?.status).toBe('RUNNING');
  });
  it('does not keep a superseded artifact review blocking the current revision', () => {
    const events = [route,
      event(2, 'production.artifact.accepted', { artifactId: 'story1', kind: 'STORY', version: 1 }),
      event(3, 'production.review.completed', { targetArtifactId: 'story1', verdict: 'CHANGES_REQUIRED' }),
    ];
    expect(buildProductionPanelState(events)?.reviewBlocking).toBe(true);
    expect(buildProductionPanelState([...events,
      event(4, 'production.artifact.invalidated', { artifactIds: ['story1'] }),
      event(5, 'production.artifact.accepted', { artifactId: 'story2', kind: 'STORY', version: 2 }),
      event(6, 'production.review.completed', { targetArtifactId: 'story2', verdict: 'PASS' }),
    ])?.reviewBlocking).toBe(false);
  });
});
