import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const { apiJson } = vi.hoisted(() => ({ apiJson: vi.fn() }));
vi.mock('../lib/api', () => ({ apiJson, apiVoid: vi.fn() }));

import ComfyUiSettings from '../components/ComfyUiSettings';

afterEach(cleanup);

describe('ComfyUiSettings', () => {
  it('creates a named API-format workflow configuration', async () => {
    const workflow = {
      '1': { class_type: 'LoadImage', inputs: { image: 'template.png' } },
      '2': { class_type: 'ReferenceVideoModel', inputs: { 'ref_images.ref_image_0': ['1', 0] } },
      '3': { class_type: 'SaveVideo', inputs: { video: ['2', 0] } },
    };
    apiJson.mockImplementation((path: string, options?: { method?: string }) => {
      if (!options && ['agent-providers/codex/models', 'text-provider-configs'].includes(path)) return Promise.resolve([]);
      if (path === 'video-integrations/status' || path.startsWith('video-integrations/models/')) return Promise.resolve([]);
      if (path === 'comfyui-configs' && !options) return Promise.resolve([]);
      return Promise.resolve({ id: 'cfg-1' });
    });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    render(<QueryClientProvider client={queryClient}><ComfyUiSettings notify={vi.fn()} isAdmin /></QueryClientProvider>);

    expect(screen.queryByRole('heading', { name: '网络与安全' })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('CORS Origins')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Git 主机')).not.toBeInTheDocument();
    expect(apiJson).not.toHaveBeenCalledWith('system-settings/network-policies');

    fireEvent.click(screen.getByRole('button', { name: '新增 ComfyUI' }));
    fireEvent.change(screen.getByLabelText('名称'), { target: { value: '4090 工作站' } });
    fireEvent.change(screen.getByLabelText('服务器地址'), { target: { value: 'http://127.0.0.1:8189' } });
    fireEvent.change(screen.getByLabelText('Workflow JSON'), { target: { value: JSON.stringify(workflow) } });
    expect(await screen.findByText('图片 ≤10（已识别 1 个原型）')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '保存配置' }));

    await waitFor(() => expect(apiJson).toHaveBeenCalledWith('comfyui-configs', {
      method: 'post',
      json: { name: '4090 工作站', serverUrl: 'http://127.0.0.1:8189', workflow },
    }));
  });

  it('fetches provider models before confirming image-input capability per model', async () => {
    const provider = {
      id: 'text-config-1', name: 'DeepSeek', kind: 'deepseek', baseUrl: 'https://api.deepseek.com', apiKeyHint: '••••1234',
      models: [
        { id: 'deepseek-v4-flash', source: 'discovered', supportsVision: false },
        { id: 'deepseek-v4-pro', source: 'discovered', supportsVision: false },
      ],
      modelsFetchedAt: '2026-08-31T00:00:00.000Z', createdAt: '2026-08-31T00:00:00.000Z', updatedAt: '2026-08-31T00:00:00.000Z',
    };
    apiJson.mockImplementation((path: string, options?: { method?: string }) => {
      if (path === 'agent-providers/codex/models') return Promise.resolve([]);
      if (path === 'video-integrations/status' || path.startsWith('video-integrations/models/')) return Promise.resolve([]);
      if (!options && (path === 'comfyui-configs' || path === 'text-provider-configs')) return Promise.resolve([]);
      if (path === 'text-provider-configs' && options?.method === 'post') return Promise.resolve(provider);
      if (path === 'text-provider-configs/text-config-1' && options?.method === 'patch') return Promise.resolve({
        ...provider,
        models: provider.models.map((model) => ({ ...model, supportsVision: model.id === 'deepseek-v4-pro' })),
      });
      return Promise.resolve({ id: 'text-config-1' });
    });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    const { container } = render(<QueryClientProvider client={queryClient}><ComfyUiSettings notify={vi.fn()} /></QueryClientProvider>);

    fireEvent.click(within(container).getByRole('button', { name: '新增生文模型' }));
    expect(screen.getByText('官方自动对接，仅填写 API Key')).toBeInTheDocument();
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('API Key'), { target: { value: 'sk-deepseek-1234' } });
    fireEvent.click(screen.getByRole('button', { name: '保存并获取模型' }));

    await waitFor(() => expect(apiJson).toHaveBeenCalledWith('text-provider-configs', {
      method: 'post',
      json: { kind: 'deepseek', apiKey: 'sk-deepseek-1234', visionModelIds: [] },
    }));
    expect(await screen.findByRole('checkbox', { name: 'deepseek-v4-flash 支持图片输入' })).not.toBeChecked();
    const visionModel = screen.getByRole('checkbox', { name: 'deepseek-v4-pro 支持图片输入' });
    fireEvent.click(visionModel);
    expect(visionModel).toBeChecked();
    fireEvent.click(screen.getByRole('button', { name: '保存模型能力' }));

    await waitFor(() => expect(apiJson).toHaveBeenCalledWith('text-provider-configs/text-config-1', {
      method: 'patch',
      json: { kind: 'deepseek', visionModelIds: ['deepseek-v4-pro'], audioModelIds: [] },
    }));
  });

  it('shows the saved provider and model used for automatic media naming', async () => {
    apiJson.mockImplementation((path: string) => {
      if (path === 'text-provider-configs') return Promise.resolve([{
        id: 'text-config-1', name: '内部小模型', kind: 'openai-compatible', baseUrl: 'https://llm.example.com/v1', apiKeyHint: '••••1234',
        models: [{ id: 'naming-small', source: 'discovered', supportsVision: false }], modelsFetchedAt: null, createdAt: '2026-08-27T00:00:00.000Z', updatedAt: '2026-08-27T00:00:00.000Z',
      }]);
      if (path === 'text-provider-configs/media-naming-preference') return Promise.resolve({ textProviderConfigId: 'text-config-1', textModelId: 'naming-small' });
      if (['video-integrations/status', 'video-integrations/models/wan', 'video-integrations/models/libtv'].includes(path)) return Promise.resolve([]);
      if (path === 'comfyui-configs') return Promise.resolve([]);
      return Promise.resolve([]);
    });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    render(<QueryClientProvider client={queryClient}><ComfyUiSettings notify={vi.fn()} /></QueryClientProvider>);

    await waitFor(() => expect(screen.getByRole('combobox', { name: '自动命名供应商' })).toHaveTextContent('内部小模型'));
    expect(screen.getByRole('combobox', { name: '自动命名模型' })).toHaveTextContent('naming-small');
  });

  it('shows the saved defaults for text, image, and video nodes', async () => {
    apiJson.mockImplementation((path: string) => {
      if (path === 'generation-defaults') return Promise.resolve({
        text: { textProviderConfigId: 'text-config-1', textModelId: 'text-model' },
        image: { imageProviderConfigId: 'image-config-1', imageModelId: 'image-model' },
        video: { provider: 'comfyui', comfyUiConfigId: 'video-config-1' },
      });
      if (path === 'text-provider-configs') return Promise.resolve([{
        id: 'text-config-1', name: '默认文案模型', kind: 'deepseek', baseUrl: 'https://api.deepseek.com', apiKeyHint: '••••1234',
        models: [{ id: 'text-model', source: 'discovered', supportsVision: false }], modelsFetchedAt: null, createdAt: '2026-08-27T00:00:00.000Z', updatedAt: '2026-08-27T00:00:00.000Z',
      }]);
      if (path === 'image-provider-configs') return Promise.resolve([{
        id: 'image-config-1', name: '默认生图模型', protocol: 'openai-images', baseUrl: 'https://images.example.com/v1', apiKeyHint: '••••5678', models: ['image-model'], enabled: true,
      }]);
      if (path === 'comfyui-configs') return Promise.resolve([{
        id: 'video-config-1', name: '默认视频工作流', serverUrl: 'http://127.0.0.1:8188', workflow: {}, template: { media: [] }, createdAt: '2026-08-27T00:00:00.000Z', updatedAt: '2026-08-27T00:00:00.000Z',
      }]);
      if (path === 'text-provider-configs/media-naming-preference') return Promise.resolve({ textProviderConfigId: null, textModelId: null });
      return Promise.resolve([]);
    });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    render(<QueryClientProvider client={queryClient}><ComfyUiSettings notify={vi.fn()} /></QueryClientProvider>);

    await waitFor(() => expect(screen.getByRole('combobox', { name: '默认生文服务' })).toHaveTextContent('默认文案模型'));
    expect(screen.getByRole('combobox', { name: '默认生文模型' })).toHaveTextContent('text-model');
    expect(screen.getByRole('combobox', { name: '默认生图服务' })).toHaveTextContent('默认生图模型');
    expect(screen.getByRole('combobox', { name: '默认生图模型' })).toHaveTextContent('image-model');
    expect(screen.getByRole('combobox', { name: '默认视频 Provider' })).toHaveTextContent('ComfyUI');
    expect(screen.getByRole('combobox', { name: '默认 ComfyUI 配置' })).toHaveTextContent('默认视频工作流');
  });
});
