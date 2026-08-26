import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

const { apiJson } = vi.hoisted(() => ({ apiJson: vi.fn() }));
vi.mock('../lib/api', () => ({ apiJson, apiVoid: vi.fn() }));

import ComfyUiSettings from '../components/ComfyUiSettings';

describe('ComfyUiSettings', () => {
  it('creates a named API-format workflow configuration', async () => {
    apiJson.mockImplementation((path: string, options?: { method?: string }) => {
      if (path === 'comfyui-configs' && !options) return Promise.resolve([]);
      return Promise.resolve({ id: 'cfg-1' });
    });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    render(<QueryClientProvider client={queryClient}><ComfyUiSettings notify={vi.fn()} /></QueryClientProvider>);

    fireEvent.click(screen.getByRole('button', { name: '新增 ComfyUI' }));
    fireEvent.change(screen.getByLabelText('名称'), { target: { value: '4090 工作站' } });
    fireEvent.change(screen.getByLabelText('服务器地址'), { target: { value: 'http://127.0.0.1:8189' } });
    fireEvent.change(screen.getByLabelText('Workflow JSON'), { target: { value: '{"1":{"class_type":"SaveVideo","inputs":{}}}' } });
    fireEvent.click(screen.getByRole('button', { name: '保存配置' }));

    await waitFor(() => expect(apiJson).toHaveBeenCalledWith('comfyui-configs', {
      method: 'post',
      json: { name: '4090 工作站', serverUrl: 'http://127.0.0.1:8189', workflow: { '1': { class_type: 'SaveVideo', inputs: {} } } },
    }));
  });
});
