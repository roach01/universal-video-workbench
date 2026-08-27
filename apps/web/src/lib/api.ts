import ky, { HTTPError, type Options } from 'ky';
import type { ApiError, AuthResponse } from '@uvb/contracts';
import { useSessionStore } from '../store/session';
import { resolveApiBaseUrl } from './api-base';

const baseUrl = resolveApiBaseUrl(import.meta.env.VITE_API_BASE_URL as string | undefined, window.location.origin);
const client = ky.create({ prefix: `${baseUrl.replace(/\/$/, '')}/`, credentials: 'include', timeout: 120_000 });
const authPathsWithoutRefresh = new Set(['auth/login', 'auth/register', 'auth/refresh', 'auth/logout']);
let refreshPromise: Promise<string | null> | null = null;

export class ApiClientError extends Error {
  constructor(public readonly error: ApiError, public readonly status: number) {
    super(error.message);
  }
}

export async function refreshAccessToken(): Promise<string | null> {
  if (refreshPromise) return refreshPromise;
  refreshPromise = client.post('auth/refresh').json<AuthResponse>()
    .then((response) => {
      useSessionStore.getState().setAccessToken(response.accessToken);
      return response.accessToken;
    })
    .catch(() => {
      useSessionStore.getState().clear();
      return null;
    })
    .finally(() => { refreshPromise = null; });
  return refreshPromise;
}

export async function restoreSession(): Promise<boolean> {
  if (useSessionStore.getState().accessToken) return true;
  return Boolean(await refreshAccessToken());
}

export async function apiJson<T>(path: string, options: Options = {}, allowRefresh = true): Promise<T> {
  return await (await request(path, options, allowRefresh)).json() as T;
}

export async function apiVoid(path: string, options: Options = {}, allowRefresh = true): Promise<void> {
  await request(path, options, allowRefresh);
}

async function request(path: string, options: Options, allowRefresh: boolean): Promise<Response> {
  const normalizedPath = path.replace(/^\//, '');
  const token = useSessionStore.getState().accessToken;
  const headers = new Headers(options.headers as HeadersInit | undefined);
  if (token) headers.set('Authorization', `Bearer ${token}`);

  try {
    return await client(normalizedPath, { ...options, headers });
  } catch (error) {
    if (error instanceof HTTPError && error.response.status === 401 && allowRefresh && !authPathsWithoutRefresh.has(normalizedPath)) {
      const currentToken = useSessionStore.getState().accessToken;
      if (token && currentToken && currentToken !== token) return request(normalizedPath, options, false);
      if (await refreshAccessToken()) return request(normalizedPath, options, false);
    }
    throw await normalizeError(error);
  }
}

async function normalizeError(error: unknown): Promise<Error> {
  if (!(error instanceof HTTPError)) {
    const detail = error instanceof Error && error.message ? `：${error.message}` : '';
    const timedOut = error instanceof Error && /timeout|timed out|abort/i.test(`${error.name} ${error.message}`);
    return new Error(timedOut
      ? `请求 API 超时${detail}。解决办法：确认后端服务正常，检查网络后重试。`
      : `无法连接 API${detail}。解决办法：确认 API 容器已启动、端口可访问，并检查浏览器网络面板。`);
  }
  let payload: ApiError = { code: 'HTTP_ERROR', message: `请求失败（${error.response.status}）`, requestId: 'unknown' };
  try {
    payload = await error.response.clone().json() as ApiError;
    const details = payload.details && typeof payload.details === 'object' ? payload.details as Record<string, unknown> : undefined;
    const detail = [details?.reason, details?.message, details?.response].find((value): value is string => typeof value === 'string' && value.trim().length > 0)?.trim();
    if (detail && !payload.message.includes(detail)) payload = { ...payload, message: `${payload.message}：${detail}` };
  } catch {
    const text = (await error.response.clone().text().catch(() => '')).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 500);
    if (text) payload.message = `请求失败（HTTP ${error.response.status}）：${text}`;
  }
  return new ApiClientError(payload, error.response.status);
}
