import {
  productionGateIssueSchema,
  productionPreviewResultSchema,
  type AgentEventDto,
  type ProductionPreviewResultDto,
} from '@uvb/contracts';

const record = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value)
  ? value as Record<string, unknown>
  : {};

export type ProductionRoleState = 'PENDING' | 'RUNNING' | 'SUCCEEDED' | 'FAILED' | 'INTERRUPTED';

export interface ProductionPanelState {
  planId: string;
  profile: string;
  roles: Array<{ role: string; required: boolean; status: ProductionRoleState; progress?: { completed: number; total: number } }>;
  artifacts: Array<{ id: string; kind: string; version: number; shotId?: string; reviewVerdict?: string }>;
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
  const artifactDetails = new Map<string, Record<string, unknown>>();
  let reviewCount = 0;
  const reviewVerdicts = new Map<string, string>();
  let gate: ProductionPanelState['gate'] = null;
  let preview: ProductionPreviewResultDto | null = null;
  let committedRevision: number | null = null;
  let manualReview = false;

  // Routing revisions restart assignments, not the session's adopted artifacts.
  // Replay durable evidence so a failed native resume cannot blank the progress panel.
  for (const event of sorted) {
    const payload = record(event.payload);
    const artifactInspection = event.type === 'tool.completed' && ['production.inspectPlan', 'production_plan_inspect', 'production.acceptArtifact', 'production_accept_artifact'].includes(String(payload.name));
    const durableEvidence = artifactInspection || ['production.artifact.accepted', 'production.artifact.invalidated', 'production.review.completed'].includes(event.type);
    if (event.seq < routingEvent.seq && !durableEvidence) continue;
    if (artifactInspection) {
      const result = record(payload.result);
      if (['manual', 'agent'].includes(String(record(result.qualityWorkflow).mode))) manualReview = record(result.qualityWorkflow).mode === 'manual';
      const artifacts = Array.isArray(result.artifacts) ? result.artifacts.map(record) : typeof result.id === 'string' && result.kind ? [result] : [];
      if (Array.isArray(result.artifacts) && result.snapshotScope !== 'partial') acceptedArtifacts.clear();
      for (const artifact of artifacts) {
        if (typeof artifact.id !== 'string' || typeof artifact.kind !== 'string') continue;
        artifactDetails.set(artifact.id, record(artifact.summary));
        if (artifact.status === 'ACCEPTED') {
          acceptedArtifacts.set(artifact.id, { id: artifact.id, kind: artifact.kind, version: typeof artifact.artifactVersion === 'number' ? artifact.artifactVersion : acceptedArtifacts.get(artifact.id)?.version ?? 1 });
          const authorRole = ({ STORY: 'STORY_EDITOR', EDIT_PLAN: 'EDITOR', ASSET_BIBLE: 'CONTINUITY_DESIGNER' } as Record<string, string>)[artifact.kind];
          if (authorRole && roleState.has(authorRole) && roleState.get(authorRole) !== 'RUNNING') roleState.set(authorRole, 'SUCCEEDED');
        }
      }
      if (Array.isArray(result.reviews)) for (const review of result.reviews.map(record)) {
        if (typeof review.targetArtifactId === 'string') reviewVerdicts.set(review.targetArtifactId, String(review.verdict));
      }
    } else if (event.type === 'session.status' && (payload.resumed === true || ['STOPPED', 'FAILED', 'SUCCEEDED'].includes(String(payload.status)))) {
      for (const [role, status] of roleState) if (status === 'RUNNING') roleState.set(role, 'INTERRUPTED');
    } else if ((event.type === 'production.role.started' || event.type === 'production.role.completed' || event.type === 'production.role.failed')
      && typeof payload.role === 'string') {
      roleState.set(payload.role, event.type === 'production.role.started' ? 'RUNNING' : event.type === 'production.role.completed' ? 'SUCCEEDED' : payload.status === 'INTERRUPTED' ? 'INTERRUPTED' : 'FAILED');
    } else if (event.type === 'production.artifact.accepted' && typeof payload.artifactId === 'string' && typeof payload.kind === 'string') {
      acceptedArtifacts.set(payload.artifactId, {
        id: payload.artifactId,
        kind: payload.kind,
        version: typeof payload.version === 'number' ? payload.version : 1,
      });
      const authorRole = ({ STORY: 'STORY_EDITOR', EDIT_PLAN: 'EDITOR', ASSET_BIBLE: 'CONTINUITY_DESIGNER' } as Record<string, string>)[payload.kind];
      if (authorRole && roleState.has(authorRole) && roleState.get(authorRole) !== 'RUNNING') roleState.set(authorRole, 'SUCCEEDED');
    } else if (event.type === 'production.artifact.invalidated' && Array.isArray(payload.artifactIds)) {
      for (const id of payload.artifactIds) if (typeof id === 'string') acceptedArtifacts.delete(id);
    } else if (event.type === 'production.review.completed') {
      reviewCount += 1;
      if (typeof payload.targetArtifactId === 'string') reviewVerdicts.set(payload.targetArtifactId, String(payload.verdict));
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

  const edit = [...acceptedArtifacts.values()].find(artifact => artifact.kind === 'EDIT_PLAN');
  const shots = edit ? artifactDetails.get(edit.id)?.shots : undefined;
  const shotIds = new Set(Array.isArray(shots) ? shots.map(record).flatMap(shot => typeof shot.shotId === 'string' ? [shot.shotId] : []) : []);
  const progressFor = (role: string) => {
    if (!shotIds.size || !['CINEMATOGRAPHER', 'PROMPT_AUTHOR'].includes(role)) return undefined;
    const completed = new Set([...acceptedArtifacts.values()].flatMap(artifact => {
      const details = artifactDetails.get(artifact.id);
      if (role === 'CINEMATOGRAPHER' ? artifact.kind !== 'SHOT_PLAN' : artifact.kind !== 'PROMPT_PACKAGE' || details?.mediaType !== 'VIDEO') return [];
      return typeof details?.shotId === 'string' && shotIds.has(details.shotId) ? [details.shotId] : [];
    })).size;
    return { completed, total: shotIds.size };
  };

  return {
    planId: typeof routing.planId === 'string' ? routing.planId : '',
    profile: typeof routing.profile === 'string' ? routing.profile : 'PRODUCTION',
    roles: routedAssignments.flatMap((assignment) => {
      if (typeof assignment.role !== 'string') return [];
      const progress = progressFor(assignment.role);
      let status = roleState.get(assignment.role) ?? 'PENDING';
      const wholeFilmKind = ({ STORY_EDITOR: 'STORY', EDITOR: 'EDIT_PLAN', CONTINUITY_DESIGNER: 'ASSET_BIBLE' } as Record<string, string>)[assignment.role];
      if (wholeFilmKind && status === 'SUCCEEDED' && ![...acceptedArtifacts.values()].some(artifact => artifact.kind === wholeFilmKind)) status = 'PENDING';
      if (progress && !['RUNNING', 'FAILED', 'INTERRUPTED'].includes(status)) status = progress.completed === progress.total ? 'SUCCEEDED' : 'PENDING';
      return [{ role: assignment.role, required: !(manualReview && ['CRITIC', 'MEDIA_QC'].includes(assignment.role)) && assignment.required !== false, status, ...(progress ? { progress } : {}) }];
    }),
    artifacts: [...acceptedArtifacts.values()].map(artifact => {
      const shotId = artifactDetails.get(artifact.id)?.shotId;
      const reviewVerdict = reviewVerdicts.get(artifact.id);
      return { ...artifact, ...(typeof shotId === 'string' ? { shotId } : {}), ...(reviewVerdict ? { reviewVerdict } : {}) };
    }).sort((left, right) => {
      const order = [...shotIds];
      const leftIndex = left.shotId ? order.indexOf(left.shotId) : -1;
      const rightIndex = right.shotId ? order.indexOf(right.shotId) : -1;
      return leftIndex - rightIndex;
    }),
    reviewCount,
    reviewBlocking: !manualReview && [...reviewVerdicts].some(([id, verdict]) => acceptedArtifacts.has(id) && verdict === 'CHANGES_REQUIRED'),
    gate,
    preview,
    committedRevision,
  };
}
