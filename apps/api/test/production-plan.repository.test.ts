import { describe, expect, it, vi } from 'vitest';
import {
  canonicalSpecialistArtifactKey,
  ProductionPlanRepository,
} from '../src/agent-production/production-plan.repository.js';
import { hashProductionValue } from '../src/agent-production/production-hash.js';

const sha = (character: string) => character.repeat(64);
const now = new Date('2026-09-04T00:00:00.000Z');

const routing = {
  profile: 'MULTI_SHOT' as const,
  reasonCodes: ['MULTIPLE_SHOTS'],
  assignments: [{
    id: 'assignment-route-1', role: 'CRITIC' as const, required: true,
    reasonCodes: ['FINAL_REVIEW'], inputArtifactIds: [], outputKind: null, profileVersion: 'critic.v1',
  }],
};

const request = {
  originalPrompt: '制作 30 秒短剧', userDirectiveHash: sha('a'), referencedNodeIds: [],
  targetDurationMs: 30_000, aspectRatio: '9:16' as const, requestedProvider: 'autodl' as const,
};

const baseline = {
  canvasRevision: 2, settingsRevision: 1, graphHash: sha('b'), capabilityRevision: 'capabilities.v1',
};

const story = {
  schemaVersion: 'story-plan.v1' as const,
  title: '雨夜交接', logline: '两位旧友在雨夜交换改变命运的箱子。', durationMs: 30_000, aspectRatio: '9:16' as const,
  characters: [{ id: 'hero', name: '林', role: '信使', goal: '完成交接', obstacle: '对方不可信', stakes: '身份暴露' }],
  conflict: '信任与任务冲突', stakes: '失败会暴露身份', reversal: '箱子是空的',
  beats: [
    { id: 'b1', range: { startMs: 0, endMs: 10_000 }, action: '抵达', purpose: '建立任务', emotionalChange: '戒备上升' },
    { id: 'b2', range: { startMs: 10_000, endMs: 20_000 }, action: '交接', purpose: '推进冲突', emotionalChange: '短暂缓和' },
    { id: 'b3', range: { startMs: 20_000, endMs: 30_000 }, action: '开箱', purpose: '完成反转', emotionalChange: '震惊' },
  ],
  ending: '林看向空巷', dialogueNotes: '', visualStyleBaseline: '写实电影夜景', cameraLanguageBaseline: '克制中近景', audioBaseline: '雨声', productionNotes: [], assumptions: [],
};

