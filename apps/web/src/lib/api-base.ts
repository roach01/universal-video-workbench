const loopbackHosts = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);

export function resolveApiBaseUrl(configuredBaseUrl: string | undefined, currentOrigin: string): string {
  const appUrl = new URL(currentOrigin);
  const apiUrl = new URL(configuredBaseUrl?.trim() || '/api/v1', appUrl);
  if (loopbackHosts.has(appUrl.hostname) && loopbackHosts.has(apiUrl.hostname)) apiUrl.hostname = appUrl.hostname;
  return apiUrl.toString().replace(/\/$/, '');
}
