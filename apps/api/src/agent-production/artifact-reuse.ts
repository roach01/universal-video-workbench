import { z } from 'zod';
import type { ProductionArtifactV1, ProductionArtifactKind } from '@uvb/contracts';
import { DomainError } from '../common/domain-error.js';

export const artifactReuseSchema = z.object({
  sourceArtifactId: z.string().min(1).max(128),
  sourceContentHash: z.string().regex(/^[a-f0-9]{64}$/),
  reason: z.string().trim().min(1).max(1000),
}).strict();
export type ArtifactReuse = z.infer<typeof artifactReuseSchema>;
export type RevisionSourceRef = Pick<ArtifactReuse, 'sourceArtifactId' | 'sourceContentHash'>;
export const reuseSourceCode = (source: RevisionSourceRef) => `REUSE:${source.sourceArtifactId}:${source.sourceContentHash}`;

/** The expert decides whether old content still fits; the server copies it without rewriting it. */
export function materializeArtifactReuse(raw: string, allowed: RevisionSourceRef[], artifacts: ProductionArtifactV1[], kind: ProductionArtifactKind | null) {
  let value: unknown;
  try { value = JSON.parse(raw.trim().replace(/^```(?:json)?\s*/u, '').replace(/\s*```$/u, '')); }
  catch { return { raw, reused: [] as ArtifactReuse[] }; }
  if (!value || typeof value !== 'object' || !Object.hasOwn(value, 'reuseArtifacts')) return { raw, reused: [] as ArtifactReuse[] };
  const parsed = z.object({
    artifacts: z.array(z.object({ content: z.unknown() }).strict()).min(1).max(512).nullable().optional(),
    reuseArtifacts: z.array(artifactReuseSchema).min(1).max(6).nullable(),
  }).strict().parse(value);
  const reused = parsed.reuseArtifacts ?? [];
  if (new Set(reused.map(item => item.sourceArtifactId)).size !== reused.length) throw new DomainError('PRODUCTION_REUSE_DUPLICATE', '不能重复复用同一原稿');
  const copies = reused.map(item => {
    if (!allowed.some(ref => ref.sourceArtifactId === item.sourceArtifactId && ref.sourceContentHash === item.sourceContentHash)) throw new DomainError('PRODUCTION_REUSE_NOT_ASSIGNED', '只能复用本任务实际提供的原稿及对应哈希');
    const source = artifacts.find(artifact => artifact.id === item.sourceArtifactId);
    if (!source || source.kind !== kind || source.contentHash !== item.sourceContentHash) throw new DomainError('PRODUCTION_REUSE_SOURCE_STALE', '原稿版本或类型已变化');
    return { content: source.content };
  });
  const output = [...(parsed.artifacts ?? []), ...copies];
  if (!output.length) throw new DomainError('PRODUCTION_REUSE_EMPTY', '必须提交新稿或明确核验后复用原稿');
  return { raw: JSON.stringify({ artifacts: output }), reused };
}
