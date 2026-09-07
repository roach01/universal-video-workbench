import { describe, expect, it, vi } from 'vitest';
import { ProductionCapabilityRegistry } from '../src/agent-production/production-capability.registry.js';
import { ProductionOrchestrationService, type PreparedProductionAssignment } from '../src/agent-production/production-orchestration.service.js';
import { PRODUCTION_ROLE_INSTRUCTIONS_REVISION, ProductionRoleProfileRegistry } from '../src/agent-production/roles/role-profile.registry.js';
import { ProductionIntentClassifier } from '../src/agent-production/production-intent-classifier.js';

function serviceWith(overrides: Record<string, unknown> = {}) {
  const plans = {
    bindAssignmentThread: vi.fn().mockResolvedValue({ id: 'assignment-1', role: 'STORY_EDITOR', status: 'RUNNING', childThreadId: 'child-1' }),
    findAssignmentByChildThread: vi.fn().mockResolvedValue({ id: 'assignment-1', role: 'STORY_EDITOR', status: 'RUNNING', childThreadId: 'child-1' }),
    ingestAssignmentOutput: vi.fn().mockResolvedValue({ artifacts: [{ id: 'artifact-1' }], reviews: [] }),
    completeAssignment: vi.fn().mockResolvedValue({ id: 'assignment-1', status: 'FAILED' }),
    createAssignment: vi.fn(),
    listAssignments: vi.fn().mockResolvedValue([]),
    listArtifacts: vi.fn().mockResolvedValue([]),
    listReviews: vi.fn().mockResolvedValue([]),
    latestFailedGateIssues: vi.fn().mockResolvedValue([]),
    ...overrides,
  };
  const serverConfig = { getFeatureFlags: () => ({ agentProductionPlanV1: 'on', agentProductionMediaQc: false }) };
  const service = new ProductionOrchestrationService(
    serverConfig as never,
    plans as never,
    {} as never,
    new ProductionRoleProfileRegistry(),
    new ProductionCapabilityRegistry(),
  );
  return { service, plans };
}

