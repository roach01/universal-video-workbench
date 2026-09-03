import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const { apiJson } = vi.hoisted(() => ({ apiJson: vi.fn() }));
vi.mock('../lib/api', () => ({ apiJson }));

import SetupPage from '../pages/SetupPage';

afterEach(() => { cleanup(); apiJson.mockReset(); });

describe('SetupPage', () => {
  it('initializes a zero-dependency SQLite and local-storage server by default', async () => {
    const ready = {
      state: 'READY', runtime: 'local', databaseKind: 'sqlite', storageKind: 'local',
      featureFlags: { agentProductionPlanV1: 'off', agentProductionMediaQc: false }, issue: null,
    } as const;
    apiJson.mockResolvedValue(ready);
    const onStatusChange = vi.fn();
    const queryClient = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
    render(<QueryClientProvider client={queryClient}><SetupPage status={{ ...ready, state: 'REQUIRED', databaseKind: null, storageKind: null }} onStatusChange={onStatusChange} /></QueryClientProvider>);

    expect(screen.getByText('开始使用前，连接运行环境')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '完成初始化' }));

    await waitFor(() => expect(apiJson).toHaveBeenCalledWith('setup/initialize', {
      method: 'post',
      json: { database: { kind: 'sqlite' }, storage: { kind: 'local' } },
    }, false));
    await waitFor(() => expect(onStatusChange).toHaveBeenCalledWith(ready));
  });
});
