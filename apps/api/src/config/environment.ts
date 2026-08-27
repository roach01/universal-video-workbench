import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { z } from 'zod';

const apiDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const repositoryRoot = path.resolve(apiDirectory, '../..');
export const rootEnvPath = path.resolve(apiDirectory, '../../.env');
dotenv.config({ path: rootEnvPath, quiet: true });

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
  CORS_ORIGINS: z.string().default('http://127.0.0.1:55000,http://localhost:55000').transform((value) => value.split(',').map((item) => item.trim()).filter(Boolean)),
  DATABASE_URL: z.string().url(),
  JWT_ACCESS_SECRET: z.string().min(32),
  JWT_REFRESH_SECRET: z.string().min(32),
  JWT_ACCESS_TTL: z.string().default('15m'),
  JWT_REFRESH_TTL: z.string().default('7d'),
  COOKIE_SECURE: booleanValue,
  R2_ACCOUNT_ID: z.string().default(''),
  R2_ENDPOINT: z.string().default(''),
  R2_REGION: z.string().default('auto'),
  R2_ACCESS_KEY_ID: z.string().default(''),
  R2_SECRET_ACCESS_KEY: z.string().default(''),
  R2_BUCKET_NAME: z.string().default(''),
  R2_KEY_PREFIX: z.string().default('users'),
  R2_UPLOAD_URL_TTL_SECONDS: positiveInteger(900),
  R2_READ_URL_TTL_SECONDS: positiveInteger(900),
  R2_PROVIDER_URL_TTL_SECONDS: positiveInteger(3600),
  DEEPSEEK_BASE_URL: z.string().url().default('https://api.deepseek.com'),
  DEEPSEEK_API_KEY: z.string().default(''),
  DEEPSEEK_MODELS: z.string().default('deepseek-v4-flash,deepseek-v4-pro').transform((value) => value.split(',').map((item) => item.trim()).filter(Boolean)).pipe(z.array(z.enum(['deepseek-v4-flash', 'deepseek-v4-pro'])).min(1)),
  DEEPSEEK_DEFAULT_MODEL: z.enum(['deepseek-v4-flash', 'deepseek-v4-pro']).default('deepseek-v4-flash'),
  DEEPSEEK_TIMEOUT_MS: positiveInteger(120_000),
  APIMART_BASE_URL: z.string().url().default('https://api.apimart.ai/v1'),
  APIMART_API_KEY: z.string().default(''),
  APIMART_MODEL: z.literal('gpt-image-2').default('gpt-image-2'),
  APIMART_POLL_INTERVAL_MS: positiveInteger(3_000),
  APIMART_JOB_TIMEOUT_MS: positiveInteger(900_000),
  APIMART_RESULT_ALLOWED_HOSTS: z.string().default('upload.apimart.ai,getapib.org').transform((value) => value.split(',').map((item) => item.trim().toLowerCase()).filter(Boolean)),
  COMFYUI_ALLOWED_HOSTS: z.string().default('localhost,127.0.0.1,host.docker.internal').transform((value) => value.split(',').map((item) => item.trim().toLowerCase()).filter(Boolean)),
  COMFYUI_CONTROL_INTERVAL_MS: positiveInteger(1_000),
  COMFYUI_REQUEST_TIMEOUT_MS: positiveInteger(30_000),
  COMFYUI_JOB_TIMEOUT_MS: positiveInteger(7_200_000),
  WORKER_SCAN_INTERVAL_MS: positiveInteger(1_000),
  WORKER_CONCURRENCY: positiveInteger(2),
  WORKER_NODE_CONCURRENCY: positiveInteger(4),
  WORKER_HEARTBEAT_MS: positiveInteger(10_000),
  WORKER_STALE_AFTER_MS: positiveInteger(60_000),
  ASSET_STORAGE_DRIVER: z.enum(['r2', 'local']).default('r2'),
  ASSET_TRANSFER_SECRET: z.string().default(''),
  STORAGE_LOCAL_ROOT: z.string().min(1).default(path.join(repositoryRoot, '.data', 'storage')),
  ASSET_LOCAL_URL_ORIGIN: z.string().url().default('http://127.0.0.1:55000'),
  ASSET_IMAGE_MAX_BYTES: positiveInteger(25 * 1024 * 1024),
  ASSET_AUDIO_MAX_BYTES: positiveInteger(200 * 1024 * 1024),
  ASSET_VIDEO_MAX_BYTES: positiveInteger(2 * 1024 * 1024 * 1024),
  SKILL_MAX_ARCHIVE_BYTES: positiveInteger(10 * 1024 * 1024),
  SKILL_MAX_EXTRACTED_BYTES: positiveInteger(50 * 1024 * 1024),
  SKILL_MAX_RESOURCE_BYTES: positiveInteger(1024 * 1024),
  SKILL_GIT_ALLOWED_HOSTS: z.string().default('github.com,gitee.com,gitlab.com').transform((value) => value.split(',').map((item) => item.trim().toLowerCase()).filter(Boolean)),
}).superRefine((environment, context) => {
  if (environment.NODE_ENV !== 'production') return;
  for (const key of ['DEEPSEEK_API_KEY', 'APIMART_API_KEY'] as const) {
    if (!environment[key]) context.addIssue({ code: 'custom', path: [key], message: `${key} is required in production` });
  }
  if (environment.ASSET_STORAGE_DRIVER === 'local') {
    if (!environment.ASSET_LOCAL_URL_ORIGIN.startsWith('https://')) {
      context.addIssue({ code: 'custom', path: ['ASSET_LOCAL_URL_ORIGIN'], message: '生产环境本地素材访问地址必须使用 HTTPS' });
    }
    return;
  }
  for (const key of ['R2_ACCOUNT_ID', 'R2_ENDPOINT', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY', 'R2_BUCKET_NAME'] as const) {
    if (!environment[key]) context.addIssue({ code: 'custom', path: [key], message: `${key} is required in production` });
  }
});

export type Environment = z.infer<typeof schema>;

export function parseEnvironment(input: Record<string, unknown>): Environment {
  return schema.parse(input);
}
