import { describe, expect, it, vi } from 'vitest';
import { ComfyUiConfigsService } from '../src/comfyui-configs/comfyui-configs.service.js';

const workflow = { '1': { class_type: 'SaveVideo', inputs: {} } };
const now = new Date('2026-08-26T00:00:00.000Z');

describe('ComfyUiConfigsService', () => {
  it.each(['http://127.0.0.1:8189', 'http://192.168.1.20:8189', 'https://comfy.example.test'])('creates a normalized user-scoped configuration at %s without host registration', async (serverUrl) => {
    const create = vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({ id: 'cfg-1', ...data, createdAt: now, updatedAt: now }));
    const service = new ComfyUiConfigsService(
      { comfyUiConfig: { create } } as never,
    );

    const result = await service.create('user-1', { name: '本地工作站', serverUrl: `${serverUrl}/`, workflow });

    expect(result).toMatchObject({ id: 'cfg-1', serverUrl, workflow });
    expect(create).toHaveBeenCalledWith({ data: expect.objectContaining({ userId: 'user-1', name: '本地工作站' }) });
  });

  it('updates an existing configuration to another host without registration', async () => {
    const findFirst = vi.fn().mockResolvedValue({ id: 'cfg-1' });
    const update = vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({ id: 'cfg-1', ...data, createdAt: now, updatedAt: now }));
    const service = new ComfyUiConfigsService(
      { comfyUiConfig: { findFirst, update } } as never,
    );

    await expect(service.update('user-1', 'cfg-1', { name: '内网服务', serverUrl: 'http://10.0.0.8:8188/', workflow })).resolves.toMatchObject({ id: 'cfg-1', serverUrl: 'http://10.0.0.8:8188' });
    expect(findFirst).toHaveBeenCalledWith({ where: { id: 'cfg-1', userId: 'user-1' } });
  });

  it('scopes deletion to the authenticated user', async () => {
    const deleteMany = vi.fn().mockResolvedValue({ count: 1 });
    const service = new ComfyUiConfigsService(
      { comfyUiConfig: { deleteMany } } as never,
    );

    await service.remove('user-1', 'cfg-1');

    expect(deleteMany).toHaveBeenCalledWith({ where: { id: 'cfg-1', userId: 'user-1' } });
  });
});
