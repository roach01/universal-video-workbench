import path from 'node:path';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { parse as parseYaml } from 'yaml';
import { z } from 'zod';
import { productionPlanFeatureModeSchema } from '@uvb/contracts';

const apiDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const workspaceDirectory = path.resolve(apiDirectory, '../..');
export const rootEnvPath = path.resolve(workspaceDirectory, '.env');
dotenv.config({ path: rootEnvPath, quiet: true });

export const serverDataDirectory = path.resolve(workspaceDirectory, process.env.SERVER_DATA_DIR || 'data');
export const runtimeSecretsPath = path.join(serverDataDirectory, 'runtime-secrets.yml');
if (existsSync(runtimeSecretsPath)) {
  const secrets = z.object({ jwtAccessSecret: z.string().min(32), jwtRefreshSecret: z.string().min(32), credentialEncryptionKey: z.string().min(1) })
    .safeParse(parseYaml(readFileSync(runtimeSecretsPath, 'utf8')));
  if (secrets.success) {
    process.env.JWT_ACCESS_SECRET ||= secrets.data.jwtAccessSecret;
    process.env.JWT_REFRESH_SECRET ||= secrets.data.jwtRefreshSecret;
    process.env.TEXT_PROVIDER_ENCRYPTION_KEY ||= secrets.data.credentialEncryptionKey;
  }
}

const emptyToUndefined = (value: unknown) => (value === '' ? undefined : value);
const positiveInteger = (fallback: number) => z.preprocess(emptyToUndefined, z.coerce.number().int().positive().default(fallback));
const booleanValue = z.preprocess((value) => {
  if (value === undefined || value === '') return undefined;
  if (typeof value === 'boolean') return value;
  return value === 'true' || value === '1';
}, z.boolean().default(false));

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  WEB_HOST: z.string().default('127.0.0.1'),
  WEB_PORT: positiveInteger(55000),
  API_HOST: z.string().default('127.0.0.1'),
  API_PORT: positiveInteger(55001),
  SERVER_DATA_DIR: z.string().default(serverDataDirectory),
  SERVER_RUNTIME: z.enum(['local', 'docker']).default('local'),
  TRUST_PROXY: booleanValue,
  JWT_ACCESS_SECRET: z.string().min(32),
  JWT_REFRESH_SECRET: z.string().min(32),
  JWT_ACCESS_TTL: z.string().default('15m'),
  JWT_REFRESH_TTL: z.string().default('7d'),
  COOKIE_SECURE: booleanValue,
  R2_UPLOAD_URL_TTL_SECONDS: positiveInteger(900),
  R2_READ_URL_TTL_SECONDS: positiveInteger(900),
  R2_PROVIDER_URL_TTL_SECONDS: positiveInteger(3600),
  TEXT_PROVIDER_ENCRYPTION_KEY: z.string().default(''),
  TEXT_PROVIDER_TIMEOUT_MS: positiveInteger(120_000),
  APIMART_POLL_INTERVAL_MS: positiveInteger(3_000),
  APIMART_JOB_TIMEOUT_MS: positiveInteger(900_000),
  COMFYUI_CONTROL_INTERVAL_MS: positiveInteger(1_000),
  COMFYUI_REQUEST_TIMEOUT_MS: positiveInteger(30_000),
  COMFYUI_JOB_TIMEOUT_MS: positiveInteger(7_200_000),
  AUTODL_POLL_INTERVAL_MS: positiveInteger(5_000),
  AUTODL_REQUEST_TIMEOUT_MS: positiveInteger(120_000),
  AUTODL_JOB_TIMEOUT_MS: positiveInteger(7_200_000),
  WORKER_SCAN_INTERVAL_MS: positiveInteger(1_000),
  WORKER_CONCURRENCY: positiveInteger(6),
  WORKER_NODE_CONCURRENCY: positiveInteger(6),
  WORKER_HEARTBEAT_MS: positiveInteger(10_000),
  WORKER_STALE_AFTER_MS: positiveInteger(60_000),
  AGENT_PRODUCTION_PLAN_V1: z.preprocess(emptyToUndefined, productionPlanFeatureModeSchema.default('off')),
  AGENT_PRODUCTION_MEDIA_QC: booleanValue,
  ASSET_IMAGE_MAX_BYTES: positiveInteger(25 * 1024 * 1024),
  ASSET_AUDIO_MAX_BYTES: positiveInteger(200 * 1024 * 1024),
  ASSET_VIDEO_MAX_BYTES: positiveInteger(2 * 1024 * 1024 * 1024),
  SKILL_MAX_ARCHIVE_BYTES: positiveInteger(10 * 1024 * 1024),
  SKILL_MAX_EXTRACTED_BYTES: positiveInteger(50 * 1024 * 1024),
  SKILL_MAX_RESOURCE_BYTES: positiveInteger(1024 * 1024),
});

export type Environment = z.infer<typeof schema>;

export function parseEnvironment(input: Record<string, unknown>): Environment {
  return schema.parse(input);
}
