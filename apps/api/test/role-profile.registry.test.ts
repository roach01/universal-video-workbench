import { describe, expect, it } from 'vitest';
import { assetBibleV1Schema, serializeH3Sections } from '@uvb/contracts';
import { mvSpecialistInstructions } from '../src/skills/mv-production-system-skill.js';
import { scopeInputArtifacts, scopePromptAuthorInputs, selectAssignmentScope, PRODUCTION_TASK_MAX_CHARS } from '../src/agent-production/assignment-scope.js';
import { DomainError } from '../src/common/domain-error.js';
import {
  ProductionRoleProfileRegistry,
  type ProductionGenerationTargets,
  type RolePromptContext,
} from '../src/agent-production/roles/role-profile.registry.js';

const registry = new ProductionRoleProfileRegistry();
const promptEnvelope = {
  planId: 'plan', sessionId: 'session', artifactVersion: 1, status: 'ACCEPTED' as const,
  schemaVersion: 'prompt-package.v1' as const, authorRole: 'PROMPT_AUTHOR' as const, authorThreadId: 'author',
  contentHash: 'a'.repeat(64), basedOn: [], createdAt: '2026-09-04T00:00:00.000Z',
  acceptedAt: '2026-09-04T00:00:00.000Z', invalidatedAt: null, invalidationReason: null,
};
const story = {
  schemaVersion: 'story-plan.v1' as const,
  title: '夜班车', logline: '末班车司机发现唯一乘客来自未来。', durationMs: 30_000, aspectRatio: '9:16' as const,
  characters: [{ id: 'driver', name: '林', role: '司机', goal: '安全收车', obstacle: '乘客预言事故', stakes: '整车人的命运' }],
  conflict: '遵守路线还是相信预言', stakes: '错误选择会导致事故', reversal: '乘客其实是未来的林',
  beats: [
    { id: 'b1', range: { startMs: 0, endMs: 10_000 }, action: '乘客上车', purpose: '建立谜团', emotionalChange: '平静到警惕' },
    { id: 'b2', range: { startMs: 10_000, endMs: 20_000 }, action: '乘客预警', purpose: '形成选择', emotionalChange: '警惕到恐惧' },
    { id: 'b3', range: { startMs: 20_000, endMs: 30_000 }, action: '司机改道', purpose: '完成反转', emotionalChange: '恐惧到释然' },
  ],
  ending: '空座上留下林未来的工牌', dialogueNotes: '', visualStyleBaseline: '克制写实夜景',
  cameraLanguageBaseline: '稳定中近景，关键时刻缓慢推进', audioBaseline: '发动机与雨刷声', productionNotes: [], assumptions: [],
};

const generationTargets: ProductionGenerationTargets = {
  image: { providerConfigId: 'image-provider-default', modelId: 'gpt-image-2' },
  video: {
    provider: 'autodl',
    modelId: 'minimax_h3_lightx2v_v5_15s',
    capability: {
      provider: 'autodl', modelId: 'minimax_h3_lightx2v_v5_15s', revision: 'test.v1',
      minDurationMs: 5_000, maxDurationMs: 15_000, supportedDurationMs: null,
      aspectRatios: ['16:9', '9:16', '1:1'], resolutions: ['480p', '768p'],
      maxImages: 9, maxVideos: 0, maxAudio: 0, imageRequired: true,
      referenceRoles: ['style', 'subject', 'scene', 'keyframe', 'audio'],
      strictFirstFrame: false, strictLastFrame: false, motionReference: false,
      audioContinuation: false, mediaOrdering: 'EDGE_ORDER',
    },
  },
  aspectRatio: '16:9',
};

const imagePrompt = {
  schemaVersion: 'prompt-package.image.v1' as const,
  mediaType: 'IMAGE' as const,
  shotId: 'shot-1',
  nodeStableKey: 'shot:shot-1:keyframe',
  providerConfigId: 'image-provider-default',
  modelId: 'gpt-image-2',
  purpose: '镜头关键帧', scene: '雨夜街道', subjects: '女孩与纸船', details: '女孩俯身',
  composition: '中景', camera: '固定机位', lighting: '霓虹侧光', color: '青蓝冷调',
  constraints: ['无文字'], references: [], size: '16:9' as const, resolution: '2k' as const,
  generationCount: 1, authoredPrompt: '雨夜街道中女孩俯身拾起纸船。',
};

