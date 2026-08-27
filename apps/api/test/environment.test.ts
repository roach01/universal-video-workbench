import { describe, expect, it } from 'vitest';
import { parseEnvironment } from '../src/config/environment.js';

const valid = {
  DATABASE_URL: 'mysql://user:password@127.0.0.1:3306/video_generator',
  JWT_ACCESS_SECRET: 'a'.repeat(32),
  JWT_REFRESH_SECRET: 'b'.repeat(32),
};

describe('environment', () => {
  it('applies safe local defaults and numeric worker settings', () => {
    const env = parseEnvironment(valid);
    expect(env.API_PORT).toBe(55001);
    expect(env.WORKER_CONCURRENCY).toBe(2);
    expect(env.ASSET_VIDEO_MAX_BYTES).toBe(2_147_483_648);
    expect(env.R2_REGION).toBe('auto');
    expect(env.APIMART_RESULT_ALLOWED_HOSTS).toEqual(['upload.apimart.ai', 'getapib.org']);
    expect(env.WORKER_NODE_CONCURRENCY).toBe(4);
  });

  it('allows production bootstrap before database, storage and providers are configured', () => {
    const env = parseEnvironment({
      NODE_ENV: 'production',
      JWT_ACCESS_SECRET: 'a'.repeat(32),
      JWT_REFRESH_SECRET: 'b'.repeat(32),
    });
    expect(env.DATABASE_URL).toBe('');
    expect(env.R2_BUCKET_NAME).toBe('');
    expect(env.APIMART_API_KEY).toBe('');
  });
});
