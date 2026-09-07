import { describe, expect, it } from 'vitest';
import {
  canvasGraphSchema,
  type PlanApproval,
  type ProductionArtifactV1,
  type ProductionPlanV1,
  type ReviewReport,
} from '@uvb/contracts';
import { ProductionCapabilityRegistry } from '../production-capability.registry.js';
import { hashProductionValue } from '../production-hash.js';
import { ProductionGateEngine, type ProductionGateAssignment } from '../gates/production-gate.engine.js';
import { ProductionPlanCompiler } from './production-plan.compiler.js';

const hash = (value: string) => hashProductionValue(value);
const createdAt = '2026-09-04T00:00:00.000Z';

function envelope<T extends ProductionArtifactV1>(artifact: Omit<T, 'contentHash'>): T {
  return { ...artifact, contentHash: hashProductionValue(artifact.content) } as T;
}

function fixture() {
  const graph = canvasGraphSchema.parse({ nodes: [], edges: [], groups: [], viewport: { x: 0, y: 0, zoom: 1 } });
  const common = {
    planId: 'plan-ready', sessionId: 'session-1', artifactVersion: 1,
    status: 'ACCEPTED' as const, acceptedAt: createdAt, invalidatedAt: null, invalidationReason: null,
    createdAt, basedOn: [],
  };
  const story = envelope<Extract<ProductionArtifactV1, { kind: 'STORY' }>>({
    ...common, id: 'story-1', kind: 'STORY', schemaVersion: 'story-plan.v1', authorRole: 'STORY_EDITOR', authorThreadId: 'story-thread',
    content: {
      schemaVersion: 'story-plan.v1', title: '雨夜递信', logline: '信使在雨夜把关键证据交给同伴。', durationMs: 5_000, aspectRatio: '16:9',
      characters: [{ id: 'char-1', name: '信使', role: '主角', goal: '递交证据', obstacle: '暴雨', stakes: '证据可能丢失' }],
      conflict: '必须穿过暴雨', stakes: '行动失败', reversal: '同伴主动现身',
      beats: [
        { id: 'beat-1', range: { startMs: 0, endMs: 1_500 }, action: '信使抵达', purpose: '建立目标', emotionalChange: '紧张' },
        { id: 'beat-2', range: { startMs: 1_500, endMs: 3_500 }, action: '递出信封', purpose: '完成动作', emotionalChange: '决断' },
        { id: 'beat-3', range: { startMs: 3_500, endMs: 5_000 }, action: '两人确认', purpose: '收束', emotionalChange: '释然' },
      ],
      ending: '同伴接过信封', dialogueNotes: '', visualStyleBaseline: '电影感雨夜', cameraLanguageBaseline: '克制推进', audioBaseline: '雨声', productionNotes: [], assumptions: [],
    },
  });
  const bible = envelope<Extract<ProductionArtifactV1, { kind: 'ASSET_BIBLE' }>>({
    ...common, id: 'bible-1', kind: 'ASSET_BIBLE', schemaVersion: 'asset-bible.v1', authorRole: 'CONTINUITY_DESIGNER', authorThreadId: 'asset-thread',
    content: {
      schemaVersion: 'asset-bible.v1',
      characters: [{ id: 'char-1', continuityKey: 'char-key', name: '信使', identitySource: { sourceKind: 'GENERATED_ANCHOR', sourceId: null, facts: [] }, visualDescription: '短发、深色雨衣', behaviorProfile: '', voiceProfile: '', needsBaseTurnaround: true }],
      costumes: [],
      locations: [{ id: 'loc-asset-1', continuityKey: 'loc-key', sceneLocationId: 'loc-1', name: '雨巷', location: '狭窄旧巷', geo: '纵深巷道', lighting: '冷色路灯', axis: '沿巷道轴线', ambience: '持续雨声', stateChanges: [] }],
      props: [], referenceAssignments: [], continuityGraph: [{ shotId: 'shot-1', continuityKeys: ['char-key', 'loc-key'] }],
    },
  });
  const edit = envelope<Extract<ProductionArtifactV1, { kind: 'EDIT_PLAN' }>>({
    ...common, id: 'edit-1', kind: 'EDIT_PLAN', schemaVersion: 'edit-plan.v1', authorRole: 'EDITOR', authorThreadId: 'edit-thread',
    content: {
      schemaVersion: 'edit-plan.v1', totalDurationMs: 5_000, timebase: { unit: 'MILLISECOND', ticksPerSecond: 1_000 },
      beats: [{ id: 'edit-beat-1', range: { startMs: 0, endMs: 5_000 }, narrativePurpose: '完成递信', emotionalIntensity: 0.8, informationDensity: 0.7, audioEvents: ['雨声'] }],
      shots: [{ shotId: 'shot-1', range: { startMs: 0, endMs: 5_000 }, beatIds: ['edit-beat-1'], entryReason: '直接入戏', exitReason: '动作完成', transitionIntent: '', durationReason: '单动作镜头' }],
      energyCurveNotes: '先紧后松', masterMusicPolicy: 'ADD_IN_POST', rhythmNotes: '五秒完成单一递交动作',
    },
  });
  const shot = envelope<Extract<ProductionArtifactV1, { kind: 'SHOT_PLAN' }>>({
    ...common, id: 'shot-artifact-1', kind: 'SHOT_PLAN', schemaVersion: 'shot-plan.v1', authorRole: 'CINEMATOGRAPHER', authorThreadId: 'shot-thread',
    content: {
      schemaVersion: 'shot-plan.v1', shotId: 'shot-1', order: 1,
      editRange: { startMs: 0, endMs: 5_000 }, editDurationMs: 5_000,
      generationDurationMs: 5_000, sourceRange: { startMs: 0, endMs: 5_000 },
      narrativePurpose: '信使完成递交', locationId: 'loc-1', characterIds: ['char-1'], continuityKeys: ['char-key', 'loc-key'],
      firstFrameBlocking: '信使站在画面左侧，信封已经握在右手', generationTiming: [
        { range: { startMs: 0, endMs: 2_000 }, action: '信使抬手' },
        { range: { startMs: 2_000, endMs: 4_500 }, action: '同伴接过信封' },
        { range: { startMs: 4_500, endMs: 5_000 }, action: '保持交接终态' },
      ],
      action: '递出并交接信封', camera: { mode: 'MOVE', primaryMove: '缓慢推近', framing: '中近景', axisRule: '保持巷道轴线' },
      performance: '克制紧张', dialogue: '', audio: '雨声与衣料声',
      startState: { locationId: 'loc-1', characterStates: [{ characterId: 'char-1', state: '握住信封' }], propStates: [], screenDirection: '左到右' },
      endState: { locationId: 'loc-1', characterStates: [{ characterId: 'char-1', state: '完成交接' }], propStates: [], screenDirection: '左到右' },
      stableEndingMs: 500, cameraPreview: { required: false, reason: '' },
    },
  });
  const imagePrompt = envelope<Extract<ProductionArtifactV1, { kind: 'PROMPT_PACKAGE' }>>({
    ...common, id: 'prompt-image-1', kind: 'PROMPT_PACKAGE', schemaVersion: 'prompt-package.v1', authorRole: 'PROMPT_AUTHOR', authorThreadId: 'prompt-thread',
    content: {
      schemaVersion: 'prompt-package.image.v1', mediaType: 'IMAGE', shotId: 'shot-1', nodeStableKey: 'shot:shot-1:keyframe', providerConfigId: 'image-provider-1', modelId: 'gpt-image-2',
      purpose: '镜头关键帧', scene: '冷色雨巷', subjects: '信使与同伴', details: '雨衣与信封', composition: '中近景双人构图', camera: '50mm 平视', lighting: '冷色路灯', color: '蓝灰色',
      constraints: ['无文字', '无水印', '人物身份一致'], references: [], size: '16:9', resolution: '2k', generationCount: 1, authoredPrompt: '交接前一刻的静态关键画面。',
    },
  });
  const videoPrompt = envelope<Extract<ProductionArtifactV1, { kind: 'PROMPT_PACKAGE' }>>({
    ...common, id: 'prompt-video-1', kind: 'PROMPT_PACKAGE', schemaVersion: 'prompt-package.v1', authorRole: 'PROMPT_AUTHOR', authorThreadId: 'prompt-thread',
    content: {
      schemaVersion: 'prompt-package.video.v1', mediaType: 'VIDEO', shotId: 'shot-1', nodeStableKey: 'shot:shot-1:video', provider: 'autodl', modelId: 'minimax_h3_lightx2v_v5',
      aspectRatio: '16:9', resolution: '768p', generationDurationMs: 5_000, generationCount: 1,
      references: [{ sourceKind: 'CANVAS_NODE', sourceId: 'shot:shot-1:keyframe', role: 'keyframe', continuityKey: null, description: '本镜关键画面', targetToken: 'compiler-owned' }],
      sections: {
        subject_definitions: 'The courier and partner keep stable identities.', summary: 'A courier hands over an envelope in the rain.',
        retention_analysis: 'Preserve identity and scene geometry.', detailed_description: 'At 0s the courier already holds the envelope. From 0-2s the hand rises; from 2-4.5s the partner takes it; from 4.5-5s hold the final state.',
        overall_soundscape: 'Rain and subtle cloth movement.', non_diegetic_music: 'N/A, master music is added in post.',
      },
      authoredPrompt: 'Authored H3 semantics without provider slot numbering.',
    },
  });
  const artifacts = [story, bible, edit, shot, imagePrompt, videoPrompt] satisfies ProductionArtifactV1[];
  const candidate = {
    schemaVersion: 'production-plan.v1' as const, id: 'plan-ready', revision: 2, sessionId: 'session-1', projectId: 'project-1', canvasId: 'canvas-1', state: 'READY_TO_COMMIT' as const,
    request: { originalPrompt: '直接制作一个 5 秒雨夜递信短片，16:9，使用 AutoDL', userDirectiveHash: hash('request'), referencedNodeIds: [], targetDurationMs: 5_000, aspectRatio: '16:9' as const, requestedProvider: 'autodl' as const },
    baseline: { canvasRevision: 0, settingsRevision: 0, graphHash: hashProductionValue(graph), capabilityRevision: new ProductionCapabilityRegistry().revision() },
    routing: { profile: 'MULTI_SHOT' as const, assignments: [], reasonCodes: ['VIDEO_PRODUCTION'] },
    artifacts: { storyId: story.id, assetBibleId: bible.id, editPlanId: edit.id, shotPlanIds: [shot.id], promptPackageIds: [imagePrompt.id, videoPrompt.id] },
    approvalIds: [], reviewIds: [], issueDispositions: [],
  };
  const plan = { ...candidate, planHash: hashProductionValue(candidate) } satisfies ProductionPlanV1;
  return { graph, artifacts, plan };
}

