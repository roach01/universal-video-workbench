import { describe, expect, it, vi } from 'vitest';
import { ProductionPlanRepository } from '../src/agent-production/production-plan.repository.js';
import { hashProductionValue } from '../src/agent-production/production-hash.js';

const now = new Date('2026-09-04T01:00:00.000Z');
const story = {
  schemaVersion: 'story-plan.v1' as const,
  title: '夜班车', logline: '司机遇到来自未来的乘客。', durationMs: 30_000, aspectRatio: '9:16' as const,
  characters: [{ id: 'driver', name: '林', role: '司机', goal: '收车', obstacle: '预言', stakes: '事故' }],
  conflict: '是否改道', stakes: '生命危险', reversal: '乘客是未来的自己',
  beats: [
    { id: 'b1', range: { startMs: 0, endMs: 10_000 }, action: '上车', purpose: '建立', emotionalChange: '警惕' },
    { id: 'b2', range: { startMs: 10_000, endMs: 20_000 }, action: '预警', purpose: '冲突', emotionalChange: '恐惧' },
    { id: 'b3', range: { startMs: 20_000, endMs: 30_000 }, action: '改道', purpose: '反转', emotionalChange: '释然' },
  ],
  ending: '留下工牌', dialogueNotes: '', visualStyleBaseline: '写实夜景', cameraLanguageBaseline: '稳定推进',
  audioBaseline: '雨声', productionNotes: [], assumptions: [],
};
const routing = {
  profile: 'STORY_TO_PRODUCTION' as const,
  reasonCodes: ['STORY_CREATION_REQUESTED'],
  assignments: [
    { id: 'route-story', role: 'STORY_EDITOR' as const, required: true, reasonCodes: ['STORY'], inputArtifactIds: [], outputKind: 'STORY' as const, profileVersion: 'story-editor.v1' },
    { id: 'route-critic', role: 'CRITIC' as const, required: true, reasonCodes: ['REVIEW'], inputArtifactIds: [], outputKind: null, profileVersion: 'independent-critic.v1' },
  ],
};

function planRecord() {
  const candidate = {
    schemaVersion: 'production-plan.v1' as const,
    id: 'plan-1', revision: 1, sessionId: 'session-1', projectId: 'project-1', canvasId: 'canvas-1',
    state: 'ANALYZING' as const,
    request: {
      originalPrompt: '直接制作故事视频，无需确认', userDirectiveHash: 'a'.repeat(64), referencedNodeIds: [],
      targetDurationMs: 30_000, aspectRatio: '9:16' as const, requestedProvider: 'autodl' as const,
    },
    baseline: { canvasRevision: 1, settingsRevision: 1, graphHash: 'b'.repeat(64), capabilityRevision: 'cap.v1' },
    routing,
    artifacts: { storyId: null, assetBibleId: null, editPlanId: null, shotPlanIds: [], promptPackageIds: [] },
    approvalIds: [], reviewIds: [], issueDispositions: [],
  };
  return {
    ...candidate,
    userId: 'user-1', previousPlanId: null, artifactRefs: candidate.artifacts,
    planHash: hashProductionValue(candidate), createdAt: now, updatedAt: now,
  };
}

function storyRecord() {
  return {
    id: 'story-1', sessionId: 'session-1', originPlanId: 'plan-1', artifactKey: 'story:main', kind: 'STORY',
    schemaVersion: 'story-plan.v1', artifactVersion: 1, status: 'ACCEPTED', authorRole: 'STORY_EDITOR',
    authorThreadId: 'story-child', assignmentId: 'assignment-story', basedOn: [], content: story,
    contentHash: hashProductionValue(story), acceptedAt: now, invalidatedAt: null, invalidationReason: null, createdAt: now,
  };
}

function reviewRecord(issues: unknown[] = [], verdict = 'PASS') {
  return {
    id: 'review-1', sessionId: 'session-1', planId: 'plan-1', targetArtifactId: 'story-1',
    targetContentHash: hashProductionValue(story), reviewType: 'STORY', reviewerRole: 'CRITIC', reviewerThreadId: 'critic-child',
    verdict, issues, createdAt: now,
  };
}

function harness(reviewRows = [reviewRecord()]) {
  const transaction = {
    project: { findUniqueOrThrow: vi.fn().mockResolvedValue({ productionContext: {} }) },
    agentSession: {
      findFirst: vi.fn().mockResolvedValue({ id: 'session-1', userId: 'user-1', directorThreadId: 'director-1' }),
      update: vi.fn().mockResolvedValue({ nextEventSeq: 3 }),
    },
    agentProductionPlan: {
      findFirst: vi.fn().mockResolvedValue(planRecord()),
      create: vi.fn().mockResolvedValue({ id: 'plan-2' }),
    },
    agentArtifact: { findMany: vi.fn().mockResolvedValue([storyRecord()]) },
    agentRoleAssignment: { findMany: vi.fn().mockResolvedValue([
      { id: 'assignment-story', planId: 'plan-1', role: 'STORY_EDITOR', status: 'SUCCEEDED', childThreadId: 'story-child' },
      { id: 'assignment-critic', planId: 'plan-1', role: 'CRITIC', status: 'SUCCEEDED', childThreadId: 'critic-child' },
    ]) },
    agentArtifactReview: { findMany: vi.fn().mockResolvedValue(reviewRows) },
    agentPlanApproval: { findMany: vi.fn().mockResolvedValue([]) },
    agentEvent: { create: vi.fn().mockResolvedValue({ id: 'event-1' }) },
  };
  const prisma = { $transaction: vi.fn((callback: (client: typeof transaction) => unknown) => callback(transaction)) };
  return { repository: new ProductionPlanRepository(prisma as never), transaction };
}

