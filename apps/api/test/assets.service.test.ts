import { promises as fsPromises } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { AssetsService } from '../src/assets/assets.service.js';
import { LocalStorageService } from '../src/assets/local-storage.service.js';
import { R2StorageService } from '../src/assets/r2-storage.service.js';

const settings = {
  ASSET_STORAGE_DRIVER: 'r2' as const,
  R2_KEY_PREFIX: 'users',
  ASSET_IMAGE_MAX_BYTES: 25 * 1024 * 1024,
  ASSET_AUDIO_MAX_BYTES: 200 * 1024 * 1024,
  ASSET_VIDEO_MAX_BYTES: 2 * 1024 * 1024 * 1024,
};

describe('AssetsService', () => {
  it('routes listed assets by their persisted storage driver', async () => {
    const createdAt = new Date('2026-08-25T00:00:00Z');
    const localAsset = { id: 'local-1', userId: 'user-1', folderId: null, kind: 'IMAGE', status: 'READY', originalName: 'local.png', mimeType: 'image/png', size: 1n, r2Key: 'users/user-1/assets/local-1', storageDriver: 'local', sourceProjectId: null, sourceType: 'UPLOAD', createdAt };
    const r2Asset = { ...localAsset, id: 'r2-1', originalName: 'r2.png', r2Key: 'users/user-1/assets/r2-1', storageDriver: 'r2' };
    const prisma = {
      asset: { findMany: vi.fn().mockResolvedValue([localAsset, r2Asset]), count: vi.fn().mockResolvedValue(2) },
      $transaction: vi.fn(async (operations: Array<Promise<unknown>>) => Promise.all(operations)),
    };
    const localStorage = { createReadUrl: vi.fn().mockResolvedValue('http://local/read') };
    const r2Storage = { createReadUrl: vi.fn().mockResolvedValue('https://r2/read') };
    const config = { getOrThrow: vi.fn((key: string) => key === 'ASSET_STORAGE_DRIVER' ? 'r2' : 900) };
    const service = new AssetsService(prisma as never, r2Storage as never, config as never, r2Storage as never, localStorage as never);

    const result = await service.list('user-1', { page: 1, pageSize: 30 });

    expect(result.items.map((item) => 'accessUrl' in item ? item.accessUrl : undefined)).toEqual(['http://local/read', 'https://r2/read']);
    expect(localStorage.createReadUrl).toHaveBeenCalledWith(localAsset.r2Key, false);
    expect(r2Storage.createReadUrl).toHaveBeenCalledWith(r2Asset.r2Key, false);
  });

  it('includes signed read URLs in a listed page without per-asset browser requests', async () => {
    const createdAt = new Date('2026-08-25T00:00:00Z');
    const asset = { id: 'asset-1', userId: 'user-1', folderId: null, kind: 'IMAGE', status: 'READY', originalName: 'slow.png', mimeType: 'image/png', size: 42n, r2Key: 'users/user-1/assets/asset-1', storageDriver: 'r2', sourceProjectId: null, sourceType: 'UPLOAD', createdAt };
    const prisma = {
      asset: { findMany: vi.fn().mockResolvedValue([asset]), count: vi.fn().mockResolvedValue(1) },
      $transaction: vi.fn(async (operations: Array<Promise<unknown>>) => Promise.all(operations)),
    };
    const storage = { createReadUrl: vi.fn().mockResolvedValue('https://r2.example/slow.png') };
    const config = { getOrThrow: vi.fn().mockReturnValue(900) };
    const service = new AssetsService(prisma as never, storage as never, config as never);

    const result = await service.list('user-1', { page: 1, pageSize: 30 });

    expect(result.items[0]).toMatchObject({ id: 'asset-1', accessUrl: 'https://r2.example/slow.png' });
    expect(storage.createReadUrl).toHaveBeenCalledWith(asset.r2Key, false);
  });

  it('uses a historical persisted key when the current key prefix changed', async () => {
    const historicalKey = 'legacy-users/user-1/assets/asset-1';
    const asset = { id: 'asset-1', userId: 'user-1', status: 'READY', deletedAt: null, originalName: 'legacy.png', r2Key: historicalKey, storageDriver: 'r2' };
    const prisma = { asset: { findFirst: vi.fn().mockResolvedValue(asset) } };
    const storage = { createReadUrl: vi.fn().mockResolvedValue('https://r2.example/legacy.png') };
    const config = { getOrThrow: vi.fn((key: string) => key === 'R2_KEY_PREFIX' ? 'current-users' : 900) };
    const service = new AssetsService(prisma as never, storage as never, config as never);

    await expect(service.createAccessUrl('user-1', 'asset-1')).resolves.toEqual({ url: 'https://r2.example/legacy.png', expiresIn: 900 });
    expect(storage.createReadUrl).toHaveBeenCalledWith(historicalKey, false);
    expect(storage.createReadUrl).not.toHaveBeenCalledWith(expect.stringMatching(/^current-users\//), false);
  });

  it('creates an attachment URL using the stored artifact filename', async () => {
    const asset = { id: 'asset-1', userId: 'user-1', status: 'READY', deletedAt: null, originalName: '最终镜头.mp4', r2Key: 'users/user-1/assets/asset-1', storageDriver: 'r2' };
    const prisma = { asset: { findFirst: vi.fn().mockResolvedValue(asset) } };
    const storage = { createReadUrl: vi.fn().mockResolvedValue('https://r2.example/download') };
    const config = { getOrThrow: vi.fn().mockReturnValue(900) };
    const service = new AssetsService(prisma as never, storage as never, config as never);

    await expect(service.createDownloadUrl('user-1', 'asset-1')).resolves.toEqual({ url: 'https://r2.example/download', expiresIn: 900 });
    expect(storage.createReadUrl).toHaveBeenCalledWith(asset.r2Key, false, asset.originalName);
  });

  it('rejects local assets when a provider URL is requested', async () => {
    const asset = { id: 'asset-1', userId: 'user-1', status: 'READY', deletedAt: null, originalName: '参考.png', r2Key: 'users/user-1/assets/asset-1', storageDriver: 'local' };
    const prisma = { asset: { findFirst: vi.fn().mockResolvedValue(asset) } };
    const service = new AssetsService(prisma as never, {} as never, { getOrThrow: vi.fn() } as never);

    await expect(service.createAccessUrl('user-1', 'asset-1', true)).rejects.toMatchObject({
      code: 'LOCAL_PROVIDER_REFERENCE_UNSUPPORTED',
    });
  });

  it('allows completeUpload to resume from VERIFYING and validates through the persisted driver', async () => {
    const createdAt = new Date('2026-08-25T00:00:00Z');
    const asset = {
      id: 'asset-1', userId: 'user-1', status: 'VERIFYING', deletedAt: null, kind: 'IMAGE', originalName: 'reference.png',
      mimeType: 'image/png', size: 8n, r2Key: 'users/user-1/assets/asset-1', storageDriver: 'r2', folderId: null,
      sourceProjectId: null, sourceType: 'UPLOAD', createdAt, updatedAt: createdAt,
    };
    const updateMany = vi.fn().mockResolvedValue({ count: 1 });
    const prisma = { asset: { findFirst: vi.fn().mockResolvedValue(asset), updateMany } };
    const storage = {
      head: vi.fn().mockResolvedValue({ size: 8, etag: 'etag-1', mimeType: 'image/png' }),
      readPrefix: vi.fn().mockResolvedValue(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46])),
    };
    const service = new AssetsService(prisma as never, storage as never, {} as never);

    await expect(service.completeUpload('user-1', 'asset-1')).resolves.toMatchObject({ id: 'asset-1', status: 'READY' });
    expect(prisma.asset.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ status: { in: ['UPLOADING', 'VERIFYING', 'FAILED'] } }) }));
    expect(updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: asset.id, status: { in: ['UPLOADING', 'VERIFYING', 'FAILED'] }, updatedAt: createdAt }),
      data: expect.objectContaining({ status: 'VERIFYING', failureReason: null }),
    }));
    expect(updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: asset.id, status: 'VERIFYING' }),
      data: expect.objectContaining({ status: 'READY', mimeType: 'image/jpeg' }),
    }));
    expect(storage.head).toHaveBeenCalledWith(asset.r2Key);
    expect(storage.readPrefix).toHaveBeenCalledWith(asset.r2Key);
  });

  it('rejects completeUpload when its state CAS loses a concurrent update', async () => {
    const asset = {
      id: 'asset-1', userId: 'user-1', status: 'UPLOADING', deletedAt: null, kind: 'IMAGE', originalName: 'reference.png',
      mimeType: 'image/png', size: 8n, r2Key: 'users/user-1/assets/asset-1', storageDriver: 'r2', folderId: null,
      sourceProjectId: null, sourceType: 'UPLOAD', createdAt: new Date('2026-08-25T00:00:00Z'), updatedAt: new Date('2026-08-25T00:00:00Z'),
    };
    const prisma = {
      asset: {
        findFirst: vi.fn().mockResolvedValue(asset),
        updateMany: vi.fn().mockResolvedValue({ count: 0 }),
      },
    };
    const service = new AssetsService(prisma as never, {} as never, {} as never);

    await expect(service.completeUpload('user-1', 'asset-1')).rejects.toMatchObject({ code: 'ASSET_STATE_CHANGED' });
    expect(prisma.asset.updateMany).toHaveBeenCalledOnce();
  });

  it('stamps the selected driver on upload intents', async () => {
    const create = vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({ ...data, status: 'UPLOADING', sourceType: 'UPLOAD', createdAt: new Date('2026-08-25T00:00:00Z') }));
    const prisma = { assetFolder: { findFirst: vi.fn().mockResolvedValue(null) }, asset: { create } };
    const storage = { assertConfigured: vi.fn(), createUploadUrl: vi.fn().mockResolvedValue('http://local/upload') };
    const config = { getOrThrow: (key: string) => key === 'ASSET_STORAGE_DRIVER' ? 'local' : key === 'R2_KEY_PREFIX' ? 'users' : settings[key as keyof typeof settings] };
    const service = new AssetsService(prisma as never, storage as never, config as never);

    await service.createUploadIntent('user-1', { kind: 'image', fileName: 'reference.png', mimeType: 'image/png', size: 1024 });

    expect(create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ storageDriver: 'local' }) }));
  });

  it('creates a private user-scoped R2 upload intent', async () => {
    const create = vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({ ...data, status: 'UPLOADING', sourceType: 'UPLOAD', createdAt: new Date('2026-08-25T00:00:00Z') }));
    const prisma = {
      project: { count: vi.fn().mockResolvedValue(1) },
      assetFolder: { findFirst: vi.fn().mockResolvedValue({ id: 'folder-1' }) },
      asset: { create },
    };
    const storage = { assertConfigured: vi.fn(), createUploadUrl: vi.fn().mockResolvedValue('https://r2.example/upload') };
    const config = { getOrThrow: (key: keyof typeof settings) => settings[key] };
    const service = new AssetsService(prisma as never, storage as never, config as never);

    const result = await service.createUploadIntent('user-1', {
      projectId: 'project-1', kind: 'image', fileName: 'reference.png', mimeType: 'image/png', size: 1024,
    });

    expect(result.uploadUrl).toBe('https://r2.example/upload');
    expect(result.asset.id).toBeTruthy();
    expect(create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ userId: 'user-1', folderId: 'folder-1', r2Key: expect.stringMatching(/^users\/user-1\/assets\/[\w-]+$/) }),
    }));
  });

  it('stamps the current driver on generated memory assets', async () => {
    const create = vi.fn().mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
      ...data,
      status: 'READY',
      sourceType: 'GENERATED',
      createdAt: new Date('2026-08-25T00:00:00Z'),
    }));
    const prisma = {
      assetFolder: { findFirst: vi.fn().mockResolvedValue(null) },
      asset: { create },
    };
    const storage = { assertConfigured: vi.fn(), put: vi.fn().mockResolvedValue({ etag: undefined }) };
    const config = { getOrThrow: (key: string) => key === 'ASSET_STORAGE_DRIVER' ? 'local' : key === 'R2_KEY_PREFIX' ? 'users' : settings[key as keyof typeof settings] };
    const service = new AssetsService(prisma as never, storage as never, config as never);

    await service.storeGenerated({ userId: 'user-1', projectId: 'project-1', runId: 'run-1', nodeRunId: 'node-1', name: 'generated.png', mimeType: 'image/png', body: Buffer.from([1, 2, 3]) });

    expect(storage.put).toHaveBeenCalledWith(expect.stringMatching(/^users\/user-1\/assets\//), expect.any(Uint8Array), 'image/png');
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ storageDriver: 'local' }) }));
  });

  it('stamps the current driver on generated file assets', async () => {
    const root = await fsPromises.mkdtemp(path.join(process.cwd(), '.tmp-assets-test-'));
    const sourcePath = path.join(root, 'generated.png');
    await fsPromises.writeFile(sourcePath, Buffer.from([1, 2, 3]));
    try {
      const create = vi.fn().mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
        ...data,
        status: 'READY',
        sourceType: 'GENERATED',
        createdAt: new Date('2026-08-25T00:00:00Z'),
      }));
      const prisma = {
        assetFolder: { findFirst: vi.fn().mockResolvedValue(null) },
        asset: { create },
      };
      const storage = { assertConfigured: vi.fn(), putFile: vi.fn().mockResolvedValue({ etag: undefined }) };
      const config = { getOrThrow: (key: string) => key === 'ASSET_STORAGE_DRIVER' ? 'r2' : key === 'R2_KEY_PREFIX' ? 'users' : settings[key as keyof typeof settings] };
      const service = new AssetsService(prisma as never, storage as never, config as never);

      await service.storeGeneratedFile({ userId: 'user-1', projectId: 'project-1', runId: 'run-1', nodeRunId: 'node-1', name: 'generated.png', mimeType: 'image/png', filePath: sourcePath });

      expect(storage.putFile).toHaveBeenCalledWith(expect.stringMatching(/^users\/user-1\/assets\//), sourcePath, 3, 'image/png');
      expect(create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ storageDriver: 'r2' }) }));
    } finally {
      await fsPromises.rm(root, { recursive: true, force: true });
    }
  });

  it('rejects an oversized upload before signing it', async () => {
    const storage = { assertConfigured: vi.fn(), createUploadUrl: vi.fn() };
    const service = new AssetsService({} as never, storage as never, { getOrThrow: (key: keyof typeof settings) => settings[key] } as never);

    await expect(service.createUploadIntent('user-1', {
      kind: 'image', fileName: 'huge.png', mimeType: 'image/png', size: settings.ASSET_IMAGE_MAX_BYTES + 1,
    })).rejects.toMatchObject({ code: 'ASSET_TOO_LARGE' });
    expect(storage.createUploadUrl).not.toHaveBeenCalled();
  });

  it('creates, renames and deletes a typed user folder', async () => {
    const createdAt = new Date('2026-08-25T00:00:00Z');
    const prisma = {
      assetFolder: {
        create: vi.fn().mockResolvedValue({ id: 'folder-1', userId: 'user-1', kind: 'IMAGE', name: '分镜参考', createdAt, updatedAt: createdAt }),
        findFirst: vi.fn().mockResolvedValue({ id: 'folder-1', userId: 'user-1', kind: 'IMAGE', name: '分镜参考', createdAt, updatedAt: createdAt }),
        update: vi.fn().mockResolvedValue({ id: 'folder-1', userId: 'user-1', kind: 'IMAGE', name: '人物参考', createdAt, updatedAt: createdAt }),
        delete: vi.fn().mockResolvedValue({ id: 'folder-1' }),
      },
    };
    const service = new AssetsService(prisma as never, {} as never, {} as never);

    const folder = await service.createFolder('user-1', { kind: 'image', name: '分镜参考' });
    const renamed = await service.updateFolder('user-1', 'folder-1', { name: '人物参考' });
    await service.deleteFolder('user-1', 'folder-1');

    expect(folder).toMatchObject({ id: 'folder-1', kind: 'image', name: '分镜参考' });
    expect(renamed).toMatchObject({ id: 'folder-1', kind: 'image', name: '人物参考' });
    expect(prisma.assetFolder.delete).toHaveBeenCalledWith({ where: { id: 'folder-1' } });
  });

  it('renames an asset and validates its destination folder kind', async () => {
    const createdAt = new Date('2026-08-25T00:00:00Z');
    const asset = { id: 'asset-1', userId: 'user-1', folderId: null, kind: 'IMAGE', status: 'READY', originalName: 'old.png', mimeType: 'image/png', size: 42n, sourceProjectId: null, sourceType: 'UPLOAD', storageDriver: 'r2', deletedAt: null, createdAt };
    const prisma = {
      asset: {
        findFirst: vi.fn().mockResolvedValue(asset),
        update: vi.fn().mockResolvedValue({ ...asset, folderId: 'folder-1', originalName: 'hero.png' }),
      },
      assetFolder: { findFirst: vi.fn().mockResolvedValue({ id: 'folder-1', kind: 'IMAGE' }) },
    };
    const service = new AssetsService(prisma as never, {} as never, {} as never);

    const updated = await service.updateAsset('user-1', 'asset-1', { name: 'hero.png', folderId: 'folder-1' });

    expect(updated).toMatchObject({ id: 'asset-1', originalName: 'hero.png', folderId: 'folder-1' });
    expect(prisma.asset.update).toHaveBeenCalledWith({ where: { id: 'asset-1' }, data: { originalName: 'hero.png', folderId: 'folder-1' } });
  });

  it('materializes ready R2 assets in the requested edge order', async () => {
    const prisma = { asset: { findMany: vi.fn().mockResolvedValue([
      { id: 'audio-1', kind: 'AUDIO', originalName: '旁白.wav', mimeType: 'audio/wav', r2Key: 'users/user-1/assets/audio-1', storageDriver: 'r2' },
      { id: 'image-1', kind: 'IMAGE', originalName: '首图.png', mimeType: 'image/png', r2Key: 'users/user-1/assets/image-1', storageDriver: 'r2' },
    ]) } };
    const storage = { downloadToFile: vi.fn().mockResolvedValue(undefined) };
    const service = new AssetsService(prisma as never, storage as never, {} as never);

    const result = await service.materializeReadyAssets('user-1', ['image-1', 'audio-1'], 'D:\\worker-inputs');

    expect(result.map(({ id, kind }) => ({ id, kind }))).toEqual([{ id: 'image-1', kind: 'image' }, { id: 'audio-1', kind: 'audio' }]);
    expect(storage.downloadToFile).toHaveBeenCalledTimes(2);
    expect(storage.downloadToFile).toHaveBeenCalledWith('users/user-1/assets/image-1', expect.stringMatching(/image-1\.png$/));
    expect(storage.downloadToFile).toHaveBeenCalledWith('users/user-1/assets/audio-1', expect.stringMatching(/audio-1\.wav$/));
  });
});
