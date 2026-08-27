import { describe, expect, it } from 'vitest';
import { canvasGraphSchema, createTextProviderConfigInputSchema, registerInputSchema, renderRichTextTemplate, validateRunnableGraph } from '../src/index.js';

const textNode = {
  id: 'input-1',
  type: 'input.text' as const,
  name: '创意简报',
  position: { x: 0, y: 0 },
  config: { text: '雨夜中的未来城市' },
};

describe('canvas contract', () => {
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

  it('preserves a model-specific prompt optimizer and explicit reference roles', () => {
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
      edges: [{ id: 'edge-1', source: 'image-1', target: 'optimizer-1', referenceRole: 'style' }],
      viewport: { x: 0, y: 0, zoom: 1 },
    });

    expect(graph.nodes[1]).toMatchObject({ type: 'optimize.prompt', config: { targetModel: 'minimax-h3', referenceRoles: { 'image-1': 'subject' } } });
    expect(graph.edges[0]).toMatchObject({ referenceRole: 'style' });
    expect(validateRunnableGraph(graph).errors).toEqual([]);
  });

  it('preserves user-resized node dimensions', () => {
    const graph = canvasGraphSchema.parse({
      nodes: [{ ...textNode, width: 420, height: 260 }],
      edges: [],
      viewport: { x: 0, y: 0, zoom: 1 },
    });

    expect(graph.nodes[0]).toMatchObject({ width: 420, height: 260 });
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