const story = {
  schemaVersion: 'story-plan.v1', title: '夜班车', logline: '司机遇到来自未来的乘客。', durationMs: 30_000, aspectRatio: '9:16',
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
const prompt = '[UVB_ASSIGNMENT:assignment-1]\n只输出 JSON';

describe('ProductionOrchestrationService collaboration reconciliation', () => {
  it('revises follow-up metadata without invalidating any accepted creative work', async () => {
    const oldPlan = { request: { originalPrompt: '制作30秒MV', targetDurationMs: 30000 }, baseline: {}, routing: { profile: 'MULTI_SHOT' }, artifacts: { storyId: 'story', editPlanId: 'edit' }, approvalIds: ['approval'], reviewIds: ['review'], issueDispositions: [] };
    const plans = { getLatestPlan: vi.fn().mockResolvedValue(oldPlan), createPlanRevision: vi.fn().mockResolvedValue({ id: 'revised' }), invalidateActiveArtifacts: vi.fn() };
    const service = new ProductionOrchestrationService({ getFeatureFlags: () => ({ agentProductionPlanV1: 'on' }) } as never, plans as never, new ProductionIntentClassifier(), new ProductionRoleProfileRegistry(), new ProductionCapabilityRegistry());
    await service.begin({ userId: 'u', sessionId: 's', prompt: '请修复第3镜人物左右手穿帮，其他继续', workflowKind: 'music-video', referencedNodeIds: [], canvasRevision: 2, settingsRevision: 1, graph: { nodes: [], edges: [], viewport: { x: 0, y: 0, zoom: 1 } }, invalidateExistingArtifacts: true });
    expect(plans.invalidateActiveArtifacts).not.toHaveBeenCalled();
    expect(plans.createPlanRevision).toHaveBeenCalledWith('u', 's', expect.objectContaining({ artifacts: oldPlan.artifacts, approvalIds: oldPlan.approvalIds, reviewIds: oldPlan.reviewIds }));
  });
  it('builds an exact story confirmation from the current owned artifact, including millisecond duration', async () => {
    const content = { ...structuredClone(story), durationMs: 217574, dialogueNotes: '', beats: story.beats.map((beat, index) => ({ ...beat, range: index === 2 ? { startMs: 20000, endMs: 217574 } : beat.range })) };
    const artifact = { id: 'accepted-story', kind: 'STORY', status: 'ACCEPTED', content };
    const { service, plans } = serviceWith({ listArtifacts: vi.fn().mockResolvedValue([artifact]) });
    const proposal = await service.storyApprovalProposal('owner', 'session', artifact.id);
    expect(plans.listArtifacts).toHaveBeenCalledWith('owner', 'session');
    expect(proposal).toMatchObject({ title: content.title, logline: content.logline, durationSeconds: 217.574, dialogueNotes: '', ending: content.ending });
    expect(proposal.beats.map(({ action, purpose }) => ({ action, purpose }))).toEqual(content.beats.map(({ action, purpose }) => ({ action, purpose })));
    expect(proposal.beats.at(-1)?.timecode).toBe('20s–217.574s');
    expect(proposal.productionNotes).toContain(`视觉风格基线：${content.visualStyleBaseline}`);
    await expect(service.assertStoryApprovalReady('owner', 'session', proposal)).resolves.toEqual(artifact);
    await expect(service.assertStoryApprovalReady('owner', 'session', { ...proposal, durationSeconds: 218 })).rejects.toMatchObject({ code: 'PRODUCTION_STORY_PROPOSAL_MISMATCH' });
    await expect(service.assertStoryApprovalReady('owner', 'session', { ...proposal, ending: '改写结局' })).rejects.toMatchObject({ code: 'PRODUCTION_STORY_PROPOSAL_MISMATCH' });
    for (const id of ['foreign-story', 'old-story']) await expect(service.storyApprovalProposal('owner', 'session', id)).rejects.toMatchObject({ code: 'PRODUCTION_STORY_ARTIFACT_REQUIRED' });
    plans.listArtifacts.mockResolvedValue([{ ...artifact, status: 'DRAFT' }]);
    await expect(service.storyApprovalProposal('owner', 'session', artifact.id)).rejects.toMatchObject({ code: 'PRODUCTION_STORY_ARTIFACT_REQUIRED' });
  });
  it.each([
    ['制作完整 MV，母版实测217574ms，每段5–15秒', 217574],
    ['重新制作《十一年》MV，每段至少5秒，跟着原曲走', null],
    ['制作完整MV。只为22再生成一个7秒候选，其他成果保留。', null],
  ])('repairs duration metadata without losing creative artifacts or reviews: %s', async (originalPrompt, repairedDuration) => {
    const oldPlan = { request: { originalPrompt, targetDurationMs: 5000 as number | null }, routing: { profile: 'MULTI_SHOT' }, artifacts: { storyId: 'story', editPlanId: 'edit' }, approvalIds: ['approval'], reviewIds: ['review'], issueDispositions: [] };
    const plans = { getLatestPlan: vi.fn().mockResolvedValue(oldPlan), createPlanRevision: vi.fn().mockResolvedValue({ id: 'repaired' }), invalidateActiveArtifacts: vi.fn() };
    const service = new ProductionOrchestrationService({ getFeatureFlags: () => ({ agentProductionPlanV1: 'on' }) } as never, plans as never, new ProductionIntentClassifier(), new ProductionRoleProfileRegistry(), new ProductionCapabilityRegistry());
    const input = { userId: 'u', sessionId: 's', prompt: oldPlan.request.originalPrompt, workflowKind: 'music-video' as const, referencedNodeIds: [], canvasRevision: 1, settingsRevision: 1, graph: { nodes: [], edges: [], viewport: { x: 0, y: 0, zoom: 1 } } };
    await expect(service.begin(input)).resolves.toEqual({ id: 'repaired' });
    expect(plans.createPlanRevision).toHaveBeenCalledWith('u', 's', expect.objectContaining({ request: { ...oldPlan.request, targetDurationMs: repairedDuration }, artifacts: oldPlan.artifacts, approvalIds: oldPlan.approvalIds, reviewIds: oldPlan.reviewIds }));
    expect(plans.invalidateActiveArtifacts).not.toHaveBeenCalled();
    plans.createPlanRevision.mockClear();
    plans.getLatestPlan.mockResolvedValue({ ...oldPlan, request: { ...oldPlan.request, targetDurationMs: repairedDuration } });
    await service.begin(input);
    expect(plans.createPlanRevision).not.toHaveBeenCalled();
  });
  it('opens a new working revision after a committed pilot without invalidating source artifacts', async () => {
    const plan = { id: 'committed', state: 'COMMITTED', request: { originalPrompt: '保留全片' }, routing: {}, artifacts: { shotPlanIds: ['saved-shot'] }, approvalIds: ['approval'], reviewIds: ['review'], issueDispositions: [] };
    const createPlanRevision = vi.fn().mockResolvedValue({ ...plan, id: 'working', state: 'ANALYZING' });
    const { service } = serviceWith({ getLatestPlan: vi.fn().mockResolvedValue(plan), createPlanRevision });
    await expect(service.reopenCommittedPlan('u', 's', plan as never, { canvasRevision: 12, settingsRevision: 2, graph: { nodes: [], edges: [], viewport: { x: 0, y: 0, zoom: 1 } } })).resolves.toMatchObject({ id: 'working', state: 'ANALYZING' });
    expect(createPlanRevision).toHaveBeenCalledWith('u', 's', expect.objectContaining({ state: 'ANALYZING', artifacts: plan.artifacts, reviewIds: plan.reviewIds, baseline: expect.objectContaining({ canvasRevision: 12, settingsRevision: 2 }) }));
    createPlanRevision.mockClear();
    await service.reopenCommittedPlan('u', 's', { ...plan, state: 'ANALYZING' } as never, { canvasRevision: 12, settingsRevision: 2, graph: { nodes: [], edges: [], viewport: { x: 0, y: 0, zoom: 1 } } });
    expect(createPlanRevision).not.toHaveBeenCalled();
  });
  it('repairs a persisted false media-review route on resume without rewriting production artifacts', async () => {
    const originalPrompt = '继续制作《十一年》MV，成片保留原曲；请检查并解除旧稿暂停，补齐剩余节点。';
    const oldPlan = {
      request: { originalPrompt, targetDurationMs: null, referencedNodeIds: [], userDirectiveHash: 'legacy' },
      routing: new ProductionIntentClassifier().classify({ prompt: '检查实际视频', workflowKind: 'music-video', referencedNodeIds: [] }),
      artifacts: { storyId: 'story', editPlanId: 'edit', promptPackageIds: ['saved-prompt'] },
      approvalIds: ['approval'], reviewIds: ['review'], issueDispositions: [],
    };
    const plans = { getLatestPlan: vi.fn().mockResolvedValue(oldPlan), createPlanRevision: vi.fn().mockResolvedValue({ id: 'repaired' }), invalidateActiveArtifacts: vi.fn() };
    const classifier = new ProductionIntentClassifier();
    const service = new ProductionOrchestrationService({ getFeatureFlags: () => ({ agentProductionPlanV1: 'on' }) } as never, plans as never, classifier, new ProductionRoleProfileRegistry(), new ProductionCapabilityRegistry());
    const input = { userId: 'u', sessionId: 's', prompt: '继续', workflowKind: 'music-video' as const, referencedNodeIds: [], canvasRevision: 14, settingsRevision: 1, graph: { nodes: [], edges: [], viewport: { x: 0, y: 0, zoom: 1 } } };
    await expect(service.begin(input)).resolves.toEqual({ id: 'repaired' });
    const correctedRouting = classifier.classify({ prompt: originalPrompt, workflowKind: 'music-video', referencedNodeIds: [] });
    expect(plans.createPlanRevision).toHaveBeenCalledWith('u', 's', expect.objectContaining({
      request: oldPlan.request, routing: correctedRouting, artifacts: oldPlan.artifacts,
      approvalIds: oldPlan.approvalIds, reviewIds: oldPlan.reviewIds,
    }));
    expect(correctedRouting.profile).toBe('MULTI_SHOT');
    expect(plans.invalidateActiveArtifacts).not.toHaveBeenCalled();
    plans.createPlanRevision.mockClear();
    plans.getLatestPlan.mockResolvedValue({ ...oldPlan, routing: correctedRouting });
    await service.begin(input);
    expect(plans.createPlanRevision).not.toHaveBeenCalled();
    const explicitReview = { ...oldPlan, request: { ...oldPlan.request, originalPrompt: '请检查实际视频的连续性' } };
    plans.getLatestPlan.mockResolvedValue(explicitReview);
    await expect(service.begin(input)).resolves.toEqual(explicitReview);
    expect(plans.createPlanRevision).not.toHaveBeenCalled();
  });
  it('exposes bounded artifact summaries instead of full specialist payloads', async () => {
    const artifact = {
      id: 'story-1', planId: 'plan-1', sessionId: 'session-1', kind: 'STORY', schemaVersion: 'story-plan.v1',
      artifactVersion: 1, status: 'DRAFT', authorRole: 'STORY_EDITOR', authorThreadId: 'worker-1', basedOn: [],
      content: story, contentHash: 'a'.repeat(64), createdAt: '2026-09-04T00:00:00.000Z', acceptedAt: null,
      invalidatedAt: null, invalidationReason: null,
    };
    const { service } = serviceWith({
      getLatestPlan: vi.fn().mockResolvedValue(null),
      listAssignments: vi.fn().mockResolvedValue([]),
      listArtifacts: vi.fn().mockResolvedValue([artifact]),
      listReviews: vi.fn().mockResolvedValue([]),
      listApprovals: vi.fn().mockResolvedValue([]),
    });

    const result = await service.inspect('user-1', 'session-1');

    expect(result.artifacts[0]).toMatchObject({
      id: 'story-1',
      summary: { title: '夜班车', durationMs: 30_000, characterNames: ['林'] },
    });
    expect(result.artifacts[0]).not.toHaveProperty('content');
    expect(result.artifacts[0]?.summary).not.toHaveProperty('logline');
    expect(result.artifacts[0]?.summary).not.toHaveProperty('beats');
    expect(result.workQueue?.awaitingAdoptionArtifactIds).toEqual(['story-1']);
    const detailed = await service.inspect('user-1', 'session-1', { artifactIds: ['story-1'] });
    expect(detailed.requestedArtifacts).toEqual([{ id: 'story-1', kind: 'STORY', status: 'DRAFT', contentHash: artifact.contentHash, content: story }]);
    await expect(service.inspect('user-1', 'session-1', { artifactIds: ['other-session-artifact'] })).rejects.toMatchObject({ code: 'PRODUCTION_ARTIFACT_NOT_FOUND' });
  });

  it('groups only unreviewed current versions into disjoint review batches without adding review to user-first workflows', async () => {
    const artifacts = Array.from({ length: 14 }, (_, index) => ({ id: `shot-${index}`, kind: 'SHOT_PLAN', status: 'ACCEPTED',
      artifactVersion: 1, authorRole: 'CINEMATOGRAPHER', contentHash: `hash-${index}`, content: { shotId: `S${index}` } }));
    const { service } = serviceWith({ getLatestPlan: vi.fn().mockResolvedValue(null), listArtifacts: vi.fn().mockResolvedValue(artifacts),
      listReviews: vi.fn().mockResolvedValue([{ id: 'review-0', targetArtifactId: 'shot-0', targetContentHash: 'hash-0', verdict: 'PASS_WITH_WARNINGS' }]),
      listApprovals: vi.fn().mockResolvedValue([]) });
    const result = await service.inspect('u', 's', {}, true);
    expect(result.workQueue?.parallelReview?.assignments.map(batch => batch.reviewArtifactIds.length)).toEqual([6, 6, 1]);
    const targets = result.workQueue!.parallelReview!.assignments.flatMap(batch => batch.reviewArtifactIds);
    expect(new Set(targets).size).toBe(13);
    expect(targets).not.toContain('shot-0');
    expect(result.workQueue?.reviewedWithIssues).toMatchObject([{ artifactId: 'shot-0', reviewId: 'review-0', verdict: 'PASS_WITH_WARNINGS' }]);
    expect(result.workQueue?.parallelReview?.instruction).toContain('用户初审模式不因此追加智能体审核');
  });

  it('returns a compact current snapshot instead of repeating superseded artifacts and reviews', async () => {
    const active = {
      id: 'story-current', planId: 'plan-2', sessionId: 'session-1', kind: 'STORY', schemaVersion: 'story-plan.v1',
      artifactVersion: 2, status: 'ACCEPTED', authorRole: 'STORY_EDITOR', authorThreadId: 'worker-2', assignmentId: 'assignment-2', basedOn: [],
      content: story, contentHash: 'b'.repeat(64), createdAt: '2026-09-04T00:01:00.000Z', acceptedAt: '2026-09-04T00:01:01.000Z',
      invalidatedAt: null, invalidationReason: null,
    };
    const superseded = {
      ...active, id: 'story-old', planId: 'plan-1', artifactVersion: 1, status: 'INVALIDATED',
      contentHash: 'a'.repeat(64), assignmentId: 'assignment-1', createdAt: '2026-09-04T00:00:00.000Z',
      acceptedAt: null, invalidatedAt: '2026-09-04T00:01:00.000Z', invalidationReason: 'SUPERSEDED_BY_NEW_VERSION',
    };
    const { service } = serviceWith({
      getLatestPlan: vi.fn().mockResolvedValue({ id: 'plan-2' }),
      listAssignments: vi.fn().mockResolvedValue([
        { id: 'assignment-1', planId: 'plan-1' },
        { id: 'assignment-2', planId: 'plan-2' },
      ]),
      listArtifacts: vi.fn().mockResolvedValue([superseded, active]),
      listReviews: vi.fn().mockResolvedValue([{
        id: 'review-old', targetArtifactId: 'story-old', targetContentHash: 'a'.repeat(64),
      }, {
        id: 'review-current', targetArtifactId: 'story-current', targetContentHash: 'b'.repeat(64),
      }]),
      listApprovals: vi.fn().mockResolvedValue([]),
    });

    const result = await service.inspect('user-1', 'session-1');

    expect(result.artifacts.map((artifact) => artifact.id)).toEqual(['story-current']);
    expect(result.reviews.map((review) => review.id)).toEqual(['review-current']);
    expect(result.assignments.map((assignment) => assignment.id)).toEqual(['assignment-2']);
  });

  it('discovers unchanged upstream recovery without exposing old script bodies on catalog reads', async () => {
    const old = { id: 'old', sessionId: 'session-1', kind: 'STORY', content: story, contentHash: hashProductionValue(story),
      status: 'INVALIDATED', invalidationReason: 'SUPERSEDED_BY_NEW_VERSION', acceptedAt: 'date', basedOn: [] };
    const current = { ...old, id: 'current', status: 'ACCEPTED', invalidationReason: null };
    const imageContent = { mediaType: 'IMAGE', shotId: null, nodeStableKey: 'image:room', purpose: 'Room reference', scene: 'Exact deferred image prose', references: [] };
    const image = { ...old, id: 'image', kind: 'PROMPT_PACKAGE', content: imageContent, contentHash: hashProductionValue(imageContent),
      invalidationReason: 'UPSTREAM_SUPERSEDED', basedOn: [{ artifactId: old.id, contentHash: old.contentHash }] };
    const { service } = serviceWith({ getLatestPlan: vi.fn().mockResolvedValue(null), listArtifacts: vi.fn().mockResolvedValue([old, current, image]),
      listAssignments: vi.fn().mockResolvedValue([]), listReviews: vi.fn().mockResolvedValue([]), listApprovals: vi.fn().mockResolvedValue([]) });
    const catalog = await service.inspect('user-1', 'session-1', {}, true);
    expect(catalog.upstreamRecovery).toEqual([expect.objectContaining({ artifactId: 'image', ready: true, restore: { artifactId: 'image', restoreInvalidated: true },
      dependencyReplacements: [{ fromArtifactId: 'old', toArtifactId: 'current', contentHash: old.contentHash }] })]);
    expect(JSON.stringify(catalog)).not.toContain('Exact deferred image prose');
    const exact = await service.inspect('user-1', 'session-1', { artifactIds: ['image'] }, true);
    expect(exact).not.toHaveProperty('upstreamRecovery');
    expect(exact.requestedArtifacts?.[0]?.content).toEqual(imageContent);
  });

  it('keeps exact director reads scoped while preserving full hashes, reviews and source records', async () => {
    const artifacts = Array.from({ length: 34 }, (_, index) => ({
      id: `shot-${index}`, planId: 'plan', assignmentId: 'writer', kind: 'SHOT_PLAN', status: 'ACCEPTED',
      artifactVersion: 1, authorRole: 'CINEMATOGRAPHER', authorThreadId: 'child', contentHash: String(index).padStart(64, '0'),
      basedOn: Array.from({ length: 6 }, (_, i) => ({ artifactId: `source-${i}`, contentHash: 'a'.repeat(64) })),
      content: { shotId: `S${index}`, order: index, editRange: { startMs: index * 6000, endMs: (index + 1) * 6000 }, editDurationMs: 6000, generationDurationMs: 7000, sourceRange: { startMs: 500, endMs: 6500 }, stableEndingMs: 500, continuityKeys: ['actor'], action: `original action ${index}` },
    }));
    const reviews = artifacts.map(artifact => ({ id: `review-${artifact.id}`, targetArtifactId: artifact.id, targetContentHash: artifact.contentHash, verdict: 'CHANGES_REQUIRED', issues: [{ message: 'Keep the concrete review available' }] }));
    const { service } = serviceWith({
      getLatestPlan: vi.fn().mockResolvedValue({ id: 'plan', planHash: 'p'.repeat(64) }),
      listArtifacts: vi.fn().mockResolvedValue(artifacts), listAssignments: vi.fn().mockResolvedValue([{ id: 'writer', planId: 'plan' }]),
      listReviews: vi.fn().mockResolvedValue(reviews), listApprovals: vi.fn().mockResolvedValue([]),
    });
    const full = await service.inspect('owner', 'session', { artifactIds: ['shot-3'] });
    const compact = await service.inspect('owner', 'session', { artifactIds: ['shot-3'] }, true);
    expect(compact.requestedArtifacts).toEqual(full.requestedArtifacts);
    expect(compact.artifacts.map(a => a.id)).toEqual(['shot-3']);
    expect(compact.reviews).toEqual([reviews[3]]);
    expect(compact.assignments).toEqual([]);
    expect(JSON.stringify(compact).length).toBeLessThan(JSON.stringify(full).length / 10);
    const catalog = await service.inspect('owner', 'session', {}, true);
    expect(catalog.artifacts).toHaveLength(34);
    expect(catalog.artifacts[3]).toMatchObject({ id: 'shot-3', contentHash: artifacts[3]!.contentHash });
    expect(catalog.artifacts[3]).not.toHaveProperty('basedOn');
    expect((await service.inspect('owner', 'session')).artifacts[3]?.basedOn).toEqual(artifacts[3]!.basedOn);
    await expect(service.inspect('owner', 'session', { artifactIds: ['foreign'] }, true)).rejects.toMatchObject({ code: 'PRODUCTION_ARTIFACT_NOT_FOUND' });
  });

  it('rejects a downstream specialist until every required input kind is accepted', async () => {
    const { service, plans } = serviceWith({
      getPlan: vi.fn().mockResolvedValue({
        id: 'plan-1',
        request: { aspectRatio: '9:16' },
        routing: {
          assignments: [
            { role: 'STORY_EDITOR', required: true, outputKind: 'STORY', profileVersion: 'story-editor.v1', reasonCodes: [] },
            { role: 'EDITOR', required: true, outputKind: 'EDIT_PLAN', profileVersion: 'editor-rhythm.v1', reasonCodes: [] },
            { role: 'CONTINUITY_DESIGNER', required: true, outputKind: 'ASSET_BIBLE', profileVersion: 'continuity-designer.v2', reasonCodes: [] },
            {
              role: 'CINEMATOGRAPHER', required: true, outputKind: 'SHOT_PLAN',
              profileVersion: 'cinematographer.v2', reasonCodes: ['SHOT_DESIGN_REQUIRED'],
            },
          ],
        },
      }),
      listArtifacts: vi.fn().mockResolvedValue([
        { id: 'story-1', kind: 'STORY', status: 'ACCEPTED' },
        { id: 'bible-1', kind: 'ASSET_BIBLE', status: 'ACCEPTED' },
      ]),
      createAssignment: vi.fn(),
    });

    await expect(service.prepareAssignment(
      'user-1',
      'session-1',
      'plan-1',
      { role: 'CINEMATOGRAPHER' },
      {
        focusedNodeIds: [],
        availableAssetFacts: [],
        generationDefaults: { text: null, image: null, video: null },
      },
    )).rejects.toMatchObject({ code: 'PRODUCTION_ASSIGNMENT_INPUT_REQUIRED' });
    expect(plans.createAssignment).not.toHaveBeenCalled();
  });

  it('does not require artifact kinds that the selected route never produces', async () => {
    const createAssignment = vi.fn().mockImplementation(async (_userId, _sessionId, _planId, input) => ({
      assignment: { id: input.id, role: input.role, attempt: 1 },
      taskPrompt: input.taskPrompt,
    }));
    const { service } = serviceWith({
      getPlan: vi.fn().mockResolvedValue({
        id: 'plan-1', revision: 1, planHash: 'a'.repeat(64),
        request: {
          originalPrompt: '生成一个 8 秒产品视频镜头', targetDurationMs: 8_000,
          aspectRatio: '16:9', requestedProvider: null,
        },
        routing: {
          profile: 'SINGLE_SHOT',
          assignments: [{
            role: 'CINEMATOGRAPHER', required: true, outputKind: 'SHOT_PLAN',
            profileVersion: 'cinematographer.v2', reasonCodes: ['SHOT_DESIGN_REQUIRED'],
          }],
        },
      }),
      listArtifacts: vi.fn().mockResolvedValue([]),
      createAssignment,
    });

    await service.prepareAssignment(
      'user-1',
      'session-1',
      'plan-1',
      { role: 'CINEMATOGRAPHER' },
      {
        focusedNodeIds: [],
        availableAssetFacts: [],
        generationDefaults: { text: null, image: null, video: null },
      },
    );

    expect(createAssignment).toHaveBeenCalledWith('user-1', 'session-1', 'plan-1', expect.objectContaining({
      role: 'CINEMATOGRAPHER',
      inputArtifactIds: [],
    }));
  });

  it('gives a cinematographer the accepted neighboring cut states without depending on its own replacement', async () => {
    const createAssignment = vi.fn().mockImplementation(async (_u, _s, _p, input) => ({ assignment: { id: input.id, role: input.role, attempt: 1 }, taskPrompt: input.taskPrompt }));
    const artifacts = [
      { id: 'edit', kind: 'EDIT_PLAN', status: 'ACCEPTED', contentHash: 'a'.repeat(64), content: { shots: ['opening', 'reaction', 'exit'].map(shotId => ({ shotId })) } },
      ...['opening', 'reaction', 'exit'].map(shotId => ({ id: `shot-${shotId}`, kind: 'SHOT_PLAN', status: 'ACCEPTED', contentHash: 'b'.repeat(64), content: { shotId, endState: `${shotId} actual hand position` } })),
    ];
    const { service } = serviceWith({
      getPlan: vi.fn().mockResolvedValue({ id: 'plan-1', revision: 1, planHash: 'a'.repeat(64), request: { originalPrompt: '继续镜头', targetDurationMs: 9_000, aspectRatio: '16:9', requestedProvider: null }, routing: { profile: 'MULTI_SHOT', assignments: [{ role: 'CINEMATOGRAPHER', required: true, outputKind: 'SHOT_PLAN', profileVersion: 'cinematographer.v2', reasonCodes: [] }] } }),
      listArtifacts: vi.fn().mockResolvedValue(artifacts), createAssignment,
    });
    const result = await service.prepareAssignment('u', 's', 'plan-1', { role: 'CINEMATOGRAPHER', shotIds: ['reaction'] }, { focusedNodeIds: [], availableAssetFacts: [], generationDefaults: { text: null, image: null, video: null } });
    expect(result.scope?.shotIds).toEqual(['reaction']);
    expect(result.taskPrompt).toContain('opening actual hand position');
    expect(result.taskPrompt).toContain('exit actual hand position');
    const scoped = JSON.parse(result.taskPrompt.split('SCOPED_CONTEXT=')[1]!);
    expect(scoped.revisionSources).toEqual([expect.objectContaining({ id: 'shot-reaction', content: { shotId: 'reaction', endState: 'reaction actual hand position' } })]);
    expect(scoped.inputArtifacts.map((artifact: { id: string }) => artifact.id)).not.toContain('shot-reaction');
    expect(createAssignment).toHaveBeenCalledWith('u', 's', 'plan-1', expect.objectContaining({ inputArtifactIds: ['edit', 'shot-opening', 'shot-exit'] }));
  });

  it.each(['accepted', 'invalidated', 'image-only'])('gives a prompt revision original sources and current dependencies: %s', async (mode) => {
    const invalidated = mode === 'invalidated';
    const imageOnly = mode === 'image-only';
    const createAssignment = vi.fn().mockImplementation(async (_u, _s, _p, input) => ({ assignment: { id: input.id, role: input.role, attempt: 1 }, taskPrompt: input.taskPrompt }));
    const previous = { id: 'old-prompt', kind: 'PROMPT_PACKAGE', status: 'ACCEPTED', contentHash: 'd'.repeat(64), content: { mediaType: 'VIDEO', shotId: 'reaction', nodeStableKey: 'shot:reaction:video', sections: { retention_analysis: 'fully_preserved; keep this verified classification' }, references: [{ sourceKind: 'CANVAS_NODE', sourceId: 'asset:location:room' }] } };
    const artifacts = [
      { id: 'edit', kind: 'EDIT_PLAN', status: 'ACCEPTED', contentHash: 'a'.repeat(64), content: { shots: [{ shotId: 'reaction' }] } },
      { id: 'shot', kind: 'SHOT_PLAN', status: 'ACCEPTED', contentHash: 'b'.repeat(64), content: { shotId: 'reaction', continuityKeys: ['room'] } },
      { id: 'scene', kind: 'PROMPT_PACKAGE', status: 'ACCEPTED', contentHash: 'c'.repeat(64), content: { schemaVersion: 'prompt-package.image.v1', mediaType: 'IMAGE', shotId: null, nodeStableKey: 'asset:location:room', providerConfigId: 'image-provider', modelId: 'gpt-image-2', purpose: '场景参考', scene: '房间', subjects: '无人', details: '木桌', composition: '全景', camera: '平视', lighting: '日光', color: '中性色', constraints: ['无文字'], size: '16:9', resolution: '2k', generationCount: 1, references: [], authoredPrompt: 'existing shared room design' } }, previous,
    ];
    if (invalidated) for (const artifact of artifacts.filter(item => item.kind === 'PROMPT_PACKAGE')) Object.assign(artifact, { status: 'INVALIDATED', invalidationReason: 'UPSTREAM_SUPERSEDED' });
    const { service } = serviceWith({
      getPlan: vi.fn().mockResolvedValue({ id: 'plan-1', revision: 1, planHash: 'a'.repeat(64), request: { originalPrompt: '定向修订', targetDurationMs: 5_000, aspectRatio: '16:9', requestedProvider: null }, routing: { profile: 'MULTI_SHOT', assignments: [{ role: 'PROMPT_AUTHOR', required: true, outputKind: 'PROMPT_PACKAGE', profileVersion: 'prompt-author.v2', reasonCodes: [] }] } }),
      listArtifacts: vi.fn().mockResolvedValue(artifacts), createAssignment,
    });
    const mediaReviewEvidence = [{ nodeId: 'compiled-scene', artifactIds: ['scene'], assetId: 'generated-scene', status: 'rejected', findings: [{ issue: 'two straps instead of one' }], note: 'Actual image was reviewed.' }, { nodeId: 'unrelated', artifactIds: ['other-prompt'], assetId: 'other', status: 'rejected', findings: [], note: 'not this shot' }];
    const result = await service.prepareAssignment('u', 's', 'plan-1', { role: 'PROMPT_AUTHOR', shotIds: ['reaction'], ...(imageOnly ? { revisionArtifactIds: ['scene'] } : {}) }, { focusedNodeIds: [], availableAssetFacts: [], generationDefaults: { text: null, image: null, video: null }, mediaReviewEvidence });
    const scoped = JSON.parse(result.taskPrompt.split('SCOPED_CONTEXT=')[1]!);
    expect(scoped.revisionSources.map((artifact: { id: string }) => artifact.id)).toEqual(imageOnly ? ['scene'] : invalidated ? ['scene', previous.id] : [previous.id]);
    if (!imageOnly) expect(scoped.revisionSources.at(-1)).toMatchObject({ id: previous.id, content: previous.content });
    expect(scoped.mediaReviewEvidence).toEqual([mediaReviewEvidence[0]]);
    expect(result.taskPrompt.includes('H3 official source')).toBe(!imageOnly);
    const dependencies = invalidated || imageOnly ? ['edit', 'shot'] : ['edit', 'shot', 'scene'];
    expect(scoped.inputArtifacts.map((artifact: { id: string }) => artifact.id)).toEqual(dependencies);
    expect(result.revisionSourceRefs).toContainEqual(imageOnly ? { sourceArtifactId: 'scene', sourceContentHash: 'c'.repeat(64) } : { sourceArtifactId: previous.id, sourceContentHash: previous.contentHash });
    expect(result.outputJsonSchema.required).toEqual(['artifacts', 'reuseArtifacts']);
    expect(createAssignment).toHaveBeenCalledWith('u', 's', 'plan-1', expect.objectContaining({ inputArtifactIds: dependencies, reasonCodes: expect.arrayContaining([imageOnly ? `REUSE:scene:${'c'.repeat(64)}` : `REUSE:${previous.id}:${previous.contentHash}`]) }));
  });

  it.each(['PROMPT_AUTHOR', 'CRITIC'] as const)('retains failed media evidence for direct asset references used by %s', async role => {
    const createAssignment = vi.fn().mockImplementation(async (_u, _s, _p, input) => ({ assignment: { id: input.id, role: input.role, attempt: 1 }, taskPrompt: input.taskPrompt }));
    const artifacts = [
      { id: 'edit', kind: 'EDIT_PLAN', status: 'ACCEPTED', content: { shots: [{ shotId: 'reaction' }] } },
      { id: 'shot', kind: 'SHOT_PLAN', status: 'ACCEPTED', content: { shotId: 'reaction' } },
      { id: 'video', kind: 'PROMPT_PACKAGE', status: 'ACCEPTED', contentHash: 'a'.repeat(64), content: { mediaType: 'VIDEO', shotId: 'reaction', nodeStableKey: 'shot:reaction:video', references: [{ sourceKind: 'ASSET', sourceId: 'failed-scene' }] } },
    ];
    const profile = new ProductionRoleProfileRegistry().get(role);
    const { service } = serviceWith({
      getPlan: vi.fn().mockResolvedValue({ id: 'plan-1', request: { originalPrompt: '继续制作', aspectRatio: '16:9' }, routing: { profile: 'MULTI_SHOT', assignments: [{ role, required: true, outputKind: profile.outputKind, profileVersion: profile.version, reasonCodes: [] }] } }),
      listArtifacts: vi.fn().mockResolvedValue(artifacts), createAssignment,
    });
    const evidence = { nodeId: 'old-scene-node', artifactIds: ['no-longer-an-input'], assetId: 'failed-scene', status: 'rejected', findings: [{ issue: 'exit on the wrong wall' }], note: 'Candidate was not accepted.' };
    const result = await service.prepareAssignment('u', 's', 'plan-1', { role, ...(role === 'CRITIC' ? { reviewArtifactIds: ['video'] } : { shotIds: ['reaction'] }) }, {
      focusedNodeIds: [], availableAssetFacts: [], generationDefaults: { text: null, image: null, video: null },
      mediaReviewEvidence: [evidence, { ...evidence, assetId: 'unrelated-candidate' }],
    });
    const scoped = JSON.parse(result.taskPrompt.split('SCOPED_CONTEXT=')[1]!);
    expect(scoped.mediaReviewEvidence).toEqual([evidence]);
  });

  it('routes only the latest review of exact revision sources and excludes obsolete or unrelated gate feedback', async () => {
    const artifacts = [
      { id: 'edit', kind: 'EDIT_PLAN', status: 'ACCEPTED', content: { shots: [{ shotId: 'reaction' }] } },
      { id: 'shot', kind: 'SHOT_PLAN', status: 'ACCEPTED', content: { shotId: 'reaction', continuityKeys: [] } },
      { id: 'scene-old', kind: 'PROMPT_PACKAGE', authorRole: 'PROMPT_AUTHOR', artifactVersion: 1, status: 'INVALIDATED', invalidationReason: 'UPSTREAM_SUPERSEDED', contentHash: 'old-hash', content: { mediaType: 'IMAGE', shotId: null, nodeStableKey: 'room' } },
      { id: 'scene', kind: 'PROMPT_PACKAGE', authorRole: 'PROMPT_AUTHOR', artifactVersion: 2, status: 'ACCEPTED', contentHash: 'current-hash', content: { mediaType: 'IMAGE', shotId: null, nodeStableKey: 'room' } },
      { id: 'video', kind: 'PROMPT_PACKAGE', authorRole: 'PROMPT_AUTHOR', status: 'ACCEPTED', contentHash: 'video-hash', content: { mediaType: 'VIDEO', shotId: 'reaction', nodeStableKey: 'video' } },
    ];
    const review = (targetArtifactId: string, targetContentHash: string, code: string, verdict = 'CHANGES_REQUIRED') => ({ targetArtifactId, targetContentHash, verdict, issues: [{ code, message: code, severity: 'MINOR', targetPath: '$.scene', suggestedFix: 'Check the current source.' }] });
    const createAssignment = vi.fn().mockImplementation(async (_u, _s, _p, input) => ({ assignment: { id: input.id, role: input.role, attempt: 1 }, taskPrompt: input.taskPrompt }));
    const { service } = serviceWith({ getPlan: vi.fn().mockResolvedValue({ id: 'plan', revision: 1, request: { originalPrompt: '修图', aspectRatio: '16:9' }, routing: { profile: 'MULTI_SHOT', assignments: [{ role: 'PROMPT_AUTHOR', outputKind: 'PROMPT_PACKAGE', profileVersion: 'prompt-author.v2', reasonCodes: [] }] } }),
      listArtifacts: vi.fn().mockResolvedValue(artifacts), createAssignment,
      listReviews: vi.fn().mockResolvedValue([review('scene-old', 'old-hash', 'OBSOLETE'), review('video', 'video-hash', 'WRONG_MEDIA'), review('scene', 'current-hash', 'EARLIER_REVIEW'), review('scene', 'current-hash', 'CURRENT_WARNING', 'PASS_WITH_WARNINGS'), review('scene', 'wrong-hash', 'WRONG_HASH')]),
      latestFailedGateIssues: vi.fn().mockResolvedValue([{ artifactId: 'scene-old', code: 'OLD_GATE' }, { artifactId: 'video', code: 'VIDEO_GATE' }, { artifactId: 'scene', code: 'CURRENT_GATE' }]),
    });
    const result = await service.prepareAssignment('u', 's', 'plan', { role: 'PROMPT_AUTHOR', shotIds: ['reaction'], revisionArtifactIds: ['scene'] }, { focusedNodeIds: [], availableAssetFacts: [], generationDefaults: { text: null, image: null, video: null } });
    for (const code of ['OBSOLETE', 'WRONG_MEDIA', 'EARLIER_REVIEW', 'WRONG_HASH', 'OLD_GATE', 'VIDEO_GATE']) expect(result.taskPrompt).not.toContain(code);
    expect(result.taskPrompt).toContain('CURRENT_WARNING');
    expect(result.taskPrompt).toContain('CURRENT_GATE');
    expect(result.inputArtifactIds).toContain('scene');
  });

  it('creates an image-only assignment without video revision feedback and enforces its output scope', async () => {
    const video = {
      schemaVersion: 'prompt-package.video.v1', mediaType: 'VIDEO', shotId: 'reaction', nodeStableKey: 'shot:reaction:video',
      provider: 'autodl', modelId: 'minimax_h3_lightx2v_v5_15s', aspectRatio: '16:9', resolution: '768p', generationDurationMs: 5000, generationCount: 1,
      references: [{ sourceKind: 'CANVAS_NODE', sourceId: 'asset:location:room', role: 'scene', continuityKey: 'room', description: 'Room reference' }], authoredPrompt: 'An existing video draft.',
      sections: { subject_definitions: 'A courier.', summary: 'The courier enters.', retention_analysis: 'Keep the costume.', detailed_description: 'The courier crosses the room in five seconds.', overall_soundscape: 'Footsteps.', non_diegetic_music: 'Music added in post.' },
    };
    const image = {
      schemaVersion: 'prompt-package.image.v1', mediaType: 'IMAGE', shotId: null, nodeStableKey: 'asset:location:room',
      providerConfigId: null, modelId: null, purpose: '房间空间参考', scene: '旧教室', subjects: '木桌与门窗', details: '木桌在南侧',
      composition: '全景', camera: '平视', lighting: '日光', color: '灰蓝', constraints: ['无文字'], references: [], size: '16:9', resolution: '2k', generationCount: 1, authoredPrompt: '旧教室，木桌在南侧，日光从北窗照入。',
    };
    const createAssignment = vi.fn().mockImplementation(async (_u, _s, _p, input) => ({ assignment: { id: input.id, role: input.role, attempt: 1 }, taskPrompt: input.taskPrompt }));
    const artifacts = [
      { id: 'edit', kind: 'EDIT_PLAN', status: 'ACCEPTED', contentHash: 'a', content: { shots: [{ shotId: 'reaction' }] } },
      { id: 'shot', kind: 'SHOT_PLAN', status: 'ACCEPTED', contentHash: 'b', content: { shotId: 'reaction', continuityKeys: ['room'] } },
      { id: 'video', kind: 'PROMPT_PACKAGE', authorRole: 'PROMPT_AUTHOR', status: 'ACCEPTED', contentHash: 'c', content: video },
    ];
    const { service, plans } = serviceWith({
      getPlan: vi.fn().mockResolvedValue({ id: 'plan-1', revision: 1, planHash: 'a'.repeat(64), request: { originalPrompt: '补齐参考图', targetDurationMs: 5000, aspectRatio: '16:9', requestedProvider: null }, routing: { profile: 'MULTI_SHOT', assignments: [{ role: 'PROMPT_AUTHOR', required: true, outputKind: 'PROMPT_PACKAGE', profileVersion: 'prompt-author.v2', reasonCodes: [] }] } }),
      listArtifacts: vi.fn().mockResolvedValue(artifacts), createAssignment,
      listReviews: vi.fn().mockResolvedValue([{ targetArtifactId: 'video', targetContentHash: 'c', verdict: 'CHANGES_REQUIRED', issues: [{ code: 'OLD_VIDEO_TAG_ISSUE', message: 'Handwrite tags' }] }]),
    });
    const input = { role: 'PROMPT_AUTHOR' as const, shotIds: ['reaction'], promptTask: 'REFERENCE_IMAGES' as const };
    const context = { focusedNodeIds: [], availableAssetFacts: [], generationDefaults: { text: null, image: null, video: null } };
    const assignment = await service.prepareAssignment('u', 's', 'plan-1', input, context);
    expect(assignment.scope?.promptTask).toBe('REFERENCE_IMAGES');
    expect(assignment.taskSummary).toContain('参考图');
    expect(assignment.revisionSourceRefs).toBeUndefined();
    expect(assignment.taskPrompt).not.toContain('OLD_VIDEO_TAG_ISSUE');
    expect(assignment.taskPrompt).not.toContain('H3 official source');
    expect(JSON.stringify(assignment.outputJsonSchema)).toContain('"const":"IMAGE"');
    expect(JSON.stringify(assignment.outputJsonSchema)).not.toContain('"const":"VIDEO"');
    expect(JSON.parse(assignment.taskPrompt.split('SCOPED_CONTEXT=')[1]!).inputArtifacts.map((a: { id: string }) => a.id)).toEqual(['edit', 'shot']);
    const rawImage = JSON.stringify({ artifacts: [{ content: image }] });
    const rawVideo = JSON.stringify({ artifacts: [{ content: video }] });
    await expect(service.validateAssignmentDraft('u', 's', assignment, rawImage)).resolves.toMatchObject({ valid: true });
    await expect(service.validateAssignmentDraft('u', 's', assignment, rawVideo)).resolves.toMatchObject({ valid: false, code: 'PRODUCTION_OUTPUT_OUT_OF_SCOPE' });
    await expect(service.completeAssignmentWorker('u', 's', assignment, 'worker', rawVideo)).resolves.toMatchObject({ status: 'FAILED' });
    expect(plans.ingestAssignmentOutput).not.toHaveBeenCalled();
    await expect(service.prepareAssignment('u', 's', 'plan-1', { ...input, revisionArtifactIds: ['video'] }, context)).rejects.toMatchObject({ code: 'PRODUCTION_SCOPE_INVALID' });
  });

  it('materializes an explicitly reaffirmed source before normal schema validation and records the proof at ingestion', async () => {
    const ref = { sourceArtifactId: 'original-story', sourceContentHash: 'a'.repeat(64) };
    const reuse = { ...ref, reason: 'Only upstream costing changed; all original story facts remain valid.' };
    const { service, plans } = serviceWith({ listArtifacts: vi.fn().mockResolvedValue([{ id: ref.sourceArtifactId, contentHash: ref.sourceContentHash, kind: 'STORY', content: story }]) });
    const result = await service.completeAssignmentWorker('u', 's', { assignmentId: 'revalidate', role: 'STORY_EDITOR', visibleName: 'Story', attempt: 1, taskPrompt: 'read originals', outputJsonSchema: {}, generationTargets: { image: null, video: null, aspectRatio: '9:16' }, instruction: 'recheck', revisionSourceRefs: [ref] }, 'new-author', JSON.stringify({ artifacts: null, reuseArtifacts: [reuse] }));
    expect(result).toMatchObject({ status: 'SUCCEEDED', revalidatedSourceIds: [ref.sourceArtifactId] });
    expect(plans.ingestAssignmentOutput).toHaveBeenCalledWith('u', 's', 'revalidate', 'new-author', { artifacts: [{ content: story }] }, [reuse]);
  });

  it('isolates VIDEO authors from shared image writes and unrelated review changes while preserving exact video reuse', async () => {
    const video = { schemaVersion: 'prompt-package.video.v1', mediaType: 'VIDEO', shotId: 'reaction', nodeStableKey: 'shot:reaction:video',
      provider: 'autodl', modelId: 'minimax_h3_lightx2v_v5_15s', aspectRatio: '16:9', resolution: '768p', generationDurationMs: 5000, generationCount: 1,
      references: [{ sourceKind: 'CANVAS_NODE', sourceId: 'asset:location:room', role: 'scene', continuityKey: 'room', description: 'Room reference' }],
      sections: { subject_definitions: 'A courier.', summary: 'The courier enters.', retention_analysis: 'Keep the costume.', detailed_description: 'The courier crosses the room in five seconds.', overall_soundscape: 'Footsteps.', non_diegetic_music: 'Music added in post.' } };
    const image = { schemaVersion: 'prompt-package.image.v1', mediaType: 'IMAGE', shotId: null, nodeStableKey: 'asset:location:room',
      providerConfigId: null, modelId: null, purpose: '房间空间参考', scene: '旧教室', subjects: '木桌与门窗', details: '木桌在南侧',
      composition: '全景', camera: '平视', lighting: '日光', color: '灰蓝', constraints: ['无文字'], references: [], size: '16:9', resolution: '2k', generationCount: 1, authoredPrompt: '旧教室，木桌在南侧，日光从北窗照入。' };
    const videoHash = 'c'.repeat(64);
    const artifacts = [
      { id: 'edit', kind: 'EDIT_PLAN', status: 'ACCEPTED', contentHash: 'a', content: { shots: [{ shotId: 'reaction' }, { shotId: 'other' }] } },
      { id: 'shot', kind: 'SHOT_PLAN', status: 'ACCEPTED', contentHash: 'b', content: { shotId: 'reaction', continuityKeys: ['room', 'old-costume'] } },
      { id: 'room', kind: 'PROMPT_PACKAGE', authorRole: 'PROMPT_AUTHOR', status: 'ACCEPTED', contentHash: 'd'.repeat(64), content: image },
      { id: 'video', kind: 'PROMPT_PACKAGE', authorRole: 'PROMPT_AUTHOR', status: 'ACCEPTED', contentHash: videoHash, content: video },
      { id: 'invalid-image', kind: 'PROMPT_PACKAGE', authorRole: 'PROMPT_AUTHOR', status: 'INVALIDATED', invalidationReason: 'UPSTREAM_SUPERSEDED', contentHash: 'e'.repeat(64), content: { ...image, nodeStableKey: 'asset:costume:old-costume' } },
      { id: 'unrelated-video', kind: 'PROMPT_PACKAGE', authorRole: 'PROMPT_AUTHOR', status: 'ACCEPTED', contentHash: 'f'.repeat(64), content: { ...video, shotId: 'other', nodeStableKey: 'shot:other:video' } },
    ];
    const createAssignment = vi.fn().mockImplementation(async (_u, _s, _p, input) => ({ assignment: { id: input.id, role: input.role, attempt: 1 }, taskPrompt: input.taskPrompt }));
    const { service, plans } = serviceWith({
      getPlan: vi.fn().mockResolvedValue({ id: 'plan', revision: 1, planHash: 'a'.repeat(64), request: { originalPrompt: '修订该镜', targetDurationMs: 10000, aspectRatio: '16:9', requestedProvider: null }, routing: { profile: 'MULTI_SHOT', assignments: [{ role: 'PROMPT_AUTHOR', required: true, outputKind: 'PROMPT_PACKAGE', profileVersion: 'prompt-author.v2', reasonCodes: [] }] } }),
      listArtifacts: vi.fn().mockResolvedValue(artifacts), createAssignment,
    });
    const input = { role: 'PROMPT_AUTHOR' as const, promptTask: 'VIDEO' as const, shotIds: ['reaction'] };
    const review = { nodeId: 'other-node', artifactIds: ['unrelated-video'], assetId: 'other-asset', status: 'rejected', findings: [], note: 'Unrelated reject' };
    const context = { focusedNodeIds: [], availableAssetFacts: [], generationDefaults: { text: null, image: null, video: null }, mediaReviewEvidence: [review] };
    const assignment = await service.prepareAssignment('u', 's', 'plan', input, context);
    expect(assignment.scope).toMatchObject({ promptTask: 'VIDEO', shotIds: ['reaction'] });
    expect(assignment.revisionSourceRefs).toEqual([{ sourceArtifactId: 'video', sourceContentHash: videoHash }]);
    const scoped = JSON.parse(assignment.taskPrompt.split('SCOPED_CONTEXT=')[1]!);
    expect(scoped.inputArtifacts.map((a: { id: string }) => a.id)).toEqual(['edit', 'shot', 'room']);
    expect(scoped.revisionSources.map((a: { id: string }) => a.id)).toEqual(['video']);
    expect(scoped.mediaReviewEvidence).toEqual([]);
    const firstHash = createAssignment.mock.calls.at(-1)![3].reasonCodes.find((code: string) => code.startsWith('CONTEXT:'));
    const semanticContext = { executionBudget: null, userFeedback: [], revisionFeedback: [], gateFeedback: [], generationTargets: assignment.generationTargets,
      revisionSourceRefs: assignment.revisionSourceRefs, mediaReviewEvidence: [] };
    expect(firstHash).toBe(`CONTEXT:${hashProductionValue({ instructionsRevision: PRODUCTION_ROLE_INSTRUCTIONS_REVISION, ...semanticContext })}`);
    expect(firstHash).not.toBe(`CONTEXT:${hashProductionValue(semanticContext)}`);
    await service.prepareAssignment('u', 's', 'plan', input, { ...context, mediaReviewEvidence: [{ ...review, note: 'Another unrelated review edit' }] });
    expect(createAssignment.mock.calls.at(-1)![3].reasonCodes).toContain(firstHash);
    expect(JSON.stringify(assignment.outputJsonSchema)).toContain('"const":"VIDEO"');
    expect(JSON.stringify(assignment.outputJsonSchema)).not.toContain('"const":"IMAGE"');
    await expect(service.prepareAssignment('u', 's', 'plan', { ...input, revisionArtifactIds: ['room'] }, context)).rejects.toMatchObject({ code: 'PRODUCTION_SCOPE_INVALID' });
    const scopedRevision = await service.prepareAssignment('u', 's', 'plan', { ...input, revisionArtifactIds: ['video'] }, context);
    expect(scopedRevision.revisionSourceRefs).toEqual(assignment.revisionSourceRefs);
    const rawVideo = JSON.stringify({ artifacts: [{ content: video }] });
    await expect(service.validateAssignmentDraft('u', 's', assignment, rawVideo)).resolves.toMatchObject({ valid: true });
    for (const contents of [[image], [video, image], [{ ...video, shotId: 'other', nodeStableKey: 'shot:other:video' }], [{ ...video, nodeStableKey: 'asset:location:room' }]]) {
      const output = JSON.stringify({ artifacts: contents.map(content => ({ content })) });
      await expect(service.validateAssignmentDraft('u', 's', assignment, output)).resolves.toMatchObject({ valid: false, code: 'PRODUCTION_OUTPUT_OUT_OF_SCOPE' });
      await expect(service.completeAssignmentWorker('u', 's', assignment, 'worker', output)).resolves.toMatchObject({ status: 'FAILED', errorCode: 'PRODUCTION_OUTPUT_OUT_OF_SCOPE' });
    }
    expect(plans.ingestAssignmentOutput).not.toHaveBeenCalled();
    const reuse = { sourceArtifactId: 'video', sourceContentHash: videoHash, reason: 'The exact accepted video draft remains correct; preserve the original.' };
    await expect(service.completeAssignmentWorker('u', 's', assignment, 'worker', JSON.stringify({ artifacts: null, reuseArtifacts: [reuse] }))).resolves.toMatchObject({ status: 'SUCCEEDED', revalidatedSourceIds: ['video'] });
    expect(plans.ingestAssignmentOutput).toHaveBeenCalledWith('u', 's', assignment.assignmentId, 'worker', expect.objectContaining({ artifacts: [expect.objectContaining({ content: expect.objectContaining({ shotId: 'reaction', mediaType: 'VIDEO' }) })] }), [reuse]);
    // Legacy custom keys remain available for serial revision; reject a VIDEO
    // wave before paying for a worker that could not preserve the old key.
    video.nodeStableKey = 'legacy:reaction';
    createAssignment.mockClear();
    await expect(service.prepareAssignment('u', 's', 'plan', input, context)).rejects.toMatchObject({ code: 'PRODUCTION_SCOPE_INVALID' });
    expect(createAssignment).not.toHaveBeenCalled();
    await expect(service.prepareAssignment('u', 's', 'plan', { role: 'PROMPT_AUTHOR', shotIds: ['reaction'], revisionArtifactIds: ['video'] }, context)).resolves.toMatchObject({ revisionSourceRefs: assignment.revisionSourceRefs });
  });

  it('repairs incomplete and duplicate review batches in the existing worker before saving or issuing a draft receipt', async () => {
    const { service, plans } = serviceWith();
    const assignment: PreparedProductionAssignment = { assignmentId: 'critic-batch', role: 'CRITIC', visibleName: '质检', attempt: 1,
      taskPrompt: '', outputJsonSchema: {}, instruction: '', generationTargets: { image: null, video: null, aspectRatio: '9:16' },
      scope: { shotIds: [], reviewArtifactIds: ['shot-a', 'shot-b'], remainingShotIds: [] } };
    const first = { targetArtifactId: 'shot-a', reviewType: 'SHOT', verdict: 'PASS', issues: [] };
    const second = { ...first, targetArtifactId: 'shot-b' };
    await expect(service.validateAssignmentDraft('u', 's', assignment, JSON.stringify({ reviews: [first] })))
      .resolves.toMatchObject({ valid: false, code: 'PRODUCTION_OUTPUT_INCOMPLETE' });
    await expect(service.completeAssignmentWorker('u', 's', assignment, 'worker', JSON.stringify({ reviews: [first] })))
      .resolves.toMatchObject({ status: 'FAILED', errorCode: 'PRODUCTION_OUTPUT_INCOMPLETE' });
    await expect(service.validateAssignmentDraft('u', 's', assignment, JSON.stringify({ reviews: [first, first] })))
      .resolves.toMatchObject({ valid: false, code: 'PRODUCTION_OUTPUT_DUPLICATE' });
    expect(plans.ingestAssignmentOutput).not.toHaveBeenCalled();
    await expect(service.validateAssignmentDraft('u', 's', assignment, JSON.stringify({ reviews: [first, second] })))
      .resolves.toMatchObject({ valid: true });
    // Fresh assignments do not need to re-fetch every historic script twice.
    expect(plans.listArtifacts).not.toHaveBeenCalled();
  });

  it('requires one video prompt per assigned shot while allowing the dedicated reference-image phase', async () => {
    const { service, plans } = serviceWith();
    const assignment: PreparedProductionAssignment = { assignmentId: 'video-batch', role: 'PROMPT_AUTHOR', visibleName: '作者', attempt: 1,
      taskPrompt: '', outputJsonSchema: {}, instruction: '', generationTargets: { image: null, video: null, aspectRatio: '16:9' },
      scope: { shotIds: ['a', 'b'], reviewArtifactIds: [], remainingShotIds: [] } };
    const video = { schemaVersion: 'prompt-package.video.v1', mediaType: 'VIDEO', shotId: 'a', nodeStableKey: 'shot:a:video',
      provider: 'autodl', modelId: 'minimax_h3_lightx2v_v5_15s', aspectRatio: '16:9', resolution: '768p', generationDurationMs: 5000, generationCount: 1,
      references: [{ sourceKind: 'ASSET', sourceId: 'portrait', role: 'subject', continuityKey: null, description: '人物身份图' }], authoredPrompt: '人物走入房间。', sections: { subject_definitions: '人物', summary: '走入房间', retention_analysis: '完整保留',
        detailed_description: '人物缓步走入房间，望向窗外。', overall_soundscape: '脚步声', non_diegetic_music: '后期添加音乐' } };
    const incomplete = JSON.stringify({ artifacts: [{ content: video }] });
    await expect(service.validateAssignmentDraft('u', 's', assignment, incomplete)).resolves.toMatchObject({ valid: false, code: 'PRODUCTION_OUTPUT_INCOMPLETE' });
    await expect(service.completeAssignmentWorker('u', 's', assignment, 'worker', incomplete)).resolves.toMatchObject({ status: 'FAILED', errorCode: 'PRODUCTION_OUTPUT_INCOMPLETE' });
    expect(plans.ingestAssignmentOutput).not.toHaveBeenCalled();
    const complete = JSON.stringify({ artifacts: [{ content: video }, { content: { ...video, shotId: 'b', nodeStableKey: 'shot:b:video' } }] });
    await expect(service.validateAssignmentDraft('u', 's', assignment, complete)).resolves.toMatchObject({ valid: true });
    await expect(service.completeAssignmentWorker('u', 's', assignment, 'worker', complete)).resolves.toMatchObject({ status: 'SUCCEEDED' });
    expect(plans.listArtifacts).not.toHaveBeenCalled();
  });

  it('selects the exact accepted dependencies for a role instead of asking the Director to wire artifact ids', async () => {
    const createAssignment = vi.fn().mockImplementation(async (_userId, _sessionId, _planId, input) => ({
      assignment: { id: input.id, role: input.role, attempt: 1 },
      taskPrompt: input.taskPrompt,
    }));
    const { service } = serviceWith({
      getPlan: vi.fn().mockResolvedValue({
        id: 'plan-1', revision: 1, planHash: 'a'.repeat(64),
        request: {
          originalPrompt: '制作一个雨夜短片', targetDurationMs: 8_000,
          aspectRatio: '16:9', requestedProvider: null,
        },
        routing: {
          profile: 'MULTI_SHOT',
          assignments: [{
            role: 'EDITOR', required: true, outputKind: 'EDIT_PLAN',
            profileVersion: 'editor-rhythm.v1', reasonCodes: ['GLOBAL_RHYTHM_REQUIRED'],
          }],
        },
      }),
      listArtifacts: vi.fn().mockResolvedValue([
        { id: 'story-1', kind: 'STORY', status: 'ACCEPTED', content: story, contentHash: 'b'.repeat(64) },
        { id: 'bible-1', kind: 'ASSET_BIBLE', status: 'ACCEPTED', content: {}, contentHash: 'c'.repeat(64) },
        { id: 'old-story', kind: 'STORY', status: 'INVALIDATED', content: story, contentHash: 'd'.repeat(64) },
      ]),
      createAssignment,
    });

    await service.prepareAssignment(
      'user-1',
      'session-1',
      'plan-1',
      { role: 'EDITOR' },
      {
        focusedNodeIds: [],
        availableAssetFacts: [],
        generationDefaults: { text: null, image: null, video: null },
      },
    );

    expect(createAssignment).toHaveBeenCalledWith('user-1', 'session-1', 'plan-1', expect.objectContaining({
      role: 'EDITOR',
      inputArtifactIds: ['story-1'],
    }));
  });

  it('selects only the newest accepted semantic version when legacy artifact keys left duplicates active', async () => {
    const createAssignment = vi.fn().mockImplementation(async (_userId, _sessionId, _planId, input) => ({
      assignment: { id: input.id, role: input.role, attempt: 1 },
      taskPrompt: input.taskPrompt,
    }));
    const { service } = serviceWith({
      getPlan: vi.fn().mockResolvedValue({
        id: 'plan-1', revision: 1, planHash: 'a'.repeat(64),
        request: {
          originalPrompt: '制作一个雨夜短片', targetDurationMs: 8_000,
          aspectRatio: '16:9', requestedProvider: null,
        },
        routing: {
          profile: 'MULTI_SHOT',
          assignments: [{
            role: 'EDITOR', required: true, outputKind: 'EDIT_PLAN',
            profileVersion: 'editor-rhythm.v1', reasonCodes: ['GLOBAL_RHYTHM_REQUIRED'],
          }],
        },
      }),
      listArtifacts: vi.fn().mockResolvedValue([
        { id: 'story-old', kind: 'STORY', status: 'ACCEPTED', content: story, contentHash: 'b'.repeat(64) },
        { id: 'story-current', kind: 'STORY', status: 'ACCEPTED', content: { ...story, ending: '纸船被拾起' }, contentHash: 'c'.repeat(64) },
      ]),
      createAssignment,
    });

    await service.prepareAssignment(
      'user-1', 'session-1', 'plan-1', { role: 'EDITOR' },
      { focusedNodeIds: [], availableAssetFacts: [], generationDefaults: { text: null, image: null, video: null } },
    );

    expect(createAssignment).toHaveBeenCalledWith('user-1', 'session-1', 'plan-1', expect.objectContaining({
      inputArtifactIds: ['story-current'],
    }));
  });

  it('includes the exact prior output error in the one permitted retry prompt', async () => {
    const priorError = 'Expected comma after property value at position 426';
    const createAssignment = vi.fn().mockImplementation(async (_userId, _sessionId, _planId, input) => ({
      assignment: { id: input.id, role: input.role, attempt: 2 },
      taskPrompt: input.taskPrompt,
    }));
    const { service } = serviceWith({
      getPlan: vi.fn().mockResolvedValue({
        id: 'plan-1', revision: 1, planHash: 'a'.repeat(64),
        request: {
          originalPrompt: '制作一个雨夜短片', targetDurationMs: 8_000,
          aspectRatio: '16:9', requestedProvider: null,
        },
        routing: {
          profile: 'MULTI_SHOT',
          assignments: [{
            role: 'STORY_EDITOR', required: true, outputKind: 'STORY',
            profileVersion: 'story-editor.v1', reasonCodes: ['STORY_REQUIRED'],
          }],
        },
      }),
      listArtifacts: vi.fn().mockResolvedValue([]),
      listAssignments: vi.fn().mockResolvedValue([{
        planId: 'plan-1', role: 'STORY_EDITOR', status: 'FAILED',
        inputArtifactIds: [], errorMessage: priorError,
      }]),
      createAssignment,
    });

    const result = await service.prepareAssignment(
      'user-1',
      'session-1',
      'plan-1',
      { role: 'STORY_EDITOR' },
      {
        focusedNodeIds: [],
        availableAssetFacts: [],
        generationDefaults: { text: null, image: null, video: null },
      },
    );

    expect(result.attempt).toBe(2);
    expect(result.taskPrompt).toContain(priorError);
    expect(result.taskPrompt).toContain('本次必须针对该精确错误重新输出完整 JSON');
  });

  it('feeds current independent review issues back to the role that authored the artifact', async () => {
    const createAssignment = vi.fn().mockImplementation(async (_userId, _sessionId, _planId, input) => ({
      assignment: { id: input.id, role: input.role, attempt: 2 },
      taskPrompt: input.taskPrompt,
    }));
    const currentStory = {
      id: 'story-1', kind: 'STORY', status: 'ACCEPTED', authorRole: 'STORY_EDITOR',
      content: story, contentHash: 'b'.repeat(64), invalidationReason: null,
    };
    const { service } = serviceWith({
      getPlan: vi.fn().mockResolvedValue({
        id: 'plan-1', revision: 1, planHash: 'a'.repeat(64),
        request: {
          originalPrompt: '制作一个雨夜短片', targetDurationMs: 8_000,
          aspectRatio: '16:9', requestedProvider: null,
        },
        routing: {
          profile: 'MULTI_SHOT',
          assignments: [{
            role: 'STORY_EDITOR', required: true, outputKind: 'STORY',
            profileVersion: 'story-editor.v1', reasonCodes: ['STORY_REQUIRED'],
          }],
        },
      }),
      listArtifacts: vi.fn().mockResolvedValue([currentStory]),
      listReviews: vi.fn().mockResolvedValue([{
        targetArtifactId: 'story-1', targetContentHash: 'b'.repeat(64), verdict: 'CHANGES_REQUIRED',
        issues: [{
          severity: 'MAJOR', code: 'ENDING_UNCLEAR', targetPath: 'content.ending',
          message: '结尾动作没有完成。', suggestedFix: '明确纸船被拾起。',
        }],
      }]),
      createAssignment,
    });

    const result = await service.prepareAssignment(
      'user-1',
      'session-1',
      'plan-1',
      { role: 'STORY_EDITOR' },
      {
        focusedNodeIds: [],
        availableAssetFacts: [],
        generationDefaults: { text: null, image: null, video: null },
      },
    );

    expect(result.taskPrompt).toContain('独立 Critic 对你当前已采纳版本的定向修订反馈');
    expect(result.taskPrompt).toContain('ENDING_UNCLEAR');
    expect(result.taskPrompt).toContain('明确纸船被拾起');
  });

  it('feeds the latest deterministic gate blockers back to the artifact author role', async () => {
    const createAssignment = vi.fn().mockImplementation(async (_userId, _sessionId, _planId, input) => ({
      assignment: { id: input.id, role: input.role, attempt: 3 },
      taskPrompt: input.taskPrompt,
    }));
    const currentShot = {
      id: 'shot-1', kind: 'SHOT_PLAN', status: 'ACCEPTED', authorRole: 'CINEMATOGRAPHER',
      content: {}, contentHash: 'e'.repeat(64), invalidationReason: null,
    };
    const { service } = serviceWith({
      getPlan: vi.fn().mockResolvedValue({
        id: 'plan-1', revision: 2, planHash: 'a'.repeat(64),
        request: {
          originalPrompt: '制作一个雨夜短片', targetDurationMs: 8_000,
          aspectRatio: '16:9', requestedProvider: null,
        },
        routing: {
          profile: 'MULTI_SHOT',
          assignments: [{
            role: 'CINEMATOGRAPHER', required: true, outputKind: 'SHOT_PLAN',
            profileVersion: 'cinematographer.v2', reasonCodes: ['SHOT_DESIGN_REQUIRED'],
          }],
        },
      }),
      listArtifacts: vi.fn().mockResolvedValue([
        { id: 'story-1', kind: 'STORY', status: 'ACCEPTED', content: story, contentHash: 'b'.repeat(64) },
        { id: 'bible-1', kind: 'ASSET_BIBLE', status: 'ACCEPTED', content: {}, contentHash: 'c'.repeat(64) },
        { id: 'edit-1', kind: 'EDIT_PLAN', status: 'ACCEPTED', content: { shots: [] }, contentHash: 'd'.repeat(64) },
        currentShot,
      ]),
      latestFailedGateIssues: vi.fn().mockResolvedValue([{
        gate: 'CONTINUITY', severity: 'BLOCKER', code: 'PRODUCTION_LOCATION_MISSING',
        message: '镜头地点不在 AssetBible', artifactId: 'shot-1', targetPath: 'content.locationId',
        suggestedFix: '使用 AssetBible.locations[].sceneLocationId。',
      }, {
        gate: 'PROMPT', severity: 'BLOCKER', code: 'OTHER_ROLE_ISSUE',
        message: '提示词问题', artifactId: 'prompt-1', targetPath: 'content.references', suggestedFix: null,
      }]),
      createAssignment,
    });

    const result = await service.prepareAssignment(
      'user-1',
      'session-1',
      'plan-1',
      { role: 'CINEMATOGRAPHER' },
      {
        focusedNodeIds: [],
        availableAssetFacts: [],
        generationDefaults: { text: null, image: null, video: null },
      },
    );

    expect(result.taskPrompt).toContain('确定性编译门禁');
    expect(result.taskPrompt).toContain('PRODUCTION_LOCATION_MISSING');
    expect(result.taskPrompt).toContain('连续动作须衔接状态');
    expect(result.taskPrompt).not.toContain('OTHER_ROLE_ISSUE');
  });

  it('binds the exact server-issued prompt to one application worker thread', async () => {
    const { service, plans } = serviceWith();
    const result = await service.handleCollaborationEvent('user-1', 'session-1', {
      type: 'tool.completed',
      payload: { name: 'agent.spawn', input: { taskPrompt: prompt }, receiverAgentIds: ['child-1'] },
    });
    expect(result).toEqual({ handled: true, assignmentId: 'assignment-1', status: 'RUNNING' });
    expect(plans.bindAssignmentThread).toHaveBeenCalledWith('user-1', 'session-1', 'assignment-1', 'child-1', prompt);
  });

  it('validates and ingests a completed specialist artifact', async () => {
    const { service, plans } = serviceWith();
    const result = await service.handleCollaborationEvent('user-1', 'session-1', {
      type: 'agent.completed',
      payload: {
        threadId: 'child-1', task: prompt,
        output: JSON.stringify({ artifacts: [{ content: story }] }),
      },
    });
    expect(result).toMatchObject({ handled: true, assignmentId: 'assignment-1', status: 'SUCCEEDED', artifactIds: ['artifact-1'] });
    expect(plans.ingestAssignmentOutput).toHaveBeenCalledWith('user-1', 'session-1', 'assignment-1', 'child-1', expect.objectContaining({ artifacts: expect.any(Array) }));
  });

  it('turns invalid free text into a stable failed assignment', async () => {
    const { service, plans } = serviceWith();
    const result = await service.handleCollaborationEvent('user-1', 'session-1', {
      type: 'agent.completed', payload: { threadId: 'child-1', task: prompt, output: '剧本看起来不错。' },
    });
    expect(result).toMatchObject({ handled: true, status: 'FAILED', errorCode: 'PRODUCTION_ROLE_OUTPUT_NOT_JSON' });
    expect(plans.completeAssignment).toHaveBeenCalledWith('user-1', 'session-1', 'assignment-1', expect.objectContaining({
      status: 'FAILED', errorCode: 'PRODUCTION_ROLE_OUTPUT_NOT_JSON',
    }));
  });

  it('redacts role prompt and output from public session events', () => {
    const { service } = serviceWith();
    expect(service.publicEventPayload({
      type: 'agent.completed', payload: { threadId: 'child-1', task: prompt, input: { taskPrompt: prompt }, output: '{"secret":"artifact"}' },
    })).toEqual({
      threadId: 'child-1', assignmentId: 'assignment-1', task: '[UVB_ASSIGNMENT:assignment-1]',
      input: { assignmentId: 'assignment-1' }, outputCaptured: true,
    });
    expect(service.publicEventPayload({
      type: 'agent.text.delta', payload: { threadId: 'child-1', task: prompt, delta: '{"artifact":"partial"}' },
    })).toEqual({
      threadId: 'child-1', assignmentId: 'assignment-1', task: '[UVB_ASSIGNMENT:assignment-1]',
      input: { assignmentId: 'assignment-1' }, deltaCaptured: 22,
    });
  });
});
import { hashProductionValue } from '../src/agent-production/production-hash.js';
