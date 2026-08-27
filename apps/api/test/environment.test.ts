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
    expect(env.ASSET_STORAGE_DRIVER).toBe('r2');
    expect(env.STORAGE_LOCAL_ROOT).toMatch(/\.data[\\/]storage$/);
    expect(env.APIMART_RESULT_ALLOWED_HOSTS).toEqual(['upload.apimart.ai', 'getapib.org']);
    expect(env.WORKER_NODE_CONCURRENCY).toBe(4);
  });

  it('rejects production startup without provider and R2 credentials', () => {
    expect(() => parseEnvironment({ ...valid, NODE_ENV: 'production' })).toThrow(/R2_ACCOUNT_ID/);
  });

  it('does not require R2 credentials for local storage in production', () => {
    expect(() => parseEnvironment({
      ...valid,
      NODE_ENV: 'production',
      ASSET_STORAGE_DRIVER: 'local',
       ASSET_LOCAL_URL_ORIGIN: 'https://assets.example.com',
      DEEPSEEK_API_KEY: 'deepseek-test-key',
      APIMART_API_KEY: 'apimart-test-key',
    })).not.toThrow();
  });

  it('still requires provider credentials for local storage in production', () => {
    expect(() => parseEnvironment({ ...valid, NODE_ENV: 'production', ASSET_STORAGE_DRIVER: 'local', ASSET_LOCAL_URL_ORIGIN: 'https://assets.example.com' })).toThrow(/DEEPSEEK_API_KEY/);
    expect(() => parseEnvironment({
      ...valid,
      NODE_ENV: 'production',
      ASSET_STORAGE_DRIVER: 'local',
      ASSET_LOCAL_URL_ORIGIN: 'https://assets.example.com',
      DEEPSEEK_API_KEY: 'deepseek-test-key',
    })).toThrow(/APIMART_API_KEY/);
  });

  it('requires HTTPS for production local asset origins', () => {
    expect(() => parseEnvironment({
      ...valid,
      NODE_ENV: 'production',
      ASSET_STORAGE_DRIVER: 'local',
      ASSET_LOCAL_URL_ORIGIN: 'http://assets.example.com',
      DEEPSEEK_API_KEY: 'deepseek-test-key',
      APIMART_API_KEY: 'apimart-test-key',
    })).toThrow(/ASSET_LOCAL_URL_ORIGIN/);
    expect(() => parseEnvironment({
      ...valid,
      NODE_ENV: 'production',
      ASSET_STORAGE_DRIVER: 'local',
      ASSET_LOCAL_URL_ORIGIN: 'https://assets.example.com',
      DEEPSEEK_API_KEY: 'deepseek-test-key',
      APIMART_API_KEY: 'apimart-test-key',
    })).not.toThrow();
  });

  it('rejects an unsupported asset storage driver', () => {
    expect(() => parseEnvironment({ ...valid, ASSET_STORAGE_DRIVER: 'banana' })).toThrow(/ASSET_STORAGE_DRIVER/);
  });
});
