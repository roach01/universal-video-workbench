import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import CodexAgentSettings from '../components/CodexAgentSettings';
import { apiJson } from '../lib/api';

vi.mock('../lib/api', () => ({ apiJson: vi.fn(), apiVoid: vi.fn() }));

describe('CodexAgentSettings', () => {
  beforeEach(() => { cleanup(); vi.mocked(apiJson).mockReset(); });

  it('connects Codex from settings without asking for a token', async () => {
    vi.mocked(apiJson).mockImplementation(async (path, options) => {
      if (path === 'agent-providers/codex' && options?.method === 'post') {
        return { state: 'CONNECTING', account: null, login: { id: 'login-1', method: 'device-code', verificationUrl: 'https://example.com/device', userCode: 'ABCD' }, preferences: null, proxyUrl: null, issue: null } as never;
      }
      return { state: 'DISCONNECTED', account: null, login: null, preferences: null, proxyUrl: null, issue: null } as never;
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={client}><CodexAgentSettings notify={vi.fn()} /></QueryClientProvider>);

    expect(await screen.findByText(/代理可选；留空即直连/)).toBeInTheDocument();
    fireEvent.click(await screen.findByRole('button', { name: '连接 Codex' }, { timeout: 5_000 }));

    await waitFor(() => expect(apiJson).toHaveBeenCalledWith('agent-providers/codex', { method: 'post' }));
    expect(screen.queryByLabelText(/token/i)).not.toBeInTheDocument();
    expect(await screen.findByText('ABCD')).toBeInTheDocument();
  });

  it('saves a proxy before login and explains Docker host mapping', async () => {
    vi.mocked(apiJson).mockImplementation(async (path, options) => {
      if (path === 'agent-providers/codex/proxy' && options?.method === 'put') return options.json as never;
      return { state: 'DISCONNECTED', account: null, login: null, preferences: null, proxyUrl: null, issue: null } as never;
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={client}><CodexAgentSettings notify={vi.fn()} /></QueryClientProvider>);

    fireEvent.change(await screen.findByLabelText('Agent 代理地址'), { target: { value: 'http://127.0.0.1:7890' } });
    fireEvent.click(screen.getByRole('button', { name: '保存代理' }));

    await waitFor(() => expect(apiJson).toHaveBeenCalledWith('agent-providers/codex/proxy', {
      method: 'put', json: { proxyUrl: 'http://127.0.0.1:7890' },
    }));
    expect(screen.getByText(/host\.docker\.internal/)).toBeInTheDocument();
  });

  it('saves a dirty proxy before starting Codex authorization', async () => {
    const calls: string[] = [];
    vi.mocked(apiJson).mockImplementation(async (path, options) => {
      if (path === 'agent-providers/codex/proxy' && options?.method === 'put') {
        calls.push('proxy');
        return options.json as never;
      }
      if (path === 'agent-providers/codex' && options?.method === 'post') {
        calls.push('connect');
        return { state: 'CONNECTING', account: null, login: { id: 'login-1', method: 'device-code', verificationUrl: 'https://example.com/device', userCode: 'ABCD' }, preferences: null, proxyUrl: 'http://127.0.0.1:7890', issue: null } as never;
      }
      return { state: 'DISCONNECTED', account: null, login: null, preferences: null, proxyUrl: null, issue: null } as never;
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={client}><CodexAgentSettings notify={vi.fn()} /></QueryClientProvider>);

    fireEvent.change(await screen.findByLabelText('Agent 代理地址'), { target: { value: 'http://127.0.0.1:7890' } });
    fireEvent.click(screen.getByRole('button', { name: '保存代理并连接 Codex' }));

    await waitFor(() => expect(calls).toEqual(['proxy', 'connect']));
  });
});