function transactionHarness(overrides: Record<string, unknown> = {}) {
  return {
    agentSession: {
      findFirst: vi.fn().mockResolvedValue({ id: 'session-1', userId: 'user-1', projectId: 'project-1', canvasId: 'canvas-1', directorThreadId: 'director-1' }),
      update: vi.fn().mockResolvedValue({ nextEventSeq: 2 }),
    },
    agentProductionPlan: {
      findFirst: vi.fn().mockResolvedValue(null),
      create: vi.fn().mockImplementation(({ data }) => Promise.resolve({ ...data, createdAt: now, updatedAt: now })),
    },
    agentRoleAssignment: { findFirst: vi.fn(), create: vi.fn(), update: vi.fn() },
    agentArtifact: { findFirst: vi.fn(), findMany: vi.fn().mockResolvedValue([]), create: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
    agentArtifactReview: { create: vi.fn() },
    agentEvent: { create: vi.fn().mockResolvedValue({ id: 'event-1' }) },
    ...overrides,
  };
}

describe('ProductionPlanRepository', () => {
  it('derives stable specialist artifact keys from semantic content instead of model output', () => {
    expect(canonicalSpecialistArtifactKey('STORY', story)).toBe('story:main');
    expect(canonicalSpecialistArtifactKey('SHOT_PLAN', { shotId: 'shot-1' })).toBe('shot:shot-1');
    expect(canonicalSpecialistArtifactKey('PROMPT_PACKAGE', { nodeStableKey: 'shot:shot-1:keyframe' }))
      .toBe('prompt:shot:shot-1:keyframe');
    expect(canonicalSpecialistArtifactKey('PROMPT_PACKAGE', { nodeStableKey: 'x'.repeat(200) })).toHaveLength(112);
  });

  it('returns only the newest failed compile gate issues for the requested plan', async () => {
    const prisma = {
      agentSession: { findFirst: vi.fn().mockResolvedValue({ id: 'session-1' }) },
      agentProductionPlan: { findMany: vi.fn().mockResolvedValue([{ id: 'plan-1', previousPlanId: null }]) },
      agentEvent: { findMany: vi.fn().mockResolvedValue([{
        type: 'production.gate.failed',
        payload: {
          planId: 'plan-1',
          issues: [{
            gate: 'CONTINUITY', severity: 'BLOCKER', code: 'PRODUCTION_LOCATION_MISSING',
            message: '地点不存在', artifactId: 'shot-1', targetPath: 'content.locationId', suggestedFix: null,
          }],
        },
      }]) },
    };
    const repository = new ProductionPlanRepository(prisma as never);

    await expect(repository.latestFailedGateIssues('user-1', 'session-1', 'plan-1'))
      .resolves.toEqual([expect.objectContaining({ code: 'PRODUCTION_LOCATION_MISSING', artifactId: 'shot-1' })]);
  });

  it('clears stale failed gate feedback after a successful compile preview', async () => {
    const prisma = {
      agentSession: { findFirst: vi.fn().mockResolvedValue({ id: 'session-1' }) },
      agentProductionPlan: { findMany: vi.fn().mockResolvedValue([{ id: 'plan-1', previousPlanId: null }]) },
      agentEvent: { findMany: vi.fn().mockResolvedValue([{
        type: 'production.gate.passed', payload: { planId: 'plan-1', phase: 'COMPILE_PREVIEW' },
      }, {
        type: 'production.gate.failed', payload: { planId: 'plan-1', issues: [] },
      }]) },
    };
    const repository = new ProductionPlanRepository(prisma as never);

    await expect(repository.latestFailedGateIssues('user-1', 'session-1', 'plan-1')).resolves.toEqual([]);
  });

  it('carries the newest failed compile gate issues into a repair revision', async () => {
    const prisma = {
      agentSession: { findFirst: vi.fn().mockResolvedValue({ id: 'session-1' }) },
      agentProductionPlan: { findMany: vi.fn().mockResolvedValue([
        { id: 'plan-1', previousPlanId: null },
        { id: 'plan-2', previousPlanId: 'plan-1' },
      ]) },
      agentEvent: { findMany: vi.fn().mockResolvedValue([{
        type: 'production.gate.failed',
        payload: {
          planId: 'plan-1',
          issues: [{
            gate: 'CONTINUITY', severity: 'BLOCKER', code: 'PRODUCTION_LOCATION_MISSING',
            message: '地点不存在', artifactId: 'shot-1', targetPath: 'content.locationId', suggestedFix: '使用 sceneLocationId',
          }],
        },
      }]) },
    };
    const repository = new ProductionPlanRepository(prisma as never);

    await expect(repository.latestFailedGateIssues('user-1', 'session-1', 'plan-2'))
      .resolves.toEqual([expect.objectContaining({ code: 'PRODUCTION_LOCATION_MISSING', artifactId: 'shot-1' })]);
  });

  it('creates an immutable first plan revision with a deterministic hash and routing event', async () => {
    const transaction = transactionHarness();
    const prisma = { $transaction: vi.fn((callback: (client: typeof transaction) => unknown) => callback(transaction)) };
    const repository = new ProductionPlanRepository(prisma as never);

    const plan = await repository.createPlanRevision('user-1', 'session-1', {
      state: 'ANALYZING', request, baseline, routing,
    });

    expect(plan).toMatchObject({ revision: 1, sessionId: 'session-1', projectId: 'project-1', canvasId: 'canvas-1', state: 'ANALYZING' });
    expect(plan.planHash).toMatch(/^[a-f0-9]{64}$/u);
    expect(transaction.agentProductionPlan.create).toHaveBeenCalledWith({ data: expect.objectContaining({
      id: plan.id, previousPlanId: null, revision: 1, planHash: plan.planHash,
    }) });
    expect(transaction.agentEvent.create).toHaveBeenCalledWith({ data: expect.objectContaining({
      sessionId: 'session-1', seq: 2, type: 'production.routing.completed',
    }) });
  });

  it('creates a server-issued role assignment without persisting the raw task prompt', async () => {
    const assignmentRouting = {
      profile: 'STORY_TO_PRODUCTION' as const,
      reasonCodes: ['STORY_CREATION_REQUESTED'],
      assignments: [{
        id: 'route-story-editor', role: 'STORY_EDITOR' as const, required: true,
        reasonCodes: ['STORY_REQUIRED'], inputArtifactIds: [], outputKind: 'STORY' as const, profileVersion: 'story.v1',
      }],
    };
    const plan = {
      id: 'plan-1', sessionId: 'session-1', userId: 'user-1', projectId: 'project-1', canvasId: 'canvas-1',
      previousPlanId: null, schemaVersion: 'production-plan.v1', revision: 1, state: 'ANALYZING', request, baseline,
      routing: assignmentRouting, artifactRefs: { storyId: null, assetBibleId: null, editPlanId: null, shotPlanIds: [], promptPackageIds: [] },
      approvalIds: [], reviewIds: [], issueDispositions: [], planHash: '', createdAt: now, updatedAt: now,
    };
    const planWithHash = { ...plan, planHash: hashProductionValue({
      schemaVersion: plan.schemaVersion, id: plan.id, revision: plan.revision, sessionId: plan.sessionId,
      projectId: plan.projectId, canvasId: plan.canvasId, state: plan.state, request: plan.request,
      baseline: plan.baseline, routing: plan.routing, artifacts: plan.artifactRefs,
      approvalIds: plan.approvalIds, reviewIds: plan.reviewIds, issueDispositions: plan.issueDispositions,
    }) };
    const created = { id: 'assignment-1', planId: 'plan-1', status: 'PENDING' };
    const transaction = transactionHarness({
      agentProductionPlan: { findFirst: vi.fn().mockResolvedValue(planWithHash) },
      agentRoleAssignment: {
        count: vi.fn().mockResolvedValue(0),
        create: vi.fn().mockResolvedValue(created),
      },
    });
    const prisma = { $transaction: vi.fn((callback: (client: typeof transaction) => unknown) => callback(transaction)) };
    const repository = new ProductionPlanRepository(prisma as never);

    const result = await repository.createAssignment('user-1', 'session-1', 'plan-1', {
      role: 'STORY_EDITOR', required: true, reasonCodes: ['STORY_REQUIRED'], inputArtifactIds: [],
      outputKind: 'STORY', profileVersion: 'story.v1', taskPrompt: '只输出 story-plan.v1 JSON',
    });

    expect(result).toEqual({ assignment: created, taskPrompt: '只输出 story-plan.v1 JSON' });
    const data = transaction.agentRoleAssignment.create.mock.calls[0]?.[0].data;
    expect(data).not.toHaveProperty('taskPrompt');
    expect(data.taskPromptHash).toMatch(/^[a-f0-9]{64}$/u);
    expect(data.inputHash).toBe(hashProductionValue({ planHash: planWithHash.planHash, role: 'STORY_EDITOR', inputArtifacts: [] }));
  });

  it('rejects specialist artifacts that are not bound to their completed child thread', async () => {
    const transaction = transactionHarness({
      agentProductionPlan: { findFirst: vi.fn().mockResolvedValue({ id: 'plan-1' }) },
      agentRoleAssignment: { findFirst: vi.fn().mockResolvedValue({
        id: 'assignment-1', planId: 'plan-1', status: 'SUCCEEDED', role: 'STORY_EDITOR', childThreadId: 'real-child', outputKind: 'STORY',
      }) },
    });
    const prisma = { $transaction: vi.fn((callback: (client: typeof transaction) => unknown) => callback(transaction)) };
    const repository = new ProductionPlanRepository(prisma as never);

    await expect(repository.createArtifact('user-1', 'session-1', {
      originPlanId: 'plan-1', artifactKey: 'story:main', kind: 'STORY', authorRole: 'STORY_EDITOR',
      authorThreadId: 'spoofed-child', assignmentId: 'assignment-1', basedOn: [], content: story,
    })).rejects.toMatchObject({ code: 'PRODUCTION_ARTIFACT_AUTHOR_INVALID', status: 403 });
    expect(transaction.agentArtifact.create).not.toHaveBeenCalled();
  });

  it('rejects a critic reviewing an artifact authored by the same thread', async () => {
    const transaction = transactionHarness({
      agentArtifact: { findFirst: vi.fn().mockResolvedValue({
        id: 'artifact-1', sessionId: 'session-1', status: 'ACCEPTED', contentHash: sha('d'), authorThreadId: 'critic-child',
      }) },
    });
    const prisma = { $transaction: vi.fn((callback: (client: typeof transaction) => unknown) => callback(transaction)) };
    const repository = new ProductionPlanRepository(prisma as never);

    await expect(repository.createReview('user-1', 'session-1', {
      assignmentId: 'assignment-critic', planId: 'plan-1', targetArtifactId: 'artifact-1', targetContentHash: sha('d'),
      reviewType: 'STORY', reviewerThreadId: 'critic-child', verdict: 'PASS', issues: [],
    })).rejects.toMatchObject({ code: 'REVIEWER_NOT_INDEPENDENT', status: 422 });
    expect(transaction.agentArtifactReview.create).not.toHaveBeenCalled();
  });

  it('detects a persisted plan whose content no longer matches its hash', async () => {
    const record = {
      id: 'plan-1', sessionId: 'session-1', userId: 'user-1', projectId: 'project-1', canvasId: 'canvas-1',
      revision: 1, state: 'ANALYZING', request, baseline, routing,
      artifactRefs: { storyId: null, assetBibleId: null, editPlanId: null, shotPlanIds: [], promptPackageIds: [] },
      approvalIds: [], reviewIds: [], issueDispositions: [], planHash: sha('f'),
      schemaVersion: 'production-plan.v1', previousPlanId: null, createdAt: now, updatedAt: now,
    };
    const prisma = {
      agentSession: { findFirst: vi.fn().mockResolvedValue({ id: 'session-1' }) },
      agentProductionPlan: { findFirst: vi.fn().mockResolvedValue(record) },
    };
    const repository = new ProductionPlanRepository(prisma as never);

    await expect(repository.getLatestPlan('user-1', 'session-1'))
      .rejects.toMatchObject({ code: 'PRODUCTION_PLAN_HASH_MISMATCH', status: 500 });
  });
});
