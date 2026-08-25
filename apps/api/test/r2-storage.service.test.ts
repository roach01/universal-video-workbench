import { HeadObjectCommand, S3Client } from '@aws-sdk/client-s3';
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
});
