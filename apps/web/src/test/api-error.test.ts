import { afterEach, describe, expect, it, vi } from 'vitest';
import { apiFetch, apiJson } from '../lib/api';

describe('API error normalization', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('keeps the HTTP error when the response body was already consumed', async () => {
    const response = new Response(JSON.stringify({
      code: 'CODEX_LOGIN_FAILED',
      message: 'Codex 授权服务当前不可达',
      requestId: 'request-1',
    }), { status: 502, headers: { 'content-type': 'application/json' } });
    await response.text();
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response));

    const request = apiFetch('agent-providers/codex', { method: 'POST' }, false);

    await expect(request).rejects.toEqual(expect.objectContaining({
      message: '请求失败（502）',
      status: 502,
    }));
  });

  it('uses Ky pre-parsed error data after Ky consumes the response body', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({
      code: 'CODEX_AUTH_UNREACHABLE',
      message: '无法连接 OpenAI 授权服务，请先填写并保存 Agent 代理',
      requestId: 'request-2',
    }), { status: 502, headers: { 'content-type': 'application/json' } })));

    await expect(apiJson('agent-providers/codex', { method: 'POST' }, false)).rejects.toEqual(expect.objectContaining({
      message: '无法连接 OpenAI 授权服务，请先填写并保存 Agent 代理',
      status: 502,
    }));
  });
});
