import { describe, expect, it } from 'vitest';
import { parseRange } from '../src/assets/range.js';

describe('parseRange', () => {
  it.each([
    ['normal range', 'bytes=1-3', 10, { valid: true, start: 1, end: 3 }],
    ['open-ended range', 'bytes=5-', 10, { valid: true, start: 5, end: 9 }],
    ['suffix range', 'bytes=-4', 10, { valid: true, start: 6, end: 9 }],
    ['suffix longer than file', 'bytes=-100', 10, { valid: true, start: 0, end: 9 }],
    ['zero-length suffix', 'bytes=-0', 10, { valid: false }],
    ['start at file size', 'bytes=10-', 10, { valid: false }],
    ['start past file size', 'bytes=11-12', 10, { valid: false }],
    ['invalid format', 'bytes=1-2,4-5', 10, { valid: false }],
    ['empty range', 'bytes=-', 10, { valid: false }],
    ['end before start', 'bytes=7-3', 10, { valid: false }],
  ] as const)('%s', (_name, header, size, expected) => {
    expect(parseRange(header, size)).toEqual(expected);
  });

  it('returns null when the request has no Range header', () => {
    expect(parseRange(null, 10)).toBeNull();
  });
});
