import { describe, expect, it } from 'vitest';
import { canvasGraphSchema, createTextProviderConfigInputSchema, generatedMediaNodeDimensions, normalizeComfyUiOmniReferencePrompt, normalizeComfyUiReferenceRole, registerInputSchema, renderRichTextTemplate, textProviderConfigSchema, validateRunnableGraph } from '../src/index.js';

const textNode = {
  id: 'input-1',
  type: 'input.text' as const,
  name: '创意简报',
  position: { x: 0, y: 0 },
  config: { text: '雨夜中的未来城市' },
};

describe('canvas contract', () => {
  it('loads legacy review fields without retaining them or losing generated results', () => {
    const resultSnapshot = { output: { assetIds: ['generated'] }, artifacts: [], capturedAt: '2026-09-15T00:00:00.000Z' };
    const graph = canvasGraphSchema.parse({ nodes: [{
      id: 'image', type: 'generate.image', name: '图片', position: { x: 0, y: 0 }, config: { prompt: '城市' }, resultSnapshot,
      coverAssetId: 'generated', selectedOutputAssetId: 'old-selection', mediaReview: { assetId: 'generated', status: 'rejected', graphHash: 'stale' },
    }], edges: [], viewport: { x: 0, y: 0, zoom: 1 } });
    expect(graph.nodes[0]).not.toHaveProperty('selectedOutputAssetId');
    expect(graph.nodes[0]).not.toHaveProperty('mediaReview');
    expect(graph.nodes[0]?.resultSnapshot).toEqual(resultSnapshot);
    expect(graph.nodes[0]?.coverAssetId).toBe('generated');
  });

  it('defaults images to 2K while preserving explicit resolution and quality', () => {
    const graph = canvasGraphSchema.parse({
      nodes: [
        { id: 'default-image', type: 'generate.image', name: '默认', position: { x: 0, y: 0 }, config: { prompt: '城市' } },
        { id: 'explicit-image', type: 'generate.image', name: '自定义', position: { x: 220, y: 0 }, config: { prompt: '城市', resolution: '1k', quality: 'xhigh' } },
      ], edges: [], viewport: { x: 0, y: 0, zoom: 1 },
    });
    expect(graph.nodes[0]?.config).toMatchObject({ resolution: '2k' });
    expect(graph.nodes[1]?.config).toMatchObject({ resolution: '1k', quality: 'xhigh' });
  });

  it('accepts an acyclic supported graph and returns execution order', () => {
    const graph = canvasGraphSchema.parse({
      nodes: [
        textNode,
        {
          id: 'text-1',
          type: 'generate.text',
          name: '脚本扩写',
          position: { x: 220, y: 0 },
          config: { textProviderConfigId: 'text-config-1', textModelId: 'deepseek-v4-flash', prompt: '扩写上游内容' },
        },
      ],
      edges: [{ id: 'edge-1', source: 'input-1', target: 'text-1' }],
      viewport: { x: 0, y: 0, zoom: 1 },
    });

    expect(validateRunnableGraph(graph)).toEqual({ valid: true, errors: [], order: ['input-1', 'text-1'] });
  });

  it('rejects a cyclic graph', () => {
    const graph = canvasGraphSchema.parse({
      nodes: [
        textNode,
        { ...textNode, id: 'input-2', name: '补充输入' },
      ],
      edges: [
        { id: 'edge-1', source: 'input-1', target: 'input-2' },
        { id: 'edge-2', source: 'input-2', target: 'input-1' },
      ],
      viewport: { x: 0, y: 0, zoom: 1 },
    });

    expect(validateRunnableGraph(graph)).toMatchObject({ valid: false, errors: ['画布包含循环依赖'] });
  });

  it('accepts a configured ComfyUI video node and preserves provider settings', () => {
    const graph = canvasGraphSchema.parse({
      nodes: [
        textNode,
        {
          id: 'video-1',
          type: 'generate.video',
          name: '视频生成',
          position: { x: 220, y: 0 },
          config: { prompt: '生成视频', provider: 'comfyui', comfyUiConfigId: 'comfy-config-1' },
        },
      ],
      edges: [{ id: 'edge-1', source: 'input-1', target: 'video-1' }],
      viewport: { x: 0, y: 0, zoom: 1 },
    });

    expect(validateRunnableGraph(graph).errors).toEqual([]);
    expect(graph.nodes[1]?.type === 'generate.video' && graph.nodes[1].config.provider).toBe('comfyui');
    expect(graph.nodes[1]).toMatchObject({ type: 'generate.video', config: { aspectRatio: '16:9', resolution: '480p', durationSeconds: 5 } });
  });

  it('preserves a selected ComfyUI draw as the source for high-resolution replay', () => {
    const graph = canvasGraphSchema.parse({
      nodes: [{
        id: 'video-1', type: 'generate.video', name: '高清视频复现', position: { x: 0, y: 0 },
        config: {
          provider: 'comfyui', comfyUiConfigId: 'comfy-config-1', comfyUiMode: 'replay',
          replaySourceAssetId: 'low-resolution-candidate-3', resolution: '1080p', generationCount: 1,
        },
      }],
      edges: [], viewport: { x: 0, y: 0, zoom: 1 },
    });

    expect(graph.nodes[0]).toMatchObject({
      type: 'generate.video',
      config: { comfyUiMode: 'replay', replaySourceAssetId: 'low-resolution-candidate-3', resolution: '1080p', generationCount: 1 },
    });
  });

  it('supports one to ten grouped media draws and derives a stable media frame', () => {
    const graph = canvasGraphSchema.parse({
      nodes: [
        { id: 'image-1', type: 'generate.image', name: '连抽图片', position: { x: 0, y: 0 }, config: { prompt: '雨夜', size: '9:16', generationCount: 10 } },
        { id: 'video-1', type: 'generate.video', name: '连抽视频', position: { x: 240, y: 0 }, config: { provider: 'comfyui', generationCount: 6 } },
      ],
      edges: [], viewport: { x: 0, y: 0, zoom: 1 },
    });

    expect(graph.nodes[0]).toMatchObject({ config: { generationCount: 10 } });
    expect(graph.nodes[1]).toMatchObject({ config: { generationCount: 6 } });
    expect(generatedMediaNodeDimensions('16:9')).toEqual({ width: 320, height: 180 });
    expect(generatedMediaNodeDimensions('9:16')).toEqual({ width: 200, height: 356 });
    expect(canvasGraphSchema.safeParse({
      ...graph,
      nodes: [{ ...graph.nodes[0], config: { ...graph.nodes[0]!.config, generationCount: 11 } }],
    }).success).toBe(false);
  });

  it('preserves explicit ComfyUI frame timing and Picture order in omni-reference mode', () => {
    expect(normalizeComfyUiReferenceRole('first-frame')).toBe('first-frame');
    expect(normalizeComfyUiReferenceRole('last-frame')).toBe('last-frame');
    expect(normalizeComfyUiReferenceRole('subject')).toBe('subject');
    expect(normalizeComfyUiOmniReferencePrompt(
      '<Picture 2> For the target video, at 0.00 seconds into the target video, <Picture 1> (from [Shot 1]) is fully referenced. 镜头推进',
    )).toBe('<Picture 2> For the target video, at 0.00 seconds into the target video, <Picture 1> (from [Shot 1]) is fully referenced. 镜头推进');
    const endpoints = 'subject_definitions:\n<Picture 3> is the first frame of [Shot 1].\n<Picture 5> is the last frame of [Shot 1] at 15.00 seconds.\ndetailed_description:\n[Shot 1] 从首帧持续运动到尾帧；keep the first-frame and last-frame composition.';
    expect(normalizeComfyUiOmniReferencePrompt(endpoints)).toBe(endpoints);
  });

  it('allows LibTV configuration on the canvas but leaves execution policy to the API', () => {
    const graph = canvasGraphSchema.parse({
      nodes: [{ id: 'video-1', type: 'generate.video', name: '视频生成', position: { x: 0, y: 0 }, config: { provider: 'libtv', libtvModel: 'wan-3.0' } }],
      edges: [], viewport: { x: 0, y: 0, zoom: 1 },
    });

    expect(validateRunnableGraph(graph).errors).toEqual([]);
  });

  it('allows an unfinished ComfyUI node on the canvas and leaves execution policy to the API', () => {
    const graph = canvasGraphSchema.parse({
      nodes: [{ id: 'video-1', type: 'generate.video', name: '视频生成', position: { x: 0, y: 0 }, config: { provider: 'comfyui' } }],
      edges: [], viewport: { x: 0, y: 0, zoom: 1 },
    });

    expect(validateRunnableGraph(graph).errors).toEqual([]);
  });

  it('normalizes an account email at the shared API boundary', () => {
    const input = registerInputSchema.parse({ email: ' Creator@Example.COM ', displayName: 'Creator', password: 'password-123' });
    expect(input.email).toBe('creator@example.com');
  });

  it('rejects an unconfigured declarative Skill node', () => {
    const graph = canvasGraphSchema.parse({
      nodes: [{ id: 'skill-1', type: 'skill.prompt', name: 'Skill', position: { x: 0, y: 0 }, config: { skillVersionId: 'unconfigured', input: '' } }],
      edges: [], viewport: { x: 0, y: 0, zoom: 1 },
    });
    expect(validateRunnableGraph(graph).errors).toContain('Skill 节点尚未选择版本');
  });

  it('keeps a legacy model as a candidate but blocks it until a provider is selected', () => {
    const graph = canvasGraphSchema.parse({
      nodes: [{ id: 'text-1', type: 'generate.text', name: '旧文案', position: { x: 0, y: 0 }, config: { model: 'legacy-model', prompt: '扩写' } }],
      edges: [], viewport: { x: 0, y: 0, zoom: 1 },
    });

    expect(graph.nodes[0]).toMatchObject({ config: { model: 'legacy-model' } });
    expect(validateRunnableGraph(graph).errors).toContain('生文节点尚未选择生文服务和模型');
  });

  it('rejects credentials and query strings in OpenAI-compatible base URLs', () => {
    const common = { kind: 'openai-compatible' as const, name: '网关', apiKey: 'secret', manualModelIds: [] };
    expect(createTextProviderConfigInputSchema.safeParse({ ...common, baseUrl: 'https://user:pass@example.com/v1' }).success).toBe(false);
    expect(createTextProviderConfigInputSchema.safeParse({ ...common, baseUrl: 'https://example.com/v1?tenant=1' }).success).toBe(false);
  });

  it('records image-input capability per text model', () => {
    const common = { kind: 'openai-compatible' as const, name: '视觉网关', baseUrl: 'https://example.com/v1', apiKey: 'secret', manualModelIds: ['vision-model'] };

    expect(createTextProviderConfigInputSchema.parse({ ...common, visionModelIds: ['vision-model'] })).toMatchObject({ visionModelIds: ['vision-model'] });
    expect(createTextProviderConfigInputSchema.parse(common)).toMatchObject({ visionModelIds: [] });
    expect(textProviderConfigSchema.parse({
      id: 'provider-1', name: '视觉网关', kind: 'openai-compatible', baseUrl: 'https://example.com/v1', apiKeyHint: '••••1234',
      models: [
        { id: 'text-model', source: 'discovered', supportsVision: false },
        { id: 'vision-model', source: 'manual', supportsVision: true },
      ],
      modelsFetchedAt: null, createdAt: '2026-08-31T00:00:00.000Z', updatedAt: '2026-08-31T00:00:00.000Z',
    }).models).toEqual([
      { id: 'text-model', source: 'discovered', supportsVision: false },
      { id: 'vision-model', source: 'manual', supportsVision: true },
    ]);
  });

  it('stores image recognition separately from the authored prompt', () => {
    const graph = canvasGraphSchema.parse({
      nodes: [{
        id: 'image-1',
        type: 'generate.image',
        name: '人物锚点',
        position: { x: 0, y: 0 },
        config: {
          prompt: '红衣少年三视图',
          imageAnalysis: { assetId: 'asset-output', text: '画面是一名黑发、红色短袖的年轻男性，包含正侧背视角。' },
        },
      }],
      edges: [], viewport: { x: 0, y: 0, zoom: 1 },
    });

    expect(graph.nodes[0]).toMatchObject({
      config: {
        prompt: '红衣少年三视图',
        imageAnalysis: { assetId: 'asset-output', text: '画面是一名黑发、红色短袖的年轻男性，包含正侧背视角。' },
      },
    });
  });

  it('allows a text generation node configured only with a Skill', () => {
    const graph = canvasGraphSchema.parse({
      nodes: [{
        id: 'text-1',
        type: 'generate.text',
        name: '文案生成',
        position: { x: 0, y: 0 },
        config: {
          textProviderConfigId: 'text-config-1',
          textModelId: 'deepseek-v4-flash',
          prompt: '',
          content: { html: '<p><span data-type="skillMention" data-id="skill-version-1"></span></p>', template: '', mentions: [], skillVersionIds: ['skill-version-1'] },
        },
      }],
      edges: [], viewport: { x: 0, y: 0, zoom: 1 },
    });
    expect(validateRunnableGraph(graph).errors).toEqual([]);
  });

  it('migrates retired prompt optimizer nodes to text generation and preserves their inputs and edges', () => {
    const graph = canvasGraphSchema.parse({
      nodes: [
        { id: 'image-1', type: 'asset.reference', name: '人物参考', position: { x: 0, y: 0 }, config: { assetIds: ['asset-1'] } },
        {
          id: 'optimizer-1',
          type: 'optimize.prompt',
          name: 'H3 提示词优化',
          position: { x: 220, y: 0 },
          config: {
            targetModel: 'minimax-h3',
            textProviderConfigId: 'text-config-1',
            textModelId: 'deepseek-v4-flash',
            prompt: '生成 15 秒篮球视频提示词',
            referenceRoles: { 'image-1': 'subject' },
          },
        },
      ],
      edges: [{ id: 'edge-1', source: 'image-1', target: 'optimizer-1', referenceRole: 'keyframe' }],
      viewport: { x: 0, y: 0, zoom: 1 },
    });

    expect(graph.nodes[1]).toMatchObject({ id: 'optimizer-1', type: 'generate.text', name: 'H3 提示词优化', config: { textProviderConfigId: 'text-config-1', textModelId: 'deepseek-v4-flash', prompt: '生成 15 秒篮球视频提示词' } });
    expect(graph.nodes[1]!.config).not.toHaveProperty('targetModel');
    expect(graph.edges[0]).toMatchObject({ referenceRole: 'keyframe' });
    expect(validateRunnableGraph(graph).errors).toEqual([]);
  });

  it('normalizes old image generation labels while keeping manually named nodes', () => {
    const graph = canvasGraphSchema.parse({
      nodes: [
        { id: 'text-image', type: 'generate.image', name: '文生图', position: { x: 0, y: 0 }, config: { prompt: '画一只猫' } },
        { id: 'image-image', type: 'generate.image', name: '图生图 副本', nameMode: 'auto', position: { x: 200, y: 0 }, config: { prompt: '换一个背景' } },
        { id: 'custom', type: 'generate.image', name: '文生图', nameMode: 'manual', position: { x: 400, y: 0 }, config: { prompt: '用户命名' } },
      ],
      edges: [], viewport: { x: 0, y: 0, zoom: 1 },
    });
    expect(graph.nodes.map(node => node.name)).toEqual(['图片生成', '图片生成 副本', '文生图']);
  });

  it('preserves user-resized node dimensions', () => {
    const graph = canvasGraphSchema.parse({
      nodes: [{ ...textNode, width: 2_420, height: 3_260 }],
      edges: [],
      viewport: { x: 0, y: 0, zoom: 1 },
    });

    expect(graph.nodes[0]).toMatchObject({ width: 2_420, height: 3_260 });
  });

  it('persists an overview-scale canvas viewport down to five percent', () => {
    const graph = canvasGraphSchema.parse({
      nodes: [],
      edges: [],
      viewport: { x: -320, y: 180, zoom: 0.05 },
    });

    expect(graph.viewport).toEqual({ x: -320, y: 180, zoom: 0.05 });
    expect(canvasGraphSchema.safeParse({ ...graph, viewport: { ...graph.viewport, zoom: 0.049 } }).success).toBe(false);
  });

  it('allows rich-text mentions only when they point to an upstream node', () => {
    const content = { html: '<p><span data-type="mention" data-id="input-1">@创意简报</span></p>', template: '{{node:input-1}}', mentions: ['input-1'] };
    const graph = canvasGraphSchema.parse({
      nodes: [textNode, { id: 'text-1', type: 'generate.text', name: '扩写', position: { x: 220, y: 0 }, config: { textProviderConfigId: 'text-config-1', textModelId: 'deepseek-v4-flash', prompt: '{{node:input-1}}', content } }],
      edges: [{ id: 'edge-1', source: 'input-1', target: 'text-1' }],
      viewport: { x: 0, y: 0, zoom: 1 },
    });
    expect(validateRunnableGraph(graph).errors).toEqual([]);

    const disconnected = { ...graph, edges: [] };
    expect(validateRunnableGraph(disconnected).errors).toContain('节点 扩写 引用了非上游节点');
  });

  it('requires image references to come from upstream assets', () => {
    const graph = canvasGraphSchema.parse({
      nodes: [{ id: 'image-1', type: 'generate.image', name: '图生图', position: { x: 0, y: 0 }, config: { prompt: '改成雨夜', imageAssetIds: ['asset-1'] } }],
      edges: [], viewport: { x: 0, y: 0, zoom: 1 },
    });
    expect(validateRunnableGraph(graph).errors).toContain('生图节点的参考图片必须来自上游素材节点');
  });

  it('preserves production roles and continuity keys for Agent-created media nodes', () => {
    const graph = canvasGraphSchema.parse({
      nodes: [
        {
          id: 'costume-anchor',
          type: 'generate.image',
          name: '白白红衣三视图',
          position: { x: 0, y: 0 },
          config: {
            prompt: '角色穿红色短袖的正面、侧面、背面全身三视图',
            size: '16:9',
            resolution: '2k',
            productionRole: 'character-costume.turnaround',
            continuityKey: 'character:bai:red-shirt',
            continuityKeys: ['character:bai'],
          },
        },
        {
          id: 'shot-video',
          type: 'generate.video',
          name: '镜头01视频',
          position: { x: 320, y: 0 },
          config: {
            prompt: '镜头缓慢推进',
            aspectRatio: '9:16',
            resolution: '1080p',
            productionRole: 'shot.video',
          },
        },
      ],
      edges: [],
      groups: [],
      viewport: { x: 0, y: 0, zoom: 1 },
    });

    expect(graph.nodes[0]).toMatchObject({
      config: {
        productionRole: 'character-costume.turnaround',
        continuityKey: 'character:bai:red-shirt',
        continuityKeys: ['character:bai'],
      },
    });
    expect(graph.nodes[1]).toMatchObject({ config: { productionRole: 'shot.video' } });
  });

  it('renders rich-text mention tokens at their authored position', () => {
    expect(renderRichTextTemplate('镜头：{{node:shot-1}}\n风格：写实', (id) => id === 'shot-1' ? '雨夜近景' : '')).toBe('镜头：雨夜近景\n风格：写实');
  });

  it('persists canvas groups and validates node membership', () => {
    const grouped = canvasGraphSchema.parse({
      groups: [{ id: 'group-1', name: '人物素材', position: { x: 80, y: 90 }, width: 420, height: 260 }],
      nodes: [{ ...textNode, groupId: 'group-1', position: { x: 24, y: 52 } }],
      edges: [],
      viewport: { x: 0, y: 0, zoom: 1 },
    });
    expect(grouped.nodes[0]?.groupId).toBe('group-1');

    expect(canvasGraphSchema.safeParse({
      nodes: [{ ...textNode, groupId: 'missing-group' }],
      edges: [],
      viewport: { x: 0, y: 0, zoom: 1 },
    }).success).toBe(false);
  });
});
