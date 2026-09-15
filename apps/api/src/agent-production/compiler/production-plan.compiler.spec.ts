import { describe, expect, it } from 'vitest';
import {
  canvasGraphSchema,
  canvasNodeSchema,
  applyCanvasOperationBatch,
  type PlanApproval,
  type ProductionArtifactV1,
  type ProductionPlanV1,
  type ReviewReport,
} from '@uvb/contracts';
import { ProductionCapabilityRegistry } from '../production-capability.registry.js';
import { hashProductionValue } from '../production-hash.js';
import { serializeImagePrompt } from '../image-prompt.js';
import { ProductionGateEngine, type ProductionGateAssignment } from '../gates/production-gate.engine.js';
import { ProductionPlanCompiler } from './production-plan.compiler.js';
import { projectProductionVideoSlots } from '../production-video-projection.js';

const hash = (value: string) => hashProductionValue(value);
const createdAt = '2026-09-04T00:00:00.000Z';

function sceneLookFixture() {
  const source = fixture();
  const bible = source.artifacts.find(a => a.kind === 'ASSET_BIBLE')!;
  const shot = source.artifacts.find(a => a.kind === 'SHOT_PLAN')!;
  const video = source.artifacts.find(a => a.kind === 'PROMPT_PACKAGE' && a.content.mediaType === 'VIDEO')!;
  if (bible.kind !== 'ASSET_BIBLE' || shot.kind !== 'SHOT_PLAN' || video.kind !== 'PROMPT_PACKAGE' || video.content.mediaType !== 'VIDEO') throw new Error('fixture');
  bible.content.sceneInstances = [{ id: 'past', locationId: 'loc-1', name: '排练', periodLabel: '十一年前' }, { id: 'now', locationId: 'loc-1', name: '重逢演出', periodLabel: '现在' }];
  bible.content.characters[0]!.identitySource = { sourceKind: 'USER_ASSET', sourceId: 'identity-upload', facts: ['演员五官与体态'] };
  bible.content.characters[0]!.needsBaseTurnaround = false;
  bible.content.costumes = ['past', 'now'].map(period => ({
    id: `look-${period}`, name: `${period}造型`, continuityKey: `look-${period}`, characterId: 'char-1', designMode: 'scene-designed',
    eraLabel: period, sceneIds: ['loc-1'], sceneInstanceIds: [period], description: period === 'now' ? '深蓝舞台外套与成熟妆发' : '浅色排练服', carriedItems: [],
    source: { sourceKind: 'GENERATED_ANCHOR', sourceId: null, facts: [] }, turnaroundRequired: true,
  }));
  shot.content.sceneInstanceId = 'now'; shot.content.characterLooks = [{ characterId: 'char-1', costumeId: 'look-now' }];
  shot.content.continuityKeys = ['char-key', 'loc-key', 'look-now'];
  shot.content.mv = { takeId: 'shot-1', section: '', mode: 'story', storyTime: '现在', event: '走到台前', audienceInformation: '人物回来演出', startState: '', endState: '', transition: 'cut', lyrics: '' };
  shot.content.keyframe = { required: false, reason: '' };
  video.content.references = [{ sourceKind: 'CANVAS_NODE', sourceId: 'asset:location:loc-key', role: 'scene', continuityKey: 'loc-key', description: '场景' }];
  video.content.sections.detailed_description = '[Shot 1] From 0-5s, the performer walks to the stage.';
  source.artifacts = source.artifacts.filter(a => a.id !== 'prompt-image-1');
  source.plan.artifacts.promptPackageIds = [video.id];
  return { ...source, bible, shot, video, capabilities: new ProductionCapabilityRegistry().list() };
}

describe('scene look compilation', () => {
  it.each(['story', 'performance'] as const)('binds the selected scene look for %s without using the upload as wardrobe', mode => {
    const source = sceneLookFixture();
    source.shot.content.mv!.mode = mode;
    if (mode === 'performance') source.shot.content.audioSlice = { assetId: 'song', startMs: 0, endMs: 5000 };
    const result = new ProductionPlanCompiler().compile(source);
    const video = result.graph.nodes.find(n => n.type === 'generate.video')!;
    const identity = result.graph.nodes.find(n => n.type === 'asset.reference' && n.config.assetIds.includes('identity-upload'))!;
    const selectedLook = result.graph.nodes.find(n => n.name === '造型锚点 · 信使 · now造型')!;
    const oldLook = result.graph.nodes.find(n => n.name === '造型锚点 · 信使 · past造型');
    expect(result.graph.edges.some(e => e.source === identity.id && e.target === selectedLook.id)).toBe(true);
    expect(result.graph.edges.some(e => e.source === selectedLook.id && e.target === video.id && e.referenceRole === 'subject')).toBe(true);
    expect(result.graph.edges.some(e => e.source === identity.id && e.target === video.id)).toBe(false);
    expect(result.graph.edges.some(e => e.source === oldLook?.id && e.target === video.id)).toBe(false);
    expect(selectedLook.type === 'generate.image' && selectedLook.config.prompt).toContain('正面、侧面、背面');
    expect(selectedLook.type === 'generate.image' && selectedLook.config.prompt).toContain('不沿用原图服装');
    expect(video.type === 'generate.video' && video.config.prompt).toContain('selected scene look');
  });

  it('also binds every selected look into a generated keyframe', () => {
    const source = sceneLookFixture();
    source.shot.content.keyframe = { required: true, reason: '构图连续性' };
    const result = new ProductionPlanCompiler().compile(source);
    const keyframe = result.graph.nodes.find(n => n.type === 'generate.image' && n.config.productionRole === 'shot.keyframe')!;
    const look = result.graph.nodes.find(n => n.name === '造型锚点 · 信使 · now造型')!;
    expect(result.graph.edges.some(e => e.source === look.id && e.target === keyframe.id)).toBe(true);
  });

  it('preserves identity-only and look duties in authored keyframe image prompts', () => {
    const source = sceneLookFixture();
    source.shot.content.keyframe = { required: true, reason: '构图连续性' };
    const image = fixture().artifacts.find(a => a.id === 'prompt-image-1')!;
    if (image.kind !== 'PROMPT_PACKAGE' || image.content.mediaType !== 'IMAGE') throw new Error('fixture');
    image.content.references = [
      { sourceKind: 'ASSET', sourceId: 'identity-upload', role: 'subject', appearanceScope: 'identity-only', continuityKey: 'char-key', description: '信使' },
      { sourceKind: 'CANVAS_NODE', sourceId: 'asset:costume:look-now', role: 'subject', continuityKey: 'look-now', description: '演出造型' },
    ];
    source.artifacts.push(image);
    source.plan.artifacts.promptPackageIds.push(image.id);
    const result = new ProductionPlanCompiler().compile(source);
    const keyframe = result.graph.nodes.find(n => n.type === 'generate.image' && n.config.productionRole === 'shot.keyframe')!;
    if (keyframe.type !== 'generate.image') throw new Error('keyframe');
    expect(keyframe.config.prompt).toContain('只保留演员脸部身份与体态，不继承原图服装');
    expect(keyframe.config.prompt).toContain('本场次选定造型：保持服装与妆发');
    expect(result.graph.edges.filter(e => e.target === keyframe.id && e.referenceRole === 'subject')).toHaveLength(2);
  });

  it('rejects an unqualified original outfit or a different scene look in authored references', () => {
    const source = sceneLookFixture();
    source.video.content.references = [{ sourceKind: 'ASSET', sourceId: 'identity-upload', role: 'subject', continuityKey: 'char-key', description: '原身份图' }];
    expect(() => new ProductionPlanCompiler().compile(source)).toThrow('不能继续引用原穿搭');
    source.video.content.references = [{ sourceKind: 'CANVAS_NODE', sourceId: 'asset:costume:look-past', role: 'subject', continuityKey: 'look-past', description: '过去造型' }];
    expect(() => new ProductionPlanCompiler().compile(source)).toThrow('不能继续引用原穿搭');
  });

  it('allows explicitly scoped face identity support alongside the required look', () => {
    const source = sceneLookFixture();
    source.video.content.references = [{ sourceKind: 'ASSET', sourceId: 'identity-upload', role: 'subject', appearanceScope: 'identity-only', continuityKey: 'char-key', description: '只锁身份' }];
    const result = new ProductionPlanCompiler().compile(source);
    const video = result.graph.nodes.find(n => n.type === 'generate.video')!;
    const incoming = result.graph.edges.filter(e => e.target === video.id && e.referenceRole === 'subject');
    expect(incoming).toHaveLength(2);
    expect(video.type === 'generate.video' && video.config.prompt).toContain('Use only facial identity and body proportions');
    expect(video.type === 'generate.video' && video.config.prompt).toContain('selected scene look');
  });

  it('reuses an explicitly selected project look asset without creating another costume image', () => {
    const source = sceneLookFixture();
    source.bible.content.costumes = [source.bible.content.costumes[1]!];
    source.bible.content.costumes[0]!.source = { sourceKind: 'PROJECT_ASSET', sourceId: 'ready-scene-look', facts: ['已确认演出造型'] };
    source.bible.content.costumes[0]!.turnaroundRequired = false;
    const result = new ProductionPlanCompiler().compile(source);
    const video = result.graph.nodes.find(n => n.type === 'generate.video')!;
    const look = result.graph.nodes.find(n => n.type === 'asset.reference' && n.config.assetIds.includes('ready-scene-look'))!;
    expect(look.productionContext?.characterIds).toEqual(['char-1']);
    expect(result.graph.nodes.some(n => n.type === 'generate.image' && n.config.productionRole === 'character-costume.turnaround')).toBe(false);
    expect(result.graph.edges.some(e => e.source === look.id && e.target === video.id)).toBe(true);
  });

  it('allows the original outfit only when preservation is explicitly recorded', () => {
    const source = sceneLookFixture();
    source.bible.content.costumes = [source.bible.content.costumes[1]!];
    const look = source.bible.content.costumes[0]!;
    look.source = source.bible.content.characters[0]!.identitySource;
    look.turnaroundRequired = false;
    expect(() => new ProductionPlanCompiler().compile(source)).toThrow('只绑定了演员身份原图');
    look.designMode = 'preserve-source'; look.retentionReason = '用户明确要求保留原图服装';
    const result = new ProductionPlanCompiler().compile(source);
    const identity = result.graph.nodes.find(n => n.type === 'asset.reference' && n.config.assetIds.includes('identity-upload'))!;
    const video = result.graph.nodes.find(n => n.type === 'generate.video')!;
    expect(result.graph.edges.some(e => e.source === identity.id && e.target === video.id)).toBe(true);
  });

  it('blocks missing or wrong scene bindings in both compiler and structural gate', () => {
    const source = sceneLookFixture();
    source.shot.content.sceneInstanceId = 'past';
    expect(() => new ProductionPlanCompiler().compile(source)).toThrow('不适用于本场次');
    const result = new ProductionGateEngine().evaluate({ ...source, reviews: [], approvals: [], assignments: [], canvasRevision: 0, settingsRevision: 0, capabilityRevision: new ProductionCapabilityRegistry().revision(), manualMvReview: true });
    expect(result.issues.some(issue => issue.code === 'PRODUCTION_SHOT_LOOK_SCENE_MISMATCH')).toBe(true);
  });
});

