import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
const { apiJson } = vi.hoisted(() => ({ apiJson: vi.fn() }));
vi.mock('../lib/api', () => ({ apiJson }));
import VideoIntegrationFields from '../components/VideoIntegrationFields';
import VideoIntegrationSettings from '../components/VideoIntegrationSettings';
afterEach(() => { cleanup(); vi.clearAllMocks(); });
const wrap = (children: React.ReactNode) => <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })}>{children}</QueryClientProvider>;
it('shows dynamic model fields and uses schema defaults when changing parameters', async () => {
  apiJson.mockImplementation((url: string) => Promise.resolve(url.endsWith('/models') ? [{ id: 'custom-model', name: '模型 A' }] : url.includes('/model?') ? { id: 'custom-model', name: '模型 A', modes: ['text2video'], fields: { text2video: [{ key: 'duration', label: '模型时长', type: 'number', min: 4, max: 30, default: 5 }, { key: 'resolution', label: '模型清晰度', default: '720P', options: [{ value: '720P', label: '720P' }] }] } } : url.endsWith('/status') ? [] : { amount: null, unit: 'credits', message: '官方 CLI 不提供报价', pricingRule: '按秒计费' }));
  const change = vi.fn();
  render(wrap(<VideoIntegrationFields provider="libtv" value={{ model: 'custom-model', parameters: {}, references: {} }} onChange={change} />));
  const duration = await screen.findByLabelText('模型时长');
  expect(duration).toHaveValue(5);
  fireEvent.change(duration, { target: { value: '12' } });
  expect(change).toHaveBeenCalledWith(expect.objectContaining({ model: 'custom-model', mode: 'text2video', parameters: { duration: 12, resolution: '720P' } }));
  expect(await screen.findByText(/官方 CLI 不提供报价/)).toBeInTheDocument();
});
it('shows all three statuses and saves Scail token without displaying its saved value', async () => {
  apiJson.mockImplementation((url: string, options?: {method?: string}) => Promise.resolve(url.endsWith('/status') ? [{ provider: 'wan', available: true, message: '已登录', credits: 752 }, { provider: 'libtv', available: true, message: '已登录' }, { provider: 'scail', available: false, message: '未配置' }] : { baseUrl: 'http://host.docker.internal:8000', enabled: options?.method === 'put', hasToken: false }));
  render(wrap(<VideoIntegrationSettings notify={vi.fn()} />));
  expect(await screen.findByText('可用积分：752')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '配置' }));
  fireEvent.change(screen.getByLabelText('外部 API Token'), { target: { value: 'scail_pat_private' } });
  fireEvent.click(screen.getByRole('button', { name: '保存' }));
  await waitFor(() => expect(apiJson).toHaveBeenCalledWith('video-integrations/scail/config', expect.objectContaining({ method: 'put', json: expect.objectContaining({ token: 'scail_pat_private' }) })));
  await waitFor(() => expect(screen.queryByDisplayValue('scail_pat_private')).not.toBeInTheDocument());
});
