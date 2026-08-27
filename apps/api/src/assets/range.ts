export type AssetByteRange = { valid: true; start: number; end: number } | { valid: false };

/** Parses a single RFC 9110 byte range into inclusive offsets. */
export function parseRange(header: string | null, size: number): AssetByteRange | null {
  if (!header) return null;

  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match) return { valid: false };

  const rawStart = match[1] ?? '';
  const rawEnd = match[2] ?? '';
  if (rawStart === '' && rawEnd === '') return { valid: false };
  if (!Number.isFinite(size) || size < 0) return { valid: false };

  if (rawStart === '') {
    // Suffix range `bytes=-N`: the last N bytes; N of 0 is unsatisfiable.
    const suffixLength = Number(rawEnd);
    if (!(suffixLength > 0) || size === 0) return { valid: false };
    const start = Math.max(0, size - suffixLength);
    return { valid: true, start, end: size - 1 };
  }

  const start = Number(rawStart);
  if (!Number.isFinite(start) || start >= size) return { valid: false };
  const requestedEnd = rawEnd === '' ? size - 1 : Number(rawEnd);
  const end = Math.min(requestedEnd, size - 1);
  if (!Number.isFinite(end) || end < start) return { valid: false };
  return { valid: true, start, end };
}
