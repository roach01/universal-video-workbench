import { describe, expect, it, vi } from 'vitest';
import { CodexProviderService } from '../src/agent-providers/codex-provider.service.js';

describe('CodexProviderService', () => {
  it.each([
    { browserAllowed: true, request: { type: 'chatgpt' }, response: { type: 'chatgpt', loginId: 'browser-login', authUrl: 'https://auth.openai.com/browser' }, method: 'browser' },
    { browserAllowed: false, request: { type: 'chatgptDeviceCode' }, response: { type: 'chatgptDeviceCode', loginId: 'device-login', verificationUrl: 'https://auth.openai.com/device', userCode: 'ABCD-EFGH' }, method: 'device-code' },
  ])('uses the appropriate ChatGPT authorization flow', async ({ browserAllowed, request, response, method }) => {
    const client = { request: vi.fn().mockResolvedValue(response), onNotification: vi.fn().mockReturnValue(() => undefined) };
    const runtime = { withClient: vi.fn((_userId: string, operation: (value: typeof client) => unknown) => operation(client)) };
    const prisma = {
      agentProviderSetting: { findUnique: vi.fn().mockResolvedValue(null) },
      auditLog: { create: vi.fn().mockResolvedValue({ id: 'audit-1' }) },
    };

    const status = await new CodexProviderService(runtime as never, prisma as never).connect('user-1', browserAllowed);

    expect(client.request).toHaveBeenCalledWith('account/login/start', request);
    expect(status).toMatchObject({ state: 'CONNECTING', account: null, login: { method, id: response.loginId }, issue: null });
    expect(prisma.auditLog.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ data: { method } }),
    }));
  });

  it('returns an actionable gateway error when ChatGPT device authorization is unreachable', async () => {
    const runtime = {
      withClient: vi.fn().mockRejectedValue(new Error(
        'failed to request device code: error sending request for url (https://auth.openai.com/api/accounts/deviceauth/usercode)',
      )),
    };
    const prisma = {
      agentProviderSetting: { findUnique: vi.fn().mockResolvedValue(null) },
      auditLog: { create: vi.fn() },
    };

    await expect(new CodexProviderService(runtime as never, prisma as never).connect('user-1', false))
      .rejects.toMatchObject({
        code: 'CODEX_AUTH_UNREACHABLE',
        status: 502,
        message: expect.stringContaining('直连'),
      });
    await expect(new CodexProviderService(runtime as never, prisma as never).connect('user-1', false))
      .rejects.not.toMatchObject({ message: expect.stringContaining('请先填写并保存 Agent 代理') });
    expect(prisma.auditLog.create).not.toHaveBeenCalled();
  });

  it('returns only account metadata and never exposes app-server credentials', async () => {
    const client = {
      request: vi.fn().mockResolvedValue({
        account: { type: 'chatgpt', email: 'creator@example.com', planType: 'plus', accessToken: 'secret-token' },
        requiresOpenaiAuth: false,
      }),
      onNotification: vi.fn().mockReturnValue(() => undefined),
    };
    const runtime = { withClient: vi.fn((_userId: string, operation: (value: typeof client) => unknown) => operation(client)) };
    const prisma = { agentProviderSetting: { findUnique: vi.fn().mockResolvedValue(null) } };

    const status = await new CodexProviderService(runtime as never, prisma as never).getStatus('user-1');

    expect(status).toMatchObject({ state: 'CONNECTED', account: { email: 'creator@example.com', plan: 'plus' } });
    expect(JSON.stringify(status)).not.toContain('secret-token');
    expect(JSON.stringify(status).toLowerCase()).not.toContain('accesstoken');
  });

  it('persists the app-server default model and its default effort', async () => {
    const client = {
      request: vi.fn().mockResolvedValue({
        data: [
          { model: 'model-a', displayName: 'A', description: '', hidden: false, isDefault: false, defaultReasoningEffort: 'low', supportedReasoningEfforts: [] },
          { model: 'model-b', displayName: 'B', description: '', hidden: false, isDefault: true, defaultReasoningEffort: 'medium', supportedReasoningEfforts: [{ reasoningEffort: 'medium', description: 'Balanced' }] },
        ],
        nextCursor: null,
      }),
    };
    const runtime = { withClient: vi.fn((_userId: string, operation: (value: typeof client) => unknown) => operation(client)) };
    const prisma = {
      canvasAgentSession: { findFirst: vi.fn().mockResolvedValue(null) },
      agentProviderSetting: {
        findUnique: vi.fn().mockResolvedValue(null),
        upsert: vi.fn().mockResolvedValue({ id: 'setting-1' }),
      },
    };

    const models = await new CodexProviderService(runtime as never, prisma as never).models('user-1');

    expect(models.map((model) => model.id)).toEqual(['model-a', 'model-b']);
    expect(prisma.agentProviderSetting.upsert).toHaveBeenCalledWith({
      where: { userId: 'user-1' }, update: {},
      create: { userId: 'user-1', modelId: 'model-b', reasoningEffort: 'medium' },
    });
  });

  it('saves an Agent proxy before login and restarts the user runtime', async () => {
    const runtime = { closeUser: vi.fn() };
    const prisma = {
      canvasAgentSession: { findFirst: vi.fn().mockResolvedValue(null) },
      agentProviderSetting: {
        upsert: vi.fn().mockResolvedValue({
          userId: 'user-1', modelId: null, reasoningEffort: null, proxyUrl: 'http://127.0.0.1:7890',
        }),
      },
    };
    const service = new CodexProviderService(runtime as never, prisma as never);

    const result = await service.saveProxy('user-1', { proxyUrl: 'http://127.0.0.1:7890' });

    expect(result).toEqual({ proxyUrl: 'http://127.0.0.1:7890' });
    expect(prisma.agentProviderSetting.upsert).toHaveBeenCalledWith({
      where: { userId: 'user-1' },
      update: { proxyUrl: 'http://127.0.0.1:7890' },
      create: { userId: 'user-1', proxyUrl: 'http://127.0.0.1:7890' },
    });
    expect(runtime.closeUser).toHaveBeenCalledWith('user-1');
  });

  it('does not restart an app-server while an Agent session is active', async () => {
    const runtime = { closeUser: vi.fn() };
    const prisma = {
      canvasAgentSession: { findFirst: vi.fn().mockResolvedValue({ projectId: 'project-1' }) },
      agentProviderSetting: { upsert: vi.fn() },
    };

    await expect(new CodexProviderService(runtime as never, prisma as never).saveProxy('user-1', {
      proxyUrl: 'http://127.0.0.1:7890',
    })).rejects.toMatchObject({ code: 'AGENT_SESSION_ACTIVE', status: 409 });
    expect(prisma.agentProviderSetting.upsert).not.toHaveBeenCalled();
    expect(runtime.closeUser).not.toHaveBeenCalled();
  });

  it('isolates pending logins by user and blocks disconnect while any user project is locked', async () => {
    const client = {
      request: vi.fn().mockResolvedValue({ type: 'chatgptDeviceCode', loginId: 'login-1', verificationUrl: 'https://example.com/device', userCode: 'ABCD' }),
      onNotification: vi.fn().mockReturnValue(() => undefined),
    };
    const runtime = {
      withClient: vi.fn((_userId: string, operation: (value: typeof client) => unknown) => operation(client)),
      closeUser: vi.fn(),
    };
    const prisma = {
      agentProviderSetting: { findUnique: vi.fn().mockResolvedValue(null) },
      canvasAgentSession: { findFirst: vi.fn().mockResolvedValue({ projectId: 'project-1' }) },
      auditLog: { create: vi.fn().mockResolvedValue({ id: 'audit-1' }) },
    };
    const service = new CodexProviderService(runtime as never, prisma as never);
    await service.connect('user-1', false);

    await expect(service.cancel('user-2', 'login-1')).rejects.toMatchObject({ code: 'CODEX_LOGIN_NOT_FOUND', status: 404 });
    await expect(service.disconnect('user-1')).rejects.toMatchObject({ code: 'AGENT_SESSION_ACTIVE', status: 409 });
    expect(client.request).not.toHaveBeenCalledWith('account/logout');
    expect(runtime.closeUser).not.toHaveBeenCalled();
  });
});