describe('MV identity references and visible edit slots', () => {
  it.each(['小伟', '人物身份·小伟', '人物身份 · 人物身份·小伟'])('normalizes the display prefix of identity %s without editing authored names', name => {
    const source = fixture();
    const bible = source.artifacts.find(artifact => artifact.kind === 'ASSET_BIBLE')!;
    if (bible.kind !== 'ASSET_BIBLE') throw new Error('fixture');
    bible.content.characters[0]!.name = name;
    bible.content.characters[0]!.identitySource = { sourceKind: 'USER_ASSET', sourceId: 'original-actor', facts: [] };
    const result = new ProductionPlanCompiler().compile({ ...source, capabilities: new ProductionCapabilityRegistry().list() });
    expect(result.graph.nodes.some(node => node.name === '人物身份 · 小伟')).toBe(true);
    expect(result.graph.nodes.some(node => node.name === '人物锚点 · 小伟')).toBe(true);
    expect(bible.content.characters[0]!.name).toBe(name);
  });
  it('reuses a named identity source and automatically binds it to a generated era costume', () => {
    const source = fixture();
    const bible = source.artifacts.find(a => a.kind === 'ASSET_BIBLE')!;
    if (bible.kind !== 'ASSET_BIBLE') throw new Error('fixture');
    bible.content.characters[0]!.needsBaseTurnaround = false;
    bible.content.characters[0]!.identitySource = { sourceKind: 'USER_ASSET', sourceId: 'original-actor', facts: ['已确认身份表'] };
    bible.content.costumes.push({ id: 'look-now', name: '十一年后', eraLabel: '2026年', continuityKey: 'look-now', characterId: 'char-1', sceneIds: ['loc-1'], description: '深色外套与成熟妆发', carriedItems: [], source: { sourceKind: 'GENERATED_ANCHOR', sourceId: null, facts: [] }, turnaroundRequired: true });
    const shot = source.artifacts.find(a => a.kind === 'SHOT_PLAN')!;
    if (shot.kind === 'SHOT_PLAN') shot.content.continuityKeys.push('look-now');
    const result = new ProductionPlanCompiler().compile({ ...source, capabilities: new ProductionCapabilityRegistry().list() });
    const identity = result.graph.nodes.find(n => n.name === '人物身份 · 信使')!;
    const costume = result.graph.nodes.find(n => n.name === '造型锚点 · 信使 · 十一年后')!;
    expect(identity).toMatchObject({ type: 'asset.reference', config: { assetIds: ['original-actor'] }, productionContext: { characterIds: ['char-1'] } });
    expect(result.graph.nodes.some(n => n.type === 'generate.image' && n.config.productionRole === 'character.turnaround')).toBe(false);
    expect(costume.productionContext?.characterIds).toEqual(['char-1']);
    expect(result.graph.edges.filter(e => e.target === costume.id && e.source === identity.id)).toHaveLength(1);
  });

  it('honors explicit derived identity anchors while retaining the original identity input', () => {
    const source = fixture();
    const bible = source.artifacts.find(a => a.kind === 'ASSET_BIBLE')!;
    if (bible.kind !== 'ASSET_BIBLE') throw new Error('fixture');
    bible.content.characters[0]!.identitySource = { sourceKind: 'USER_ASSET', sourceId: 'original-actor', facts: [] };
    const result = new ProductionPlanCompiler().compile({ ...source, capabilities: new ProductionCapabilityRegistry().list() });
    const identity = result.graph.nodes.find(n => n.name === '人物身份 · 信使')!;
    const derived = result.graph.nodes.find(n => n.type === 'generate.image' && n.config.productionRole === 'character.turnaround')!;
    expect(derived).toBeDefined();
    expect(result.graph.edges.some(e => e.source === identity.id && e.target === derived.id)).toBe(true);
  });

  it('binds a lip-sync actor as a direct subject even when the author only references a keyframe', () => {
    const source = fixture();
    const shot = source.artifacts.find(a => a.kind === 'SHOT_PLAN')!;
    const video = source.artifacts.find(a => a.kind === 'PROMPT_PACKAGE' && a.content.mediaType === 'VIDEO')!;
    if (shot.kind !== 'SHOT_PLAN' || video.kind !== 'PROMPT_PACKAGE' || video.content.mediaType !== 'VIDEO') throw new Error('fixture');
    shot.content.mv = { takeId: 'shot-1', section: '', mode: 'performance', storyTime: '现在', event: '', audienceInformation: '', startState: '', endState: '', transition: 'cut', lyrics: '' };
    shot.content.audioSlice = { assetId: 'song-master', startMs: 0, endMs: 5_000 };
    video.content.sections.detailed_description = '[Shot 1] From 0-5s, the singer faces the camera with visible lips and a restrained expression.';
    const result = new ProductionPlanCompiler().compile({ ...source, capabilities: new ProductionCapabilityRegistry().list() });
    const compiled = result.graph.nodes.find(n => n.type === 'generate.video')!;
    const actor = result.graph.nodes.find(n => n.type === 'generate.image' && n.config.productionRole === 'character.turnaround')!;
    if (compiled.type !== 'generate.video') throw new Error('missing video');
    expect(compiled.config.mv?.performerCharacterId).toBe('char-1');
    expect(compiled.config.productionReadiness?.status).toBe('AWAITING_REFERENCE');
    expect(compiled.config.prompt).toContain('lip-syncs with visible mouth movements');
    expect(result.graph.edges.some(e => e.source === actor.id && e.target === compiled.id && e.referenceRole === 'subject')).toBe(true);
    expect(result.graph.nodes.some(n => n.type === 'asset.reference' && n.config.assetIds.includes('song-master'))).toBe(true);
  });

  it('preserves a paid outside branch when compiling another visible movie slot', () => {
    const { compiled: _compiled, ...source } = pilotFixture();
    source.plan.routing.reasonCodes.push('MUSIC_VIDEO_WORKFLOW');
    const compiler = new ProductionPlanCompiler();
    const first = compiler.compile({ ...source, pilotShotIds: ['shot-1'] });
    const paid = first.graph.nodes.find(n => n.name === '镜头 01 · 视频')!;
    paid.selectedOutputAssetId = 'paid-video';
    paid.resultSnapshot = { output: { assetIds: ['paid-video'] }, artifacts: [], capturedAt: createdAt };
    const oldInputs = first.graph.edges.filter(e => e.target === paid.id);
    const second = structuredClone(source);
    for (const artifact of second.artifacts) {
      if (artifact.kind === 'SHOT_PLAN') { artifact.content.shotId = 'shot-2'; artifact.content.order = 2; artifact.content.editRange = { startMs: 5_000, endMs: 10_000 }; }
      if (artifact.kind === 'PROMPT_PACKAGE') {
        artifact.content.shotId = 'shot-2'; artifact.content.nodeStableKey = artifact.content.nodeStableKey.replace('shot-1', 'shot-2');
        artifact.content.references = artifact.content.references.map(reference => ({ ...reference, sourceId: reference.sourceId.replace('shot-1', 'shot-2') }));
      }
    }
    const next = compiler.compile({ ...second, graph: first.graph, pilotShotIds: ['shot-2'] });
    expect(next.graph.nodes.find(n => n.id === paid.id)).toEqual(paid);
    expect(next.graph.edges.filter(e => e.target === paid.id)).toEqual(oldInputs);
    expect(next.graph.nodes.filter(n => n.type === 'generate.video')).toHaveLength(2);
    expect(next.mutation.summary.destructive).toBe(false);
  });

  it('projects every accepted edit slot and updates the same disabled node as photography arrives', () => {
    const { compiled: _compiled, ...source } = pilotFixture();
    const edit = source.artifacts.find(a => a.kind === 'EDIT_PLAN')!;
    if (edit.kind !== 'EDIT_PLAN') throw new Error('fixture');
    const first = projectProductionVideoSlots({ graph: source.graph, plan: source.plan, edit });
    expect(first.nodes.filter(n => n.type === 'generate.video')).toHaveLength(2);
    expect(first.nodes.filter(n => n.type === 'generate.video').every(n => n.disabled && n.config.prompt === '' && n.config.productionReadiness?.status === 'PLANNED')).toBe(true);
    const firstNode = first.nodes.find(n => n.name === '镜头 01 · 视频')!;
    expect(firstNode).toMatchObject({ config: { productionPlanning: { shotId: edit.content.shots[0]!.shotId } } });
    if (firstNode.type === 'generate.video') expect(firstNode.config.mv).toBeUndefined();
    firstNode.position = { x: 10, y: 20 };
    const photographed = projectProductionVideoSlots({ graph: first, plan: source.plan, edit, shots: source.artifacts.filter((a): a is Extract<ProductionArtifactV1, { kind: 'SHOT_PLAN' }> => a.kind === 'SHOT_PLAN') });
    expect(photographed.nodes.find(n => n.id === firstNode.id)).toMatchObject({ position: { x: 10, y: 20 }, disabled: true, config: { productionReadiness: { status: 'AWAITING_PROMPT' } } });
    firstNode.selectedOutputAssetId = 'paid-candidate';
    const retained = projectProductionVideoSlots({ graph: first, plan: source.plan, edit });
    expect(retained.nodes.find(n => n.id === firstNode.id)).toEqual(firstNode);
    expect(source.graph.nodes).toHaveLength(0);
  });

  it('projects structured edit classification before photography without guessing from narrative prose', () => {
    const { compiled: _compiled, ...source } = pilotFixture();
    const edit = source.artifacts.find(a => a.kind === 'EDIT_PLAN')!;
    if (edit.kind !== 'EDIT_PLAN') throw new Error('fixture');
    edit.content.shots[0]!.mv = { mode: 'performance', storyTime: '十一年前' };
    edit.content.shots[1]!.entryReason = 'performance in the past';
    const nodes = projectProductionVideoSlots({ graph: source.graph, plan: source.plan, edit }).nodes;
    expect(nodes.find(node => node.name === '镜头 01 · 视频')).toMatchObject({ config: {
      productionPlanning: { shotId: edit.content.shots[0]!.shotId, mode: 'performance', storyTime: '十一年前' },
    } });
    const unknown = nodes.find(node => node.name === '镜头 02 · 视频')!;
    if (unknown.type !== 'generate.video') throw new Error('fixture');
    expect(unknown.config.productionPlanning?.mode).toBeUndefined();
    expect(unknown.config.productionPlanning?.storyTime).toBeUndefined();
    expect(unknown.config.mv).toBeUndefined();
  });

  it('fills a projected slot with its stable ID while keeping the remaining movie visible', () => {
    const { compiled: _compiled, ...source } = pilotFixture();
    source.plan.routing.reasonCodes.push('MUSIC_VIDEO_WORKFLOW');
    const edit = source.artifacts.find(a => a.kind === 'EDIT_PLAN')!;
    const shot = source.artifacts.find(a => a.kind === 'SHOT_PLAN')!;
    const video = source.artifacts.find(a => a.kind === 'PROMPT_PACKAGE' && a.content.mediaType === 'VIDEO')!;
    if (edit.kind !== 'EDIT_PLAN' || shot.kind !== 'SHOT_PLAN' || video.kind !== 'PROMPT_PACKAGE' || video.content.mediaType !== 'VIDEO') throw new Error('fixture');
    shot.content.mv = { takeId: 'shot-1', section: '', mode: 'story', storyTime: '过去', event: '', audienceInformation: '', startState: '', endState: '', transition: 'cut', lyrics: '' };
    video.content.sections.detailed_description = '[Shot 1] From 0-5s, the courier hands the letter to the partner, then holds position.';
    const projected = projectProductionVideoSlots({ graph: source.graph, plan: source.plan, edit });
    const placeholder = projected.nodes.find(n => n.name === '镜头 01 · 视频')!;
    const result = new ProductionPlanCompiler().compile({ ...source, graph: projected, pilotShotIds: ['shot-1'] });
    const compiled = result.graph.nodes.find(n => n.id === placeholder.id)!;
    expect(compiled).toMatchObject({ disabled: false, config: { productionReadiness: { status: 'AWAITING_REFERENCE' } } });
    expect(result.graph.nodes.filter(n => n.type === 'generate.video')).toHaveLength(2);
    expect(result.graph.nodes.find(n => n.name === '镜头 02 · 视频')).toMatchObject({ disabled: true, config: { productionReadiness: { status: 'PLANNED' } } });
  });

  it('rejects a short MV slot even when it is outside the current compilation batch', () => {
    const { compiled: _compiled, ...source } = pilotFixture();
    source.plan.routing.reasonCodes.push('MUSIC_VIDEO_WORKFLOW');
    const edit = source.artifacts.find(a => a.kind === 'EDIT_PLAN')!;
    const story = source.artifacts.find(a => a.kind === 'STORY')!;
    if (edit.kind !== 'EDIT_PLAN' || story.kind !== 'STORY') throw new Error('fixture');
    edit.content.totalDurationMs = 9_000; edit.content.beats[0]!.range.endMs = 9_000; edit.content.shots[1]!.range.endMs = 9_000;
    story.content.durationMs = 9_000; story.content.beats.at(-1)!.range.endMs = 9_000;
    expect(() => projectProductionVideoSlots({ graph: source.graph, plan: source.plan, edit })).toThrow('不足5秒');
    const input = { ...source, pilotShotIds: ['shot-1'], canvasRevision: 0, settingsRevision: 0, capabilityRevision: new ProductionCapabilityRegistry().revision() };
    expect(new ProductionGateEngine().evaluate(input).issues.some(issue => issue.code === 'PRODUCTION_MV_SHOT_TOO_SHORT')).toBe(true);
    expect(() => new ProductionPlanCompiler().compile(input)).toThrow('不足5秒');
  });
});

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

