import { describe, expect, it } from 'vitest';
import { resolveRunDiagnostic } from '../src/index.js';

describe('run diagnostics', () => {
  it('returns a concrete configuration action for a missing APIMart key', () => {
    expect(resolveRunDiagnostic('APIMART_NOT_CONFIGURED', 'APIMart 尚未配置')).toEqual({
      reason: 'APIMart 尚未配置',
      suggestion: '配置 APIMART_API_KEY 后重启 Worker，再重试本次运行。',
      retryable: true,
    });
  });

  it('prevents an automatic retry when a paid submission is uncertain', () => {
    expect(resolveRunDiagnostic('AMBIGUOUS_SUBMISSION', 'Provider 提交结果不确定')).toMatchObject({
      retryable: false,
    });
  });

  it('explains how to fix a ComfyUI dynamic input overflow', () => {
    expect(resolveRunDiagnostic('COMFYUI_INPUT_LIMIT_EXCEEDED', '图片输入最多支持 10 个')).toEqual({
      reason: '图片输入最多支持 10 个',
      suggestion: '减少直接连接到视频节点的素材数量：最多 10 图、1 视频、3 音频。',
      retryable: true,
    });
  });
});
