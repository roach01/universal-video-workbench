import { describe, expect, it, vi } from 'vitest';
import { ProductionCapabilityRegistry } from '../src/agent-production/production-capability.registry.js';
import { ProductionOrchestrationService } from '../src/agent-production/production-orchestration.service.js';
import { ProductionRoleProfileRegistry } from '../src/agent-production/roles/role-profile.registry.js';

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
        { id: 'edit-1', kind: 'EDIT_PLAN', status: 'ACCEPTED', content: {}, contentHash: 'd'.repeat(64) },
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
    expect(result.taskPrompt).toContain('完全一致');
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
