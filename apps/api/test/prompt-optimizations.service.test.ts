import { describe, expect, it, vi } from 'vitest';
import { videoDimensions } from '@uvb/contracts';
import { PromptOptimizationsService } from '../src/prompt-optimizations/prompt-optimizations.service.js';

describe('PromptOptimizationsService', () => {
  it('uses the shared H3 compiler and preserves only known canvas tokens', async () => {
    const textProviders = { generate: vi.fn().mockResolvedValue({
      text: '## 最终视频提示词\n```text\n{{node:person}} <Subject 1> derived from <Picture 1> runs. {{node:unknown}}\n```',
      provider: 'deepseek',
      configName: 'DeepSeek',
    }) };
    const service = new PromptOptimizationsService({} as never, textProviders as never);

    const result = await service.optimize({
      userId: 'user-1',
      textProviderConfigId: 'cfg-1',
      textModelId: 'deepseek-chat',
      targetModel: 'minimax-h3',
      prompt: '让人物奔跑',
      references: [{ token: '{{node:person}}', nodeId: 'person', nodeName: '全能参考', nodeType: 'asset.reference', mediaKinds: ['image'], role: 'subject', mediaTags: [{ kind: 'image', tag: '<Picture 1>' }], subjectTag: '<Subject 1>', businessTag: '<Subject 1>' }],
    });

    expect(textProviders.generate).toHaveBeenCalledWith(expect.objectContaining({
      configId: 'cfg-1',
      model: 'deepseek-chat',
      systemPrompt: expect.stringMatching(/MiniMax H3[\s\S]*不得把它写成首帧/),
    }));
    expect(result).toMatchObject({ text: '{{node:person}} <Subject 1> derived from <Picture 1> runs.', providerText: '<Subject 1> derived from <Picture 1> runs.' });
  });

  it('reads duration, aspect ratio and concrete dimensions from the saved video node', async () => {
    const graph = {
      nodes: [
        { id: 'request', type: 'input.text', name: '需求', position: { x: 0, y: 0 }, config: { text: '请做 5 秒横屏视频' } },
        {
          id: 'video', type: 'generate.video', name: '视频生成', position: { x: 240, y: 0 },
          config: { provider: 'comfyui', comfyUiConfigId: 'production-comfy', prompt: '{{node:request}}', durationSeconds: 15, aspectRatio: '9:16', resolution: '1080p' },
        },
      ],
      edges: [{ id: 'request-video', source: 'request', target: 'video' }],
      viewport: { x: 0, y: 0, zoom: 1 },
    };
    const prisma = {
      canvas: { findFirst: vi.fn().mockResolvedValue({ id: 'canvas-1', revision: 4, graph }) },
      nodeRun: { findMany: vi.fn().mockResolvedValue([]) },
    };
    const textProviders = { generate: vi.fn().mockResolvedValue({ text: '竖屏人物短片最终提示词', provider: 'deepseek', configName: 'DeepSeek' }) };
    const service = new PromptOptimizationsService(prisma as never, textProviders as never);

    await service.optimizeVideoPrompt('user-1', {
      projectId: 'project-1', canvasRevision: 4, nodeId: 'video', targetModel: 'minimax-h3',
      textProviderConfigId: 'text-config-1', textModelId: 'deepseek-v4-flash',
      content: { html: '<p>优化需求</p>', template: '优化 {{node:request}}', mentions: ['request'] },
    });

    const dimensions = videoDimensions('9:16', '1080p');
    expect(textProviders.generate).toHaveBeenCalledWith(expect.objectContaining({
      prompt: expect.stringMatching(/优化 \{\{node:request\}\}[\s\S]*请做 5 秒横屏视频/),
      systemPrompt: expect.stringMatching(new RegExp(`时长：15 秒[\\s\\S]*画幅：9:16[\\s\\S]*1080p，实际输出 ${dimensions.width} × ${dimensions.height}`)),
    }));
    expect(graph.nodes[1]?.config).toMatchObject({ provider: 'comfyui', comfyUiConfigId: 'production-comfy', durationSeconds: 15, aspectRatio: '9:16', resolution: '1080p' });
    expect(prisma.nodeRun.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ run: { userId: 'user-1', projectId: 'project-1', canvasId: 'canvas-1' } }),
    }));
  });

  it('preserves an explicit opening frame when optimizing ComfyUI Ref2VA inputs', async () => {
    const graph = {
      nodes: [
        { id: 'keyframe', type: 'asset.reference', name: '镜头关键画面', position: { x: 0, y: 0 }, config: { assetIds: ['image-1'] } },
        {
          id: 'video', type: 'generate.video', name: '视频生成', position: { x: 240, y: 0 },
          config: { provider: 'comfyui', comfyUiConfigId: 'production-comfy', prompt: '{{node:keyframe}}', durationSeconds: 10, aspectRatio: '16:9', resolution: '720p' },
        },
      ],
      edges: [{ id: 'keyframe-video', source: 'keyframe', target: 'video', referenceRole: 'first-frame' }],
      viewport: { x: 0, y: 0, zoom: 1 },
    };
    const prisma = {
      canvas: { findFirst: vi.fn().mockResolvedValue({ id: 'canvas-1', revision: 2, graph }) },
      nodeRun: { findMany: vi.fn().mockResolvedValue([]) },
      asset: { findMany: vi.fn().mockResolvedValue([{ id: 'image-1', kind: 'IMAGE' }]) },
    };
    const textProviders = { generate: vi.fn().mockResolvedValue({ text: '{{node:keyframe}} <Picture 1> 作为构图参考。', provider: 'deepseek', configName: 'DeepSeek' }) };
    const service = new PromptOptimizationsService(prisma as never, textProviders as never);

    await service.optimizeVideoPrompt('user-1', {
      projectId: 'project-1', canvasRevision: 2, nodeId: 'video', targetModel: 'minimax-h3',
      textProviderConfigId: 'text-config-1', textModelId: 'deepseek-v4-flash',
      content: { html: '<p>让画面自然运动</p>', template: '让画面自然运动', mentions: [] },
    });

    const systemPrompt = textProviders.generate.mock.calls[0]?.[0].systemPrompt as string;
    expect(systemPrompt).toContain('ComfyUI 全能参考模式');
    expect(systemPrompt).toContain('"role":"first-frame"');
    expect(systemPrompt).toContain('first-frame 在 subject_definitions 中声明为 [Shot 1] 的首帧并对齐 0.00 秒');
    expect(systemPrompt).toContain('保持 Ref2VA 六段格式');
    expect(systemPrompt).not.toContain('不得将任何图片声明为起始画面');
    expect(systemPrompt).not.toContain('first-frame 必须使用');
    expect(systemPrompt).not.toContain('0.00 seconds');
  });
});
