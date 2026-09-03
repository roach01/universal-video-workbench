import { createHash } from 'node:crypto';
import { canonicalJsonStringify } from '@uvb/contracts';

export function hashProductionValue(value: unknown): string {
  return createHash('sha256').update(canonicalJsonStringify(value), 'utf8').digest('hex');
}
