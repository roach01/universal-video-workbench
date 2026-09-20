import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const { apiJson, apiVoid } = vi.hoisted(() => ({ apiJson: vi.fn(), apiVoid: vi.fn() }));
vi.mock('../lib/api', () => ({ apiJson, apiVoid }));

import ImageProviderSettings from '../components/ImageProviderSettings';

afterEach(() => { cleanup(); apiJson.mockReset(); apiVoid.mockReset(); });

describe('ImageProviderSettings', () => {
  it('only allows GPT Image 2.5 Ext for APIMart', async () => {
    apiJson.mockImplementation((path: string, options?: { method?: string }) => {
      if (path === 'image-provider-configs' && !options) return Promise.resolve([]);
      return Promise.resolve({ id: 'provider-1' });
    });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    render(<QueryClientProvider client={queryClient}><ImageProviderSettings notify={vi.fn()} isAdmin /></QueryClientProvider>);

    fireEvent.click(screen.getByRole('button', { name: '新增生图服务' }));
    expect(screen.getByLabelText('模型列表')).toHaveValue('gpt-image-2.5-ext');
    expect(screen.getByLabelText('模型列表')).toHaveAttribute('readonly');
    fireEvent.change(screen.getByLabelText('名称'), { target: { value: 'APIMart 主账号' } });
    fireEvent.change(screen.getByLabelText('API Key'), { target: { value: 'sk-apimart-secret' } });
    fireEvent.change(screen.getByLabelText('模型列表'), { target: { value: 'gpt-image-2\nimage-backup' } });
    fireEvent.click(screen.getByRole('button', { name: '保存配置' }));

    await waitFor(() => expect(apiJson).toHaveBeenCalledWith('image-provider-configs', {
      method: 'post',
      json: {
        name: 'APIMart 主账号', protocol: 'apimart-async', baseUrl: 'https://api.apimart.ai/v1', apiKey: 'sk-apimart-secret',
        models: ['gpt-image-2.5-ext'], enabled: true,
      },
    }));
  });
});
