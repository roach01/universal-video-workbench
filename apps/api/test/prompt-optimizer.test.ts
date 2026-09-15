import { videoDimensions, type VideoAspectRatio, type VideoResolution } from '@uvb/contracts';
import { describe, expect, it } from 'vitest';
import { buildMinimaxH3SystemPrompt, buildPromptReferenceManifest, cleanFinalPrompt, minimaxH3ReferenceBindingIssues, normalizeMinimaxH3ReferenceTags, removeUnknownCanvasReferenceTokens, stripCanvasReferenceTokens, type PromptReferenceManifestItem } from '../src/worker/prompt-optimizer.js';

describe('MiniMax H3 prompt optimizer', () => {
  it('returns only the final prompt body from a wrapped model response', () => {
    expect(cleanFinalPrompt('### I2VA 最终提示词\n\n```text\nsubject_definitions:\n{{node:image-1}} <Subject 1> keeps the same face.\n```')).toBe(
      'subject_definitions:\n{{node:image-1}} <Subject 1> keeps the same face.',
    );
    expect(cleanFinalPrompt('Final video prompt: camera tracks the subject.')).toBe('camera tracks the subject.');
  });

  it('treats a subject image as identity reference rather than a first-frame anchor', () => {
    const systemPrompt = buildMinimaxH3SystemPrompt([{
      token: '{{node:image-1}}',
      nodeId: 'image-1',
      nodeName: '人物定妆.png',
      nodeType: 'asset.reference',
      mediaKinds: ['image'],
      role: 'subject',
      mediaTags: [{ kind: 'image', tag: '<Picture 1>' }],
      subjectTag: '<Subject 1>',
    }]);

    expect(systemPrompt).toContain('只输出最终提示词正文');
    expect(systemPrompt).toContain('人物/主体参考');
    expect(systemPrompt).toContain('不得把它写成首帧');
    expect(systemPrompt).toContain('按 Ref2VA 编写');
    expect(systemPrompt).toContain('{{node:image-1}}');
    expect(systemPrompt).toContain('多节拍互动可用 2–3 个明确标时');
    expect(systemPrompt).not.toContain('默认一个连续不切镜');
  });

  it('numbers provider media by workflow input order while defining reusable subjects from pictures', () => {
    const graph = {
      nodes: [
        { id: 'character', type: 'asset.reference', name: '人物三视图', position: { x: 0, y: 0 }, config: { assetIds: ['character-image'] } },
        { id: 'scene', type: 'asset.reference', name: '客厅场景', position: { x: 0, y: 120 }, config: { assetIds: ['scene-image'] } },
        { id: 'keyframe', type: 'generate.image', name: '镜头关键帧', position: { x: 0, y: 240 }, config: { prompt: '', size: '9:16', resolution: '2k', imageAssetIds: [] } },
        { id: 'motion', type: 'asset.reference', name: '运镜参考', position: { x: 0, y: 360 }, config: { assetIds: ['motion-video'] } },
        { id: 'video', type: 'generate.video', name: '视频', position: { x: 300, y: 120 }, config: { provider: 'comfyui', comfyUiConfigId: 'cfg', prompt: '', durationSeconds: 5, aspectRatio: '9:16', resolution: '720p' } },
      ],
      edges: [
        { id: 'character-video', source: 'character', target: 'video', referenceRole: 'subject' },
        { id: 'scene-video', source: 'scene', target: 'video', referenceRole: 'scene' },
        { id: 'keyframe-video', source: 'keyframe', target: 'video', referenceRole: 'first-frame' },
        { id: 'motion-video', source: 'motion', target: 'video', referenceRole: 'motion' },
      ],
      viewport: { x: 0, y: 0, zoom: 1 },
    } as const;

    const references = buildPromptReferenceManifest(graph as never, 'video', [
      { nodeId: 'character', mediaKinds: ['image'] },
      { nodeId: 'scene', mediaKinds: ['image'] },
      { nodeId: 'keyframe', mediaKinds: ['image'] },
      { nodeId: 'motion', mediaKinds: ['video'] },
    ]);

    expect(references).toMatchObject([
      { nodeId: 'character', businessTag: '<Subject 1>', mediaTags: [{ kind: 'image', tag: '<Picture 1>' }] },
      { nodeId: 'scene', businessTag: '<Subject 2>', mediaTags: [{ kind: 'image', tag: '<Picture 2>' }] },
      { nodeId: 'keyframe', businessTag: '<Picture 3>', mediaTags: [{ kind: 'image', tag: '<Picture 3>' }] },
      { nodeId: 'motion', businessTag: '<Video 1>', mediaTags: [{ kind: 'video', tag: '<Video 1>' }] },
    ]);
    const systemPrompt = buildMinimaxH3SystemPrompt(references);
    expect(systemPrompt).toContain('<Subject N> is ... derived from <Picture N>');
    expect(systemPrompt).toContain('Picture 编号严格对应工作流图片输入顺序');
    expect(systemPrompt).toContain('subject_definitions');
    expect(systemPrompt).toContain('retention_analysis');
  });

  it('keeps first/last-frame intent alongside identity references in six-section Ref2VA', () => {
    const references: PromptReferenceManifestItem[] = [
      { token: '{{node:person}}', nodeId: 'person', nodeName: '人物', nodeType: 'asset.reference', mediaKinds: ['image'], role: 'subject', mediaTags: [{ kind: 'image', tag: '<Picture 1>' }], subjectTag: '<Subject 1>' },
      { token: '{{node:end}}', nodeId: 'end', nodeName: '终态', nodeType: 'asset.reference', mediaKinds: ['image'], role: 'last-frame', mediaTags: [{ kind: 'image', tag: '<Picture 2>' }] },
      { token: '{{node:previous-tail}}', nodeId: 'previous-tail', nodeName: '上镜实际尾帧', nodeType: 'asset.reference', mediaKinds: ['image'], role: 'first-frame', mediaTags: [{ kind: 'image', tag: '<Picture 3>' }] },
    ];
    const prompt = buildMinimaxH3SystemPrompt(references, { durationSeconds: 15, aspectRatio: '16:9', resolution: '768p', width: 1344, height: 768 }, { referenceMode: 'omni-reference' });
    expect(prompt).toContain('保持 Ref2VA 六段格式');
    expect(prompt).toContain('[keyframe completion]');
    expect(prompt).toContain('last-frame 声明为最后一个 [Shot N] 的尾帧');
    expect(prompt).toContain('不能固定假设 Picture 1/2');
    expect(prompt).toContain(JSON.stringify(references));
    expect(prompt).not.toContain('不得将任何图片声明为起始画面');
    expect(prompt).not.toContain('不得绑定 0 秒');
    expect(prompt).not.toContain('keyframe 只表示不绑定时间');
    // The adapter preserves asset roles; it must not promote a portrait into
    // the opening frame merely because it occupies the first image slot.
    expect(references[0]!.role).toBe('subject');
    expect(references[2]!.mediaTags[0]!.tag).toBe('<Picture 3>');
  });

  it.each([
    [5, '16:9', '480p'],
    [15, '9:16', '720p'],
    [15, '1:1', '1080p'],
  ] as const)('pins %i-second %s %s video constraints in the optimizer prompt', (durationSeconds, aspectRatio, resolution) => {
    const dimensions = videoDimensions(aspectRatio as VideoAspectRatio, resolution as VideoResolution);
    const systemPrompt = buildMinimaxH3SystemPrompt([], { durationSeconds, aspectRatio, resolution, ...dimensions });

    expect(systemPrompt).toContain(`时长：${durationSeconds} 秒`);
    expect(systemPrompt).toContain(`画幅：${aspectRatio}`);
    expect(systemPrompt).toContain(`分辨率：${resolution}，实际输出 ${dimensions.width} × ${dimensions.height}`);
    expect(systemPrompt).toContain('用户文字与以上参数冲突时，必须采用以上参数');
  });

  it('removes only internal canvas tokens before provider submission', () => {
    expect(stripCanvasReferenceTokens('{{node:image-1}} <Subject 1> 在球场运球。')).toBe('<Subject 1> 在球场运球。');
    expect(stripCanvasReferenceTokens('subject_definitions:\n  {{node:image-1}} <Subject 1>: fixed identity')).toBe('subject_definitions:\n  <Subject 1>: fixed identity');
  });

  it('drops hallucinated node tokens before they can render as deleted references', () => {
    const references: PromptReferenceManifestItem[] = [{ token: '{{node:image-1}}', nodeId: 'image-1', nodeName: '人物.png', nodeType: 'asset.reference', mediaKinds: ['image'], role: 'subject', mediaTags: [{ kind: 'image', tag: '<Picture 1>' }], subjectTag: '<Subject 1>', businessTag: '<Subject 1>' }];
    expect(removeUnknownCanvasReferenceTokens('{{node:image-1}} <Subject 1> 与 {{node:invented}} 同行', references)).toBe('{{node:image-1}} <Subject 1> 与 同行');
  });

  it('rebinds H3 Picture and Subject tags to the actual provider input order', () => {
    const references: PromptReferenceManifestItem[] = [
      { token: '{{node:character}}', nodeId: 'character', nodeName: '人物', nodeType: 'asset.reference', mediaKinds: ['image'], role: 'subject', mediaTags: [{ kind: 'image', tag: '<Picture 1>' }], subjectTag: '<Subject 1>', businessTag: '<Subject 1>' },
      { token: '{{node:garage}}', nodeId: 'garage', nodeName: '地下车库', nodeType: 'generate.image', mediaKinds: ['image'], role: 'scene', mediaTags: [{ kind: 'image', tag: '<Picture 2>' }], subjectTag: '<Subject 2>', businessTag: '<Subject 2>' },
      { token: '{{node:keyframe}}', nodeId: 'keyframe', nodeName: '关键画面', nodeType: 'generate.image', mediaKinds: ['image'], role: 'keyframe', mediaTags: [{ kind: 'image', tag: '<Picture 3>' }], businessTag: '<Picture 3>' },
    ];
    const authored = [
      'subject_definitions:',
      '{{node:garage}} <Subject 1> is the fixed garage, derived from <Picture 1>.',
      '{{node:character}} <Subject 2> is the fixed character, derived from <Picture 2>.',
      '{{node:keyframe}} <Picture 3> is the composition reference.',
      '',
      'summary:',
      '<Subject 2> enters <Subject 1> using the composition in <Picture 3>.',
    ].join('\n');

    expect(normalizeMinimaxH3ReferenceTags(authored, references)).toBe([
      'subject_definitions:',
      '{{node:garage}} <Subject 2> is the fixed garage, derived from <Picture 2>.',
      '{{node:character}} <Subject 1> is the fixed character, derived from <Picture 1>.',
      '{{node:keyframe}} <Picture 3> is the composition reference.',
      '',
      'summary:',
      '<Subject 1> enters <Subject 2> using the composition in <Picture 3>.',
    ].join('\n'));
  });

  it('rejects shared token headers and missing media slots before provider submission', () => {
    const references: PromptReferenceManifestItem[] = [
      { token: '{{node:character}}', nodeId: 'character', nodeName: '人物', nodeType: 'generate.image', mediaKinds: ['image'], role: 'subject', mediaTags: [{ kind: 'image', tag: '<Picture 1>' }], subjectTag: '<Subject 1>', businessTag: '<Subject 1>' },
      { token: '{{node:costume}}', nodeId: 'costume', nodeName: '双候选穿搭', nodeType: 'generate.image', mediaKinds: ['image'], role: 'subject', mediaTags: [{ kind: 'image', tag: '<Picture 2>' }, { kind: 'image', tag: '<Picture 3>' }], subjectTag: '<Subject 2>', businessTag: '<Subject 2>' },
      { token: '{{node:scene}}', nodeId: 'scene', nodeName: '场景', nodeType: 'generate.image', mediaKinds: ['image'], role: 'scene', mediaTags: [{ kind: 'image', tag: '<Picture 4>' }], subjectTag: '<Subject 3>', businessTag: '<Subject 3>' },
    ];
    const invalid = [
      '参考画布节点：{{node:character}}、{{node:costume}}、{{node:scene}}',
      'subject_definitions:',
      '<Subject 1> is the character derived from <Picture 1>.',
      '<Subject 2> is the costume derived from <Picture 2>.',
      '<Subject 3> is the scene derived from <Picture 3>.',
    ].join('\n');

    const issues = minimaxH3ReferenceBindingIssues(invalid, references).join('\n');

    expect(issues).toContain('每行只能绑定一个画布节点');
    expect(issues).toContain('双候选穿搭');
    expect(issues).toContain('<Picture 3>');
    expect(issues).toContain('场景');
    expect(issues).toContain('<Picture 4>');
  });

  it('maps an upstream video referenced as first-frame to Picture 1 for tail-frame continuity', () => {
    const graph = {
      nodes: [
        { id: 'shot-1', type: 'generate.video', name: '镜头一', position: { x: 0, y: 0 }, config: {} },
        { id: 'shot-2', type: 'generate.video', name: '镜头二', position: { x: 300, y: 0 }, config: {} },
      ],
      edges: [
        { id: 'shot1-shot2', source: 'shot-1', target: 'shot-2', referenceRole: 'first-frame' },
      ],
      viewport: { x: 0, y: 0, zoom: 1 },
    } as const;

    const references = buildPromptReferenceManifest(graph as never, 'shot-2', [
      { nodeId: 'shot-1', mediaKinds: ['video'] },
    ]);

    expect(references).toMatchObject([
      {
        nodeId: 'shot-1',
        nodeName: '镜头一',
        role: 'first-frame',
        mediaKinds: ['image'],
        businessTag: '<Picture 1>',
        mediaTags: [{ kind: 'image', tag: '<Picture 1>' }],
      },
    ]);

    const systemPrompt = buildMinimaxH3SystemPrompt(references);
    expect(systemPrompt).toContain('首帧参考：用 <Picture N> 明确约束 0.00 秒的初始构图');
    expect(systemPrompt).toContain('继承该视频的尾帧终态作为本镜头首帧');
  });
});
