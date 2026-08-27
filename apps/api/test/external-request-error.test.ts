import { describe, expect, it } from 'vitest';
import { externalHttpFailure, externalNetworkFailure } from '../src/common/external-request-error.js';

describe('external request errors', () => {
  it('surfaces an upstream JSON message with an actionable HTTP solution', () => {
    expect(externalHttpFailure('DeepSeek', '生文请求', 401, JSON.stringify({ error: { message: 'Invalid API key' } }))).toBe(
      'DeepSeek 生文请求失败（HTTP 401）：Invalid API key。解决办法：检查 API Key 是否正确、未过期，并确认请求地址属于该 Key 对应的平台。',
    );
  });

  it('explains refused connections without exposing credentials', () => {
    const error = new Error('fetch https://user:password@internal.test failed: ECONNREFUSED');
    const message = externalNetworkFailure('ComfyUI', '连接', error);
    expect(message).toContain('后端所在机器或容器可以访问该端口');
    expect(message).not.toContain('user:password');
  });
});
