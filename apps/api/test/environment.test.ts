import { describe, expect, it } from 'vitest';
import { parseEnvironment } from '../src/config/environment.js';

const valid = {
  JWT_ACCESS_SECRET: 'a'.repeat(32),
  JWT_REFRESH_SECRET: 'b'.repeat(32),
};

describe('environment', () => {
  it('applies safe local defaults and numeric worker settings', () => {
    const env = parseEnvironment(valid);
    expect(env.API_PORT).toBe(55001);
    expect(env.WORKER_CONCURRENCY).toBe(6);
    expect(env.ASSET_VIDEO_MAX_BYTES).toBe(2_147_483_648);
    expect(env.TEXT_PROVIDER_TIMEOUT_MS).toBe(120_000);
    expect(env.AUTODL_REQUEST_TIMEOUT_MS).toBe(120_000);
    expect(env.APIMART_JOB_TIMEOUT_MS).toBe(900_000);
    expect(env.WORKER_NODE_CONCURRENCY).toBe(6);
    expect(env.AGENT_PRODUCTION_PLAN_V1).toBe('off');
    expect(env.AGENT_PRODUCTION_MEDIA_QC).toBe(false);
  });

  it('accepts only explicit production orchestration feature modes', () => {
    expect(parseEnvironment({ ...valid, AGENT_PRODUCTION_PLAN_V1: 'shadow', AGENT_PRODUCTION_MEDIA_QC: 'true' }))
      .toMatchObject({ AGENT_PRODUCTION_PLAN_V1: 'shadow', AGENT_PRODUCTION_MEDIA_QC: true });
    expect(() => parseEnvironment({ ...valid, AGENT_PRODUCTION_PLAN_V1: 'enabled' })).toThrow();
  });

  it('allows production bootstrap before database, storage and providers are configured', () => {
    const env = parseEnvironment({
      NODE_ENV: 'production',
      JWT_ACCESS_SECRET: 'a'.repeat(32),
      JWT_REFRESH_SECRET: 'b'.repeat(32),
    });
    expect(env.SERVER_RUNTIME).toBe('local');
    expect(env.COMFYUI_JOB_TIMEOUT_MS).toBe(7_200_000);
  });
});
