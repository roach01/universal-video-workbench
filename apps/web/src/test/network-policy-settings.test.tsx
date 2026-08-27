import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const { apiJson } = vi.hoisted(() => ({ apiJson: vi.fn() }));
vi.mock('../lib/api', () => ({ apiJson }));

import NetworkPolicySettings from '../components/NetworkPolicySettings';

afterEach(() => { cleanup(); vi.clearAllMocks(); });

const policies = {
  web: { corsOrigins: ['http://localhost:55000'] },
  providers: {
    textProviderAllowedPrivateHosts: ['localhost'],
    comfyUiAllowedHosts: ['host.docker.internal'],
    imageResultAllowedHosts: ['getapib.org'],
  },
  skills: { gitAllowedHosts: ['github.com'] },
};

describe('NetworkPolicySettings', () => {
  it('loads grouped policies and saves only the edited group', async () => {
    apiJson.mockImplementation((path: string, options?: { method?: string; json?: unknown }) => options
      ? Promise.resolve({ ...policies, web: options && path.endsWith('/web') ? options.json : policies.web })
      : Promise.resolve(policies));
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    const notify = vi.fn();
    render(<QueryClientProvider client={queryClient}><NetworkPolicySettings notify={notify} /></QueryClientProvider>);

    const cors = await screen.findByLabelText('CORS Origins');
    await waitFor(() => expect(cors).toHaveValue('http://localhost:55000'));
    const comfyHosts = screen.getByLabelText('ComfyUI 主机');
    fireEvent.change(cors, { target: { value: 'https://workbench.example.com\nhttp://localhost:55000' } });
    fireEvent.change(comfyHosts, { target: { value: 'comfy.internal' } });
    fireEvent.click(screen.getByRole('button', { name: '保存 Web 访问' }));

    await waitFor(() => expect(apiJson).toHaveBeenCalledWith('system-settings/network-policies/web', {
      method: 'put',
      json: { corsOrigins: ['https://workbench.example.com', 'http://localhost:55000'] },
    }));
    await waitFor(() => expect(notify).toHaveBeenCalledWith('Web 访问策略已保存'));
    expect(comfyHosts).toHaveValue('comfy.internal');
  });
});
