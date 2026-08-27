import { describe, expect, it, vi } from 'vitest';
import { ComfyUiConfigsService } from '../src/comfyui-configs/comfyui-configs.service.js';

const workflow = { '1': { class_type: 'SaveVideo', inputs: {} } };
const now = new Date('2026-08-26T00:00:00.000Z');
const serverConfig = (hosts: string[]) => ({
  getNetworkPolicies: () => Promise.resolve({ providers: { comfyUiAllowedHosts: hosts } }),
});

describe('ComfyUiConfigsService', () => {
  it('creates a normalized user-scoped configuration', async () => {
    const create = vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({ id: 'cfg-1', ...data, createdAt: now, updatedAt: now }));
    const service = new ComfyUiConfigsService(
      { comfyUiConfig: { create } } as never,
      serverConfig(['127.0.0.1']) as never,
    );

    const result = await service.create('user-1', { name: '本地工作站', serverUrl: 'http://127.0.0.1:8189/', workflow });

    expect(result).toMatchObject({ id: 'cfg-1', serverUrl: 'http://127.0.0.1:8189', workflow });
    expect(create).toHaveBeenCalledWith({ data: expect.objectContaining({ userId: 'user-1', name: '本地工作站' }) });
  });

  it('rejects a host that is not explicitly allowed', async () => {
    const service = new ComfyUiConfigsService(
      {} as never,
      serverConfig(['127.0.0.1']) as never,
    );

    await expect(service.create('user-1', { name: '未知服务', serverUrl: 'http://192.168.1.20:8189', workflow })).rejects.toMatchObject({ code: 'COMFYUI_HOST_REJECTED' });
  });

  it('accepts an explicitly configured wildcard host without accepting lookalike domains', async () => {
    const create = vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({ id: 'cfg-x-gpu', ...data, createdAt: now, updatedAt: now }));
    const service = new ComfyUiConfigsService(
      { comfyUiConfig: { create } } as never,
      serverConfig(['*.container.x-gpu.com']) as never,
    );

    await expect(service.create('user-1', { name: '云端工作站', serverUrl: 'https://rjunnd8dc12dqfzi-8188.container.x-gpu.com', workflow })).resolves.toMatchObject({ id: 'cfg-x-gpu' });
    await expect(service.create('user-1', { name: '伪造域名', serverUrl: 'https://rjunnd8dc12dqfzi-8188.container.x-gpu.com.attacker.test', workflow })).rejects.toMatchObject({ code: 'COMFYUI_HOST_REJECTED' });
  });

  it('scopes deletion to the authenticated user', async () => {
    const deleteMany = vi.fn().mockResolvedValue({ count: 1 });
    const service = new ComfyUiConfigsService(
      { comfyUiConfig: { deleteMany } } as never,
      {} as never,
    );

    await service.remove('user-1', 'cfg-1');

    expect(deleteMany).toHaveBeenCalledWith({ where: { id: 'cfg-1', userId: 'user-1' } });
  });
});
