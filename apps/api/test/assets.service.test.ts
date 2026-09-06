import { describe, expect, it, vi } from 'vitest';
import { AssetsService } from '../src/assets/assets.service.js';

const settings = {
  R2_KEY_PREFIX: 'users',
  ASSET_IMAGE_MAX_BYTES: 25 * 1024 * 1024,
  ASSET_AUDIO_MAX_BYTES: 200 * 1024 * 1024,
  ASSET_VIDEO_MAX_BYTES: 2 * 1024 * 1024 * 1024,
};

describe('AssetsService', () => {
  it('limits discovery queries to uploads while preserving unfiltered output browsing', async () => {
    const prisma = {
      asset: { findMany: vi.fn().mockResolvedValue([]), count: vi.fn().mockResolvedValue(0) },
      $transaction: vi.fn(async (operations: Array<Promise<unknown>>) => Promise.all(operations)),
    };
    const service = new AssetsService(prisma as never, {} as never, {} as never);
    await service.list('user-1', { page: 1, pageSize: 30, query: '参考', kind: 'image' });
    const where = { userId: 'user-1', deletedAt: null, status: 'READY', kind: 'IMAGE', originalName: { contains: '参考' }, sourceType: 'UPLOAD' };
    expect(prisma.asset.findMany).toHaveBeenLastCalledWith(expect.objectContaining({ where }));
    expect(prisma.asset.count).toHaveBeenLastCalledWith({ where });
    await service.list('user-1', { page: 1, pageSize: 30 });
    expect(prisma.asset.findMany).toHaveBeenLastCalledWith(expect.objectContaining({ where: { userId: 'user-1', deletedAt: null, status: 'READY' } }));
  });

  it('resolves known generated references in order without allowing cross-user discovery', async () => {
    const createdAt = new Date('2026-09-06T00:00:00Z');
    const makeAsset = (id: string, sourceType: string) => ({ id, userId: 'user-1', folderId: null, kind: 'IMAGE', status: 'READY', originalName: `${id}.png`, mimeType: 'image/png', size: 42n, r2Key: `users/user-1/assets/${id}`, sourceProjectId: null, sourceType, createdAt });
    const prisma = { asset: { findMany: vi.fn().mockResolvedValue([makeAsset('uploaded', 'UPLOAD'), makeAsset('generated', 'GENERATED')]) } };
    const storage = { createReadUrl: vi.fn().mockResolvedValue('https://r2.example/preview.png') };
    const service = new AssetsService(prisma as never, storage as never, {} as never);
    const result = await service.resolveReferences('user-1', ['generated', 'missing-or-private', 'uploaded', 'generated']);
    expect(prisma.asset.findMany).toHaveBeenCalledOnce();
    expect(prisma.asset.findMany).toHaveBeenCalledWith({ where: { id: { in: ['generated', 'missing-or-private', 'uploaded'] }, userId: 'user-1', status: 'READY', deletedAt: null } });
    expect(result.items.map(item => item.id)).toEqual(['generated', 'uploaded']);
    expect(result.items[0]).toMatchObject({ originalName: 'generated.png', sourceType: 'GENERATED', accessUrl: 'https://r2.example/preview.png' });
    expect(storage.createReadUrl).toHaveBeenCalledTimes(2);
  });

  it('scopes canvas loading to uploads, project outputs, and existing cross-project references', async () => {
    const prisma = {
      asset: { findMany: vi.fn().mockResolvedValue([]), count: vi.fn().mockResolvedValue(0) },
      $transaction: vi.fn(async (operations: Array<Promise<unknown>>) => Promise.all(operations)),
    };
    const service = new AssetsService(prisma as never, {} as never, {} as never);
    await service.list('user-1', { page: 1, pageSize: 100, projectId: 'project-1' });
    expect(prisma.asset.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: {
      userId: 'user-1', deletedAt: null, status: 'READY', OR: [
        { sourceType: 'UPLOAD' }, { sourceProjectId: 'project-1' }, { references: { some: { canvas: { projectId: 'project-1' } } } },
      ],
    } }));
    await service.list('user-1', { page: 1, pageSize: 100, projectId: 'project-1', query: '人物' });
    expect(prisma.asset.findMany).toHaveBeenLastCalledWith(expect.objectContaining({ where: expect.objectContaining({ sourceType: 'UPLOAD' }) }));
  });

  it('keeps reference names usable when media signing fails and skips empty lookups', async () => {
    const asset = { id: 'asset-1', userId: 'user-1', folderId: null, kind: 'IMAGE', status: 'READY', originalName: '人物参考.png', mimeType: 'image/png', size: 42n, r2Key: 'asset-1', sourceProjectId: null, sourceType: 'UPLOAD', createdAt: new Date('2026-09-06T00:00:00Z') };
    const prisma = { asset: { findMany: vi.fn().mockResolvedValue([asset]) } };
    const service = new AssetsService(prisma as never, { createReadUrl: vi.fn().mockRejectedValue(new Error('storage unavailable')) } as never, {} as never);
    expect(await service.resolveReferences('user-1', [])).toEqual({ items: [] });
    expect(prisma.asset.findMany).not.toHaveBeenCalled();
    expect(await service.resolveReferences('user-1', ['asset-1'])).toMatchObject({ items: [{ id: 'asset-1', originalName: '人物参考.png' }] });
  });

  it('includes signed read URLs in a listed page without per-asset browser requests', async () => {
    const createdAt = new Date('2026-08-25T00:00:00Z');
    const asset = { id: 'asset-1', userId: 'user-1', folderId: null, kind: 'IMAGE', status: 'READY', originalName: 'slow.png', mimeType: 'image/png', size: 42n, r2Key: 'users/user-1/assets/asset-1', sourceProjectId: null, sourceType: 'UPLOAD', createdAt };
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

  it('creates an attachment URL using the stored artifact filename', async () => {
    const asset = { id: 'asset-1', userId: 'user-1', status: 'READY', deletedAt: null, originalName: '最终镜头.mp4', r2Key: 'users/user-1/assets/asset-1' };
    const prisma = { asset: { findFirst: vi.fn().mockResolvedValue(asset) } };
    const storage = { createReadUrl: vi.fn().mockResolvedValue('https://r2.example/download') };
    const config = { getOrThrow: vi.fn().mockReturnValue(900) };
    const service = new AssetsService(prisma as never, storage as never, config as never);

    await expect(service.createDownloadUrl('user-1', 'asset-1')).resolves.toEqual({ url: 'https://r2.example/download', expiresIn: 900 });
    expect(storage.createReadUrl).toHaveBeenCalledWith(asset.r2Key, false, asset.originalName);
  });

  it('creates a private user-scoped R2 upload intent', async () => {
    const create = vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({ ...data, status: 'UPLOADING', sourceType: 'UPLOAD', createdAt: new Date('2026-08-25T00:00:00Z') }));
    const prisma = {
      project: { count: vi.fn().mockResolvedValue(1) },
      assetFolder: { findFirst: vi.fn().mockResolvedValue({ id: 'folder-1' }) },
      asset: { create },
    };
    const storage = { assertConfigured: vi.fn(), keyPrefix: () => 'users', createUploadUrl: vi.fn().mockResolvedValue('https://r2.example/upload') };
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
    const asset = { id: 'asset-1', userId: 'user-1', folderId: null, kind: 'IMAGE', status: 'READY', originalName: 'old.png', mimeType: 'image/png', size: 42n, sourceProjectId: null, sourceType: 'UPLOAD', deletedAt: null, createdAt };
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

  it('stores image recognition in asset metadata and can remove it without touching other metadata', async () => {
    const createdAt = new Date('2026-08-25T00:00:00Z');
    const asset = {
      id: 'asset-1', userId: 'user-1', folderId: null, kind: 'IMAGE', status: 'READY', originalName: 'hero.png',
      mimeType: 'image/png', size: 42n, sourceProjectId: null, sourceType: 'UPLOAD', deletedAt: null, createdAt,
      metadata: { provider: 'upload' },
    };
    const update = vi.fn().mockImplementation(({ data }: { data: { metadata: Record<string, unknown> } }) => Promise.resolve({ ...asset, metadata: data.metadata }));
    const prisma = { asset: { findFirst: vi.fn().mockResolvedValue(asset), update } };
    const service = new AssetsService(prisma as never, {} as never, {} as never);

    const saved = await service.saveImageAnalysis('user-1', 'asset-1', '黑发青年，穿暗红色 T 恤。');
    expect(saved.imageAnalysis).toMatchObject({ text: '黑发青年，穿暗红色 T 恤。' });
    expect(update).toHaveBeenLastCalledWith({
      where: { id: 'asset-1' },
      data: { metadata: expect.objectContaining({ provider: 'upload', imageAnalysis: expect.objectContaining({ text: '黑发青年，穿暗红色 T 恤。' }) }) },
    });

    const storedMetadata = (update.mock.calls.at(-1)?.[0] as { data: { metadata: Record<string, unknown> } }).data.metadata;
    prisma.asset.findFirst.mockResolvedValue({ ...asset, metadata: storedMetadata });
    const cleared = await service.updateAsset('user-1', 'asset-1', { imageAnalysis: null });
    expect(cleared.imageAnalysis).toBeNull();
    expect(update).toHaveBeenLastCalledWith({ where: { id: 'asset-1' }, data: { metadata: { provider: 'upload' } } });
  });

  it('materializes ready R2 assets in the requested edge order', async () => {
    const prisma = { asset: { findMany: vi.fn().mockResolvedValue([
      { id: 'audio-1', kind: 'AUDIO', originalName: '旁白.wav', mimeType: 'audio/wav', r2Key: 'users/user-1/assets/audio-1' },
      { id: 'image-1', kind: 'IMAGE', originalName: '首图.png', mimeType: 'image/png', r2Key: 'users/user-1/assets/image-1' },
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
