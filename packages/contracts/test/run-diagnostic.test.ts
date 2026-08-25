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
});
