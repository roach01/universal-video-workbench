import { promises as fsPromises } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { GetObjectCommand, HeadObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { mockClient } from 'aws-sdk-client-mock';
import { beforeEach, describe, expect, it } from 'vitest';
import { R2StorageService } from '../src/assets/r2-storage.service.js';

const s3 = mockClient(S3Client);

describe('R2StorageService', () => {
  beforeEach(() => s3.reset());

  it('uses the AWS SDK boundary to inspect a private R2 object', async () => {
    s3.on(HeadObjectCommand, { Bucket: 'assets', Key: 'users/user-1/assets/asset-1' }).resolves({
      ContentLength: 128,
      ContentType: 'image/png',
      ETag: '"etag-1"',
    });
    const values = {
      R2_ENDPOINT: 'https://account.r2.cloudflarestorage.com',
      R2_REGION: 'auto',
      R2_ACCESS_KEY_ID: 'test-id',
      R2_SECRET_ACCESS_KEY: 'test-secret',
      R2_BUCKET_NAME: 'assets',
    };
    const service = new R2StorageService({ getOrThrow: (key: keyof typeof values) => values[key] } as never);

    await expect(service.head('users/user-1/assets/asset-1')).resolves.toEqual({ size: 128, mimeType: 'image/png', etag: 'etag-1' });
  });

  it('signs downloads with an attachment content disposition', async () => {
    const values = {
      R2_ENDPOINT: 'https://account.r2.cloudflarestorage.com',
      R2_REGION: 'auto',
      R2_ACCESS_KEY_ID: 'test-id',
      R2_SECRET_ACCESS_KEY: 'test-secret',
      R2_BUCKET_NAME: 'assets',
      R2_READ_URL_TTL_SECONDS: 900,
    };
    const service = new R2StorageService({ getOrThrow: (key: keyof typeof values) => values[key] } as never);

    const url = new URL(await service.createReadUrl('users/user-1/assets/asset-1', false, 'result.mp4'));

    expect(url.searchParams.get('response-content-disposition')).toBe('attachment; filename=result.mp4');
  });

  it('streams a private R2 object to a worker file', async () => {
    s3.on(GetObjectCommand, { Bucket: 'assets', Key: 'users/user-1/assets/asset-1' }).resolves({ Body: Readable.from(['reference-bytes']) as never });
    const values = {
      R2_ENDPOINT: 'https://account.r2.cloudflarestorage.com',
      R2_REGION: 'auto',
      R2_ACCESS_KEY_ID: 'test-id',
      R2_SECRET_ACCESS_KEY: 'test-secret',
      R2_BUCKET_NAME: 'assets',
    };
    const service = new R2StorageService({ getOrThrow: (key: keyof typeof values) => values[key] } as never);
    const directory = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'uvb-r2-test-'));
    const filePath = path.join(directory, 'reference.bin');
    try {
      await service.downloadToFile('users/user-1/assets/asset-1', filePath);
      await expect(fsPromises.readFile(filePath, 'utf8')).resolves.toBe('reference-bytes');
    } finally {
      await fsPromises.rm(directory, { recursive: true, force: true });
    }
  });
});
