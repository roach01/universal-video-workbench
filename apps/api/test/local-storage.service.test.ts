import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import type { Request } from 'express';
import { afterEach, describe, expect, it } from 'vitest';
import { LocalStorageService } from '../src/assets/local-storage.service.js';

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

describe('LocalStorageService', () => {
  it('accepts signed uploads and rejects keys outside the configured asset root', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'uvb-local-storage-'));
    directories.push(directory);
    const assetsDirectory = path.join(directory, 'assets');
    const serverConfig = {
      assetsDirectory,
      requireConfig: () => ({ storage: { kind: 'local' } }),
    };
    const environment = {
      getOrThrow: (key: string) => ({
        JWT_ACCESS_SECRET: 'local-storage-test-secret'.repeat(2),
        R2_UPLOAD_URL_TTL_SECONDS: 900,
        R2_READ_URL_TTL_SECONDS: 900,
        R2_PROVIDER_URL_TTL_SECONDS: 3600,
      } as Record<string, string | number>)[key],
    };
    const storage = new LocalStorageService(serverConfig as never, environment as never);
    const body = Buffer.from('local asset bytes');
    const uploadUrl = await storage.createUploadUrl('users/user-1/assets/asset-1', 'application/octet-stream', body.byteLength);
    const token = uploadUrl.split('/').at(-1)!;

    await storage.acceptUpload(token, Readable.from([body]) as unknown as Request);

    await expect(storage.head('users/user-1/assets/asset-1')).resolves.toMatchObject({ size: body.byteLength, mimeType: 'application/octet-stream' });
    await expect(storage.readPrefix('users/user-1/assets/asset-1', 5).then((value) => Array.from(value))).resolves.toEqual(Array.from(body.subarray(0, 5)));
    await expect(storage.put('../escape.bin', new Uint8Array([1]), 'application/octet-stream')).rejects.toMatchObject({ code: 'STORAGE_KEY_INVALID' });
  });
});