function gateFixture() {
  const source = fixture();
  const artifacts = source.artifacts.map((artifact) => artifact.kind === 'PROMPT_PACKAGE'
    ? { ...artifact, assignmentId: 'assignment-prompt' }
    : artifact) as ProductionArtifactV1[];
  const reviews = artifacts.map((artifact, index) => ({
    id: `review-${index + 1}`,
    planId: 'plan-ready',
    targetArtifactId: artifact.id,
    targetContentHash: artifact.contentHash,
    reviewType: artifact.kind === 'STORY' ? 'STORY'
      : artifact.kind === 'ASSET_BIBLE' ? 'ASSET'
        : artifact.kind === 'EDIT_PLAN' ? 'EDIT'
          : artifact.kind === 'SHOT_PLAN' ? 'SHOT' : 'PROMPT',
    reviewerRole: 'CRITIC',
    reviewerThreadId: 'critic-thread',
    verdict: 'PASS',
    issues: [],
    createdAt,
  })) satisfies ReviewReport[];
  const routing = {
    profile: 'MULTI_SHOT' as const,
    assignments: [
      { id: 'route-prompt', role: 'PROMPT_AUTHOR' as const, required: true, reasonCodes: ['GENERATION_REQUIRED'], inputArtifactIds: [], outputKind: 'PROMPT_PACKAGE' as const, profileVersion: 'prompt-author.v2' },
      { id: 'route-critic', role: 'CRITIC' as const, required: true, reasonCodes: ['QUALITY_GATE'], inputArtifactIds: [], outputKind: null, profileVersion: 'independent-critic.v1' },
    ],
    reasonCodes: ['VIDEO_PRODUCTION'],
  };
  const { planHash: _planHash, ...basePlan } = source.plan;
  const candidate = { ...basePlan, routing, reviewIds: reviews.map((review) => review.id) };
  const plan = { ...candidate, planHash: hashProductionValue(candidate) } satisfies ProductionPlanV1;
  const assignments: ProductionGateAssignment[] = [
    { id: 'assignment-prompt', planId: 'plan-ready', role: 'PROMPT_AUTHOR', required: true, status: 'SUCCEEDED', childThreadId: 'prompt-thread', outputKind: 'PROMPT_PACKAGE' },
    { id: 'assignment-critic', planId: 'plan-ready', role: 'CRITIC', required: true, status: 'SUCCEEDED', childThreadId: 'critic-thread', outputKind: null },
  ];
  const approvals: PlanApproval[] = [];
  const capabilities = new ProductionCapabilityRegistry().list();
  const compiled = new ProductionPlanCompiler().compile({ plan, graph: source.graph, artifacts, capabilities });
  return { ...source, plan, artifacts, reviews, approvals, assignments, capabilities, compiled };
}

