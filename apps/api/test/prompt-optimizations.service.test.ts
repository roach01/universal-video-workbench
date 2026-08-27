import { describe, expect, it, vi } from 'vitest';
import { PromptOptimizationsService } from '../src/prompt-optimizations/prompt-optimizations.service.js';

describe('PromptOptimizationsService', () => {
  it('uses the shared H3 compiler and preserves only known canvas tokens', async () => {
    const textProviders = { generate: vi.fn().mockResolvedValue({
      text: '## 最终视频提示词\n```text\n{{node:person}} <Subject 1> runs. {{node:unknown}}\n```',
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
      references: [{ token: '{{node:person}}', nodeId: 'person', nodeName: '全能参考', nodeType: 'asset.reference', mediaKinds: ['image'], role: 'subject', businessTag: '<Subject 1>' }],
    });

    expect(textProviders.generate).toHaveBeenCalledWith(expect.objectContaining({
      configId: 'cfg-1',
      model: 'deepseek-chat',
      systemPrompt: expect.stringMatching(/MiniMax H3[\s\S]*不得把它写成首帧/),
    }));
    expect(result).toMatchObject({ text: '{{node:person}} <Subject 1> runs.', providerText: '<Subject 1> runs.' });
  });
});
