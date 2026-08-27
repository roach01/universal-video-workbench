import { videoDimensions, type VideoAspectRatio, type VideoResolution } from '@uvb/contracts';
import { describe, expect, it } from 'vitest';
import { buildMinimaxH3SystemPrompt, cleanFinalPrompt, removeUnknownCanvasReferenceTokens, stripCanvasReferenceTokens, type PromptReferenceManifestItem } from '../src/worker/prompt-optimizer.js';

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
    }]);

    expect(systemPrompt).toContain('只输出最终提示词正文');
    expect(systemPrompt).toContain('人物/主体参考');
    expect(systemPrompt).toContain('不得把它写成首帧');
    expect(systemPrompt).toContain('按 Ref2VA 编写');
    expect(systemPrompt).toContain('{{node:image-1}}');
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
    const references: PromptReferenceManifestItem[] = [{ token: '{{node:image-1}}', nodeId: 'image-1', nodeName: '人物.png', nodeType: 'asset.reference', mediaKinds: ['image'], role: 'subject' }];
    expect(removeUnknownCanvasReferenceTokens('{{node:image-1}} <Subject 1> 与 {{node:invented}} 同行', references)).toBe('{{node:image-1}} <Subject 1> 与 同行');
  });
});