describe('ProductionPlanCompiler', () => {
  it('compiles the same typed plan to one deterministic production graph', () => {
    const compiler = new ProductionPlanCompiler();
    const capabilities = new ProductionCapabilityRegistry().list();
    const input = {
      ...fixture(), capabilities,
      projectContext: { visualStyle: '电影感雨夜', cameraLanguage: '克制推进', audioBaseline: '雨声', qualityRules: '身份与道具连续', negativePrompt: '文字、水印', characters: [] },
      sceneContext: { location: '', geo: '', lighting: '', axis: '', ambience: '', characterIds: [], locations: [{ id: 'loc-1', name: '雨巷', location: '狭窄旧巷', geo: '纵深巷道', lighting: '冷色路灯', axis: '沿巷道轴线', ambience: '持续雨声', characterIds: ['char-1'] }], defaultLocationId: 'loc-1' },
    };
    const first = compiler.compile(input);
    const second = compiler.compile(input);

    expect(second).toEqual(first);
    expect(first.mutation.compileHash).toBe('64e681998194927e9af8ab61e046287bc5da2ba714a9ad0feea18e698a69f96a');
    expect(first.mutation.summary).toMatchObject({ createNodes: 5, updateNodes: 0, deleteNodes: 0, shotCount: 1, totalDurationMs: 5_000, destructive: false });
    expect(first.mutation.summary.timeline).toEqual([{
      shotId: 'shot-1', editStartMs: 0, editEndMs: 5_000, editDurationMs: 5_000,
      generationDurationMs: 5_000, sourceStartMs: 0, sourceEndMs: 5_000,
    }]);
    expect(first.graph.nodes.filter((node) => node.type === 'input.text')).toHaveLength(1);
    expect(first.graph.nodes.filter((node) => node.type === 'generate.image').map((node) => node.config.productionRole).sort()).toEqual([
      'character.turnaround', 'scene.anchor', 'shot.keyframe',
    ]);
    const video = first.graph.nodes.find((node) => node.type === 'generate.video' && node.config.productionRole === 'shot.video');
    if (!video || video.type !== 'generate.video') throw new Error('missing compiled shot video');
    expect(video.config.editMapping).toEqual({ timelineStartMs: 0, timelineEndMs: 5_000, sourceStartMs: 0, sourceEndMs: 5_000 });
    expect(video.config.prompt).toContain('subject_definitions:');
    expect(video.config.prompt).toContain('<Picture 3>');
    expect(video.config.prompt).not.toMatch(/first-frame timing guarantee|<Picture 3>.*0\.00/iu);
    expect(video.config.content?.mentions).toHaveLength(3);
    expect(video.config.content?.html).toContain('data-type="mention"');
    expect(first.graph.edges.filter((edge) => edge.target === video.id).map((edge) => edge.referenceRole)).toEqual(['subject', 'scene', 'keyframe']);
  });

  it('reuses stable node ids instead of duplicating production nodes', () => {
    const compiler = new ProductionPlanCompiler();
    const capabilities = new ProductionCapabilityRegistry().list();
    const source = fixture();
    const first = compiler.compile({ ...source, capabilities });
    const second = compiler.compile({ ...source, graph: first.graph, capabilities });
    expect(second.mutation.summary.createNodes).toBe(0);
    expect(Object.values(second.mutation.stableKeyMap).sort()).toEqual(Object.values(first.mutation.stableKeyMap).sort());
    expect(second.graph.nodes).toHaveLength(first.graph.nodes.length);
  });

  it('preserves a typed first-frame video reference as an image slot', () => {
    const source = fixture();
    const upstream = canvasGraphSchema.parse({
      ...source.graph,
      nodes: [...source.graph.nodes, {
        id: 'upstream-video', type: 'generate.video', name: '上一镜', position: { x: 0, y: 0 },
        config: { provider: 'autodl', prompt: '上一镜' },
      }],
    });
    const artifacts = source.artifacts.map((artifact) => {
      if (artifact.kind !== 'PROMPT_PACKAGE' || artifact.content.mediaType !== 'VIDEO') return artifact;
      const content = {
        ...artifact.content,
        references: [...artifact.content.references, {
          sourceKind: 'CANVAS_NODE' as const, sourceId: 'upstream-video', role: 'first-frame' as const,
          continuityKey: null, description: '上一镜最终帧',
        }],
      };
      return { ...artifact, content, contentHash: hashProductionValue(content) };
    });
    const compiled = new ProductionPlanCompiler().compile({
      plan: source.plan,
      graph: upstream,
      artifacts,
      capabilities: new ProductionCapabilityRegistry().list(),
    });
    const video = compiled.graph.nodes.find((node) => node.type === 'generate.video' && node.config.productionRole === 'shot.video');
    if (!video || video.type !== 'generate.video') throw new Error('missing compiled shot video');
    expect(compiled.graph.edges).toContainEqual(expect.objectContaining({ source: 'upstream-video', target: video.id, referenceRole: 'first-frame' }));
    expect(video.config.prompt).toMatch(/\{\{node:upstream-video\}\} <Picture \d+> is a first-frame/iu);
  });

  it('keeps shot keyframe prompts attached to shots when they reference generated anchors', () => {
    const compiler = new ProductionPlanCompiler();
    const source = fixture();
    const artifacts = source.artifacts.map((artifact) => {
      if (artifact.kind !== 'PROMPT_PACKAGE' || artifact.content.mediaType !== 'IMAGE') return artifact;
      const content = {
        ...artifact.content,
        references: [
          { sourceKind: 'CANVAS_NODE' as const, sourceId: 'asset:character:char-key', role: 'subject' as const, continuityKey: 'char-key', description: '信使身份锚点' },
          { sourceKind: 'CANVAS_NODE' as const, sourceId: 'asset:location:loc-key', role: 'scene' as const, continuityKey: 'loc-key', description: '雨巷场景锚点' },
        ],
      };
      return { ...artifact, content, contentHash: hashProductionValue(content) };
    }) as ProductionArtifactV1[];

    const compiled = compiler.compile({ ...source, artifacts, capabilities: new ProductionCapabilityRegistry().list() });
    const characterAnchor = compiled.graph.nodes.find((node) => node.type === 'generate.image' && node.config.productionRole === 'character.turnaround');
    const keyframe = compiled.graph.nodes.find((node) => node.type === 'generate.image' && node.config.productionRole === 'shot.keyframe');
    if (!characterAnchor || characterAnchor.type !== 'generate.image' || !keyframe || keyframe.type !== 'generate.image') {
      throw new Error('missing compiled image nodes');
    }
    expect(characterAnchor.config.prompt).toContain('制作正面、侧面、背面三视图');
    expect(characterAnchor.config.prompt).not.toContain('交接前一刻的静态关键画面');
    expect(keyframe.config.prompt).toContain('交接前一刻的静态关键画面');
    expect(keyframe.config.content?.mentions).toHaveLength(2);
  });
});