const videoPrompt = {
  schemaVersion: 'prompt-package.video.v1' as const,
  mediaType: 'VIDEO' as const,
  shotId: 'shot-1',
  nodeStableKey: 'shot:shot-1:video',
  provider: 'autodl' as const,
  modelId: 'minimax_h3_lightx2v_v5_15s',
  aspectRatio: '16:9' as const,
  resolution: '768p' as const,
  generationDurationMs: 5_000,
  generationCount: 1,
  references: [{
    sourceKind: 'CANVAS_NODE' as const, sourceId: 'shot:shot-1:keyframe', role: 'keyframe' as const,
    continuityKey: null, description: '本镜头关键帧',
  }],
  authoredPrompt: '雨夜拾船的完整 H3 语义，不含编译器绑定。',
  sections: {
    subject_definitions: '女孩、纸船与便利店街角身份稳定。',
    summary: '女孩在雨夜拾起纸船。',
    retention_analysis: '保留人物身份、纸船结构与空间方向。',
    detailed_description: '0-3 秒俯身伸手，3-5 秒托起纸船并稳定。',
    overall_soundscape: '雨声与衣料摩擦声。',
    non_diegetic_music: '无，后期另行添加母版音乐。',
  },
};

describe('ProductionRoleProfileRegistry', () => {
  it.each(['PROMPT_AUTHOR', 'CRITIC'] as const)('keeps music uncertainty available to %s without directing it into H3 prose', (role) => {
    const musicEvidence = {
      lyrics: { status: 'UNVERIFIED', lrc: '', candidateConfidence: 0.4 },
      audioAnalysis: {
        schemaVersion: 'mv-audio-signal.v1', assetId: 'actual-master', sourceHash: 'actual-source-hash', durationMs: 217_574,
        audioPerceived: false, semanticAnalysis: false, beatGridVerified: false, lipSyncVerified: false,
        limitations: ['PCM energy events are not verified beats.'],
      },
    };
    const context: RolePromptContext = {
      role, assignmentId: 'evidence-boundary',
      plan: { request: { originalPrompt: '做原曲对口型MV' }, routing: { profile: 'MULTI_SHOT', reasonCodes: ['MUSIC_VIDEO_WORKFLOW'] } } as RolePromptContext['plan'],
      inputArtifacts: [{ ...promptEnvelope, id: 'video', kind: 'PROMPT_PACKAGE', content: videoPrompt }],
      scope: { shotIds: ['shot-1'], reviewArtifactIds: role === 'CRITIC' ? ['video'] : [], remainingShotIds: [] },
      contextSummary: { focusedNodeIds: [], availableAssetFacts: [], musicEvidence }, generationTargets,
    };
    const original = JSON.stringify(context);
    const prompt = registry.buildPrompt(context);
    const scoped = JSON.parse(prompt.split('SCOPED_CONTEXT=')[1]!);
    expect(scoped.musicEvidence).toEqual(musicEvidence);
    expect(prompt).toContain('H3生成正文与核验证据分离');
    expect(prompt).toContain('content.sections六段只保留生成视频所需');
    expect(prompt).toContain('retention_analysis描述引用内容如何保留、复制或参考');
    expect(prompt).toContain('本角色新发现的限制用production_progress简短报告');
    expect(prompt).toContain('PromptPackage没有审计字段，不新增Schema字段');
    expect(prompt).toContain('未经验证的歌词、乐器、BPM、主副歌或精确重拍不得猜测');
    expect(prompt).toContain('Critic检查事实与引用是否成立，不要求把这些核验说明补回生成正文');
    expect(scoped.inputArtifacts[0].content.sections).toEqual(videoPrompt.sections);
    expect(JSON.stringify(context)).toBe(original);
  });

  it('does not add video evidence instructions to reference-image work', () => {
    const context: RolePromptContext = {
      role: 'PROMPT_AUTHOR', assignmentId: 'images-only',
      plan: { request: { originalPrompt: '人物参考图' }, routing: { profile: 'MULTI_SHOT' } } as RolePromptContext['plan'],
      inputArtifacts: [], scope: { shotIds: ['shot-1'], reviewArtifactIds: [], remainingShotIds: [], promptTask: 'REFERENCE_IMAGES' },
      contextSummary: { focusedNodeIds: [], availableAssetFacts: [] }, generationTargets,
    };
    expect(registry.buildPrompt(context)).not.toContain('H3生成正文与核验证据分离');
  });

  it('gives authors only creative follow-up clauses and rejects workflow controls in their output', () => {
    const context: RolePromptContext = { role: 'STORY_EDITOR', assignmentId: 'lanes', plan: { request: { originalPrompt: '做十一年双线MV。程序已修复，恢复生成。' }, routing: { profile: 'MULTI_SHOT' } } as RolePromptContext['plan'],
      inputArtifacts: [], contextSummary: { focusedNodeIds: [], availableAssetFacts: [], userFeedback: ['女主穿蓝色。暂停生成，等待程序修复。'], executionControl: { instructions: ['HOLD: pending validator repair'] } }, generationTargets };
    const scoped = JSON.parse(registry.buildPrompt(context).split('SCOPED_CONTEXT=')[1]!);
    expect(scoped.userRequest).toBe('做十一年双线MV。');
    expect(scoped.creativeDirectives).toEqual(['女主穿蓝色。']);
    expect(scoped).not.toHaveProperty('executionControl');
    expect(scoped).not.toHaveProperty('userFeedback');
    expect(() => registry.parseOutput('STORY_EDITOR', JSON.stringify({ artifacts: [{ content: { ...story, audioBaseline: '演唱生成暂停' } }] }))).toThrowError(expect.objectContaining({ code: 'PRODUCTION_OPERATIONAL_CONTENT' }));
  });
  it('defers image prose for video writing but retains exact video targets, image revision targets and read access', () => {
    const image: RolePromptContext['inputArtifacts'][number] = { ...promptEnvelope, id: 'scene', kind: 'PROMPT_PACKAGE', status: 'INVALIDATED', contentHash: 'image-hash', content: { ...imagePrompt, shotId: null, scene: 'Exact image detail. '.repeat(1800) } };
    const video = { id: 'video', kind: 'PROMPT_PACKAGE', contentHash: 'video-hash', content: videoPrompt } as RolePromptContext['inputArtifacts'][number];
    const context: RolePromptContext = { role: 'PROMPT_AUTHOR', assignmentId: 'index', plan: { request: { originalPrompt: 'MV' }, routing: { profile: 'MULTI_SHOT' } } as RolePromptContext['plan'],
      inputArtifacts: [video], revisionSources: [image], scope: { shotIds: ['shot-1'], reviewArtifactIds: [], remainingShotIds: [] }, contextSummary: { focusedNodeIds: [], availableAssetFacts: [] }, generationTargets };
    const original = JSON.stringify(context);
    const prompt = registry.buildPrompt(context);
    const index = JSON.parse(prompt.split('SCOPED_CONTEXT=')[1]!);
    expect(index.inputArtifacts[0].content).toEqual(videoPrompt);
    expect(index.revisionSources[0]).toMatchObject({ id: 'scene', status: 'INVALIDATED', contentHash: 'image-hash', excerpt: { readMore: { tool: 'production_read_artifact', arguments: { artifactId: 'scene' } } } });
    expect(index.revisionSources[0].content).not.toHaveProperty('scene');
    expect(prompt).not.toContain('Exact image detail.');
    expect(JSON.stringify(context)).toBe(original);
    const explicit = JSON.parse(registry.buildPrompt({ ...context, scope: { ...context.scope!, revisionArtifactIds: ['scene'] } }).split('SCOPED_CONTEXT=')[1]!);
    expect(explicit.revisionSources[0].content).toEqual(image.content);
    const referenceTask = JSON.parse(registry.buildPrompt({ ...context, scope: { ...context.scope!, promptTask: 'REFERENCE_IMAGES' } }).split('SCOPED_CONTEXT=')[1]!);
    expect(referenceTask.revisionSources[0].content).toEqual(image.content);
  });

  it('provides measured author batches that cover every shot without dropping its action or image bindings', () => {
    const ids = ['one', 'two', 'three', 'four'];
    const image = { id: 'shared-image', kind: 'PROMPT_PACKAGE', contentHash: 'h', content: { ...imagePrompt, shotId: null, nodeStableKey: 'asset:location:shared-scene', references: [{ sourceKind: 'ASSET', sourceId: 'real-image', role: 'scene' }] } };
    const edit = { id: 'edit', kind: 'EDIT_PLAN', content: { shots: ids.map((shotId, i) => ({ shotId, range: { startMs: i * 6000, endMs: (i + 1) * 6000 } })) } };
    const artifacts = [image, edit, ...ids.map(id => ({ id: `shot-${id}`, kind: 'SHOT_PLAN', contentHash: id, content: { shotId: id, continuityKeys: ['shared-scene'], generationDurationMs: 6000, action: `${id}:` + 'Keep the complete precise action. '.repeat(250) } }))] as RolePromptContext['inputArtifacts'];
    const context: RolePromptContext = { role: 'PROMPT_AUTHOR', assignmentId: 'capacity', plan: { request: { originalPrompt: 'MV' }, routing: { profile: 'MULTI_SHOT' } } as RolePromptContext['plan'], scope: { shotIds: ids, reviewArtifactIds: [], remainingShotIds: [] }, inputArtifacts: artifacts, revisionSources: ids.map(id => ({ id: `old-${id}`, kind: 'PROMPT_PACKAGE', contentHash: id, content: { ...videoPrompt, shotId: id, authoredPrompt: 'Complete original video prose. '.repeat(750) } })) as RolePromptContext['inputArtifacts'], contextSummary: { focusedNodeIds: [], availableAssetFacts: [] }, generationTargets };
    context.authorBatchArtifacts = { accepted: artifacts, revisionSources: context.revisionSources! };
    let failure: DomainError | undefined;
    try { registry.buildPrompt(context); } catch (error) { failure = error as DomainError; }
    expect(failure?.code).toBe('PRODUCTION_ASSIGNMENT_CONTEXT_TOO_LARGE');
    const recovery = (failure!.details as { recovery: { suggestedAssignments: Array<{ arguments: { shotIds: string[] }; contextCharacters: number }>; blockedShotIds: string[] } }).recovery;
    expect(recovery.blockedShotIds).toEqual([]);
    expect(recovery.suggestedAssignments.flatMap(batch => batch.arguments.shotIds)).toEqual(ids);
    for (const batch of recovery.suggestedAssignments) {
      const scope = selectAssignmentScope('PROMPT_AUTHOR', artifacts, [], { shotIds: batch.arguments.shotIds })!;
      const inputArtifacts = scopePromptAuthorInputs(artifacts, scope);
      const revisionSources = context.revisionSources!.filter(artifact => scope.shotIds.includes((artifact.content as { shotId: string }).shotId));
      const prompt = registry.buildPrompt({ ...context, scope, inputArtifacts, revisionSources });
      expect(prompt.length).toBe(batch.contextCharacters);
      expect(prompt.length).toBeLessThan(PRODUCTION_TASK_MAX_CHARS);
      const view = JSON.parse(prompt.split('SCOPED_CONTEXT=')[1]!);
      expect(view).not.toHaveProperty('authorBatchArtifacts');
      for (const id of scope.shotIds) expect(view.inputArtifacts.find((a: { id: string }) => a.id === `shot-${id}`).content).toEqual(artifacts.find(a => a.id === `shot-${id}`)!.content);
      expect(prompt).toContain('real-image');
      expect(view.revisionSources.map((artifact: { id: string }) => artifact.id)).toEqual(revisionSources.map(artifact => artifact.id));
      for (const source of revisionSources) expect(view.revisionSources.find((artifact: { id: string }) => artifact.id === source.id).content).toEqual(source.content);
    }
  });

  it('provides measured review batches with every target and shared image dependency intact', () => {
    const artifacts = [
      { id: 'story', kind: 'STORY', content: story },
      { id: 'shared-image', kind: 'PROMPT_PACKAGE', content: { ...imagePrompt, shotId: null, nodeStableKey: 'shared-scene' } },
      ...['one', 'two'].flatMap(id => {
        const sections = { ...videoPrompt.sections, detailed_description: `${id}:` + 'Precise action and continuity. '.repeat(1300) };
        return [
          { id: `shot-${id}`, kind: 'SHOT_PLAN', content: { shotId: id, startState: 'sealed', endState: 'opened' } },
          { id: `video-${id}`, kind: 'PROMPT_PACKAGE', content: { ...videoPrompt, shotId: id, sections, authoredPrompt: serializeH3Sections(sections), references: [{ sourceKind: 'CANVAS_NODE', sourceId: 'shared-scene', role: 'scene' }] } },
        ];
      }),
    ] as RolePromptContext['inputArtifacts'];
    const ids = ['shot-one', 'shot-two', 'video-one', 'video-two'];
    const context: RolePromptContext = {
      role: 'CRITIC', assignmentId: 'capacity-review',
      plan: { request: { originalPrompt: '制作 MV' }, routing: { profile: 'MULTI_SHOT' } } as RolePromptContext['plan'],
      scope: { shotIds: [], reviewArtifactIds: ids, remainingShotIds: [] }, inputArtifacts: artifacts,
      contextSummary: { focusedNodeIds: [], availableAssetFacts: [] }, generationTargets,
    };
    const original = JSON.stringify(context);
    let failure: DomainError | undefined;
    try { registry.buildPrompt(context); } catch (error) { failure = error as DomainError; }
    expect(failure?.code).toBe('PRODUCTION_ASSIGNMENT_CONTEXT_TOO_LARGE');
    const recovery = (failure!.details as { recovery: { suggestedAssignments: Array<{ arguments: { role: 'CRITIC'; reviewArtifactIds: string[] }; contextCharacters: number }>; blockedArtifactIds: string[] } }).recovery;
    expect(recovery.blockedArtifactIds).toEqual([]);
    expect(recovery.suggestedAssignments.map(batch => batch.arguments.reviewArtifactIds)).toEqual([['shot-one', 'video-one'], ['shot-two', 'video-two']]);
    for (const batch of recovery.suggestedAssignments) {
      const scope = { ...context.scope!, reviewArtifactIds: batch.arguments.reviewArtifactIds };
      const prompt = registry.buildPrompt({ ...context, scope, inputArtifacts: scopeInputArtifacts(artifacts, scope) });
      expect(prompt.length).toBe(batch.contextCharacters);
      expect(prompt.length).toBeLessThanOrEqual(PRODUCTION_TASK_MAX_CHARS);
      const input = JSON.parse(prompt.split('SCOPED_CONTEXT=').at(-1)!).inputArtifacts;
      expect(input.some((artifact: { id: string }) => artifact.id === 'shared-image')).toBe(true);
      for (const id of batch.arguments.reviewArtifactIds) {
        const source = artifacts.find(artifact => artifact.id === id)!;
        const actual = input.find((artifact: { id: string }) => artifact.id === id).content;
        if (source.kind === 'PROMPT_PACKAGE' && source.content.mediaType === 'VIDEO') expect(actual.sections).toEqual(source.content.sections);
        else expect(actual).toEqual(source.content);
      }
    }
    expect(JSON.stringify(context)).toBe(original);
    expect(failure!.message).toContain('无需提高上限或等待程序修复');
  });

  it('identifies genuinely oversized single targets instead of suggesting the same failed review', () => {
    const context: RolePromptContext = {
      role: 'CRITIC', assignmentId: 'capacity-review',
      plan: { request: { originalPrompt: '审核' }, routing: { profile: 'MULTI_SHOT' } } as RolePromptContext['plan'],
      scope: { shotIds: [], reviewArtifactIds: ['huge', 'small'], remainingShotIds: [] },
      inputArtifacts: [
        { ...promptEnvelope, id: 'huge', kind: 'PROMPT_PACKAGE', content: { ...imagePrompt, authoredPrompt: 'x'.repeat(PRODUCTION_TASK_MAX_CHARS) } },
        { ...promptEnvelope, id: 'small', kind: 'PROMPT_PACKAGE', content: imagePrompt },
      ],
      contextSummary: { focusedNodeIds: [], availableAssetFacts: [] }, generationTargets,
    };
    expect(() => registry.buildPrompt(context)).toThrowError(expect.objectContaining({ details: expect.objectContaining({ recovery: {
      suggestedAssignments: [{ arguments: { role: 'CRITIC', reviewArtifactIds: ['small'] }, contextCharacters: expect.any(Number) }],
      blockedArtifactIds: ['huge'],
    } }) }));
  });

  it('sends an identical revision draft once but retains distinct source versions in full', () => {
    const artifact = { id: 'video-1', kind: 'PROMPT_PACKAGE', contentHash: 'h1', content: videoPrompt } as RolePromptContext['inputArtifacts'][number];
    const context: RolePromptContext = {
      role: 'PROMPT_AUTHOR', assignmentId: 'assignment-1',
      plan: { id: 'plan-1', revision: 1, planHash: 'hash', request: { originalPrompt: '制作MV' }, routing: { profile: 'MULTI_SHOT' } } as RolePromptContext['plan'],
      inputArtifacts: [artifact], revisionSources: [structuredClone(artifact)],
      contextSummary: { focusedNodeIds: [], availableAssetFacts: [] }, generationTargets,
    };
    const read = () => JSON.parse(registry.buildPrompt(context).split('SCOPED_CONTEXT=').at(-1)!);
    const deduped = read();
    expect(deduped.inputArtifacts).toEqual([]);
    expect(deduped.revisionSources[0].content).toEqual(videoPrompt);
    for (const source of [
      { ...artifact, id: 'video-old' },
      { ...artifact, contentHash: 'h2' },
      { ...artifact, content: { ...videoPrompt, authoredPrompt: 'A distinct legacy draft.' } },
    ]) {
      context.revisionSources = [source as typeof artifact];
      const retained = read();
      expect(retained.inputArtifacts[0].content).toEqual(videoPrompt);
      expect(retained.revisionSources[0].content).toEqual(source.content);
    }
  });

  it('gives MV leaf roles scoped writing duties without the Director tool loop', () => {
    const prompt = mvSpecialistInstructions('STORY_EDITOR');
    expect(prompt).toContain('beat 不是最终剪辑镜头');
    expect(prompt).not.toContain('必须先调用');
    expect(prompt).not.toContain('mv_generate');
    expect(prompt).not.toContain('{{{input}}}');
    expect(mvSpecialistInstructions('PROMPT_AUTHOR')).toContain('由编译器分配 Subject/Picture/Audio 编号');
    expect(mvSpecialistInstructions('PROMPT_AUTHOR')).toContain('在已有证据/审计记录或production_progress明确标记，不写进最终H3六段');
    expect(mvSpecialistInstructions('EDITOR')).toContain('通过mv.mode明确story/performance/insert用途');
    expect(mvSpecialistInstructions('EDITOR')).toContain('通过mv.storyTime填写1–120字的年代说明');
    expect(mvSpecialistInstructions('EDITOR')).toContain('未知字段省略，不猜测年代');
  });
  it('parses a strict specialist artifact batch', () => {
    const output = registry.parseOutput('STORY_EDITOR', JSON.stringify({ artifacts: [{ content: story }] }));
    expect(output).toMatchObject({ artifacts: [{ content: { title: '夜班车' } }] });
  });
  it('requires explicit scene looks from new continuity authors while retaining legacy schema readability', () => {
    const bible = assetBibleV1Schema.parse({
      schemaVersion: 'asset-bible.v1', characters: [{ id: 'actor', continuityKey: 'actor', name: '小伟',
        identitySource: { sourceKind: 'USER_ASSET', sourceId: 'uploaded-actor', facts: [] }, visualDescription: '短发演员', needsBaseTurnaround: false }],
      costumes: [{ id: 'rain-look', continuityKey: 'rain-look', characterId: 'actor', sceneIds: ['street'],
        description: '本场黑色雨衣', source: { sourceKind: 'GENERATED_ANCHOR', sourceId: null, facts: [] }, turnaroundRequired: true }],
      locations: [{ id: 'location', continuityKey: 'street', sceneLocationId: 'street', name: '街道', location: '雨夜街道', geo: '街道纵深', lighting: '路灯', axis: '东西方向' }],
      props: [], continuityGraph: [],
    });
    const raw = () => JSON.stringify({ artifacts: [{ content: bible }] });
    expect(assetBibleV1Schema.safeParse(bible).success).toBe(true);
    expect(() => registry.parseOutput('CONTINUITY_DESIGNER', raw())).toThrow('sceneInstances');
    bible.sceneInstances = [{ id: 'night', locationId: 'street', name: '雨夜追赶', periodLabel: '现在' }];
    bible.costumes[0]!.designMode = 'scene-designed';
    bible.costumes[0]!.sceneInstanceIds = ['night'];
    expect(() => registry.parseOutput('CONTINUITY_DESIGNER', raw())).not.toThrow();
    bible.costumes[0]!.designMode = 'preserve-source';
    expect(() => registry.parseOutput('CONTINUITY_DESIGNER', raw())).toThrow('retentionReason');
    bible.costumes[0]!.retentionReason = '用户明确要求保留上传的黑色雨衣';
    expect(() => registry.parseOutput('CONTINUITY_DESIGNER', raw())).not.toThrow();
  });

  it('accepts one enclosing json fence but rejects explanatory prose', () => {
    expect(registry.parseOutput('STORY_EDITOR', `\`\`\`json\n${JSON.stringify({ artifacts: [{ content: story }] })}\n\`\`\``))
      .toHaveProperty('artifacts');
    expect(() => registry.parseOutput('STORY_EDITOR', `这是结果：${JSON.stringify({ artifacts: [{ content: story }] })}`))
      .toThrowError(expect.objectContaining({ code: 'PRODUCTION_ROLE_OUTPUT_NOT_JSON' }));
  });

  it('ignores provider trailer text after one complete root object without repairing malformed JSON', () => {
    const valid = JSON.stringify({ artifacts: [{ content: story }] });
    expect(registry.parseOutput('STORY_EDITOR', `${valid}<provider:end>`)).toHaveProperty('artifacts');
    expect(() => registry.parseOutput('STORY_EDITOR', `${valid.slice(0, -2)}<provider:end>`))
      .toThrowError(expect.objectContaining({ code: 'PRODUCTION_ROLE_OUTPUT_NOT_JSON' }));
  });

  it('returns precise schema paths for malformed output', () => {
    expect(() => registry.parseOutput('STORY_EDITOR', JSON.stringify({ artifacts: [{ content: { title: '缺字段' } }] })))
      .toThrowError(expect.objectContaining({ code: 'PRODUCTION_ROLE_OUTPUT_INVALID', message: expect.stringContaining('artifacts.0.content') }));
  });

  it('keeps each role scoped to one output contract', () => {
    expect(registry.get('EDITOR')).toMatchObject({ outputKind: 'EDIT_PLAN', version: 'editor-rhythm.v1', maxAttempts: 2 });
    expect(registry.get('CRITIC')).toMatchObject({ outputKind: null, version: 'independent-critic.v1' });
  });

  it('normalizes nested discriminated unions to provider-compatible anyOf schemas', () => {
    const schema = registry.outputJsonSchema('PROMPT_AUTHOR');
    const assertStrictObjects = (value: unknown): void => {
      if (Array.isArray(value)) {
        value.forEach(assertStrictObjects);
        return;
      }
      if (!value || typeof value !== 'object') return;
      const record = value as Record<string, unknown>;
      if (record.type === 'object' && record.properties && typeof record.properties === 'object') {
        expect(new Set(record.required as string[])).toEqual(new Set(Object.keys(record.properties)));
      }
      Object.values(record).forEach(assertStrictObjects);
    };
    expect(schema).toMatchObject({ type: 'object' });
    expect(JSON.stringify(schema)).not.toContain('"oneOf"');
    expect(JSON.stringify(schema)).toContain('"anyOf"');
    expect(JSON.stringify(schema)).not.toContain('"targetToken"');
    assertStrictObjects(schema);
  });

  it('pins prompt packages to the server-selected generation targets', () => {
    const schema = registry.outputJsonSchema('PROMPT_AUTHOR', generationTargets);
    const mediaBranches: Record<string, unknown>[] = [];
    const visit = (value: unknown): void => {
      if (Array.isArray(value)) {
        value.forEach(visit);
        return;
      }
      if (!value || typeof value !== 'object') return;
      const record = value as Record<string, unknown>;
      const properties = record.properties as Record<string, unknown> | undefined;
      const mediaType = properties?.mediaType as Record<string, unknown> | undefined;
      if (mediaType?.const === 'IMAGE' || mediaType?.const === 'VIDEO') mediaBranches.push(record);
      Object.values(record).forEach(visit);
    };
    visit(schema);

    const imageBranch = mediaBranches.find((branch) => ((branch.properties as Record<string, unknown>).mediaType as Record<string, unknown>).const === 'IMAGE')!;
    const imageFields = imageBranch.properties as Record<string, Record<string, unknown>>;
    expect(imageFields.providerConfigId!.const).toBe('image-provider-default');
    expect(imageFields.modelId!.const).toBe('gpt-image-2');
    expect(imageFields.size!.const).toBe('16:9');

    const videoBranch = mediaBranches.find((branch) => ((branch.properties as Record<string, unknown>).mediaType as Record<string, unknown>).const === 'VIDEO')!;
    const videoFields = videoBranch.properties as Record<string, Record<string, unknown>>;
    expect(videoFields.provider!.const).toBe('autodl');
    expect(videoFields.modelId!.const).toBe('minimax_h3_lightx2v_v5_15s');
    expect(videoFields.aspectRatio!.const).toBe('16:9');
    expect(videoFields.resolution!.enum).toEqual(['480p', '768p']);
    expect(videoFields.authoredPrompt).toBeUndefined();
    expect(videoBranch.required).not.toContain('authoredPrompt');
    expect(imageFields.authoredPrompt).toBeDefined();
  });

  it('rejects a schema-valid prompt package that changes the configured generation target', () => {
    expect(() => registry.parseOutput('PROMPT_AUTHOR', JSON.stringify({
      artifacts: [{
        content: { ...imagePrompt, providerConfigId: null, modelId: null },
      }],
    }), generationTargets)).toThrowError(expect.objectContaining({ code: 'PRODUCTION_GENERATION_TARGET_MISMATCH' }));

    expect(registry.parseOutput('PROMPT_AUTHOR', JSON.stringify({
      artifacts: [{ content: imagePrompt }],
    }), generationTargets)).toHaveProperty('artifacts');
  });

  it('derives video display text from the validated six sections, including legacy duplicated output', () => {
    const { authoredPrompt, ...videoWithoutAuthoredPrompt } = videoPrompt;
    const output = registry.parseOutput('PROMPT_AUTHOR', JSON.stringify({
      artifacts: [{
        content: {
          ...videoWithoutAuthoredPrompt,
          sections: { authoredPrompt, ...videoPrompt.sections },
        },
      }],
    }), generationTargets) as { artifacts: Array<{ content: typeof videoPrompt }> };

    expect(output.artifacts[0]!.content.authoredPrompt).toBe(serializeH3Sections(videoPrompt.sections));
    expect(output.artifacts[0]!.content.sections).toEqual(videoPrompt.sections);
    const sectionsOnly = registry.parseOutput('PROMPT_AUTHOR', JSON.stringify({ artifacts: [{ content: videoWithoutAuthoredPrompt }] }), generationTargets) as { artifacts: Array<{ content: typeof videoPrompt }> };
    expect(sectionsOnly.artifacts[0]!.content.authoredPrompt).toBe(serializeH3Sections(videoPrompt.sections));
    const divergent = registry.parseOutput('PROMPT_AUTHOR', JSON.stringify({ artifacts: [{ content: { ...videoPrompt, authoredPrompt: 'wrong fourth heading and missing sound sections' } }] }), generationTargets) as { artifacts: Array<{ content: typeof videoPrompt }> };
    expect(divergent.artifacts[0]!.content.authoredPrompt).toBe(serializeH3Sections(videoPrompt.sections));
    const { overall_soundscape: _sound, ...missingSound } = videoPrompt.sections;
    expect(() => registry.parseOutput('PROMPT_AUTHOR', JSON.stringify({ artifacts: [{ content: { ...videoPrompt, sections: missingSound } }] }), generationTargets)).toThrow('输出不符合');
  });

  it('accepts source markers but rejects premature media numbering during draft validation', () => {
    const sections = { ...videoPrompt.sections, detailed_description: '{{ref:shot:shot-1:keyframe}} moves toward the door.' };
    expect(registry.parseOutput('PROMPT_AUTHOR', JSON.stringify({ artifacts: [{ content: { ...videoPrompt, sections } }] }), generationTargets)).toHaveProperty('artifacts');
    for (const token of ['<Subject 1>', '<Subject1>', '<Picture 2>', '<Video 1>', '<Audio 1>', '{{node:fake}}']) {
      expect(() => registry.parseOutput('PROMPT_AUTHOR', JSON.stringify({ artifacts: [{ content: {
        ...videoPrompt, sections: { ...sections, detailed_description: `${token} moves toward the door.` },
      } }] }), generationTargets)).toThrowError(expect.objectContaining({
        code: 'PRODUCTION_PROMPT_BINDING_PRECOMPILED',
        message: expect.stringContaining('artifacts.0.content.sections.detailed_description'),
      }));
    }
  });
});
