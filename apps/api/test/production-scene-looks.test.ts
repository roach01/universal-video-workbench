import { describe, expect, it } from 'vitest';
import { assetBibleV1Schema, shotPlanV1Schema } from '@uvb/contracts';
import { resolveSceneLooks, sceneLookBibleIssues } from '../src/agent-production/production-scene-looks.js';

function setup() {
  const bible = assetBibleV1Schema.parse({
    schemaVersion: 'asset-bible.v1',
    sceneInstances: [{ id: 'rehearsal', locationId: 'hall', name: '排练', periodLabel: '下午' }, { id: 'show', locationId: 'hall', name: '正式演出', periodLabel: '晚上' }],
    characters: [{ id: 'actor', continuityKey: 'identity', name: '演员', identitySource: { sourceKind: 'USER_ASSET', sourceId: 'identity-upload', facts: ['脸部身份'] }, visualDescription: '面部与体态', needsBaseTurnaround: false }],
    costumes: [{ id: 'stage-look', continuityKey: 'stage', name: '舞台造型', characterId: 'actor', sceneIds: ['hall'], sceneInstanceIds: ['show'], designMode: 'scene-designed', description: '演出服装与妆发', source: { sourceKind: 'GENERATED_ANCHOR', sourceId: null, facts: [] }, turnaroundRequired: true }],
    locations: [{ id: 'hall-reference', continuityKey: 'room', sceneLocationId: 'hall', name: '礼堂', location: '室内', geo: '长方形', lighting: '工作灯', axis: '面向舞台' }], props: [], continuityGraph: [],
  });
  const shot = shotPlanV1Schema.parse({
    schemaVersion: 'shot-plan.v1', shotId: 's1', order: 1, editRange: { startMs: 0, endMs: 5000 }, editDurationMs: 5000,
    generationDurationMs: 5000, sourceRange: { startMs: 0, endMs: 5000 }, narrativePurpose: '正式登台', locationId: 'hall', characterIds: ['actor'],
    sceneInstanceId: 'show', characterLooks: [{ characterId: 'actor', costumeId: 'stage-look' }], continuityKeys: ['identity', 'stage', 'room'],
    firstFrameBlocking: '演员站在台侧', generationTiming: [{ range: { startMs: 0, endMs: 5000 }, action: '走到台中' }], action: '走到台中',
    camera: { mode: 'LOCKED', primaryMove: '固定', framing: '全景', axisRule: '面向舞台' }, startState: { locationId: 'hall', characterStates: [], propStates: [] },
    endState: { locationId: 'hall', characterStates: [], propStates: [] }, cameraPreview: { required: false, reason: '' },
  });
  return { bible, shot };
}

describe('scene costume selection', () => {
  it('separates two occasions at one location and resolves the selected outfit', () => {
    const { bible, shot } = setup();
    expect(sceneLookBibleIssues(bible)).toEqual([]);
    expect(resolveSceneLooks(bible, shot)).toMatchObject({ issues: [], looks: [{ character: { id: 'actor' }, costume: { id: 'stage-look' } }] });
    shot.sceneInstanceId = 'rehearsal';
    expect(resolveSceneLooks(bible, shot).issues.map(i => i.code)).toContain('PRODUCTION_SHOT_LOOK_SCENE_MISMATCH');
  });

  it('does not treat the identity upload as a newly designed costume', () => {
    const { bible } = setup();
    bible.costumes[0]!.source = bible.characters[0]!.identitySource;
    bible.costumes[0]!.turnaroundRequired = false;
    expect(sceneLookBibleIssues(bible).map(i => i.code)).toContain('PRODUCTION_LOOK_IDENTITY_ONLY');
    bible.costumes[0]!.designMode = 'preserve-source';
    expect(sceneLookBibleIssues(bible).map(i => i.code)).toContain('PRODUCTION_LOOK_RETENTION_REASON_REQUIRED');
    bible.costumes[0]!.retentionReason = '用户要求保留这套演出服';
    expect(sceneLookBibleIssues(bible)).toEqual([]);
  });

  it('reuses an explicitly identified generated look without regenerating it', () => {
    const { bible } = setup();
    bible.costumes[0]!.source = { sourceKind: 'PROJECT_ASSET', sourceId: 'existing-stage-look', facts: ['已确认同一角色的演出造型'] };
    bible.costumes[0]!.turnaroundRequired = false;
    expect(sceneLookBibleIssues(bible)).toEqual([]);
  });

  it('requires each character to select their own look and rejects conflicting continuity keys', () => {
    const { bible, shot } = setup();
    delete shot.characterLooks;
    expect(resolveSceneLooks(bible, shot).issues.map(i => i.code)).toContain('PRODUCTION_SHOT_LOOK_REQUIRED');
    shot.characterLooks = [{ characterId: 'actor', costumeId: 'missing' }];
    expect(resolveSceneLooks(bible, shot).issues.map(i => i.code)).toContain('PRODUCTION_SHOT_LOOK_CHARACTER_MISMATCH');
    shot.characterLooks[0]!.costumeId = 'stage-look';
    bible.costumes.push({ ...bible.costumes[0]!, id: 'rehearsal-look', continuityKey: 'practice', sceneInstanceIds: ['rehearsal'] });
    shot.continuityKeys.push('practice');
    expect(resolveSceneLooks(bible, shot).issues.map(i => i.code)).toContain('PRODUCTION_SHOT_LOOK_CONFLICT');
  });

  it('rejects scenes at unknown locations and unresolved look media', () => {
    const { bible } = setup();
    bible.sceneInstances![0]!.locationId = 'missing';
    bible.costumes[0]!.turnaroundRequired = false;
    expect(sceneLookBibleIssues(bible).map(i => i.code)).toEqual(expect.arrayContaining(['PRODUCTION_SCENE_LOCATION_MISSING', 'PRODUCTION_LOOK_REFERENCE_REQUIRED']));
  });

  it('leaves historical plans without the new fields compatible and does not add defaults', () => {
    const { bible, shot } = setup();
    delete bible.sceneInstances; bible.costumes = [];
    delete shot.sceneInstanceId; delete shot.characterLooks;
    const parsed = assetBibleV1Schema.parse(bible);
    expect(parsed).not.toHaveProperty('sceneInstances');
    expect(shotPlanV1Schema.parse(shot)).not.toHaveProperty('characterLooks');
    expect(sceneLookBibleIssues(parsed)).toEqual([]);
    expect(resolveSceneLooks(parsed, shot)).toEqual({ looks: [], issues: [] });
  });

  it('rejects duplicate look bindings and unknown cast members at the contract boundary', () => {
    const { shot, bible } = setup();
    expect(shotPlanV1Schema.safeParse({ ...shot, characterLooks: [shot.characterLooks![0], shot.characterLooks![0]] }).success).toBe(false);
    expect(shotPlanV1Schema.safeParse({ ...shot, characterLooks: [{ characterId: 'stranger', costumeId: 'stage-look' }] }).success).toBe(false);
    expect(assetBibleV1Schema.safeParse({ ...bible, costumes: [...bible.costumes, bible.costumes[0]] }).success).toBe(false);
  });
});