describe('ProductionGateEngine', () => {
  it('accepts a fully reviewed deterministic compilation', () => {
    const source = gateFixture();
    const result = new ProductionGateEngine().evaluate({
      ...source,
      canvasRevision: 0,
      settingsRevision: 0,
      capabilityRevision: new ProductionCapabilityRegistry().revision(),
    });

    expect(result).toEqual({ valid: true, issues: [] });
  });

  it('rejects dangling scene ids and logical continuity keys disguised as media references', () => {
    const source = gateFixture();
    const artifacts = source.artifacts.map((artifact) => {
      if (artifact.kind === 'ASSET_BIBLE') {
        const content = {
          ...artifact.content,
          costumes: [{
            id: 'costume-1', continuityKey: 'costume-key', characterId: 'char-1', sceneIds: ['scene-missing'],
            description: '深色雨衣', carriedItems: [], source: { sourceKind: 'GENERATED_ANCHOR' as const, sourceId: null, facts: [] }, turnaroundRequired: false,
          }],
          props: [{
            id: 'prop-1', continuityKey: 'prop-key', name: '信封', sceneIds: ['scene-missing'], crossShot: false,
            interactive: false, closeUp: false, stateful: false, fixedStructure: '', scale: '', state0: '', state1: '', triggerAction: '',
          }],
          referenceAssignments: [{
            sourceKind: 'ASSET' as const,
            sourceId: 'char-key',
            role: 'subject' as const,
            continuityKey: 'char-key',
            description: '连续性键不是真实素材',
          }],
        };
        return { ...artifact, content, contentHash: hashProductionValue(content) };
      }
      if (artifact.kind === 'SHOT_PLAN') {
        const content = {
          ...artifact.content,
          locationId: 'loc-asset-1',
          startState: { ...artifact.content.startState, locationId: 'loc-asset-1' },
          endState: { ...artifact.content.endState, locationId: 'loc-asset-1' },
        };
        return { ...artifact, content, contentHash: hashProductionValue(content) };
      }
      if (artifact.kind === 'PROMPT_PACKAGE' && artifact.content.mediaType === 'VIDEO') {
        const content = {
          ...artifact.content,
          references: [
            { sourceKind: 'ASSET' as const, sourceId: 'char-key', role: 'subject' as const, continuityKey: 'char-key', description: '逻辑身份键，不是真实素材' },
            { sourceKind: 'ARTIFACT' as const, sourceId: 'shot:shot-1:keyframe', role: 'keyframe' as const, continuityKey: null, description: '错误地把计划节点当 Artifact' },
          ],
        };
        return { ...artifact, content, contentHash: hashProductionValue(content) };
      }
      return artifact;
    }) as ProductionArtifactV1[];
    const { compiled: _compiled, ...withoutCompiled } = source;
    const result = new ProductionGateEngine().evaluate({
      ...withoutCompiled,
      artifacts,
      canvasRevision: 0,
      settingsRevision: 0,
      capabilityRevision: new ProductionCapabilityRegistry().revision(),
    });
    const codes = new Set(result.issues.map((issue) => issue.code));

    expect(codes).toContain('PRODUCTION_COSTUME_SCENE_MISSING');
    expect(codes).toContain('PRODUCTION_PROP_SCENE_MISSING');
    expect(codes).toContain('PRODUCTION_LOCATION_MISSING');
    expect(codes).toContain('PRODUCTION_LOGICAL_REFERENCE_IS_NOT_MEDIA');
    expect(codes).toContain('PRODUCTION_REFERENCE_ARTIFACT_MISSING');
    expect(result.issues.some((issue) => issue.targetPath === 'content.referenceAssignments[0].sourceId')).toBe(true);
    expect(result.issues.filter((issue) => issue.code === 'PRODUCTION_LOCATION_MISSING')).toHaveLength(3);
    expect(result.issues.find((issue) => issue.code === 'PRODUCTION_LOCATION_MISSING')?.suggestedFix).toContain('sceneLocationId');
  });

  it('rejects spoofed role completion, stale baselines and non-replayable output', () => {
    const source = gateFixture();
    const artifacts = source.artifacts.map((artifact) => artifact.kind === 'PROMPT_PACKAGE'
      ? { ...artifact, assignmentId: 'some-other-assignment' }
      : artifact) as ProductionArtifactV1[];
    const compiled = {
      ...source.compiled,
      mutation: { ...source.compiled.mutation, operations: [] },
    };
    const result = new ProductionGateEngine().evaluate({
      ...source,
      artifacts,
      compiled,
      canvasRevision: 1,
      settingsRevision: 1,
      capabilityRevision: 'stale-capability-revision',
    });
    const codes = result.issues.map((issue) => issue.code);

    expect(result.valid).toBe(false);
    expect(codes).toEqual(expect.arrayContaining([
      'PRODUCTION_REQUIRED_ROLE_INCOMPLETE',
      'PRODUCTION_STALE_CANVAS_REVISION',
      'PRODUCTION_STALE_SETTINGS_REVISION',
      'PRODUCTION_CAPABILITY_REVISION_STALE',
      'PRODUCTION_COMPILE_REPLAY_MISMATCH',
    ]));
  });

  it('counts the compiler-resolved image inputs against provider limits', () => {
    const source = gateFixture();
    const capabilities = source.capabilities.map((capability) => capability.provider === 'autodl'
      && capability.modelId === 'minimax_h3_lightx2v_v5'
      ? { ...capability, maxImages: 1 }
      : capability);
    const result = new ProductionGateEngine().evaluate({
      ...source,
      capabilities,
      canvasRevision: 0,
      settingsRevision: 0,
      capabilityRevision: new ProductionCapabilityRegistry().revision(),
    });

    expect(result.issues).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'PRODUCTION_PROVIDER_IMAGE_LIMIT', gate: 'PROVIDER' }),
    ]));
  });

  it('rejects a video prompt that uses the final edit length as the provider generation length', () => {
    const source = gateFixture();
    const artifacts = source.artifacts.map((artifact) => {
      if (artifact.kind !== 'PROMPT_PACKAGE' || artifact.content.mediaType !== 'VIDEO') return artifact;
      const content = { ...artifact.content, generationDurationMs: 6_000 };
      return { ...artifact, content, contentHash: hashProductionValue(content) };
    }) as ProductionArtifactV1[];
    const result = new ProductionGateEngine().evaluate({
      ...source,
      artifacts,
      canvasRevision: 0,
      settingsRevision: 0,
      capabilityRevision: new ProductionCapabilityRegistry().revision(),
    });

    expect(result.issues).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'PRODUCTION_PROMPT_GENERATION_DURATION_MISMATCH', gate: 'TEMPORAL' }),
    ]));
  });

  it('rejects child-authored node bindings before compilation', () => {
    const source = gateFixture();
    const artifacts = source.artifacts.map((artifact) => {
      if (artifact.kind !== 'PROMPT_PACKAGE' || artifact.content.mediaType !== 'VIDEO') return artifact;
      const content = { ...artifact.content, sections: { ...artifact.content.sections, summary: '{{node:fake}} precompiled binding' } };
      return { ...artifact, content, contentHash: hashProductionValue(content) };
    }) as ProductionArtifactV1[];
    const result = new ProductionGateEngine().evaluate({
      ...source,
      artifacts,
      canvasRevision: 0,
      settingsRevision: 0,
      capabilityRevision: new ProductionCapabilityRegistry().revision(),
    });

    expect(result.issues).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'PRODUCTION_PROMPT_BINDING_PRECOMPILED', gate: 'PROMPT' }),
    ]));
  });

  it('requires the asset continuity graph to cover exact edit shot ids once', () => {
    const source = gateFixture();
    const artifacts = source.artifacts.map((artifact) => {
      if (artifact.kind !== 'ASSET_BIBLE') return artifact;
      const content = {
        ...artifact.content,
        continuityGraph: [
          { shotId: 'shot-short-name', continuityKeys: ['char-key', 'loc-key'] },
          { shotId: 'shot-short-name', continuityKeys: ['char-key', 'loc-key'] },
        ],
      };
      return { ...artifact, content, contentHash: hashProductionValue(content) };
    }) as ProductionArtifactV1[];
    const result = new ProductionGateEngine().evaluate({
      ...source,
      artifacts,
      canvasRevision: 0,
      settingsRevision: 0,
      capabilityRevision: new ProductionCapabilityRegistry().revision(),
    });

    expect(result.issues).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'PRODUCTION_CONTINUITY_GRAPH_SHOT_UNKNOWN', gate: 'CONTINUITY' }),
      expect.objectContaining({ code: 'PRODUCTION_CONTINUITY_GRAPH_SHOT_DUPLICATE', gate: 'CONTINUITY' }),
      expect.objectContaining({ code: 'PRODUCTION_CONTINUITY_GRAPH_SHOT_MISSING', gate: 'CONTINUITY' }),
    ]));
  });
});
