const sensitiveValue = /((?:authorization|api[-_ ]?key|access[-_ ]?token|refresh[-_ ]?token|password|secret)\s*[:=]\s*)[^\s,;"']+/gi;

function redact(value: string): string {
  return value
    .replace(/([a-z][a-z0-9+.-]*:\/\/)[^@\s/]+:[^@\s/]+@/gi, '$1[REDACTED]@')
    .replace(sensitiveValue, '$1[REDACTED]')
    .replace(/\b(?:sk|key)-[a-z0-9_-]{12,}\b/gi, '[REDACTED_KEY]');
}

function compact(value: string): string {
  return redact(value.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()).slice(0, 800);
}

function messageFromValue(value: unknown, depth = 0): string | undefined {
  if (depth > 3 || value === null || value === undefined) return undefined;
  if (typeof value === 'string') return compact(value) || undefined;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (Array.isArray(value)) return value.map((item) => messageFromValue(item, depth + 1)).filter(Boolean).slice(0, 3).join('；') || undefined;
  if (typeof value !== 'object') return undefined;
  const record = value as Record<string, unknown>;
  for (const key of ['message', 'msg', 'detail', 'reason', 'error_description']) {
    const message = messageFromValue(record[key], depth + 1);
    if (message) return message;
  }
  const nested = messageFromValue(record.error ?? record.errors ?? record.details, depth + 1);
  if (nested) return nested;
  const code = typeof record.code === 'string' || typeof record.code === 'number' ? String(record.code) : undefined;
  return code ? `服务错误码 ${compact(code)}` : undefined;
}

export function externalErrorDetail(value: unknown): string | undefined {
  if (value instanceof Error) {
    const own = compact(value.message);
    const cause = externalErrorDetail(value.cause);
    return [own, cause && cause !== own ? cause : undefined].filter(Boolean).join('；') || undefined;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return undefined;
    try { return messageFromValue(JSON.parse(trimmed)); } catch { return compact(trimmed); }
  }
  return messageFromValue(value);
}

function httpSolution(status: number): string {
  if (status === 400 || status === 422) return '核对所选模型、提示词、参考素材和请求参数是否被该服务支持';
  if (status === 401) return '检查 API Key 是否正确、未过期，并确认请求地址属于该 Key 对应的平台';
  if (status === 403) return '检查账户权限、模型访问权限、余额以及服务端 IP 白名单';
  if (status === 404 || status === 405) return '检查 Base URL 和接口兼容性，不要把控制台网页地址当作 API 地址';
  if (status === 408 || status === 504) return '检查服务负载与网络后重试，必要时调高请求超时';
  if (status === 409) return '到服务控制台确认是否已有同一任务，再决定是否重试';
  if (status === 429) return '检查额度和限流规则，等待限流窗口恢复或降低并发后重试';
  if (status >= 500) return '查看服务端日志和运行状态；上游恢复后再重试';
  return '根据服务返回内容检查地址、鉴权、模型和请求参数后重试';
}

export function externalHttpFailure(provider: string, action: string, status: number, responseBody?: unknown): string {
  const detail = externalErrorDetail(responseBody);
  return `${provider} ${action}失败（HTTP ${status}）${detail ? `：${detail}` : ''}。解决办法：${httpSolution(status)}。`;
}

export function externalNetworkFailure(provider: string, action: string, error: unknown): string {
  const detail = externalErrorDetail(error);
  const normalized = `${detail ?? ''} ${error instanceof Error && 'code' in error ? String(error.code) : ''}`.toUpperCase();
  const solution = /TIMEOUT|TIMEDOUT|ABORT/.test(normalized)
    ? '确认服务可达且响应时间正常，必要时调高请求超时'
    : /ENOTFOUND|EAI_AGAIN|DNS/.test(normalized)
      ? '检查主机名、DNS 和后端容器的网络配置'
      : /ECONNREFUSED|CONNECTION REFUSED/.test(normalized)
        ? '确认服务已启动、端口正确，并确保后端所在机器或容器可以访问该端口'
        : /CERT|TLS|SSL/.test(normalized)
          ? '检查 HTTPS 证书、系统时间和代理配置'
          : '检查服务地址、后端网络、代理和防火墙后重试';
  return `${provider} ${action}失败${detail ? `：${detail}` : ''}。解决办法：${solution}。`;
}
