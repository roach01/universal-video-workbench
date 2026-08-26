export function referenceNamesForRun(input: unknown, current: Record<string, string> = {}): Record<string, string> {
  if (!input || typeof input !== 'object') return current;
  const references = (input as Record<string, unknown>).references;
  if (!Array.isArray(references)) return current;

  const frozenNames = references.flatMap((reference) => {
    if (!reference || typeof reference !== 'object') return [];
    const value = reference as Record<string, unknown>;
    return typeof value.nodeId === 'string' && typeof value.nodeName === 'string'
      ? [[value.nodeId, value.nodeName] as const]
      : [];
  });

  return { ...Object.fromEntries(frozenNames), ...current };
}