function pilotFixture() {
  const source = gateFixture();
  for (const artifact of source.artifacts) {
    if (artifact.kind === 'STORY') { artifact.content.durationMs = 10_000; artifact.content.beats.at(-1)!.range.endMs = 10_000; }
    if (artifact.kind === 'EDIT_PLAN') {
      artifact.content.totalDurationMs = 10_000; artifact.content.beats[0]!.range.endMs = 10_000;
      artifact.content.shots.push({ ...artifact.content.shots[0]!, shotId: 'shot-2', range: { startMs: 5000, endMs: 10_000 } });
    }
    if (artifact.kind === 'ASSET_BIBLE') {
      artifact.content.continuityGraph.push({ shotId: 'shot-2', continuityKeys: ['char-key', 'loc-key'] });
      artifact.content.locations.push({ ...artifact.content.locations[0]!, id: 'unused-location', continuityKey: 'unused-key', sceneLocationId: 'unused-scene', name: 'Unused location' });
    }
    artifact.contentHash = hashProductionValue(artifact.content);
  }
  source.plan.request.targetDurationMs = 10_000;
  source.reviews = source.reviews.map(review => ({ ...review, targetContentHash: source.artifacts.find(artifact => artifact.id === review.targetArtifactId)!.contentHash }));
  return { ...source, compiled: undefined };
}

