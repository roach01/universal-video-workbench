import { describe, expect, it, vi } from 'vitest';
import type { ImagePromptPackageV1 } from '@uvb/contracts';
import {
  canonicalSpecialistArtifactKey,
  ProductionPlanRepository,
} from '../src/agent-production/production-plan.repository.js';
import { hashProductionValue } from '../src/agent-production/production-hash.js';
import { reuseSourceCode } from '../src/agent-production/artifact-reuse.js';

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
  it.each(['shared-scene', 'shot-keyframe', 'referenced-shot'] as const)('records actual image dependencies without coupling shared scenes to shot batches: %s', async mode => {
    const content: ImagePromptPackageV1 = {
      schemaVersion: 'prompt-package.image.v1', mediaType: 'IMAGE', shotId: mode === 'shot-keyframe' ? 'S06' : null,
      nodeStableKey: mode === 'shot-keyframe' ? 'shot:S06:keyframe' : 'asset:location:future',
      providerConfigId: 'image-provider', modelId: 'gpt-image-2', purpose: '未来场景', scene: '工作室', subjects: '无人空场', details: '旧门框',
      composition: '横向全景', camera: '平视', lighting: '日光', color: '暖色', constraints: ['无人'], size: '16:9', resolution: '2k', generationCount: 1, authoredPrompt: '同一工作室。',
      references: [{ sourceKind: 'CANVAS_NODE', sourceId: mode === 'referenced-shot' ? 'shot:S06:video' : 'asset:location:past', role: 'scene', continuityKey: 'room', description: '来源空间' }],
    };
    const inputRecords = [
      { id: 'bible', kind: 'ASSET_BIBLE', status: 'ACCEPTED', contentHash: sha('a'), content: {}, basedOn: [] },
      { id: 'shot', kind: 'SHOT_PLAN', status: 'ACCEPTED', contentHash: sha('b'), content: { shotId: 'S06' }, basedOn: [] },
      { id: 'scene', kind: 'PROMPT_PACKAGE', status: 'ACCEPTED', contentHash: sha('c'), content: { ...content, nodeStableKey: 'asset:location:past' }, basedOn: [] },
    ];
    const assignment = { id: 'assignment-1', planId: 'plan-1', role: 'PROMPT_AUTHOR', outputKind: 'PROMPT_PACKAGE', status: 'RUNNING', childThreadId: 'author', inputArtifactIds: inputRecords.map(record => record.id) };
    const transaction = transactionHarness();
    transaction.agentRoleAssignment.findFirst.mockResolvedValue(assignment);
    transaction.agentRoleAssignment.update.mockResolvedValue({ ...assignment, status: 'SUCCEEDED' });
    transaction.agentArtifact.findMany.mockImplementation(({ where }) => Promise.resolve(where.id?.in ? inputRecords.filter(record => where.id.in.includes(record.id)) : []));
    transaction.agentArtifact.findFirst.mockResolvedValue(null);
    transaction.agentArtifact.create.mockImplementation(({ data }) => Promise.resolve({ ...data, createdAt: now, acceptedAt: null, invalidatedAt: null, invalidationReason: null }));
    const repository = new ProductionPlanRepository({ $transaction: vi.fn(callback => callback(transaction)) } as never);
    const saved = await repository.ingestAssignmentOutput('user-1', 'session-1', 'assignment-1', 'author', { artifacts: [{ content }] });
    expect(saved.artifacts[0]!.basedOn.map(reference => reference.artifactId)).toEqual(mode === 'shared-scene' ? ['bible', 'scene'] : ['bible', 'shot', 'scene']);
  });

  it.each([false, true])('keeps image context peers out of dependencies unless a live node is referenced (live=%s)', async live => {
    const image = (key: string): ImagePromptPackageV1 => ({
      schemaVersion: 'prompt-package.image.v1', mediaType: 'IMAGE', shotId: null, nodeStableKey: key,
      providerConfigId: 'image-provider', modelId: 'gpt-image-2', purpose: '场景参考', scene: '教室', subjects: '空场',
      details: '木桌', composition: '横向全景', camera: '平视', lighting: '日光', color: '中性色', constraints: ['无人'],
      references: live ? [{ sourceKind: 'CANVAS_NODE', sourceId: 'asset:costume:person', role: 'subject', continuityKey: 'person', description: '人物' }]
        : [{ sourceKind: 'ASSET', sourceId: 'immutable-image', role: 'scene', continuityKey: 'room', description: '原始场景' }],
      size: '16:9', resolution: '2k', generationCount: 1, authoredPrompt: '自然日光下的无人教室。',
    });
    const assignment = { id: 'assignment-1', planId: 'plan-1', role: 'PROMPT_AUTHOR', outputKind: 'PROMPT_PACKAGE', status: 'RUNNING', childThreadId: 'author', inputArtifactIds: ['story', 'peer'] };
    const records: Array<Record<string, any>> = [
      { id: 'story', kind: 'STORY', status: 'ACCEPTED', contentHash: sha('a'), basedOn: [] },
      { id: 'old-hall', kind: 'PROMPT_PACKAGE', artifactKey: 'prompt:asset:location:hall', artifactVersion: 1, status: 'ACCEPTED', contentHash: sha('b'), basedOn: [] },
      { id: 'old-work', kind: 'PROMPT_PACKAGE', artifactKey: 'prompt:asset:location:work', artifactVersion: 1, status: 'ACCEPTED', contentHash: sha('c'), basedOn: [] },
      { id: 'peer', kind: 'PROMPT_PACKAGE', status: 'ACCEPTED', contentHash: sha('d'), content: image('asset:costume:person'), basedOn: [{ artifactId: 'old-hall', contentHash: sha('b') }] },
    ];
    const matches = (record: Record<string, any>, where: Record<string, any>) => (!where.id || where.id.in.includes(record.id))
      && (!where.artifactKey || record.artifactKey === where.artifactKey)
      && (!where.status || (typeof where.status === 'string' ? record.status === where.status : where.status.in.includes(record.status)));
    const transaction = transactionHarness();
    transaction.agentRoleAssignment.findFirst.mockResolvedValue(assignment);
    transaction.agentRoleAssignment.update.mockResolvedValue({ ...assignment, status: 'SUCCEEDED' });
    transaction.agentArtifact.findMany.mockImplementation(({ where }) => Promise.resolve(records.filter(record => matches(record, where)).map(record => ({ ...record }))));
    transaction.agentArtifact.findFirst.mockImplementation(({ where }) => Promise.resolve(records.filter(record => matches(record, where)).sort((a, b) => b.artifactVersion - a.artifactVersion)[0] ?? null));
    transaction.agentArtifact.updateMany.mockImplementation(({ where, data }) => {
      records.filter(record => matches(record, where)).forEach(record => Object.assign(record, data));
      return Promise.resolve({ count: 1 });
    });
    transaction.agentArtifact.create.mockImplementation(({ data }) => {
      const record = { ...data, createdAt: now, acceptedAt: null, invalidatedAt: null, invalidationReason: null };
      records.push(record);
      return Promise.resolve({ ...record });
    });
    const prisma = { $transaction: vi.fn((callback: (client: typeof transaction) => unknown) => callback(transaction)) };
    const result = new ProductionPlanRepository(prisma as never).ingestAssignmentOutput('user-1', 'session-1', 'assignment-1', 'author', {
      artifacts: [{ content: image('asset:location:hall') }, { content: image('asset:location:work') }],
    });
    if (live) {
      await expect(result).rejects.toMatchObject({ code: 'PRODUCTION_ARTIFACT_DEPENDENCY_STALE' });
    } else {
      const saved = await result;
      expect(saved.artifacts).toHaveLength(2);
      for (const artifact of saved.artifacts) {
        expect(artifact.basedOn).toEqual([{ artifactId: 'story', contentHash: sha('a') }]);
        expect(records.find(record => record.id === artifact.id)?.status).toBe('DRAFT');
      }
      expect(records.find(record => record.id === 'peer')?.status).toBe('INVALIDATED');
    }
  });

  it.each(['valid', 'unassigned', 'newer', 'directive', 'changed', 'duplicate', 'stale-input'] as const)('atomically revalidates original content with fresh authorship and dependencies: %s', async mode => {
    const source = { id: 'source', sessionId: 'session-1', artifactKey: 'story:main', kind: 'STORY', authorRole: 'STORY_EDITOR', artifactVersion: 2, status: 'INVALIDATED', invalidationReason: mode === 'directive' ? 'USER_DIRECTIVE_CHANGED' : 'UPSTREAM_SUPERSEDED', content: story, contentHash: hashProductionValue(story) };
    const reuse = { sourceArtifactId: source.id, sourceContentHash: source.contentHash, reason: 'Rechecked all story beats against the updated input; the original remains valid.' };
    const assignment = { id: 'assignment-1', planId: 'plan-1', role: 'STORY_EDITOR', outputKind: 'STORY', status: 'RUNNING', childThreadId: 'new-author', reasonCodes: mode === 'unassigned' ? [] : [reuseSourceCode(reuse)], inputArtifactIds: ['new-upstream'] };
    const upstream = { id: 'new-upstream', status: 'ACCEPTED', contentHash: sha('d') };
    const transaction = transactionHarness();
    transaction.agentRoleAssignment.findFirst.mockResolvedValue(assignment);
    transaction.agentRoleAssignment.update.mockResolvedValue({ ...assignment, status: 'SUCCEEDED' });
    transaction.agentArtifact.findFirst.mockImplementation(({ where }) => Promise.resolve(where.id ? source : mode === 'newer' ? { ...source, id: 'newer' } : source));
    transaction.agentArtifact.findMany.mockImplementation(({ where }) => Promise.resolve(where.id ? mode === 'stale-input' ? [] : [upstream] : []));
    transaction.agentArtifact.create.mockImplementation(({ data }) => Promise.resolve({ ...data, createdAt: now, updatedAt: now, acceptedAt: null, invalidatedAt: null, invalidationReason: null }));
    const prisma = { $transaction: vi.fn((callback: (client: typeof transaction) => unknown) => callback(transaction)) };
    const content = mode === 'changed' ? { ...story, ending: 'Different ending' } : story;
    const result = new ProductionPlanRepository(prisma as never).ingestAssignmentOutput('user-1', 'session-1', 'assignment-1', 'new-author', { artifacts: mode === 'duplicate' ? [{ content }, { content }] : [{ content }] }, [reuse]);
    if (mode === 'valid') {
      await expect(result).resolves.toMatchObject({ reviews: [], artifacts: [{ status: 'DRAFT', artifactVersion: 3, contentHash: source.contentHash, authorThreadId: 'new-author', basedOn: [{ artifactId: upstream.id, contentHash: upstream.contentHash }] }] });
      expect(transaction.agentEvent.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ type: 'production.artifact.revalidated', payload: expect.objectContaining({ sourceArtifactId: source.id, reason: reuse.reason }) }) }));
      expect(transaction.agentArtifactReview.create).not.toHaveBeenCalled();
    } else {
      await expect(result).rejects.toBeDefined();
      expect(transaction.agentArtifact.create).not.toHaveBeenCalled();
    }
  });
  it.each(['none', 'newer', 'dependency', 'superseded'] as const)('restores an explicitly retained artifact only with current dependencies: %s', async (conflict) => {
    const artifact = {
      id: 'story-1', sessionId: 'session-1', originPlanId: 'plan-1', artifactKey: 'story:main', kind: 'STORY',
      schemaVersion: 'story-plan.v1', artifactVersion: 2, status: 'INVALIDATED', content: story, contentHash: hashProductionValue(story),
      authorRole: 'STORY_EDITOR', authorThreadId: 'story-thread', assignmentId: 'assignment-1',
      basedOn: conflict === 'dependency' ? [{ artifactId: 'upstream-1', contentHash: sha('d') }] : [],
      createdAt: now, updatedAt: now, acceptedAt: now, invalidatedAt: now,
      invalidationReason: conflict === 'superseded' ? 'SUPERSEDED_BY_NEW_VERSION' : 'USER_DIRECTIVE_CHANGED',
    };
    const transaction = transactionHarness();
    transaction.agentArtifact.findFirst.mockResolvedValueOnce(artifact).mockResolvedValueOnce(conflict === 'newer' ? { id: 'story-2' } : null);
    transaction.agentArtifact.update.mockImplementation(({ data }) => Promise.resolve({ ...artifact, ...data }));
    const prisma = { $transaction: vi.fn((callback: (client: typeof transaction) => unknown) => callback(transaction)) };
    const result = new ProductionPlanRepository(prisma as never).acceptArtifact('user-1', 'session-1', 'story-1', 'director-1', true);
    if (conflict === 'none') {
      await expect(result).resolves.toMatchObject({ id: 'story-1', status: 'ACCEPTED', contentHash: artifact.contentHash });
    } else {
      await expect(result).rejects.toMatchObject({ code: conflict === 'newer' ? 'PRODUCTION_RESTORE_VERSION_CONFLICT' : conflict === 'dependency' ? 'PRODUCTION_RESTORE_DEPENDENCY_STALE' : 'PRODUCTION_ARTIFACT_NOT_DRAFT' });
      expect(transaction.agentArtifact.update).not.toHaveBeenCalled();
    }
  });

  it('derives stable specialist artifact keys from semantic content instead of model output', () => {
    expect(canonicalSpecialistArtifactKey('STORY', story)).toBe('story:main');
    expect(canonicalSpecialistArtifactKey('SHOT_PLAN', { shotId: 'shot-1' })).toBe('shot:shot-1');
    expect(canonicalSpecialistArtifactKey('PROMPT_PACKAGE', { nodeStableKey: 'shot:shot-1:keyframe' }))
      .toBe('prompt:shot:shot-1:keyframe');
    expect(canonicalSpecialistArtifactKey('PROMPT_PACKAGE', { nodeStableKey: 'x'.repeat(200) })).toHaveLength(112);
  });

  it.each(['draft', 'accepted', 'never-accepted', 'stale-dependency'] as const)('restores the accepted baseline without letting an unadopted draft block recovery: %s', async mode => {
    const artifact = {
      id: 'original-story', sessionId: 'session-1', originPlanId: 'plan-1', artifactKey: 'story:main', kind: 'STORY',
      schemaVersion: 'story-plan.v1', artifactVersion: 1, status: 'INVALIDATED', content: story, contentHash: hashProductionValue(story),
      authorRole: 'STORY_EDITOR', authorThreadId: 'original-author', assignmentId: 'assignment-1',
      basedOn: mode === 'stale-dependency' ? [{ artifactId: 'missing', contentHash: sha('d') }] : [],
      createdAt: now, updatedAt: now, acceptedAt: mode === 'never-accepted' ? null : now, invalidatedAt: now, invalidationReason: 'USER_DIRECTIVE_CHANGED',
    };
    const draft = { ...artifact, id: 'unadopted-rewrite', status: 'DRAFT', artifactVersion: 2, acceptedAt: null };
    const transaction = transactionHarness();
    transaction.agentArtifact.findFirst.mockResolvedValueOnce(artifact).mockResolvedValueOnce(mode === 'accepted' ? { ...draft, status: 'ACCEPTED' } : null);
    transaction.agentArtifact.findMany.mockImplementation(({ where }) => Promise.resolve(where.status === 'DRAFT' ? [draft] : []));
    transaction.agentArtifact.update.mockImplementation(({ data }) => Promise.resolve({ ...artifact, ...data }));
    const prisma = { $transaction: vi.fn((callback: (client: typeof transaction) => unknown) => callback(transaction)) };
    const result = new ProductionPlanRepository(prisma as never).acceptArtifact('user-1', 'session-1', artifact.id, 'director-1', true);
    if (mode !== 'draft') {
      await expect(result).rejects.toMatchObject({ code: mode === 'stale-dependency' ? 'PRODUCTION_RESTORE_DEPENDENCY_STALE' : 'PRODUCTION_RESTORE_VERSION_CONFLICT' });
      expect(transaction.agentArtifact.updateMany).not.toHaveBeenCalled();
      expect(transaction.agentArtifact.update).not.toHaveBeenCalled();
      return;
    }
    await expect(result).resolves.toMatchObject({ id: artifact.id, status: 'ACCEPTED', contentHash: artifact.contentHash, authorThreadId: artifact.authorThreadId, content: story });
    expect(transaction.agentArtifact.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: { sessionId: 'session-1', id: { in: [draft.id] }, status: 'DRAFT' }, data: expect.objectContaining({ status: 'INVALIDATED', invalidationReason: 'DIRECTOR_RESTORED_PRIOR_VERSION' }) }));
    expect(transaction.agentArtifact.update.mock.calls[0]?.[0].data).not.toHaveProperty('content');
    expect(transaction.agentEvent.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ type: 'production.artifact.invalidated', payload: expect.objectContaining({ restoredArtifactId: artifact.id, artifactIds: [draft.id] }) }) }));
  });

  it.each([false, true])('restores identical upstream versions only explicitly, retaining author and auditing dependency changes (%s)', async explicit => {
    const upstream = { id: 'old', sessionId: 'session-1', artifactKey: 'upstream', kind: 'STORY', status: 'INVALIDATED',
      content: story, contentHash: hashProductionValue(story), acceptedAt: now, invalidationReason: 'SUPERSEDED_BY_NEW_VERSION', basedOn: [] };
    const artifact = { ...upstream, id: 'story-1', originPlanId: 'plan-1', artifactKey: 'story:main',
      schemaVersion: 'story-plan.v1', artifactVersion: 2, authorRole: 'STORY_EDITOR', authorThreadId: 'original-author', assignmentId: 'original-assignment',
      createdAt: now, updatedAt: now, invalidatedAt: now, invalidationReason: 'UPSTREAM_SUPERSEDED', basedOn: [{ artifactId: 'old', contentHash: upstream.contentHash }] };
    const transaction = transactionHarness();
    transaction.agentArtifact.findFirst.mockResolvedValue(artifact);
    transaction.agentArtifact.findMany.mockResolvedValue([upstream, { ...upstream, id: 'current', status: 'ACCEPTED' }, artifact]);
    transaction.agentArtifact.update.mockImplementation(({ data }) => Promise.resolve({ ...artifact, ...data }));
    const prisma = { $transaction: vi.fn((callback: (client: typeof transaction) => unknown) => callback(transaction)) };
    const result = new ProductionPlanRepository(prisma as never).acceptArtifact('user-1', 'session-1', artifact.id, 'director-1', explicit);
    if (!explicit) {
      await expect(result).rejects.toMatchObject({ code: 'PRODUCTION_ARTIFACT_NOT_DRAFT' });
      expect(transaction.agentArtifact.update).not.toHaveBeenCalled();
      return;
    }
    await expect(result).resolves.toMatchObject({ id: artifact.id, status: 'ACCEPTED', content: story,
      contentHash: artifact.contentHash, authorThreadId: 'original-author', assignmentId: 'original-assignment',
      basedOn: [{ artifactId: 'current', contentHash: upstream.contentHash }] });
    expect(transaction.agentArtifact.update.mock.calls[0]![0].data).not.toHaveProperty('content');
    expect(transaction.agentArtifact.update.mock.calls[0]![0].data).not.toHaveProperty('authorThreadId');
    expect(transaction.agentEvent.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ type: 'production.artifact.accepted', payload: expect.objectContaining({
      restored: true, recoveryReason: 'IDENTICAL_UPSTREAM_CONTENT', dependencyReplacements: [{ fromArtifactId: 'old', toArtifactId: 'current', contentHash: upstream.contentHash }],
    }) }) }));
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
