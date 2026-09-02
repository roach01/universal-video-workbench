import { describe, expect, it, vi } from 'vitest';
import { AssetStorageService } from '../src/assets/asset-storage.service.js';

function storageService(kind: 'local' | 'r2') {
  const storage = kind === 'local' ? { kind } : { kind, keyPrefix: 'users' };
  const serverConfig = {
    getConfig: vi.fn().mockReturnValue({ storage }),
    requireConfig: vi.fn().mockReturnValue({ storage }),
  };
  const local = {
    put: vi.fn().mockResolvedValue({ etag: 'local-image-etag' }),
    putFile: vi.fn().mockResolvedValue({ etag: 'local-video-etag' }),
  };
  const r2 = {
    put: vi.fn().mockResolvedValue({ etag: 'r2-image-etag' }),
    putFile: vi.fn().mockResolvedValue({ etag: 'r2-video-etag' }),
  };
  return { service: new AssetStorageService(serverConfig as never, local as never, r2 as never), local, r2 };
}

describe('AssetStorageService generated media routing', () => {
  it('writes generated files to local storage in local mode', async () => {
    const { service, local, r2 } = storageService('local');

    await expect(service.put('users/user-1/assets/image-1', new Uint8Array([1]), 'image/png')).resolves.toEqual({ etag: 'local-image-etag' });
    await expect(service.putFile('users/user-1/assets/video-1', 'D:/tmp/result.mp4', 42, 'video/mp4')).resolves.toEqual({ etag: 'local-video-etag' });

    expect(local.put).toHaveBeenCalledOnce();
    expect(local.putFile).toHaveBeenCalledOnce();
    expect(r2.put).not.toHaveBeenCalled();
    expect(r2.putFile).not.toHaveBeenCalled();
  });

  it('uploads generated files to R2 immediately in R2 mode', async () => {
    const { service, local, r2 } = storageService('r2');

    await expect(service.put('users/user-1/assets/image-1', new Uint8Array([1]), 'image/png')).resolves.toEqual({ etag: 'r2-image-etag' });
    await expect(service.putFile('users/user-1/assets/video-1', 'D:/tmp/result.mp4', 42, 'video/mp4')).resolves.toEqual({ etag: 'r2-video-etag' });

    expect(r2.put).toHaveBeenCalledOnce();
    expect(r2.putFile).toHaveBeenCalledOnce();
    expect(local.put).not.toHaveBeenCalled();
    expect(local.putFile).not.toHaveBeenCalled();
  });
});