describe('reviewed pilot compilation', () => {
  it.each([1, 2])('binds the last frame to the final shot (%s) and actual video duration', shotCount => {
    const source = fixture();
    const prompt = source.artifacts.find(a => a.kind === 'PROMPT_PACKAGE' && a.content.mediaType === 'VIDEO')!;
    if (prompt.kind !== 'PROMPT_PACKAGE' || prompt.content.mediaType !== 'VIDEO') throw new Error('fixture');
    prompt.content.generationDurationMs = 15000;
    prompt.content.sections.detailed_description = '[Shot 1] The actor crosses the room.'
      + (shotCount === 2 ? '\n[Shot 2] At 00:08.000, the camera cuts to the doorway as she arrives.' : ' One uninterrupted continuous shot, no cuts.');
    prompt.content.references = [{ sourceKind: 'ASSET', sourceId: 'ending-picture', role: 'keyframe', frameAnchor: 'last', description: 'The final doorway composition', continuityKey: null }];
    const result = new ProductionPlanCompiler().compile({ ...source, capabilities: new ProductionCapabilityRegistry().list() });
    const video = result.graph.nodes.find(n => n.type === 'generate.video')!;
    if (video.type !== 'generate.video') throw new Error('video');
    expect(video.config.prompt).toContain(`last frame reference of [Shot ${shotCount}] at 15.00 seconds; fully_preserved`);
    expect(video.config.prompt).toContain(prompt.content.sections.detailed_description);
  });

  it.each(['video', 'keyframe', 'camera-preview'] as const)('validates and compiles an existing previous-batch %s through its semantic reference', referenceKind => {
    const { compiled: _compiled, ...source } = pilotFixture();
    const firstShot = source.artifacts.find(a => a.kind === 'SHOT_PLAN')!;
    if (firstShot.kind !== 'SHOT_PLAN') throw new Error('fixture');
    firstShot.content.cameraPreview.required = true;
    firstShot.content.cameraPreview.reason = '核对前镜运镜';
    const compiler = new ProductionPlanCompiler();
    const baseline = compiler.compile({ ...source, pilotShotIds: ['shot-1'] }).graph;
    const previous = baseline.nodes.find(n => n.type === (referenceKind === 'keyframe' ? 'generate.image' : 'generate.video')
      && n.config.productionRole === (referenceKind === 'video' ? 'shot.video' : referenceKind === 'keyframe' ? 'shot.keyframe' : 'camera.preview'))!;
    expect(previous).toBeDefined();
    previous.selectedOutputAssetId = 'paid-previous-result';
    const current = structuredClone(source);
    for (const artifact of current.artifacts) {
      if (artifact.kind === 'SHOT_PLAN') {
        artifact.content.shotId = 'shot-2'; artifact.content.order = 2;
        artifact.content.editRange = { startMs: 5000, endMs: 10000 };
      } else if (artifact.kind === 'PROMPT_PACKAGE') {
        artifact.content.shotId = 'shot-2';
        artifact.content.nodeStableKey = artifact.content.nodeStableKey.replace('shot-1', 'shot-2');
        if (artifact.content.mediaType === 'VIDEO') artifact.content.references = [{
          sourceKind: 'CANVAS_NODE', sourceId: `shot:shot-1:${referenceKind}`, role: 'keyframe', continuityKey: null, description: '沿用前批已保存画面',
          ...(referenceKind === 'keyframe' ? {} : { videoFrame: { position: 'last', timeMs: 5000 } }),
        }];
      }
      artifact.contentHash = hashProductionValue(artifact.content);
    }
    current.reviews = current.reviews.map(review => ({ ...review, targetContentHash: current.artifacts.find(a => a.id === review.targetArtifactId)!.contentHash }));
    current.graph = baseline;
    current.plan.baseline.graphHash = hashProductionValue(baseline);
    const input = { ...current, pilotShotIds: ['shot-2'], canvasRevision: 0, settingsRevision: 0, capabilityRevision: new ProductionCapabilityRegistry().revision() };
    const gate = new ProductionGateEngine();
    expect(gate.evaluate(input)).toEqual({ valid: true, issues: [] });
    const compiled = compiler.compile(input);
    expect(compiled.graph.nodes.find(n => n.id === previous.id)).toEqual(previous);
    const next = compiled.graph.nodes.find(n => n.type === 'generate.video' && n.config.productionRole === 'shot.video' && n.id !== previous.id && n.name.startsWith('镜头 02'))!;
    const referenceNode = referenceKind === 'keyframe' ? previous : compiled.graph.nodes.find(n => n.type === 'asset.reference' && n.config.videoFrame?.sourceNodeId === previous.id)!;
    expect(compiled.graph.edges.some(edge => edge.source === referenceNode.id && edge.target === next.id)).toBe(true);
    const missing = { ...input, graph: { ...baseline, nodes: baseline.nodes.filter(n => n.id !== previous.id), edges: baseline.edges.filter(e => e.source !== previous.id && e.target !== previous.id) } };
    expect(gate.evaluate(missing).issues.some(issue => issue.code === 'PRODUCTION_REFERENCE_NODE_MISSING')).toBe(true);
  });

  it('compiles a previous take into a visible frame dependency and preserves opening-frame intent', () => {
    const source = fixture();
    source.graph.nodes.push(canvasNodeSchema.parse({ id: 'previous-video', type: 'generate.video', name: 'Previous take', position: { x: -400, y: 0 }, selectedOutputAssetId: 'paid-take', config: { provider: 'autodl', prompt: 'previous action', durationSeconds: 10 } }));
    const prompt = source.artifacts.find(a => a.kind === 'PROMPT_PACKAGE' && a.content.mediaType === 'VIDEO')!;
    if (prompt.kind !== 'PROMPT_PACKAGE' || prompt.content.mediaType !== 'VIDEO') throw new Error('fixture');
    prompt.content.references = [{ sourceKind: 'CANVAS_NODE', sourceId: 'previous-video', role: 'keyframe', continuityKey: null, description: 'Continue from the previous cut', targetToken: 'compiler-owned', frameAnchor: 'first', videoFrame: { position: 'last', timeMs: 8000 } }];
    prompt.contentHash = hashProductionValue(prompt.content);
    const result = new ProductionPlanCompiler().compile({ ...source, capabilities: new ProductionCapabilityRegistry().list() });
    const frame = result.graph.nodes.find(n => n.type === 'asset.reference' && n.config.videoFrame)!;
    const video = result.graph.nodes.find(n => n.type === 'generate.video' && n.id !== 'previous-video')!;
    expect(frame).toMatchObject({ type: 'asset.reference', config: { assetIds: [], videoFrame: { sourceNodeId: 'previous-video', selection: { position: 'last', timeMs: 8000 } } } });
    expect(result.graph.edges).toEqual(expect.arrayContaining([expect.objectContaining({ source: 'previous-video', target: frame.id }), expect.objectContaining({ source: frame.id, target: video.id })]));
    if (video.type !== 'generate.video') throw new Error('video');
    expect(video.config.prompt).toContain('first frame reference of [Shot 1] at 0.00 seconds; fully_preserved');
    expect(video.config.prompt).toContain(`{{node:${frame.id}}}`);
    expect(result.graph.nodes.find(n => n.id === 'previous-video')?.selectedOutputAssetId).toBe('paid-take');
  });
  it('reuses an extracted tail image without deleting its frame node or source branch', () => {
    const source = fixture();
    source.graph.nodes.push(canvasNodeSchema.parse({ id: 'previous-video', type: 'generate.video', name: 'Previous take', position: { x: -400, y: 0 }, selectedOutputAssetId: 'paid-take', config: { provider: 'autodl', prompt: 'previous action', durationSeconds: 10 } }));
    const prompt = source.artifacts.find(a => a.kind === 'PROMPT_PACKAGE' && a.content.mediaType === 'VIDEO')!;
    if (prompt.kind !== 'PROMPT_PACKAGE' || prompt.content.mediaType !== 'VIDEO') throw new Error('fixture');
    prompt.content.references = [{ sourceKind: 'CANVAS_NODE', sourceId: 'previous-video', role: 'keyframe', continuityKey: null, description: 'Continue the previous cut', videoFrame: { position: 'last', timeMs: 8000 } }];
    const compiler = new ProductionPlanCompiler();
    const input = { ...source, capabilities: new ProductionCapabilityRegistry().list() };
    const first = compiler.compile(input);
    const frame = first.graph.nodes.find(n => n.type === 'asset.reference' && n.config.videoFrame)!;
    frame.selectedOutputAssetId = 'extracted-tail';
    frame.resultSnapshot = { output: { assetIds: ['extracted-tail'] }, capturedAt: createdAt,
      artifacts: [{ assetId: 'extracted-tail', kind: 'IMAGE', name: '尾帧.png', mimeType: 'image/png', textContent: null, jsonContent: null, createdAt }] };
    prompt.content.references = [{ sourceKind: 'ASSET', sourceId: 'extracted-tail', role: 'keyframe', continuityKey: null, description: 'Use the extracted tail' }];
    prompt.contentHash = hashProductionValue(prompt.content);
    const next = compiler.compile({ ...input, graph: first.graph });
    expect(next.graph.nodes.find(n => n.id === frame.id)).toEqual(frame);
    expect(next.graph.nodes.find(n => n.id === 'previous-video')?.selectedOutputAssetId).toBe('paid-take');
    const video = next.graph.nodes.find(n => n.type === 'generate.video' && n.id !== 'previous-video')!;
    expect(next.graph.edges).toEqual(expect.arrayContaining([
      expect.objectContaining({ source: 'previous-video', target: frame.id }),
      expect.objectContaining({ source: frame.id, target: video.id }),
    ]));
    expect(next.mutation.operations.some(op => op.type === 'node.delete' && op.nodeId === frame.id)).toBe(false);
    expect(next.graph.nodes.filter(n => n.type === 'asset.reference' && n.config.assetIds.includes('extracted-tail'))).toHaveLength(0);
  });

  it('uses global non-overlapping shot rows across independent batches and preserves arranged paid nodes', () => {
    const { compiled: _compiled, ...source } = pilotFixture();
    const compiler = new ProductionPlanCompiler();
    const second = structuredClone(source);
    for (const artifact of second.artifacts) {
      if (artifact.kind === 'SHOT_PLAN') {
        artifact.content.shotId = 'shot-2';
        artifact.content.order = 2;
        artifact.content.editRange = { startMs: 5000, endMs: 10_000 };
        artifact.content.cameraPreview.required = true;
        artifact.content.cameraPreview.reason = '核对第二镜的运镜';
      } else if (artifact.kind === 'PROMPT_PACKAGE') {
        artifact.content.shotId = 'shot-2';
        artifact.content.nodeStableKey = artifact.content.nodeStableKey.replace('shot-1', 'shot-2');
        artifact.content.references = artifact.content.references.map(ref => ({ ...ref, sourceId: ref.sourceId.replace('shot-1', 'shot-2') }));
      }
      artifact.contentHash = hashProductionValue(artifact.content);
    }
    const first = compiler.compile({ ...source, pilotShotIds: ['shot-1'] });
    const paid = first.graph.nodes.find(n => n.type === 'generate.video')!;
    paid.selectedOutputAssetId = 'paid-video';
    paid.resultSnapshot = { output: {}, artifacts: [], capturedAt: createdAt };
    const batch = compiler.compile({ ...second, graph: first.graph, pilotShotIds: ['shot-2'] });
    const videos = batch.graph.nodes.filter(n => n.type === 'generate.video' && n.config.productionRole === 'shot.video');
    expect(videos).toHaveLength(2);
    expect(new Set(videos.map(n => JSON.stringify(n.position))).size).toBe(2);
    expect(batch.graph.nodes.find(n => n.id === paid.id)).toEqual(paid);
    const secondShotNodes = batch.graph.nodes.filter(n => n.name.startsWith('镜头 02'));
    expect(secondShotNodes.length).toBeGreaterThanOrEqual(2);
    expect(secondShotNodes.every(n => n.position.y === 500)).toBe(true);
    // User/Agent layout remains authoritative on future compiles.
    for (const [i, node] of secondShotNodes.entries()) {
      node.position = { x: 2300 + i * 400, y: 370 };
      node.width = 360;
      node.height = 260;
      node.disabled = false;
    }
    const arranged = compiler.compile({ ...second, graph: batch.graph, pilotShotIds: ['shot-2'] });
    for (const node of secondShotNodes) expect(arranged.graph.nodes.find(n => n.id === node.id)).toMatchObject({ position: node.position, width: 360, height: 260, disabled: false });
    expect(arranged.graph.nodes.find(n => n.id === paid.id)).toEqual(paid);
  });

  it.each(['CANVAS_NODE', 'ARTIFACT'] as const)('resolves later anchor dependencies through %s before creating video nodes', (sourceKind) => {
    const source = fixture();
    const template = source.artifacts.find(a => a.kind === 'PROMPT_PACKAGE' && a.content.mediaType === 'IMAGE')!;
    if (template.kind !== 'PROMPT_PACKAGE' || template.content.mediaType !== 'IMAGE') throw new Error('image fixture');
    const location = structuredClone(template);
    location.id = 'location-prompt';
    location.content.shotId = null;
    location.content.nodeStableKey = 'asset:location:loc-key';
    const character = structuredClone(template);
    character.id = 'character-prompt';
    character.content.shotId = null;
    character.content.nodeStableKey = 'asset:character:char-key';
    character.content.references = [{ sourceKind, sourceId: sourceKind === 'ARTIFACT' ? location.id : location.content.nodeStableKey, role: 'scene', continuityKey: 'loc-key', description: '共享场景参考' }];
    for (const prompt of [character, location]) {
      prompt.contentHash = hashProductionValue(prompt.content);
      source.artifacts.push(prompt);
      source.plan.artifacts.promptPackageIds.push(prompt.id);
    }
    const before = JSON.stringify(source);
    const compiler = new ProductionPlanCompiler();
    const input = { ...source, capabilities: new ProductionCapabilityRegistry().list(), pilotShotIds: ['shot-1'] };
    const compiled = compiler.compile(input);
    const target = compiled.graph.nodes.find(n => n.type === 'generate.image' && n.config.productionRole === 'character.turnaround')!;
    const dependency = compiled.graph.nodes.find(n => n.type === 'generate.image' && n.config.productionRole === 'scene.anchor')!;
    expect(compiled.graph.edges).toContainEqual(expect.objectContaining({ source: dependency.id, target: target.id, referenceRole: 'scene' }));
    if (target.type !== 'generate.image') throw new Error('image node');
    expect(target.config.content?.mentions).toContain(dependency.id);
    expect(compiled.graph.nodes.filter(n => n.type === 'generate.video')).toHaveLength(1);
    expect(compiler.compile({ ...input, artifacts: [...input.artifacts].reverse() }).graph).toEqual(compiled.graph);
    expect(JSON.stringify(source)).toBe(before);
  });

  it('rejects mutual anchor cycles even when old versions already exist on the canvas', () => {
    const source = fixture();
    const compiler = new ProductionPlanCompiler();
    const capabilities = new ProductionCapabilityRegistry().list();
    const baseline = compiler.compile({ ...source, capabilities }).graph;
    const template = source.artifacts.find(a => a.kind === 'PROMPT_PACKAGE' && a.content.mediaType === 'IMAGE')!;
    if (template.kind !== 'PROMPT_PACKAGE' || template.content.mediaType !== 'IMAGE') throw new Error('image fixture');
    const keys = ['asset:character:char-key', 'asset:location:loc-key'];
    for (const [index, key] of keys.entries()) {
      const prompt = structuredClone(template);
      prompt.id = `anchor-${index}`;
      prompt.content.shotId = null;
      prompt.content.nodeStableKey = key;
      prompt.content.references = [{ sourceKind: 'CANVAS_NODE', sourceId: keys[1 - index]!, role: 'subject', continuityKey: null, description: '相互依赖' }];
      prompt.contentHash = hashProductionValue(prompt.content);
      source.artifacts.push(prompt);
      source.plan.artifacts.promptPackageIds.push(prompt.id);
    }
    const before = JSON.stringify(baseline);
    expect(() => compiler.compile({ ...source, graph: baseline, capabilities })).toThrow('资产参考存在循环');
    expect(JSON.stringify(baseline)).toBe(before);
  });

  it.each([true, false])('preserves paid anchor dependencies without a replacement image draft (pilot=%s)', (pilot) => {
    const source = fixture();
    const compiler = new ProductionPlanCompiler();
    const capabilities = new ProductionCapabilityRegistry().list();
    const prompt = structuredClone(source.artifacts.find(a => a.kind === 'PROMPT_PACKAGE' && a.content.mediaType === 'IMAGE')!);
    if (prompt.kind !== 'PROMPT_PACKAGE' || prompt.content.mediaType !== 'IMAGE') throw new Error('image fixture');
    prompt.id = 'existing-character-prompt';
    prompt.content.shotId = null;
    prompt.content.nodeStableKey = 'asset:character:char-key';
    prompt.content.references = [
      { sourceKind: 'CANVAS_NODE', sourceId: 'asset:location:loc-key', role: 'scene', continuityKey: 'loc-key', description: '原场景参考' },
      { sourceKind: 'ASSET', sourceId: 'original-actor-photo', role: 'subject', continuityKey: 'char-key', description: '原始演员参考' },
    ];
    prompt.contentHash = hashProductionValue(prompt.content);
    source.artifacts.push(prompt);
    source.plan.artifacts.promptPackageIds.push(prompt.id);
    const graph = applyCanvasOperationBatch(compiler.compile({ ...source, capabilities }).graph, {
      requestId: 'arrange-completed-batch', operations: [{ type: 'canvas.layout', direction: 'RIGHT', origin: { x: 80, y: 80 }, layerGap: 360, nodeGap: 220 }],
    }).graph;
    const existing = graph.nodes.find(n => n.type === 'generate.image' && n.config.productionRole === 'character.turnaround')!;
    existing.selectedOutputAssetId = 'paid-user-selected-image';
    if (existing.type === 'generate.image') existing.config.imageAssetIds = ['paid-user-selected-image'];
    const actorSource = graph.nodes.find(n => n.type === 'asset.reference')!;
    source.plan.artifacts.promptPackageIds = source.plan.artifacts.promptPackageIds.filter(id => id !== prompt.id);
    const scope = pilot ? { pilotShotIds: ['shot-1'] } : {};
    const partial = compiler.compile({ ...source, graph, capabilities, ...scope });
    expect(partial.graph.nodes.find(n => n.id === existing.id)).toEqual(existing);
    expect(partial.graph.nodes.find(n => n.id === actorSource.id)).toEqual(actorSource);
    expect(partial.graph.edges.filter(e => e.target === existing.id)).toEqual(graph.edges.filter(e => e.target === existing.id));
    expect(partial.mutation.operations.some(op => op.type === 'node.update' && op.node.id === existing.id)).toBe(false);
    expect(partial.graph.nodes.filter(n => n.type === 'generate.video')).toHaveLength(1);
    expect(partial.mutation.summary.deleteNodes).toBe(0);
    for (const node of graph.nodes) {
      const after = partial.graph.nodes.find(n => n.id === node.id)!;
      expect({ position: after.position, width: after.width, height: after.height }).toEqual({ position: node.position, width: node.width, height: node.height });
    }
    // An explicitly selected revision still updates the intended image.
    prompt.content.authoredPrompt = 'Explicitly revised image composition.';
    prompt.contentHash = hashProductionValue(prompt.content);
    source.plan.artifacts.promptPackageIds.push(prompt.id);
    const revised = compiler.compile({ ...source, graph, capabilities, ...scope });
    expect(revised.graph.nodes.find(n => n.id === existing.id)?.selectedOutputAssetId).not.toBe('paid-user-selected-image');
  });

  it('resolves a previous semantic anchor in a new reference-only batch without rewriting its paid branch', () => {
    const source = { ...fixture(), capabilities: new ProductionCapabilityRegistry().list() };
    const compiler = new ProductionPlanCompiler();
    const original = source.artifacts.find(a => a.kind === 'PROMPT_PACKAGE' && a.content.mediaType === 'IMAGE')!;
    if (original.kind !== 'PROMPT_PACKAGE' || original.content.mediaType !== 'IMAGE') throw new Error('image fixture');
    original.content.shotId = null;
    original.content.nodeStableKey = 'asset:location:loc-key';
    original.contentHash = hashProductionValue(original.content);
    source.plan.artifacts.promptPackageIds = [original.id];
    const baseline = compiler.compile({ ...source, referenceOnly: true, pilotShotIds: ['shot-1'] }).graph;
    const oldLocation = baseline.nodes.find(node => node.type === 'generate.image' && node.config.continuityKey === 'loc-key')!;
    oldLocation.selectedOutputAssetId = 'paid-location';
    const prompt = structuredClone(original);
    prompt.id = 'next-batch-image';
    if (prompt.content.mediaType !== 'IMAGE') throw new Error('image fixture');
    prompt.content.shotId = null;
    prompt.content.nodeStableKey = 'asset:character:char-key';
    prompt.content.references = [{ sourceKind: 'CANVAS_NODE', sourceId: 'asset:location:loc-key', role: 'scene', continuityKey: 'loc-key', description: '沿用已有场景' }];
    prompt.contentHash = hashProductionValue(prompt.content);
    source.artifacts.push(prompt);
    source.plan.artifacts.promptPackageIds = [prompt.id];
    const compiled = compiler.compile({ ...source, graph: baseline, referenceOnly: true, pilotShotIds: ['shot-1'] });
    const image = compiled.graph.nodes.find(node => node.type === 'generate.image' && node.config.continuityKey === 'char-key')!;
    expect(compiled.graph.edges.some(edge => edge.source === oldLocation.id && edge.target === image.id)).toBe(true);
    expect(compiled.graph.nodes.find(node => node.id === oldLocation.id)).toEqual(oldLocation);
    expect(compiled.mutation.operations.some(op => op.type === 'node.update' && op.node.id === oldLocation.id)).toBe(false);
    expect(compiled.mutation.summary.deleteNodes).toBe(0);
    prompt.content.references[0]!.sourceId = 'asset:location:missing';
    expect(() => compiler.compile({ ...source, graph: baseline, referenceOnly: true, pilotShotIds: ['shot-1'] })).toThrow('无法解析引用');
  });

  it('compiles reviewed reference images before video authoring while preserving existing videos', () => {
    const { compiled: _oldCompiled, ...source } = pilotFixture();
    const prompt = source.artifacts.find(a => a.kind === 'PROMPT_PACKAGE' && a.content.mediaType === 'IMAGE')!;
    if (prompt.kind !== 'PROMPT_PACKAGE' || prompt.content.mediaType !== 'IMAGE') throw new Error('image fixture');
    prompt.content.shotId = null;
    prompt.content.nodeStableKey = 'asset:location:loc-key';
    prompt.contentHash = hashProductionValue(prompt.content);
    source.plan.artifacts.promptPackageIds = [prompt.id];
    source.reviews = source.reviews.map(review => review.targetArtifactId === prompt.id ? { ...review, targetContentHash: prompt.contentHash } : review);
    const baseline = gateFixture().compiled.graph;
    for (const node of baseline.nodes) if (node.type === 'generate.video') node.selectedOutputAssetId = 'paid-take';
    source.plan.baseline.graphHash = hashProductionValue(baseline);
    const input = { ...source, graph: baseline, pilotShotIds: ['shot-1'], referenceOnly: true, canvasRevision: source.plan.baseline.canvasRevision, settingsRevision: source.plan.baseline.settingsRevision, capabilityRevision: source.plan.baseline.capabilityRevision };
    const gates = new ProductionGateEngine();
    expect(gates.evaluate(input)).toEqual({ valid: true, issues: [] });
    const compiled = new ProductionPlanCompiler().compile(input);
    expect(compiled.mutation.summary.referenceOnly).toBe(true);
    expect(compiled.mutation.summary.deleteNodes).toBe(0);
    expect(compiled.mutation.operations.some(op => (op.type === 'node.add' || op.type === 'node.update') && op.node.type === 'generate.video')).toBe(false);
    for (const node of baseline.nodes.filter(n => n.type === 'generate.video')) expect(compiled.graph.nodes.find(n => n.id === node.id)).toEqual(node);
    expect(gates.evaluate({ ...input, compiled }).valid).toBe(true);
    expect(gates.evaluate({ ...input, reviews: [] }).issues.some(issue => issue.code === 'PRODUCTION_FRESH_REVIEW_REQUIRED')).toBe(true);
    expect(gates.evaluate({ ...input, referenceOnly: false }).issues.some(issue => issue.code === 'PRODUCTION_VIDEO_PROMPT_CARDINALITY')).toBe(true);
    expect(() => new ProductionPlanCompiler().compile({ ...input, referenceOnly: false })).toThrow('VIDEO');
    const { pilotShotIds: _pilot, ...unscoped } = input;
    expect(() => new ProductionPlanCompiler().compile(unscoped)).toThrow('参考图阶段');
  });

  it('sends an exact structured image prompt once without changing its source artifact', () => {
    const source = gateFixture();
    const prompt = source.artifacts.find(artifact => artifact.kind === 'PROMPT_PACKAGE' && artifact.content.mediaType === 'IMAGE')!;
    if (prompt.kind !== 'PROMPT_PACKAGE' || prompt.content.mediaType !== 'IMAGE') throw new Error('missing image fixture');
    prompt.content.authoredPrompt = serializeImagePrompt(prompt.content);
    const before = JSON.stringify(prompt);
    const compiled = new ProductionPlanCompiler().compile(source);
    const keyframe = compiled.graph.nodes.find(node => node.type === 'generate.image' && node.config.productionRole === 'shot.keyframe')!;
    if (keyframe.type !== 'generate.image') throw new Error('missing keyframe');
    expect(keyframe.config.prompt).toContain(prompt.content.authoredPrompt);
    expect(keyframe.config.prompt.split(prompt.content.details)).toHaveLength(2);
    expect(keyframe.config.prompt.split(prompt.content.subjects)).toHaveLength(2);
    expect(keyframe.config.prompt.split('用途：')).toHaveLength(2);
    expect(JSON.stringify(prompt)).toBe(before);
  });

  it('binds image body aliases to the corresponding real input nodes and rejects unknown sources', () => {
    const source = gateFixture();
    const prompt = source.artifacts.find(artifact => artifact.kind === 'PROMPT_PACKAGE' && artifact.content.mediaType === 'IMAGE')!;
    if (prompt.kind !== 'PROMPT_PACKAGE' || prompt.content.mediaType !== 'IMAGE') throw new Error('missing image fixture');
    prompt.content.references = [
      { sourceKind: 'CANVAS_NODE', sourceId: 'asset:character:char-key', role: 'subject', continuityKey: 'char-key', description: '身份' },
      { sourceKind: 'CANVAS_NODE', sourceId: 'asset:location:loc-key', role: 'scene', continuityKey: 'loc-key', description: '场景' },
    ];
    prompt.content.subjects = '{{ref:asset:character:char-key}} 在 {{ref:asset:location:loc-key}} 中';
    prompt.content.authoredPrompt = '保持 {{ref:asset:character:char-key}} 的身份';
    const compiled = new ProductionPlanCompiler().compile(source);
    const character = compiled.graph.nodes.find(node => node.type === 'generate.image' && node.config.productionRole === 'character.turnaround')!;
    const location = compiled.graph.nodes.find(node => node.type === 'generate.image' && node.config.productionRole === 'scene.anchor')!;
    const keyframe = compiled.graph.nodes.find(node => node.type === 'generate.image' && node.config.productionRole === 'shot.keyframe')!;
    if (keyframe.type !== 'generate.image') throw new Error('missing keyframe');
    expect(keyframe.config.prompt).toContain(`主体：{{node:${character.id}}} 在 {{node:${location.id}}} 中`);
    expect(keyframe.config.prompt).toContain(`保持 {{node:${character.id}}} 的身份`);
    expect(keyframe.config.prompt).not.toContain('{{ref:');
    expect(keyframe.config.content?.mentions).toEqual(expect.arrayContaining([character.id, location.id]));
    prompt.content.authoredPrompt = '保持 {{ref:unknown-person}} 的身份';
    expect(() => new ProductionPlanCompiler().compile(source)).toThrowError(expect.objectContaining({ code: 'PRODUCTION_REFERENCE_ALIAS_INVALID' }));
  });

  it('adds subject definitions and binds action markers from actual references without author numbering', () => {
    const source = gateFixture();
    const prompt = source.artifacts.find(artifact => artifact.kind === 'PROMPT_PACKAGE' && artifact.content.mediaType === 'VIDEO')!;
    if (prompt.kind !== 'PROMPT_PACKAGE' || prompt.content.mediaType !== 'VIDEO') throw new Error('missing video fixture');
    prompt.content.references.push({ sourceKind: 'CANVAS_NODE', sourceId: 'asset:character:char-key', role: 'subject', continuityKey: 'char-key', description: '人物身份' });
    prompt.content.sections.subject_definitions = '{{ref:asset:character:char-key}} is the courier with a dark raincoat.';
    prompt.content.sections.detailed_description = '{{ref:asset:character:char-key}} hands over the envelope.';
    const compiled = new ProductionPlanCompiler().compile(source);
    const video = compiled.graph.nodes.find(node => node.type === 'generate.video')!;
    if (video.type !== 'generate.video') throw new Error('missing compiled video');
    expect(video.config.prompt).toContain('<Subject 1> is the subject shown in <Picture 1>.');
    expect(video.config.prompt).toContain('<Subject 1> is the courier with a dark raincoat.');
    expect(video.config.prompt).toContain('<Subject 1> hands over the envelope.');
    expect(video.config.prompt).not.toContain('{{ref:');
    prompt.content.sections.detailed_description = '{{ref:missing-asset}} moves.';
    expect(() => new ProductionPlanCompiler().compile(source)).toThrowError(expect.objectContaining({ code: 'PRODUCTION_REFERENCE_ALIAS_INVALID' }));
  });

  it('allows a reviewed pilot before remaining shot plans exist, while full compilation still requires them', () => {
    const { compiled: _compiled, ...source } = pilotFixture();
    const input = { ...source, canvasRevision: 0, settingsRevision: 0, capabilityRevision: new ProductionCapabilityRegistry().revision() };
    const gates = new ProductionGateEngine();
    expect(gates.evaluate(input).issues.some(issue => issue.code === 'PRODUCTION_SHOT_SLOT_MISSING')).toBe(true);
    expect(gates.evaluate({ ...input, pilotShotIds: ['shot-1'] })).toEqual({ valid: true, issues: [] });
    const compiled = new ProductionPlanCompiler().compile({ ...source, pilotShotIds: ['shot-1'] });
    expect(compiled.mutation.summary.pilotShotIds).toEqual(['shot-1']);
    expect(compiled.mutation.summary.totalDurationMs).toBe(10_000);
    expect(compiled.graph.nodes.some(node => node.name.includes('Unused location'))).toBe(false);
    expect(compiled.graph.nodes.filter(node => node.type === 'generate.video')).toHaveLength(1);
    expect(gates.evaluate({ ...input, pilotShotIds: ['shot-1'], compiled }).valid).toBe(true);
  });

  it('does not waive missing reviews, invalid scopes or out-of-range edit mappings for a pilot', () => {
    const { compiled: _compiled, ...source } = pilotFixture();
    const input = { ...source, canvasRevision: 0, settingsRevision: 0, capabilityRevision: new ProductionCapabilityRegistry().revision() };
    const gates = new ProductionGateEngine();
    expect(gates.evaluate({ ...input, pilotShotIds: ['shot-1'], reviews: [] }).issues.some(issue => issue.code === 'PRODUCTION_FRESH_REVIEW_REQUIRED')).toBe(true);
    for (const ids of [[], ['shot-1', 'shot-1'], ['missing'], ['shot-1', '2', '3', '4']]) {
      expect(gates.evaluate({ ...input, pilotShotIds: ids }).issues.some(issue => issue.code === 'PRODUCTION_PILOT_SCOPE_INVALID')).toBe(true);
      expect(() => new ProductionPlanCompiler().compile({ ...source, pilotShotIds: ids })).toThrow('试拍计划');
    }
    const shot = source.artifacts.find(artifact => artifact.kind === 'SHOT_PLAN')!;
    if (shot.kind === 'SHOT_PLAN') shot.content.editRange = { startMs: 1000, endMs: 6000 };
    expect(gates.evaluate({ ...input, pilotShotIds: ['shot-1'] }).issues.some(issue => issue.code === 'PRODUCTION_SHOT_RANGE_MISMATCH')).toBe(true);
  });

  it('retains existing outside nodes and selected media, and binds the pilot scope into the compile hash', () => {
    const { compiled: _compiled, ...source } = pilotFixture();
    const compiler = new ProductionPlanCompiler();
    const fullSource = structuredClone(source);
    for (const original of source.artifacts.filter(artifact => artifact.kind === 'SHOT_PLAN' || artifact.kind === 'PROMPT_PACKAGE')) {
      const next = structuredClone(original);
      next.id = `${original.id}-second`;
      if (next.kind === 'SHOT_PLAN') {
        next.content.shotId = 'shot-2'; next.content.order = 2; next.content.editRange = { startMs: 5000, endMs: 10_000 };
        fullSource.plan.artifacts.shotPlanIds.push(next.id);
      } else if (next.kind === 'PROMPT_PACKAGE') {
        next.content.shotId = 'shot-2'; next.content.nodeStableKey = next.content.nodeStableKey.replace('shot-1', 'shot-2');
        next.content.references = next.content.references.map(reference => ({ ...reference, sourceId: reference.sourceId.replace('shot-1', 'shot-2') }));
        fullSource.plan.artifacts.promptPackageIds.push(next.id);
      }
      next.contentHash = hashProductionValue(next.content);
      fullSource.artifacts.push(next);
    }
    const first = compiler.compile(fullSource);
    expect(first.graph.nodes.some(node => node.name.includes('Unused location'))).toBe(false);
    first.graph.nodes.push(canvasNodeSchema.parse({ id: 'outside-reference', type: 'asset.reference', name: 'Unused location', position: { x: -500, y: -500 }, config: { assetIds: ['existing-reference'] } }));
    for (const node of first.graph.nodes.filter(node => node.type.startsWith('generate.'))) {
      node.selectedOutputAssetId = `result-${node.id}`;
      node.resultSnapshot = { output: {}, artifacts: [], capturedAt: createdAt };
    }
    const input = { ...source, graph: first.graph };
    const pilot = compiler.compile({ ...input, pilotShotIds: ['shot-1'] });
    expect(pilot.mutation.summary.deleteNodes).toBe(0);
    expect(pilot.mutation.operations.some(operation => operation.type === 'node.delete')).toBe(false);
    const outside = first.graph.nodes.find(node => node.name.includes('Unused location'))!;
    expect(pilot.graph.nodes.find(node => node.id === outside.id)).toEqual(outside);
    const outsideVideo = first.graph.nodes.find(node => node.type === 'generate.video' && node.config.editMapping?.timelineStartMs === 5000)!;
    expect(pilot.graph.nodes.find(node => node.id === outsideVideo.id)).toEqual(outsideVideo);
    expect(pilot.graph.nodes.filter(node => node.type.startsWith('generate.')).every(node => node.selectedOutputAssetId === `result-${node.id}`)).toBe(true);
    expect(pilot.mutation.compileHash).not.toBe(compiler.compile(input).mutation.compileHash);
    const full = compiler.compile({ ...fullSource, graph: pilot.graph });
    expect(full.mutation.summary.pilotShotIds).toBeUndefined();
    expect(full.graph.nodes.filter(node => node.type.startsWith('generate.')).every(node => node.selectedOutputAssetId === `result-${node.id}`)).toBe(true);
    const bible = source.artifacts.find(artifact => artifact.kind === 'ASSET_BIBLE')!;
    if (bible.kind === 'ASSET_BIBLE') bible.content.characters[0]!.visualDescription = 'Changed shared costume';
    const changed = compiler.compile({ ...source, graph: pilot.graph, pilotShotIds: ['shot-1'] });
    expect(changed.graph.nodes.find(node => node.id === outsideVideo.id)?.selectedOutputAssetId).toBeUndefined();
    expect(changed.graph.nodes.find(node => node.id === outside.id)?.selectedOutputAssetId).toBe(outside.selectedOutputAssetId);
  });
});

