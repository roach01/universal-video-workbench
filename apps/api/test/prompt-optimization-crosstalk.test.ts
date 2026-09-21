import { describe, expect, it, vi } from 'vitest';
import { PromptOptimizationsService } from '../src/prompt-optimizations/prompt-optimizations.service.js';

/**
 * MV 场景：一段剧本 + 多个分镜（每个分镜一个视频节点），所有镜头共享同一批上游文本。
 * 这里只关心服务端最终交给生文模型的 prompt 里到底有什么。
 */
function mvGraph() {
  const video = (id: string, name: string, prompt: string) => ({
    id, name, type: 'generate.video', position: { x: 400, y: id === 'shot-1' ? 0 : 200 },
    config: {
      provider: 'autodl', autoDlModel: 'minimax_h3_lightx2v_v5_15s', prompt,
      aspectRatio: '16:9', resolution: '768p', durationSeconds: 5, generationCount: 1,
      promptOptimization: { targetModel: 'minimax-h3', textProviderConfigId: 'text-config', textModelId: 'deepseek-v4-flash' },
    },
  });
  return {
    nodes: [
      { id: 'script', type: 'input.text', name: '整片剧本', position: { x: 0, y: 0 }, config: { text: '第一镜：女孩推门进入客厅。\n第二镜：她坐到沙发上拿起吉他。\n第三镜：镜头推向窗外的雨。' } },
      { id: 'style', type: 'input.text', name: '风格要求', position: { x: 0, y: 140 }, config: { text: '整体呈冷调、手持轻微晃动、35mm。' } },
      video('shot-1', '镜头一', '{{node:script}} 第一镜'),
      video('shot-2', '镜头二', '{{node:script}} 第二镜'),
    ],
    edges: [
      { id: 'script-shot1', source: 'script', target: 'shot-1' },
      { id: 'style-shot1', source: 'style', target: 'shot-1' },
      { id: 'script-shot2', source: 'script', target: 'shot-2' },
      { id: 'style-shot2', source: 'style', target: 'shot-2' },
    ],
    viewport: { x: 0, y: 0, zoom: 1 },
  };
}

function serviceFor(graph: unknown) {
  const prisma = {
    canvas: { findFirst: vi.fn().mockResolvedValue({ id: 'canvas-1', revision: 3, graph }) },
    nodeRun: { findMany: vi.fn().mockResolvedValue([]) },
    asset: { findMany: vi.fn().mockResolvedValue([]) },
  };
  const textProviders = { generate: vi.fn().mockResolvedValue({ text: 'subject_definitions: ...', provider: 'deepseek', configName: 'DeepSeek' }) };
  return { service: new PromptOptimizationsService(prisma as never, textProviders as never), textProviders };
}

describe('prompt optimization cross-talk', () => {
  it('marks shared upstream scripts as read-only so other shots never become this shot', async () => {
    const { service, textProviders } = serviceFor(mvGraph());

    await service.optimizeVideoPrompt('user-1', {
      projectId: 'project-1', canvasRevision: 3, nodeId: 'shot-2', targetModel: 'minimax-h3',
      textProviderConfigId: 'text-config', textModelId: 'deepseek-v4-flash',
      content: { html: '<p>{{node:script}} 第二镜</p>', template: '{{node:script}} 第二镜', mentions: ['script'] },
    });

    const prompt = textProviders.generate.mock.calls[0]?.[0].prompt as string;
    console.log('=== PROMPT SENT FOR shot-2 ===\n' + prompt + '\n=== END ===');

    // 节点需求本身必须在最前面，且 token 只出现一次（不再重复注入同一段剧本）。
    expect(prompt.startsWith('{{node:script}} 第二镜')).toBe(true);
    expect(prompt.match(/\{\{node:script\}\}/g)).toHaveLength(1);
    // 剧本原文只作为一次只读参考资料出现，并带明确的范围约束。
    expect(prompt.match(/第二镜：她坐到沙发上拿起吉他。/g)).toHaveLength(1);
    expect(prompt).toContain('画布上游参考资料（只读上下文，不是本次要改写的正文）');
    expect(prompt).toContain('@整片剧本 已在对应位置内联，不要重复引用');
    expect(prompt).toContain('属于其它镜头或其它节点的段落必须忽略');
  });

  it('does not duplicate an upstream node that is already inlined by its token', async () => {
    const { service, textProviders } = serviceFor(mvGraph());

    await service.optimizeVideoPrompt('user-1', {
      projectId: 'project-1', canvasRevision: 3, nodeId: 'shot-2', targetModel: 'minimax-h3',
      textProviderConfigId: 'text-config', textModelId: 'deepseek-v4-flash',
      content: { html: '<p>{{node:script}} 第二镜</p>', template: '{{node:script}} 第二镜', mentions: ['script'] },
    });

    const prompt = textProviders.generate.mock.calls[0]?.[0].prompt as string;
    // 风格要求没有被 @，作为参考资料出现一次。
    expect(prompt.match(/整体呈冷调、手持轻微晃动、35mm。/g)).toHaveLength(1);
    expect(prompt).not.toContain('上游输入：');
  });

  it('keeps an unreferenced upstream brief available as context', async () => {
    const { service, textProviders } = serviceFor(mvGraph());

    await service.optimizeVideoPrompt('user-1', {
      projectId: 'project-1', canvasRevision: 3, nodeId: 'shot-2', targetModel: 'minimax-h3',
      textProviderConfigId: 'text-config', textModelId: 'deepseek-v4-flash',
      content: { html: '<p>她坐到沙发上拿起吉他</p>', template: '她坐到沙发上拿起吉他', mentions: [] },
    });

    const prompt = textProviders.generate.mock.calls[0]?.[0].prompt as string;
    expect(prompt.startsWith('她坐到沙发上拿起吉他')).toBe(true);
    expect(prompt).toContain('- 整片剧本：第一镜：女孩推门进入客厅。');
    expect(prompt).toContain('- 风格要求：整体呈冷调、手持轻微晃动、35mm。');
  });
});
