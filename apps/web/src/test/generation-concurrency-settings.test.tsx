import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import GenerationConcurrencySettings from '../components/GenerationConcurrencySettings';

const { apiJson } = vi.hoisted(() => ({ apiJson: vi.fn() }));
vi.mock('../lib/api', () => ({ apiJson }));
afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe('GenerationConcurrencySettings', () => {
  it('loads, validates and saves the server concurrency', async () => {
    apiJson.mockImplementation((_path: string, options?: { json: unknown }) => Promise.resolve(options?.json ?? { concurrency: 8 }));
    const notify = vi.fn();
    render(<QueryClientProvider client={new QueryClient()}><GenerationConcurrencySettings isAdmin notify={notify} /></QueryClientProvider>);
    const input = screen.getByRole('spinbutton', { name: '生成任务并发数' });
    await waitFor(() => expect(input).toHaveValue(8));
    const save = screen.getByRole('button', { name: '保存并发设置' });
    expect(save).toBeDisabled();
    for (const value of ['', '0', '1.5', '65']) {
      fireEvent.change(input, { target: { value } });
      expect(save).toBeDisabled();
    }
    fireEvent.change(input, { target: { value: '3' } });
    fireEvent.click(save);
    await waitFor(() => expect(notify).toHaveBeenCalledWith('生成任务并发数已保存'));
    expect(apiJson).toHaveBeenCalledWith('system-settings/generation', { method: 'put', json: { concurrency: 3 } });
    expect(input).toHaveValue(3);
    expect(save).toBeDisabled();
  });

  it('shows the saved value without allowing non-admin changes', async () => {
    apiJson.mockResolvedValue({ concurrency: 4 });
    render(<QueryClientProvider client={new QueryClient()}><GenerationConcurrencySettings isAdmin={false} notify={vi.fn()} /></QueryClientProvider>);
    await waitFor(() => expect(screen.getByRole('spinbutton')).toHaveValue(4));
    expect(screen.getByRole('spinbutton')).toBeDisabled();
    expect(screen.queryByRole('button', { name: '保存并发设置' })).not.toBeInTheDocument();
  });
});
