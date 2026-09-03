import { describe, expect, it } from 'vitest';
import {
  ProductionRoleProfileRegistry,
  type ProductionGenerationTargets,
} from '../src/agent-production/roles/role-profile.registry.js';

const registry = new ProductionRoleProfileRegistry();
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
  it('parses a strict specialist artifact batch', () => {
    const output = registry.parseOutput('STORY_EDITOR', JSON.stringify({ artifacts: [{ content: story }] }));
    expect(output).toMatchObject({ artifacts: [{ content: { title: '夜班车' } }] });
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

  it('losslessly lifts a misplaced video authoredPrompt out of H3 sections', () => {
    const { authoredPrompt, ...videoWithoutAuthoredPrompt } = videoPrompt;
    const output = registry.parseOutput('PROMPT_AUTHOR', JSON.stringify({
      artifacts: [{
        content: {
          ...videoWithoutAuthoredPrompt,
          sections: { authoredPrompt, ...videoPrompt.sections },
        },
      }],
    }), generationTargets) as { artifacts: Array<{ content: typeof videoPrompt }> };

    expect(output.artifacts[0]!.content.authoredPrompt).toBe(authoredPrompt);
    expect(output.artifacts[0]!.content.sections).toEqual(videoPrompt.sections);
  });
});
