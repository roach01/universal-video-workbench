export function matchesHostPattern(hostname: string, pattern: string): boolean {
  if (!pattern.startsWith('*.')) return hostname === pattern;
  const suffix = pattern.slice(1);
  return hostname.length > suffix.length && hostname.endsWith(suffix);
}

export function matchesAnyHostPattern(hostname: string, patterns: string[]): boolean {
  return patterns.some((pattern) => matchesHostPattern(hostname, pattern));
}
