export type CanonicalJsonPrimitive = string | number | boolean | null;
export type CanonicalJsonValue = CanonicalJsonPrimitive | CanonicalJsonValue[] | { [key: string]: CanonicalJsonValue };

function canonicalize(value: unknown, path: string): CanonicalJsonValue {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new TypeError(`Canonical JSON does not support non-finite numbers at ${path}`);
    return Object.is(value, -0) ? 0 : value;
  }
  if (Array.isArray(value)) return value.map((entry, index) => canonicalize(entry, `${path}[${index}]`));
  if (typeof value !== 'object') throw new TypeError(`Canonical JSON does not support ${typeof value} at ${path}`);

  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    throw new TypeError(`Canonical JSON only supports plain objects at ${path}`);
  }
  const source = value as Record<string, unknown>;
  const result: Record<string, CanonicalJsonValue> = {};
  for (const key of Object.keys(source).sort()) {
    const entry = source[key];
    if (entry === undefined) throw new TypeError(`Canonical JSON does not support undefined at ${path}.${key}`);
    result[key] = canonicalize(entry, `${path}.${key}`);
  }
  return result;
}

export function canonicalJsonValue(value: unknown): CanonicalJsonValue {
  return canonicalize(value, '$');
}

export function canonicalJsonStringify(value: unknown): string {
  return JSON.stringify(canonicalJsonValue(value));
}
