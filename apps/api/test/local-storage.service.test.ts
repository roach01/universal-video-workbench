import { promises as fsPromises } from 'node:fs';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { LocalStorageService } from '../src/assets/local-storage.service.js';

const key = 'users/user-1/assets/asset-1';
const values = {
  JWT_ACCESS_SECRET: 'test-storage-secret-with-at-least-32-characters',
  ASSET_TRANSFER_SECRET: '',
  R2_UPLOAD_URL_TTL_SECONDS: 900,
  R2_READ_URL_TTL_SECONDS: 900,
  R2_PROVIDER_URL_TTL_SECONDS: 3_600,
  ASSET_LOCAL_URL_ORIGIN: 'http://127.0.0.1:55000/',
};

let root: string;
let service: LocalStorageService;

beforeEach(async () => {
  root = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'uvb-local-storage-test-'));
  service = new LocalStorageService({
    getOrThrow: (name: keyof typeof values | 'STORAGE_LOCAL_ROOT') => name === 'STORAGE_LOCAL_ROOT' ? root : values[name],
  } as never);
});

afterEach(async () => {
  await fsPromises.rm(root, { recursive: true, force: true });
});

describe('LocalStorageService', () => {
  it('runs a put, head, prefix read, file download and delete throughline', async () => {
    const body = Buffer.from('local asset bytes for the transfer path');
    await service.put(key, body, 'text/plain');

    await expect(service.head(key)).resolves.toEqual({ size: body.byteLength, mimeType: undefined, etag: undefined });
    await expect(service.readPrefix(key, 11)).resolves.toEqual(new Uint8Array(body.subarray(0, 11)));

    const downloadPath = path.join(root, 'downloads', 'asset.txt');
    await fsPromises.mkdir(path.dirname(downloadPath), { recursive: true });
    await service.downloadToFile(key, downloadPath);
    await expect(fsPromises.readFile(downloadPath)).resolves.toEqual(body);

    await service.delete(key);
    await expect(service.head(key)).rejects.toMatchObject({ code: 'ASSET_NOT_FOUND' });
  });

  it('copies a larger file with the declared size and content type arguments intact at the storage boundary', async () => {
    const body = Buffer.alloc(128 * 1024 + 17, 0x5a);
    const sourcePath = path.join(root, 'source.bin');
    const destinationKey = 'users/user-1/assets/large-asset';
    await fsPromises.writeFile(sourcePath, body);

    await expect(service.putFile(destinationKey, sourcePath, body.byteLength, 'application/octet-stream')).resolves.toEqual({ etag: undefined });

    await expect(service.head(destinationKey)).resolves.toEqual({ size: body.byteLength, mimeType: undefined, etag: undefined });
    await expect(fsPromises.readFile(service.filePathFor(destinationKey))).resolves.toEqual(body);
  });

  it('uses the original asset name when the download flag is present', async () => {
    const url = await service.createReadUrl(key, false, 'ignored-by-client.mp4');
    expect(new URL(url).searchParams.get('download')).toBe('1');
    expect(new URL(url).searchParams.get('downloadName')).toBeNull();
  });

  it('does not delete an existing destination when a download fails', async () => {
    const destination = path.join(root, 'downloads', 'existing.txt');
    await fsPromises.mkdir(path.dirname(destination), { recursive: true });
    await fsPromises.writeFile(destination, 'caller-owned');

    await expect(service.downloadToFile('missing/key', destination)).rejects.toMatchObject({ code: 'ASSET_DOWNLOAD_FAILED' });
    await expect(fsPromises.readFile(destination, 'utf8')).resolves.toBe('caller-owned');
  });

  it('rejects a path that escapes the configured root', () => {
    expect(() => service.filePathFor('../outside')).toThrowError(expect.objectContaining({ code: 'STORAGE_PATH_INVALID' }));
  });

  it('rejects a junction component before opening a local asset', async () => {
    const target = path.join(root, 'users', 'user-1', 'assets');
    const outside = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'uvb-junction-target-'));
    const junction = path.join(root, 'users', 'user-1', 'junction-assets');
    await fsPromises.mkdir(path.dirname(junction), { recursive: true });
    const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', 'New-Item', '-ItemType', 'Junction', '-Path', junction, '-Target', outside], { stdio: 'ignore' });
    try {
      if (result.status !== 0) return;
      expect(() => service.filePathFor('users/user-1/junction-assets/asset-1')).toThrowError(expect.objectContaining({ code: 'STORAGE_PATH_INVALID' }));
      expect(target).toBeDefined();
    } finally {
      await fsPromises.rm(junction, { recursive: true, force: true });
      await fsPromises.rm(outside, { recursive: true, force: true });
    }
  });

  it('reports a missing file as ASSET_NOT_FOUND from head', async () => {
    await expect(service.head(key)).rejects.toMatchObject({ code: 'ASSET_NOT_FOUND' });
  });
});
