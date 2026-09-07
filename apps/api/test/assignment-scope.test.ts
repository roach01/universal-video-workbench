import { describe, expect, it } from 'vitest';
import { serializeH3Sections, type ProductionArtifactV1, type ReviewReport } from '@uvb/contracts';
import { selectAssignmentScope, scopeInputArtifacts, scopePromptAuthorInputs, specialistArtifactView, specialistArtifactViews, specialistMusicEvidence } from '../src/agent-production/assignment-scope.js';
import { serializeImagePrompt } from '../src/agent-production/image-prompt.js';
import { parseSyncedLyrics } from '../src/agent-sessions/lyrics-lookup.js';

const fixture = () => [
  { id: 'story', kind: 'STORY', content: { title: 'Complete story' } },
  { id: 'edit', kind: 'EDIT_PLAN', content: { shots: Array.from({ length: 32 }, (_, i) => ({ shotId: `T${i + 1}` })) } },
  { id: 'bible', kind: 'ASSET_BIBLE', content: { characters: [] } },
  ...Array.from({ length: 32 }, (_, i) => ({ id: `shot-${i + 1}`, kind: 'SHOT_PLAN', content: { shotId: `T${i + 1}` } })),
] as unknown as ProductionArtifactV1[];

describe('bounded specialist assignments', () => {
  it('keeps a video scope\'s exact image dependency closure alongside shared anchors without importing unrelated prompts', () => {
    const artifacts = fixture();
    const target = artifacts.find(a => a.id === 'shot-10')! as Extract<ProductionArtifactV1, { kind: 'SHOT_PLAN' }>;
    target.content.continuityKeys = ['room'];
    artifacts.push(...[
      { id: 'room', kind: 'PROMPT_PACKAGE', content: { mediaType: 'IMAGE', shotId: null, nodeStableKey: 'asset:location:room', references: [] } },
      { id: 'keyframe', kind: 'PROMPT_PACKAGE', content: { mediaType: 'IMAGE', shotId: 'T10', nodeStableKey: 'shot:T10:keyframe', references: [{ sourceKind: 'CANVAS_NODE', sourceId: 'asset:prop:letter' }] } },
      { id: 'letter', kind: 'PROMPT_PACKAGE', content: { mediaType: 'IMAGE', shotId: null, nodeStableKey: 'asset:prop:letter', references: [] } },
      { id: 'video-10', kind: 'PROMPT_PACKAGE', content: { mediaType: 'VIDEO', shotId: 'T10', nodeStableKey: 'shot:T10:video', references: [{ sourceKind: 'CANVAS_NODE', sourceId: 'shot:T10:keyframe' }] } },
      { id: 'other-video', kind: 'PROMPT_PACKAGE', content: { mediaType: 'VIDEO', shotId: 'T20', nodeStableKey: 'shot:T20:video', references: [{ sourceKind: 'CANVAS_NODE', sourceId: 'asset:location:other' }] } },
      { id: 'other-room', kind: 'PROMPT_PACKAGE', content: { mediaType: 'IMAGE', shotId: null, nodeStableKey: 'asset:location:other', references: [] } },
    ] as unknown as ProductionArtifactV1[]);
    const before = JSON.stringify(artifacts);
    const inputs = scopePromptAuthorInputs(artifacts, { shotIds: ['T10'], reviewArtifactIds: [], remainingShotIds: [], promptTask: 'VIDEO' });
    expect(inputs.map(a => a.id)).toEqual(['story', 'edit', 'bible', 'shot-9', 'shot-10', 'shot-11', 'room', 'keyframe', 'letter']);
    expect(JSON.stringify(artifacts)).toBe(before);
  });
  it('retains explicit scene looks and their reference images when continuity keys are incomplete', () => {
    const artifacts = fixture();
    const bible = artifacts.find(a => a.kind === 'ASSET_BIBLE')! as Extract<ProductionArtifactV1, { kind: 'ASSET_BIBLE' }>;
    Object.assign(bible.content, {
      characters: [{ id: 'person', continuityKey: 'person' }],
      sceneInstances: [{ id: 'night', locationId: 'warehouse', name: '夜访', periodLabel: '现在' }, { id: 'morning', locationId: 'warehouse', name: '往事', periodLabel: '昨日' }],
      costumes: [
        { id: 'night-look', continuityKey: 'costume.night', characterId: 'person', designMode: 'scene-designed', sceneInstanceIds: ['night'], description: '为夜访设计的短外套' },
        { id: 'morning-look', continuityKey: 'costume.morning', characterId: 'person', designMode: 'preserve-source', retentionReason: '叙事内同一天', sceneInstanceIds: ['morning'] },
        { id: 'unused-look', continuityKey: 'costume.unused', characterId: 'person', sceneInstanceIds: ['elsewhere'] },
      ],
      locations: [{ id: 'warehouse', sceneLocationId: 'warehouse', continuityKey: 'room' }], props: [],
      continuityGraph: ['T9', 'T10', 'T11'].map(shotId => ({ shotId, continuityKeys: ['person'] })),
    });
    const target = artifacts.find(a => a.id === 'shot-10')! as Extract<ProductionArtifactV1, { kind: 'SHOT_PLAN' }>;
    Object.assign(target.content, { sceneInstanceId: 'night', characterLooks: [{ characterId: 'person', costumeId: 'night-look' }], continuityKeys: ['person'] });
    const previous = artifacts.find(a => a.id === 'shot-9')! as Extract<ProductionArtifactV1, { kind: 'SHOT_PLAN' }>;
    Object.assign(previous.content, { sceneInstanceId: 'morning', characterLooks: [{ characterId: 'person', costumeId: 'morning-look' }] });
    artifacts.push(...[
      { id: 'night-image', kind: 'PROMPT_PACKAGE', content: { mediaType: 'IMAGE', shotId: null, nodeStableKey: 'asset:costume:costume.night', references: [] } },
      { id: 'morning-image', kind: 'PROMPT_PACKAGE', content: { mediaType: 'IMAGE', shotId: null, nodeStableKey: 'asset:costume:costume.morning', references: [] } },
      { id: 'room-image', kind: 'PROMPT_PACKAGE', content: { mediaType: 'IMAGE', shotId: null, nodeStableKey: 'asset:location:room', references: [] } },
    ] as unknown as ProductionArtifactV1[]);
    const scope = { shotIds: ['T10'], reviewArtifactIds: [], remainingShotIds: [], promptTask: 'VIDEO' as const };
    const inputs = scopePromptAuthorInputs(artifacts, scope);
    expect(inputs.filter(a => a.kind === 'PROMPT_PACKAGE').map(a => a.id)).toEqual(['night-image', 'room-image']);
    const views = specialistArtifactViews('PROMPT_AUTHOR', inputs, scope);
    expect(views.find(a => a.id === 'bible')!.content).toMatchObject({ sceneInstances: bible.content.sceneInstances, costumes: bible.content.costumes.slice(0, 2), locations: bible.content.locations });
    expect(views.find(a => a.id === 'shot-9')!.content).toMatchObject({ sceneInstanceId: 'morning', characterLooks: previous.content.characterLooks });
    expect(views.find(a => a.id === 'shot-10')!.content).toEqual(target.content);
  });
  it('keeps exact local and adjacent asset states and a readable index of deferred records', () => {
    const artifacts = fixture();
    const bible = artifacts.find(a => a.kind === 'ASSET_BIBLE')! as Extract<ProductionArtifactV1, { kind: 'ASSET_BIBLE' }>;
    Object.assign(bible.content, {
      characters: [{ id: 'person', continuityKey: 'person', identitySource: { sourceId: 'original-portrait' } }],
      costumes: [{ id: 'now', continuityKey: 'costume.now', characterId: 'person' }, { id: 'past', continuityKey: 'costume.past', characterId: 'person' }],
      locations: [{ id: 'room', sceneLocationId: 'room', continuityKey: 'room', axis: 'east door' }],
      props: [{ id: 'letter', continuityKey: 'letter', state0: 'sealed', state1: 'opened', triggerAction: 'right hand opens', fixedStructure: 'single flap' }, { id: 'bag', continuityKey: 'bag', state0: 'right hip' }, { id: 'photo', continuityKey: 'photo', state0: 'in box' }, { id: 'unrelated', continuityKey: 'unrelated', state0: 'do not invent' }],
      referenceAssignments: [{ sourceId: 'original-portrait' }],
      continuityGraph: [{ shotId: 'T9', continuityKeys: ['person', 'bag'] }, { shotId: 'T10', continuityKeys: ['person', 'costume.now', 'letter', 'room'] }, { shotId: 'T11', continuityKeys: ['person', 'bag'] }],
    });
    const revision = { id: 'video', kind: 'PROMPT_PACKAGE', content: { mediaType: 'VIDEO', references: [{ continuityKey: 'photo' }] } } as ProductionArtifactV1;
    const scope = { shotIds: ['T10'], reviewArtifactIds: [], remainingShotIds: [] };
    const original = JSON.stringify(artifacts);
    const view = specialistArtifactViews('PROMPT_AUTHOR', artifacts, scope, [revision]).find(a => a.id === bible.id)!;
    expect(view.content).toMatchObject({ characters: bible.content.characters, referenceAssignments: bible.content.referenceAssignments,
      props: bible.content.props.slice(0, 3), costumes: [bible.content.costumes[0]], locations: bible.content.locations });
    expect(view).toMatchObject({ excerpt: { globalFactsRetained: false, deferredRecords: [expect.objectContaining({ continuityKey: 'costume.past' }), expect.objectContaining({ continuityKey: 'unrelated' })], readMore: { tool: 'production_read_artifact', arguments: { artifactId: bible.id } } } });
    expect(JSON.stringify(artifacts)).toBe(original);
    expect(specialistArtifactViews('CRITIC', artifacts, { ...scope, shotIds: [], reviewArtifactIds: [bible.id] }).find(a => a.id === bible.id)!.content).toEqual(bible.content);
    bible.content.continuityGraph.pop();
    expect(specialistArtifactViews('PROMPT_AUTHOR', artifacts, scope).find(a => a.id === bible.id)!.content).toMatchObject({ props: bible.content.props, costumes: bible.content.costumes });
  });
  it('removes only exactly reproducible lyric exports even without audio analysis', () => {
    const lrc = '[offset:100]\n[00:00.00]first\n[00:05.00]second';
    const parsed = parseSyncedLyrics(lrc, 12);
    const evidence = { lyrics: { lrc, ...parsed, cueCount: 2, match: { durationSeconds: 12 }, evidenceStatus: 'candidate', confidence: 'low', ambiguous: true, plainLyrics: 'independent supplied wording' }, audioAnalysis: null };
    const original = JSON.stringify(evidence);
    const result = specialistMusicEvidence(evidence, []) as typeof evidence;
    expect(result.lyrics).toMatchObject({ lrc, evidenceStatus: 'candidate', confidence: 'low', ambiguous: true, plainLyrics: evidence.lyrics.plainLyrics });
    expect(result.lyrics).not.toHaveProperty('cues');
    expect(result.lyrics).not.toHaveProperty('srt');
    expect(parseSyncedLyrics(result.lyrics.lrc, result.lyrics.match.durationSeconds)).toEqual(parsed);
    expect(JSON.stringify(evidence)).toBe(original);
    evidence.lyrics.cues[0]!.startSeconds = 0.5;
    expect(specialistMusicEvidence(evidence, [])).toEqual(evidence);
    evidence.lyrics.cues = parseSyncedLyrics(lrc, 12).cues;
    evidence.lyrics.srt = 'manually aligned';
    expect(specialistMusicEvidence(evidence, [])).toEqual(evidence);
  });
  it('does not inject downstream prompts into a shot-only review', () => {
    const artifacts = [...fixture(),
      { id: 'video-20', kind: 'PROMPT_PACKAGE', content: { mediaType: 'VIDEO', shotId: 'T20', references: [{ sourceKind: 'CANVAS_NODE', sourceId: 'scene' }] } },
      { id: 'image-scene', kind: 'PROMPT_PACKAGE', content: { mediaType: 'IMAGE', nodeStableKey: 'scene', references: [] } },
    ] as unknown as ProductionArtifactV1[];
    const scope = { shotIds: [], reviewArtifactIds: ['shot-20'], remainingShotIds: [] };
    const input = scopeInputArtifacts(artifacts, scope);
    expect(input.map(a => a.id)).toEqual(['story', 'edit', 'bible', 'shot-19', 'shot-20', 'shot-21']);
    const mixed = scopeInputArtifacts(artifacts, { ...scope, reviewArtifactIds: ['shot-20', 'video-20'] });
    expect(mixed.filter(a => a.kind === 'PROMPT_PACKAGE').map(a => a.id)).toEqual(['video-20', 'image-scene']);
  });
  it('losslessly removes duplicate display text but keeps inconsistent legacy text for review', () => {
    const sections = { subject_definitions: 'identity', summary: '[reference generation] action', retention_analysis: 'fully preserved', detailed_description: 'all original actions', overall_soundscape: 'N/A', non_diegetic_music: 'N/A' };
    const prompt = { id: 'v', kind: 'PROMPT_PACKAGE', contentHash: 'full-hash', content: { mediaType: 'VIDEO', sections, authoredPrompt: serializeH3Sections(sections) } } as ProductionArtifactV1;
    const before = JSON.stringify(prompt);
    const view = specialistArtifactView(prompt);
    expect(view.content).not.toHaveProperty('authoredPrompt');
    expect(view).toHaveProperty('derivedFields.authoredPrompt');
    expect(view.content).toHaveProperty('sections', sections);
    expect(view.contentHash).toBe('full-hash');
    expect(JSON.stringify(prompt)).toBe(before);
    const legacy = { ...prompt, content: { ...prompt.content, authoredPrompt: 'missing sound sections' } } as ProductionArtifactV1;
    expect(specialistArtifactView(legacy).content).toHaveProperty('authoredPrompt', 'missing sound sections');
  });
  it('omits an exactly reconstructible image display copy without changing source text or hashes', () => {
    const content = { mediaType: 'IMAGE', purpose: '用途原文。', scene: '室内\n北窗', subjects: '{{ref:person}}', details: '左肩到右胯', composition: '全身', camera: '70mm', lighting: '自然光', color: '灰蓝', constraints: ['无镜像', '保留毛孔'] } as unknown as import('@uvb/contracts').ImagePromptPackageV1;
    content.authoredPrompt = serializeImagePrompt(content);
    const artifact = { id: 'image', kind: 'PROMPT_PACKAGE', contentHash: 'original-hash', content } as ProductionArtifactV1;
    const before = JSON.stringify(artifact);
    const view = specialistArtifactView(artifact);
    expect(view.content).not.toHaveProperty('authoredPrompt');
    expect(view.content).toMatchObject({ subjects: '{{ref:person}}', details: '左肩到右胯', scene: '室内\n北窗' });
    expect(view).toHaveProperty('derivedFields.authoredPrompt');
    expect(serializeImagePrompt(view.content as typeof content)).toBe(content.authoredPrompt);
    expect(view.contentHash).toBe('original-hash');
    expect(JSON.stringify(artifact)).toBe(before);
    content.authoredPrompt += '\n额外创意要求，不得丢失。';
    expect(specialistArtifactView(artifact).content).toHaveProperty('authoredPrompt', content.authoredPrompt);
  });
  it('keeps shared image producers and nested dependencies in a local prompt review', () => {
    const artifacts = [...fixture(),
      { id: 'image-base', kind: 'PROMPT_PACKAGE', content: { mediaType: 'IMAGE', shotId: null, nodeStableKey: 'base', references: [] } },
      { id: 'image-scene', kind: 'PROMPT_PACKAGE', content: { mediaType: 'IMAGE', shotId: null, nodeStableKey: 'scene', references: [{ sourceKind: 'CANVAS_NODE', sourceId: 'base' }] } },
      { id: 'unused-image', kind: 'PROMPT_PACKAGE', content: { mediaType: 'IMAGE', shotId: null, nodeStableKey: 'unused', references: [] } },
      { id: 'video-20', kind: 'PROMPT_PACKAGE', content: { mediaType: 'VIDEO', shotId: 'T20', references: [{ sourceKind: 'CANVAS_NODE', sourceId: 'scene' }] } },
    ] as unknown as ProductionArtifactV1[];
    const bible = artifacts.find(a => a.kind === 'ASSET_BIBLE')! as Extract<ProductionArtifactV1, { kind: 'ASSET_BIBLE' }>;
    bible.content.continuityGraph = [];
    const scope = { shotIds: [], reviewArtifactIds: ['video-20'], remainingShotIds: [] };
    const input = scopeInputArtifacts(artifacts, scope);
    expect(input.filter(a => a.kind === 'PROMPT_PACKAGE').map(a => a.id)).toEqual(['image-base', 'image-scene', 'video-20']);
    const imageScope = { ...scope, reviewArtifactIds: ['image-scene'] };
    const imageInput = scopeInputArtifacts(artifacts, imageScope);
    const views = specialistArtifactViews('CRITIC', imageInput, imageScope);
    expect(views.find(a => a.id === 'image-scene')!.content).toEqual(artifacts.find(a => a.id === 'image-scene')!.content);
    expect(views.find(a => a.kind === 'EDIT_PLAN')).toMatchObject({ excerpt: { globalFactsRetained: true }, content: { shots: [] } });
    expect(imageInput.some(a => a.id === 'image-base')).toBe(true);
    expect(imageInput.some(a => a.kind === 'SHOT_PLAN')).toBe(false);
  });
  it('sends local measured samples without losing the master hash or pretending to hear music', () => {
    const evidence = { lyrics: { match: 'unverified' }, audioAnalysis: {
      schemaVersion: 'mv-audio-signal.v1', sourceHash: 'master-hash', durationMs: 100_000, audioPerceived: false, beatGridVerified: false,
      signal: { envelope: Array.from({ length: 100 }, (_, i) => ({ startMs: i * 1000, endMs: (i + 1) * 1000, rmsDbFS: -20 })),
        attackCandidates: [{ timeMs: 1000, riseDb: 8, rmsDbFS: -15 }, { timeMs: 50_500, riseDb: 6, rmsDbFS: -16 }], energyChanges: [{ timeMs: 90_000, changeDb: 3 }] },
    } };
    const artifacts = [{ id: 'edit', kind: 'EDIT_PLAN', content: { shots: [{ shotId: 'T20', range: { startMs: 50_000, endMs: 52_000 } }] } }] as unknown as ProductionArtifactV1[];
    const before = JSON.stringify(evidence);
    const result = specialistMusicEvidence(evidence, artifacts, { shotIds: ['T20'], reviewArtifactIds: [], remainingShotIds: [] }) as typeof evidence;
    expect(result.audioAnalysis).toMatchObject({ sourceHash: 'master-hash', durationMs: 100_000, audioPerceived: false, beatGridVerified: false, signal: { attackCandidates: [[50_500, 6, -16]], energyChanges: [{ timeMs: 90_000, changeDb: 3 }] } });
    expect(result.audioAnalysis.signal.envelope.length).toBeLessThan(12);
    expect(JSON.stringify(evidence)).toBe(before);
    expect(specialistMusicEvidence({ lyrics: 'legacy-only' }, artifacts)).toEqual({ lyrics: 'legacy-only' });
  });
  it('bounds per-shot critique but retains the whole edit when that edit is the review target', () => {
    const artifacts = fixture();
    const bible = artifacts.find(a => a.kind === 'ASSET_BIBLE')! as Extract<ProductionArtifactV1, { kind: 'ASSET_BIBLE' }>;
    bible.content.continuityGraph = Array.from({ length: 32 }, (_, i) => ({ shotId: `T${i + 1}`, continuityKeys: ['same-prop'] }));
    const scope = { shotIds: [], reviewArtifactIds: ['shot-20'], remainingShotIds: [] };
    const input = scopeInputArtifacts(artifacts, scope);
    const views = specialistArtifactViews('CRITIC', input, scope);
    expect(views.filter(a => a.kind === 'SHOT_PLAN').map(a => a.id)).toEqual(['shot-19', 'shot-20', 'shot-21']);
    expect(views.find(a => a.kind === 'EDIT_PLAN')).toMatchObject({ excerpt: { contentHashAppliesTo: 'full stored artifact' }, content: { shots: [{ shotId: 'T19' }, { shotId: 'T20' }, { shotId: 'T21' }] } });
    expect(specialistArtifactViews('CRITIC', artifacts, { ...scope, reviewArtifactIds: ['edit'] }).find(a => a.kind === 'EDIT_PLAN')!.content).toEqual(artifacts[1]!.content);
  });
  it('keeps global facts and adjacent cuts in an explicit excerpt without altering source artifacts', () => {
    const artifacts = fixture();
    const bible = artifacts.find(a => a.kind === 'ASSET_BIBLE')! as Extract<ProductionArtifactV1, { kind: 'ASSET_BIBLE' }>;
    bible.content.continuityGraph = Array.from({ length: 32 }, (_, i) => ({ shotId: `T${i + 1}`, continuityKeys: ['same-prop'] }));
    const source = JSON.stringify(artifacts);
    const scope = { shotIds: ['T10', 'T11'], reviewArtifactIds: [], remainingShotIds: [] };
    const views = specialistArtifactViews('PROMPT_AUTHOR', artifacts, scope);
    expect(views.find(a => a.id === 'shot-10')!.content).toEqual(artifacts.find(a => a.id === 'shot-10')!.content);
    expect(views.find(a => a.id === 'shot-9')).toMatchObject({ excerpt: { purpose: 'adjacent cut evidence; target artifacts remain complete' } });
    expect(views.find(a => a.kind === 'EDIT_PLAN')).toMatchObject({ excerpt: { shotIds: ['T10', 'T11', 'T9', 'T12'] }, content: { shots: [{ shotId: 'T9' }, { shotId: 'T10' }, { shotId: 'T11' }, { shotId: 'T12' }] } });
    expect(views.find(a => a.kind === 'ASSET_BIBLE')).toMatchObject({ content: { characters: [], continuityGraph: expect.any(Array) } });
    expect(JSON.stringify(artifacts)).toBe(source);
    expect(specialistArtifactViews('CRITIC', artifacts, scope).find(a => a.kind === 'EDIT_PLAN')!.content).toEqual(artifacts[1]!.content);
  });
  it('authors six unfinished shots without losing the whole story or shipping all shot payloads', () => {
    const artifacts = fixture();
    const scope = selectAssignmentScope('PROMPT_AUTHOR', artifacts, [], {})!;
    expect(scope.shotIds).toEqual(['T1', 'T2', 'T3', 'T4', 'T5', 'T6']);
    expect(scope.remainingShotIds).toHaveLength(26);
    expect(scopeInputArtifacts(artifacts, scope).map((artifact) => artifact.id)).toEqual(['story', 'edit', 'bible', 'shot-1', 'shot-2', 'shot-3', 'shot-4', 'shot-5', 'shot-6', 'shot-7']);
    const completed = { id: 'prompt-1', kind: 'PROMPT_PACKAGE', content: { mediaType: 'VIDEO', shotId: 'T1' } } as ProductionArtifactV1;
    expect(selectAssignmentScope('PROMPT_AUTHOR', [...artifacts, completed], [], {})!.shotIds).toEqual(['T2', 'T3', 'T4', 'T5', 'T6', 'T7']);
  });
  it('dispatches only shots with their own accepted photography instead of inventing missing upstream facts', () => {
    const artifacts = fixture().filter(artifact => artifact.kind !== 'SHOT_PLAN' || ['T2', 'T4'].includes(artifact.content.shotId));
    const scope = selectAssignmentScope('PROMPT_AUTHOR', artifacts, [], {})!;
    expect(scope.shotIds).toEqual(['T2', 'T4']);
    expect(scope.remainingShotIds).toHaveLength(30);
    expect(scope.remainingShotIds).toContain('T1');
    expect(() => selectAssignmentScope('PROMPT_AUTHOR', artifacts, [], { shotIds: ['T2', 'T3'] })).toThrow('缺少已采纳的摄影稿：T3');
    expect(() => selectAssignmentScope('PROMPT_AUTHOR', artifacts.filter(artifact => artifact.kind !== 'SHOT_PLAN'), [], {})).toThrow('待编写镜头尚无已采纳的摄影稿');
  });
  it('requires an explicit scope when the current version still needs repair instead of silently advancing', () => {
    const artifacts = fixture().slice(0, 4);
    artifacts[3]!.contentHash = 'current-hash';
    const review = { targetArtifactId: 'shot-1', targetContentHash: 'current-hash', verdict: 'CHANGES_REQUIRED' } as ReviewReport;
    expect(() => selectAssignmentScope('CINEMATOGRAPHER', artifacts, [review], {})).toThrow('显式指定 shotIds');
    expect(selectAssignmentScope('CINEMATOGRAPHER', artifacts, [review], { shotIds: ['T1'] })?.shotIds).toEqual(['T1']);
    expect(selectAssignmentScope('CINEMATOGRAPHER', artifacts, [{ ...review, targetContentHash: 'old-hash' }], {})?.shotIds[0]).toBe('T2');
    expect(selectAssignmentScope('CINEMATOGRAPHER', artifacts, [review, { ...review, verdict: 'PASS' }], {})?.shotIds[0]).toBe('T2');
  });
  it('allows targeted repair and rejects invented shot IDs', () => {
    expect(selectAssignmentScope('PROMPT_AUTHOR', fixture(), [], { shotIds: ['T20'] })!.shotIds).toEqual(['T20']);
    expect(() => selectAssignmentScope('PROMPT_AUTHOR', fixture(), [], { shotIds: ['missing'] })).toThrow();
  });
  it('gives the critic the exact review version and its shot context', () => {
    const target = { id: 'prompt-20', kind: 'PROMPT_PACKAGE', contentHash: 'hash', content: { mediaType: 'VIDEO', shotId: 'T20' } } as ProductionArtifactV1;
    const artifacts = [...fixture(), target];
    const scope = selectAssignmentScope('CRITIC', artifacts, [], { reviewArtifactIds: ['prompt-20'] })!;
    expect(scopeInputArtifacts(artifacts, scope).map((artifact) => artifact.id)).toEqual(['story', 'edit', 'bible', 'shot-19', 'shot-20', 'shot-21', 'prompt-20']);
  });
  it('does not repeatedly send warnings or unchanged rejected drafts to first-pass review', () => {
    const artifacts = fixture().slice(0, 4).map((artifact, index) => ({ ...artifact, contentHash: `hash-${index}` }));
    const reviews = artifacts.slice(0, 3).map((artifact, index) => ({ targetArtifactId: artifact.id, targetContentHash: artifact.contentHash,
      verdict: ['PASS', 'PASS_WITH_WARNINGS', 'CHANGES_REQUIRED'][index] } as ReviewReport));
    expect(selectAssignmentScope('CRITIC', artifacts, reviews, {})?.reviewArtifactIds).toEqual(['shot-1']);
    expect(selectAssignmentScope('CRITIC', artifacts, reviews, { reviewArtifactIds: ['bible'] })?.reviewArtifactIds).toEqual(['bible']);
    reviews[2]!.targetContentHash = 'obsolete-version';
    expect(selectAssignmentScope('CRITIC', artifacts, reviews, {})?.reviewArtifactIds).toEqual(['bible', 'shot-1']);
  });
});
