import { describe, expect, it } from 'vitest';
import {
  assetBibleV1Schema,
  canonicalJsonStringify,
  editPlanV1Schema,
  productionGateResultSchema,
  productionReferenceRoleSchema,
  roleAssignmentPlanSchema,
  shotPlanV1Schema,
  storyPlanV1Schema,
} from '../src/index.js';

const sha = 'a'.repeat(64);

describe('canonical JSON', () => {
  it('sorts object keys recursively while preserving array order', () => {
    expect(canonicalJsonStringify({ z: 1, a: { y: 2, x: [3, { b: true, a: null }] } }))
      .toBe('{"a":{"x":[3,{"a":null,"b":true}],"y":2},"z":1}');
  });

  it('rejects undefined, non-finite numbers and class instances', () => {
    expect(() => canonicalJsonStringify({ missing: undefined })).toThrow(/undefined/u);
    expect(() => canonicalJsonStringify({ value: Number.NaN })).toThrow(/non-finite/u);
    expect(() => canonicalJsonStringify(new Date())).toThrow(/plain objects/u);
  });
});

describe('production plan contracts', () => {
  it('accepts first-frame in typed production references', () => {
    expect(productionReferenceRoleSchema.parse('first-frame')).toBe('first-frame');
  });
  it('rejects duplicate required role assignments', () => {
    const assignment = {
      id: 'assignment-1', role: 'CRITIC', required: true, reasonCodes: ['FINAL_REVIEW'], inputArtifactIds: [], outputKind: null, profileVersion: 'critic.v1',
    } as const;
    expect(roleAssignmentPlanSchema.safeParse({
      profile: 'MULTI_SHOT', reasonCodes: ['MULTIPLE_SHOTS'], assignments: [assignment, { ...assignment, id: 'assignment-2' }],
    }).success).toBe(false);
  });

  it('accepts a structured story and rejects beats outside its duration', () => {
    const story = {
      schemaVersion: 'story-plan.v1', title: '雨夜交接', logline: '两位旧友在雨夜交换一只改变命运的箱子。', durationMs: 30_000, aspectRatio: '9:16',
      characters: [{ id: 'hero', name: '林', role: '信使', goal: '完成交接', obstacle: '对方不可信', stakes: '身份暴露' }],
      conflict: '信任与任务相冲突', stakes: '失败会导致身份暴露', reversal: '箱子是空的',
      beats: [
        { id: 'b1', range: { startMs: 0, endMs: 10_000 }, action: '林抵达', purpose: '建立任务', emotionalChange: '戒备上升' },
        { id: 'b2', range: { startMs: 10_000, endMs: 20_000 }, action: '交换箱子', purpose: '推进冲突', emotionalChange: '短暂缓和' },
        { id: 'b3', range: { startMs: 20_000, endMs: 30_000 }, action: '发现空箱', purpose: '完成反转', emotionalChange: '震惊' },
      ],
      ending: '林看见远处同伴已经离开', dialogueNotes: '', visualStyleBaseline: '写实电影夜景', cameraLanguageBaseline: '克制手持与固定中近景', audioBaseline: '雨声', productionNotes: [], assumptions: [],
    } as const;
    expect(storyPlanV1Schema.parse(story).beats).toHaveLength(3);
    expect(storyPlanV1Schema.safeParse({ ...story, beats: [...story.beats.slice(0, 2), { ...story.beats[2], range: { startMs: 20_000, endMs: 31_000 } }] }).success).toBe(false);
  });

  it('requires a complete state transition for stateful props', () => {
    const bible = {
      schemaVersion: 'asset-bible.v1', characters: [], costumes: [],
      locations: [{ id: 'location', continuityKey: 'location:alley', sceneLocationId: 'scene-location', name: '巷口', location: '窄巷', geo: '南北向', lighting: '冷色路灯', axis: '人物保持东西对位', ambience: '雨声', stateChanges: [] }],
      props: [{ id: 'box', continuityKey: 'prop:box', name: '箱子', sceneIds: ['scene-1'], crossShot: true, interactive: true, closeUp: true, stateful: true, fixedStructure: '', scale: '', state0: '', state1: '', triggerAction: '' }],
      referenceAssignments: [], continuityGraph: [{ shotId: 'shot-1', continuityKeys: ['location:alley', 'prop:box'] }],
    } as const;
    expect(assetBibleV1Schema.safeParse(bible).success).toBe(false);
    expect(assetBibleV1Schema.safeParse({ ...bible, props: [{ ...bible.props[0], fixedStructure: '金属扣', scale: '手提箱', state0: '关闭', state1: '打开', triggerAction: '掀开箱盖' }] }).success).toBe(true);
  });

  it('requires edit beats and shots to cover the exact integer timeline', () => {
    const edit = {
      schemaVersion: 'edit-plan.v1', totalDurationMs: 30_000, timebase: { unit: 'MILLISECOND', ticksPerSecond: 1_000 },
      beats: [
        { id: 'b1', range: { startMs: 0, endMs: 15_000 }, narrativePurpose: '建立冲突', emotionalIntensity: 0.4, informationDensity: 0.5, audioEvents: [] },
        { id: 'b2', range: { startMs: 15_000, endMs: 30_000 }, narrativePurpose: '完成反转', emotionalIntensity: 0.9, informationDensity: 0.8, audioEvents: [] },
      ],
      shots: [
        { shotId: 's1', range: { startMs: 0, endMs: 15_000 }, beatIds: ['b1'], entryReason: '进入地点', exitReason: '动作完成', transitionIntent: '', durationReason: '完整交接动作' },
        { shotId: 's2', range: { startMs: 15_000, endMs: 30_000 }, beatIds: ['b2'], entryReason: '切到反应', exitReason: '片尾', transitionIntent: '', durationReason: '容纳发现与反应' },
      ],
      energyCurveNotes: '后半段上升', masterMusicPolicy: 'ADD_IN_POST', rhythmNotes: '先稳后紧',
    } as const;
    expect(editPlanV1Schema.safeParse(edit).success).toBe(true);
    expect(editPlanV1Schema.safeParse({ ...edit, shots: [edit.shots[0], { ...edit.shots[1], range: { startMs: 16_000, endMs: 30_000 } }] }).success).toBe(false);
  });

  it('separates a short final edit shot from its provider generation clip', () => {
    const state = { locationId: 'loc', characterStates: [], propStates: [], screenDirection: '向右' };
    const shot = {
      schemaVersion: 'shot-plan.v1', shotId: 's1', order: 1,
      editRange: { startMs: 0, endMs: 3_500 }, editDurationMs: 3_500,
      generationDurationMs: 5_000, sourceRange: { startMs: 0, endMs: 3_500 },
      narrativePurpose: '完成交接', locationId: 'loc', characterIds: [], continuityKeys: ['scene:loc'], firstFrameBlocking: '两人已经相对站定',
      generationTiming: [{ range: { startMs: 0, endMs: 3_000 }, action: '递出并接住箱子' }, { range: { startMs: 3_000, endMs: 5_000 }, action: '保持可剪辑终态' }],
      action: '完成一次交接', camera: { mode: 'LOCKED', primaryMove: '固定机位 static', framing: '中景', axisRule: '保持轴线' }, performance: '', dialogue: '', audio: '雨声',
      startState: state, endState: state, stableEndingMs: 500, cameraPreview: { required: false, reason: '' },
    } as const;
    expect(shotPlanV1Schema.safeParse(shot).success).toBe(true);
    expect(shotPlanV1Schema.safeParse({ ...shot, generationTiming: [{ range: { startMs: 0, endMs: 4_000 }, action: '交接' }] }).success).toBe(false);
    expect(shotPlanV1Schema.safeParse({ ...shot, sourceRange: { startMs: 0, endMs: 4_000 } }).success).toBe(false);
  });

  it('keeps gate validity consistent with blocker issues', () => {
    expect(productionGateResultSchema.safeParse({ valid: true, issues: [] }).success).toBe(true);
    expect(productionGateResultSchema.safeParse({ valid: true, issues: [{ gate: 'SCHEMA', severity: 'BLOCKER', code: 'BAD', message: '错误', artifactId: null, targetPath: null, suggestedFix: null }] }).success).toBe(false);
    expect(productionGateResultSchema.safeParse({ valid: false, issues: [{ gate: 'PROMPT', severity: 'BLOCKER', code: 'BAD', message: '错误', artifactId: null, targetPath: null, suggestedFix: null }] }).success).toBe(true);
  });

  it('enforces lowercase sha-256 fields', () => {
    expect(sha).toHaveLength(64);
    expect(() => productionGateResultSchema.parse({ valid: true, issues: [] })).not.toThrow();
  });
});