describe('ProductionPlanCompiler', () => {
  it('repairs lost compiler edge identities and duplicates without changing paid generation inputs', () => {
    const source = fixture();
    const compiler = new ProductionPlanCompiler();
    const capabilities = new ProductionCapabilityRegistry().list();
    const first = compiler.compile({ ...source, capabilities });
    const graph = structuredClone(first.graph);
    for (const node of graph.nodes.filter(node => node.type.startsWith('generate.'))) {
      node.selectedOutputAssetId = `paid-${node.id}`;
      node.resultSnapshot = { output: { assetIds: [node.selectedOutputAssetId] }, artifacts: [], capturedAt: createdAt };
    }
    graph.edges = first.graph.edges.flatMap(edge => {
      const { stableKey, ...legacy } = edge;
      const duplicate = { ...legacy, id: `prod_e_${hashProductionValue({ stableKey, salt: 1 }).slice(0, 24)}` };
      return [legacy, duplicate];
    });
    const before = JSON.stringify(graph);
    const repaired = compiler.compile({ ...source, graph, capabilities });
    expect(repaired.graph.edges.map(({ id: _id, ...edge }) => edge)).toEqual(first.graph.edges.map(({ id: _id, ...edge }) => edge));
    expect(repaired.graph.edges.every(edge => !graph.edges.some(old => old.id === edge.id))).toBe(true);
    expect(repaired.graph.nodes.filter(node => node.type.startsWith('generate.')).every(node => node.selectedOutputAssetId === `paid-${node.id}`)).toBe(true);
    expect(repaired.mutation.operations.filter(op => op.type === 'edge.disconnect')).toHaveLength(graph.edges.length);
    expect(repaired.mutation.operations.some(op => op.type === 'node.delete')).toBe(false);
    expect(JSON.stringify(graph)).toBe(before);
    const repeated = compiler.compile({ ...source, graph: repaired.graph, capabilities });
    expect(repeated.graph.edges).toEqual(repaired.graph.edges);
    expect(repeated.mutation.operations).toEqual([]);
  });

  it('does not adopt or remove user edges merely because their IDs resemble compiler IDs', () => {
    const source = fixture();
    const compiler = new ProductionPlanCompiler();
    const capabilities = new ProductionCapabilityRegistry().list();
    const first = compiler.compile({ ...source, capabilities });
    const edge = first.graph.edges[0]!;
    const userEdge = { id: 'prod_e_000000000000000000000000', source: edge.source, target: edge.target, referenceRole: edge.referenceRole };
    const graph = { ...first.graph, edges: [...first.graph.edges, userEdge] };
    const result = compiler.compile({ ...source, graph, capabilities });
    expect(result.graph.edges).toContainEqual(userEdge);
    expect(result.mutation.operations).not.toContainEqual({ type: 'edge.disconnect', edgeId: userEdge.id });
  });
  it('compiles an MV shot without manufacturing a keyframe when the camera plan does not need one', () => {
    const source = fixture();
    source.artifacts = source.artifacts.filter((artifact) => artifact.id !== 'prompt-image-1');
    source.plan.artifacts.promptPackageIds = source.plan.artifacts.promptPackageIds.filter((id) => id !== 'prompt-image-1');
    for (const artifact of source.artifacts) {
      if (artifact.kind === 'SHOT_PLAN') {
        artifact.content.keyframe = { required: false, reason: '动作主导，无需具体帧锚点' };
        artifact.content.mv = { takeId: 'take-1', mode: 'story', transition: 'cut', storyTime: 'past', event: '', audienceInformation: '', section: '', startState: '', endState: '', lyrics: '' };
      }
      if (artifact.kind === 'PROMPT_PACKAGE' && artifact.content.mediaType === 'VIDEO') artifact.content.references = [
        { sourceKind: 'CANVAS_NODE', sourceId: 'asset:character:char-key', role: 'subject', continuityKey: 'char-key', description: '人物身份' },
        { sourceKind: 'CANVAS_NODE', sourceId: 'asset:location:loc-key', role: 'scene', continuityKey: 'loc-key', description: '雨巷场景' },
      ];
    }
    const compiled = new ProductionPlanCompiler().compile({ ...source, capabilities: new ProductionCapabilityRegistry().list() });
    expect(compiled.graph.nodes.some((node) => node.type === 'generate.image' && node.config.productionRole === 'shot.keyframe')).toBe(false);
    const video = compiled.graph.nodes.find((node) => node.type === 'generate.video');
    expect(compiled.graph.edges.filter((edge) => edge.target === video!.id).map((edge) => edge.referenceRole).sort()).toEqual(['scene', 'subject']);
  });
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
    expect(first.mutation.compileHash).toMatch(/^[a-f0-9]{64}$/);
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
    expect(video.config.prompt).toContain('<Picture 2>');
    expect(video.config.prompt).not.toContain('<Picture 3>');
    expect(video.config.prompt).not.toMatch(/first-frame timing guarantee|<Picture 3>.*0\.00/iu);
    expect(video.config.content?.mentions).toHaveLength(2);
    expect(video.config.content?.html).toContain('data-type="mention"');
    expect(first.graph.edges.filter((edge) => edge.target === video.id).map((edge) => edge.referenceRole)).toEqual(['subject', 'keyframe']);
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

  it('retains selected paid results on unchanged branches and clears them only when generation inputs change', () => {
    const compiler = new ProductionPlanCompiler();
    const source = fixture();
    const capabilities = new ProductionCapabilityRegistry().list();
    const first = compiler.compile({ ...source, capabilities });
    for (const node of first.graph.nodes.filter(n => n.type.startsWith('generate.'))) {
      node.selectedOutputAssetId = `result-${node.id}`;
      node.resultSnapshot = { output: {}, artifacts: [], capturedAt: createdAt };
    }
    const nextPlan = { ...source.plan, id: 'full-film-assembly', planHash: hash('new plan stamp') };
    const same = compiler.compile({ ...source, plan: nextPlan, graph: first.graph, capabilities });
    expect(same.mutation.summary.updateNodes).toBeGreaterThan(0);
    expect(same.mutation.summary.destructive).toBe(false);
    for (const node of same.graph.nodes.filter(n => n.type.startsWith('generate.'))) {
      expect(node.selectedOutputAssetId).toBe(`result-${node.id}`);
      expect(node.resultSnapshot).toEqual({ output: {}, artifacts: [], capturedAt: createdAt });
    }
    const imagePrompt = source.artifacts.find(a => a.id === 'prompt-image-1')!;
    if (imagePrompt.kind === 'PROMPT_PACKAGE' && imagePrompt.content.mediaType === 'IMAGE') imagePrompt.content.lighting = 'Changed keyframe lighting';
    imagePrompt.contentHash = hashProductionValue(imagePrompt.content);
    const revised = compiler.compile({ ...source, graph: first.graph, capabilities });
    expect(revised.mutation.summary.destructive).toBe(true);
    const anchors = revised.graph.nodes.filter(n => n.type === 'generate.image' && n.config.productionRole !== 'shot.keyframe');
    expect(anchors.length).toBeGreaterThan(0);
    expect(anchors.every(n => n.selectedOutputAssetId)).toBe(true);
    expect(revised.graph.nodes.find(n => n.type === 'generate.image' && n.config.productionRole === 'shot.keyframe')?.selectedOutputAssetId).toBeUndefined();
    expect(revised.graph.nodes.find(n => n.type === 'generate.video')?.selectedOutputAssetId).toBeUndefined();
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
  it('manual MV review cannot bypass a current independent major finding by omitting its review id', () => {
    const { compiled: _compiled, ...source } = gateFixture();
    const review: ReviewReport = { ...source.reviews[0]! };
    review.verdict = 'CHANGES_REQUIRED';
    review.issues = [{ id: 'causality', severity: 'MAJOR', code: 'MISSING_CAUSE', targetPath: 'content.ending',
      message: '未发生险情却出现救援，关键因果缺失', suggestedFix: '修订事件及消费该事件的后续镜头' }];
    source.plan.reviewIds = [];
    const { planHash: _hash, ...body } = source.plan;
    source.plan.planHash = hashProductionValue(body);
    const input = { ...source, reviews: [review], manualMvReview: true, canvasRevision: 0, settingsRevision: 0,
      capabilityRevision: new ProductionCapabilityRegistry().revision() };
    const gates = new ProductionGateEngine();
    expect(gates.evaluate(input).issues.some(issue => issue.code === 'PRODUCTION_REVIEW_BLOCKING')).toBe(true);
    review.targetContentHash = hashProductionValue('previous version');
    expect(gates.evaluate(input).issues.some(issue => issue.code === 'PRODUCTION_REVIEW_BLOCKING')).toBe(false);
  });

  it('manual MV mode compiles without Critic reviews but retains schema, timing and binding gates', () => {
    const source = gateFixture();
    const gates = new ProductionGateEngine();
    const input = { ...source, reviews: [], assignments: source.assignments.filter(a => a.role !== 'CRITIC'), manualMvReview: true, canvasRevision: 0, settingsRevision: 0, capabilityRevision: new ProductionCapabilityRegistry().revision() };
    expect(gates.evaluate(input).valid).toBe(true);
    expect(gates.evaluate({ ...input, manualMvReview: false }).valid).toBe(false);
    const broken = structuredClone(input);
    const shot = broken.artifacts.find(a => a.kind === 'SHOT_PLAN')!;
    if (shot.kind === 'SHOT_PLAN') shot.content.generationDurationMs = 3000;
    expect(gates.evaluate(broken).valid).toBe(false);
  });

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

  it('routes prose differences in continuous action to semantic review instead of claiming a proven discontinuity', () => {
    for (const transition of ['flashback', 'continuous'] as const) {
      const source = gateFixture();
      const first = source.artifacts.find((artifact) => artifact.kind === 'SHOT_PLAN')!;
      if (first.kind !== 'SHOT_PLAN') throw new Error('fixture');
      const next = structuredClone(first);
      next.id = 'next-shot'; next.content.shotId = 'shot-2'; next.content.order = 2;
      next.content.editRange = { startMs: 5000, endMs: 10000 };
      next.content.mv = { takeId: 'take-2', mode: 'story', transition, storyTime: 'past', event: '', audienceInformation: '', section: '', startState: '', endState: '', lyrics: '' };
      source.artifacts.push(next);
      source.plan.artifacts.shotPlanIds.push(next.id);
      const result = new ProductionGateEngine().evaluate({ ...source, canvasRevision: 0, settingsRevision: 0, capabilityRevision: new ProductionCapabilityRegistry().revision() });
      const differences = result.issues.filter((issue) => issue.code === 'PRODUCTION_SHOT_STATE_DESCRIPTION_DIFFERS');
      expect(differences.length > 0).toBe(transition === 'continuous');
      expect(differences.every(issue => issue.severity === 'WARNING')).toBe(true);
    }
  });

  it('requires an image prompt only when the MV camera plan actually requires a keyframe', () => {
    for (const required of [false, true]) {
      const source = gateFixture();
      source.artifacts = source.artifacts.filter(a => a.id !== 'prompt-image-1');
      source.plan.artifacts.promptPackageIds = source.plan.artifacts.promptPackageIds.filter(id => id !== 'prompt-image-1');
      const shot = source.artifacts.find(a => a.kind === 'SHOT_PLAN')!;
      if (shot.kind !== 'SHOT_PLAN') throw new Error('fixture');
      shot.content.keyframe = { required, reason: required ? 'Required blocking' : 'Motion led' };
      shot.content.mv = { takeId: 'take', mode: 'story', transition: 'cut', storyTime: '', event: '', audienceInformation: '', section: '', startState: '', endState: '', lyrics: '' };
      const result = new ProductionGateEngine().evaluate({ ...source, canvasRevision: 0, settingsRevision: 0, capabilityRevision: new ProductionCapabilityRegistry().revision() });
      expect(result.issues.some(issue => issue.code === 'PRODUCTION_KEYFRAME_PROMPT_REQUIRED')).toBe(required);
    }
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
