import {
  productionGateIssueSchema,
  productionPreviewResultSchema,
  type AgentEventDto,
  type ProductionPreviewResultDto,
} from '@uvb/contracts';

const record = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value)
  ? value as Record<string, unknown>
  : {};

export type ProductionRoleState = 'PENDING' | 'RUNNING' | 'SUCCEEDED' | 'FAILED';

export interface ProductionPanelState {
  planId: string;
  profile: string;
  roles: Array<{ role: string; required: boolean; status: ProductionRoleState }>;
  artifacts: Array<{ id: string; kind: string; version: number }>;
  reviewCount: number;
  reviewBlocking: boolean;
  gate: {
    valid: boolean;
    phase: string | null;
    issues: Array<{
      gate: string;
      code: string;
      message: string;
      artifactId: string | null;
      targetPath: string | null;
      suggestedFix: string | null;
    }>;
  } | null;
  preview: ProductionPreviewResultDto | null;
  committedRevision: number | null;
}

export function buildProductionPanelState(events: AgentEventDto[]): ProductionPanelState | null {
  const sorted = [...events].sort((left, right) => left.seq - right.seq);
  const routingEvent = [...sorted].reverse().find((event) => event.type === 'production.routing.completed');
  if (!routingEvent) return null;
  const routing = record(routingEvent.payload);
  const routedAssignments = Array.isArray(routing.assignments) ? routing.assignments.map(record) : [];
  const roleState = new Map<string, ProductionRoleState>();
  for (const assignment of routedAssignments) {
    if (typeof assignment.role === 'string') roleState.set(assignment.role, 'PENDING');
  }
  const acceptedArtifacts = new Map<string, { id: string; kind: string; version: number }>();
  let reviewCount = 0;
  let reviewBlocking = false;
  let gate: ProductionPanelState['gate'] = null;
  let preview: ProductionPreviewResultDto | null = null;
  let committedRevision: number | null = null;

  for (const event of sorted.filter((candidate) => candidate.seq >= routingEvent.seq)) {
    const payload = record(event.payload);
    if ((event.type === 'production.role.started' || event.type === 'production.role.completed' || event.type === 'production.role.failed')
      && typeof payload.role === 'string') {
      roleState.set(payload.role, event.type === 'production.role.started' ? 'RUNNING' : event.type === 'production.role.completed' ? 'SUCCEEDED' : 'FAILED');
    } else if (event.type === 'production.artifact.accepted' && typeof payload.artifactId === 'string' && typeof payload.kind === 'string') {
      acceptedArtifacts.set(payload.artifactId, {
        id: payload.artifactId,
        kind: payload.kind,
        version: typeof payload.version === 'number' ? payload.version : 1,
      });
    } else if (event.type === 'production.artifact.invalidated' && Array.isArray(payload.artifactIds)) {
      for (const id of payload.artifactIds) if (typeof id === 'string') acceptedArtifacts.delete(id);
    } else if (event.type === 'production.review.completed') {
      reviewCount += 1;
      reviewBlocking ||= payload.verdict === 'CHANGES_REQUIRED';
    } else if (event.type === 'production.gate.failed') {
      const issues = Array.isArray(payload.issues)
        ? payload.issues.flatMap((issue) => {
          const parsed = productionGateIssueSchema.safeParse(issue);
          return parsed.success ? [{
            gate: parsed.data.gate,
            code: parsed.data.code,
            message: parsed.data.message,
            artifactId: parsed.data.artifactId,
            targetPath: parsed.data.targetPath,
            suggestedFix: parsed.data.suggestedFix,
          }] : [];
        })
        : [];
      gate = { valid: false, phase: typeof payload.phase === 'string' ? payload.phase : null, issues };
    } else if (event.type === 'production.gate.passed') {
      gate = { valid: true, phase: typeof payload.phase === 'string' ? payload.phase : null, issues: [] };
    } else if (event.type === 'production.preview.ready') {
      const parsed = productionPreviewResultSchema.safeParse(payload);
      if (parsed.success) preview = parsed.data;
    } else if (event.type === 'production.commit.completed' && typeof payload.resultRevision === 'number') {
      committedRevision = payload.resultRevision;
    }
  }

  return {
    planId: typeof routing.planId === 'string' ? routing.planId : '',
    profile: typeof routing.profile === 'string' ? routing.profile : 'PRODUCTION',
    roles: routedAssignments.flatMap((assignment) => typeof assignment.role === 'string' ? [{
      role: assignment.role,
      required: assignment.required !== false,
      status: roleState.get(assignment.role) ?? 'PENDING',
    }] : []),
    artifacts: [...acceptedArtifacts.values()],
    reviewCount,
    reviewBlocking,
    gate,
    preview,
    committedRevision,
  };
}