describe('ProductionPlanRepository adoption gate', () => {
  it.each(['manual', 'agent'])('uses the stored MV quality policy at adoption (%s)', async mode => {
    const { repository, transaction } = harness([]);
    const record = structuredClone(planRecord()); record.routing.reasonCodes = ['MUSIC_VIDEO_WORKFLOW'];
    const { userId: _u, previousPlanId: _p, artifactRefs: _a, createdAt: _c, updatedAt: _d, planHash: _h, ...candidate } = record;
    record.planHash = hashProductionValue(candidate);
    transaction.agentProductionPlan.findFirst.mockResolvedValue(record);
    transaction.project.findUniqueOrThrow.mockResolvedValue({ productionContext: { mvReviewMode: mode } });
    const adoption = repository.adoptPlan('user-1', 'session-1', 'plan-1', 'director-1', { artifactIds: ['story-1'], issueDispositions: [] });
    if (mode === 'agent') await expect(adoption).rejects.toMatchObject({ code: 'PRODUCTION_FRESH_REVIEW_REQUIRED' });
    else { const plan = await adoption; expect(plan.state).toBe('READY_TO_COMMIT'); expect(plan.reviewIds).toEqual([]); expect(plan.routing.assignments.find(r => r.role === 'CRITIC')?.required).toBe(false); }
  });

  it('creates a READY_TO_COMMIT revision only from accepted, freshly reviewed artifacts', async () => {
    const { repository, transaction } = harness();
    const plan = await repository.adoptPlan('user-1', 'session-1', 'plan-1', 'director-1', {
      artifactIds: ['story-1'], issueDispositions: [],
    });
    expect(plan).toMatchObject({ revision: 2, state: 'READY_TO_COMMIT', artifacts: { storyId: 'story-1' }, reviewIds: ['review-1'] });
    expect(plan.planHash).toMatch(/^[a-f0-9]{64}$/u);
    expect(transaction.agentProductionPlan.create).toHaveBeenCalledWith({ data: expect.objectContaining({
      previousPlanId: 'plan-1', state: 'READY_TO_COMMIT', planHash: plan.planHash,
    }) });
  });

  it('reuses authenticated upstream role completion when adopting a repair revision', async () => {
    const { repository, transaction } = harness();
    const revisedRecord = {
      ...planRecord(),
      id: 'plan-2',
      previousPlanId: 'plan-1',
      revision: 2,
    };
    revisedRecord.planHash = hashProductionValue({
      schemaVersion: revisedRecord.schemaVersion,
      id: revisedRecord.id,
      revision: revisedRecord.revision,
      sessionId: revisedRecord.sessionId,
      projectId: revisedRecord.projectId,
      canvasId: revisedRecord.canvasId,
      state: revisedRecord.state,
      request: revisedRecord.request,
      baseline: revisedRecord.baseline,
      routing: revisedRecord.routing,
      artifacts: revisedRecord.artifactRefs,
      approvalIds: revisedRecord.approvalIds,
      reviewIds: revisedRecord.reviewIds,
      issueDispositions: revisedRecord.issueDispositions,
    });
    transaction.agentProductionPlan.findFirst.mockResolvedValue(revisedRecord);
    transaction.agentRoleAssignment.findMany.mockResolvedValue([
      { id: 'assignment-story', planId: 'plan-1', role: 'STORY_EDITOR', status: 'SUCCEEDED', childThreadId: 'story-child' },
      { id: 'assignment-critic-2', planId: 'plan-2', role: 'CRITIC', status: 'SUCCEEDED', childThreadId: 'critic-child' },
    ]);
    transaction.agentArtifactReview.findMany.mockResolvedValue([{ ...reviewRecord(), planId: 'plan-2' }]);

    await expect(repository.adoptPlan('user-1', 'session-1', 'plan-2', 'director-1', {
      artifactIds: ['story-1'], issueDispositions: [],
    })).resolves.toMatchObject({ revision: 3, state: 'READY_TO_COMMIT' });
    expect(transaction.agentRoleAssignment.findMany).toHaveBeenCalledWith({ where: { sessionId: 'session-1' } });
  });

  it('fails closed when a selected artifact has no review for its current hash', async () => {
    const { repository } = harness([]);
    await expect(repository.adoptPlan('user-1', 'session-1', 'plan-1', 'director-1', {
      artifactIds: ['story-1'], issueDispositions: [],
    })).rejects.toMatchObject({ code: 'PRODUCTION_FRESH_REVIEW_REQUIRED', status: 409 });
  });

  it('requires an explicit disposition for every current minor issue', async () => {
    const issue = { id: 'issue-1', severity: 'MINOR', code: 'STYLE_NOTE', message: '高光略强', targetPath: 'visualStyleBaseline', suggestedFix: null };
    const { repository } = harness([reviewRecord([issue], 'PASS_WITH_WARNINGS')]);
    await expect(repository.adoptPlan('user-1', 'session-1', 'plan-1', 'director-1', {
      artifactIds: ['story-1'], issueDispositions: [],
    })).rejects.toMatchObject({ code: 'PRODUCTION_ISSUE_DISPOSITION_INCOMPLETE', status: 409 });
  });
});
