import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const { apiJson, apiVoid } = vi.hoisted(() => ({ apiJson: vi.fn(), apiVoid: vi.fn() }));
vi.mock('../lib/api', () => ({ apiJson, apiVoid }));

import AutoDlSettings from '../components/AutoDlSettings';

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('AutoDlSettings', () => {
  it('tests and saves a ComfyUI-group token without exposing it again', async () => {
    const saved = {
      id: 'autodl-1', apiTokenHint: '••••1234', enabled: true,
      models: ['minimax_h3_image_audio_to_video_v2_15s', 'minimax_h3_lightx2v_v5_15s', 'minimax_h3_lightx2v_v5'],
      createdAt: '2026-09-02T00:00:00.000Z', updatedAt: '2026-09-02T00:00:00.000Z',
    };
    apiJson.mockImplementation((path: string, options?: { method?: string }) => {
      if (path === 'autodl-config' && !options) return Promise.resolve(null);
      if (path === 'autodl-config/test') return Promise.resolve({ ok: true, message: 'AutoDL Token 有效' });
      if (path === 'autodl-config' && options?.method === 'put') return Promise.resolve(saved);
      return Promise.resolve(null);
    });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    const notify = vi.fn();
    render(<QueryClientProvider client={queryClient}><AutoDlSettings notify={notify} /></QueryClientProvider>);

    fireEvent.click(await screen.findByRole('button', { name: '配置 AutoDL' }));
    fireEvent.change(screen.getByLabelText('AutoDL Token'), { target: { value: 'raw-token-1234' } });
    fireEvent.click(screen.getByRole('button', { name: '测试连接' }));
    await waitFor(() => expect(apiJson).toHaveBeenCalledWith('autodl-config/test', { method: 'post', json: { apiToken: 'raw-token-1234' } }));
    expect(notify).toHaveBeenCalledWith('AutoDL Token 有效');

    fireEvent.click(screen.getByRole('button', { name: '保存配置' }));
    await waitFor(() => expect(apiJson).toHaveBeenCalledWith('autodl-config', { method: 'put', json: { apiToken: 'raw-token-1234', enabled: true } }));
    expect(await screen.findByText('••••1234')).toBeInTheDocument();
    expect(screen.getByText('H3 多图多音频生视频 15 秒')).toBeInTheDocument();
    expect(screen.getByText('H3 多图生视频 15 秒')).toBeInTheDocument();
    expect(screen.getByText('H3 多图参考生视频')).toBeInTheDocument();
  });

  it('supports configuring multiple tokens and renders token count load balancing indicator', async () => {
    const multiSaved = {
      id: 'autodl-1', apiTokenHint: '••••1111 (+2)', tokenCount: 3, enabled: true,
      models: ['minimax_h3_image_audio_to_video_v2_15s', 'minimax_h3_lightx2v_v5_15s', 'minimax_h3_lightx2v_v5'],
      createdAt: '2026-09-02T00:00:00.000Z', updatedAt: '2026-09-02T00:00:00.000Z',
    };
    apiJson.mockImplementation((path: string, options?: { method?: string }) => {
      if (path === 'autodl-config' && !options) return Promise.resolve(null);
      if (path === 'autodl-config/test') return Promise.resolve({ ok: true, message: '全部 3 个 AutoDL Token 均有效' });
      if (path === 'autodl-config' && options?.method === 'put') return Promise.resolve(multiSaved);
      return Promise.resolve(null);
    });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    const notify = vi.fn();
    render(<QueryClientProvider client={queryClient}><AutoDlSettings notify={notify} /></QueryClientProvider>);

    fireEvent.click(await screen.findByRole('button', { name: '配置 AutoDL' }));
    fireEvent.change(screen.getByLabelText('AutoDL Token'), { target: { value: 'tok-1\ntok-2\ntok-3' } });
    fireEvent.click(screen.getByRole('button', { name: '测试连接' }));
    await waitFor(() => expect(apiJson).toHaveBeenCalledWith('autodl-config/test', { method: 'post', json: { apiToken: 'tok-1\ntok-2\ntok-3' } }));
    expect(notify).toHaveBeenCalledWith('全部 3 个 AutoDL Token 均有效');

    fireEvent.click(screen.getByRole('button', { name: '保存配置' }));
    await waitFor(() => expect(apiJson).toHaveBeenCalledWith('autodl-config', { method: 'put', json: { apiToken: 'tok-1\ntok-2\ntok-3', enabled: true } }));
    expect(await screen.findByText('••••1111 (+2)')).toBeInTheDocument();
    expect(screen.getByText('（共 3 个 Token，并发负载均衡）')).toBeInTheDocument();
  });
});
