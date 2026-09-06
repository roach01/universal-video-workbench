import { hashProductionValue } from './production-hash.js';

interface RecoveryArtifact {
  id: string;
  sessionId: string;
  artifactKey: string;
  kind: string;
  status: string;
  acceptedAt: unknown;
  invalidationReason: string | null;
  content: unknown;
  contentHash: string;
  basedOn: unknown;
}

type Dependency = { artifactId: string; contentHash: string };
type Replacement = { fromArtifactId: string; toArtifactId: string; contentHash: string };
type Recovery = { ready: true; basedOn: Dependency[]; replacements: Replacement[] }
  | { ready: false; code: string; dependencyIds: string[] };

function explicitlyReferences(value: unknown, artifactId: string): boolean {
  if (!value || typeof value !== 'object') return false;
  if (Array.isArray(value)) return value.some(entry => explicitlyReferences(entry, artifactId));
  const record = value as Record<string, unknown>;
  return record.sourceKind === 'ARTIFACT' && record.sourceId === artifactId
    || Object.values(record).some(entry => explicitlyReferences(entry, artifactId));
}

/** Read-only proof. Only dependency metadata may change; creative content and
 * authorship are immutable. A Director must explicitly apply each restoration.
 */
export function unchangedUpstreamRecovery(artifact: RecoveryArtifact, records: RecoveryArtifact[]): Recovery {
  const blocked = (code: string, dependencyIds: string[] = []): Recovery => ({ ready: false, code, dependencyIds });
  if (artifact.status !== 'INVALIDATED' || artifact.invalidationReason !== 'UPSTREAM_SUPERSEDED' || !artifact.acceptedAt) {
    return blocked('PRODUCTION_ARTIFACT_NOT_DRAFT');
  }
  if (hashProductionValue(artifact.content) !== artifact.contentHash) return blocked('PRODUCTION_RESTORE_CONTENT_CHANGED');
  const sessionRecords = records.filter(record => record.sessionId === artifact.sessionId);
  if (sessionRecords.some(record => record.id !== artifact.id && record.artifactKey === artifact.artifactKey && ['DRAFT', 'ACCEPTED'].includes(record.status))) {
    return blocked('PRODUCTION_RESTORE_VERSION_CONFLICT');
  }
  if (!Array.isArray(artifact.basedOn) || artifact.basedOn.some(ref => !ref || typeof ref !== 'object'
    || typeof ref.artifactId !== 'string' || typeof ref.contentHash !== 'string')) return blocked('PRODUCTION_RESTORE_DEPENDENCY_STALE');
  const basedOn: Dependency[] = [];
  const replacements: Replacement[] = [];
  const staleIds: string[] = [];
  for (const ref of artifact.basedOn as Dependency[]) {
    const original = sessionRecords.find(record => record.id === ref.artifactId);
    if (!original || original.id === artifact.id || original.contentHash !== ref.contentHash || hashProductionValue(original.content) !== ref.contentHash) {
      staleIds.push(ref.artifactId); continue;
    }
    if (original.status === 'ACCEPTED') { basedOn.push({ ...ref }); continue; }
    const candidates = sessionRecords.filter(record => record.id !== artifact.id && record.artifactKey === original.artifactKey
      && record.kind === original.kind && record.status === 'ACCEPTED' && record.contentHash === ref.contentHash
      && hashProductionValue(record.content) === ref.contentHash);
    if (candidates.length !== 1) { staleIds.push(ref.artifactId); continue; }
    if (explicitlyReferences(artifact.content, ref.artifactId)) return blocked('PRODUCTION_RESTORE_REFERENCE_REQUIRES_REVISION', [ref.artifactId]);
    const replacement = candidates[0]!;
    basedOn.push({ artifactId: replacement.id, contentHash: ref.contentHash });
    replacements.push({ fromArtifactId: ref.artifactId, toArtifactId: replacement.id, contentHash: ref.contentHash });
  }
  return staleIds.length ? blocked('PRODUCTION_RESTORE_DEPENDENCY_STALE', staleIds) : { ready: true, basedOn, replacements };
}
