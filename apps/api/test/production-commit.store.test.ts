import { describe, expect, it, vi } from 'vitest';
import {
  canvasGraphSchema,
  canvasMutationPlanV1Schema,
  productionGateResultSchema,
  type ProductionPlanV1,
} from '@uvb/contracts';
import { hashProductionValue } from '../src/agent-production/production-hash.js';
import { AgentSessionStore } from '../src/agent-sessions/agent-session.store.js';

function createHarness(options: { claimCanvas?: boolean } = {}) {
  const emptyGraph = canvasGraphSchema.parse({ nodes: [], edges: [], groups: [], viewport: { x: 0, y: 0, zoom: 1 } });
  const compiledGraph = canvasGraphSchema.parse({
    nodes: Array.from({ length: 13 }, (_, index) => ({
      id: `compiled-node-${index + 1}`,
      stableKey: `production:test:${index + 1}`,
      type: 'input.text' as const,
      name: `制片节点 ${index + 1}`,
      position: { x: index * 260, y: 0 },
      config: { text: `内容 ${index + 1}` },
    })),
    edges: [], groups: [], viewport: { x: 0, y: 0, zoom: 1 },
  });
  const operations = compiledGraph.nodes.map((node) => ({ type: 'node.add' as const, node }));
  const planCandidate = {
    schemaVersion: 'production-plan.v1' as const,
    id: 'ready-plan-1', revision: 2, sessionId: 'session-1', projectId: 'project-1', canvasId: 'canvas-1',
    state: 'READY_TO_COMMIT' as const,
    request: {
      originalPrompt: '直接制作测试画布', userDirectiveHash: hashProductionValue('request'), referencedNodeIds: [],
      targetDurationMs: null, aspectRatio: null, requestedProvider: null,
    },
    baseline: {
      canvasRevision: 0, settingsRevision: 0, graphHash: hashProductionValue(emptyGraph), capabilityRevision: 'capability-v1',
    },
    routing: { profile: 'MULTI_SHOT' as const, assignments: [], reasonCodes: ['TEST'] },
    artifacts: { storyId: null, assetBibleId: null, editPlanId: null, shotPlanIds: [], promptPackageIds: [] },
    approvalIds: [], reviewIds: [], issueDispositions: [],
  };
  const plan = { ...planCandidate, planHash: hashProductionValue(planCandidate) } satisfies ProductionPlanV1;
  const mutationCandidate = {
    schemaVersion: 'canvas-mutation-plan.v1' as const,
    planId: plan.id,
    planHash: plan.planHash,
    baseRevision: 0,
    operations,
    stableKeyMap: Object.fromEntries(compiledGraph.nodes.map((node) => [node.stableKey!, node.id])),
    warnings: [],
    summary: {
      createNodes: operations.length, updateNodes: 0, deleteNodes: 0,
      createGroups: 0, updateGroups: 0, deleteGroups: 0,
      connectEdges: 0, disconnectEdges: 0, totalDurationMs: 0, shotCount: 0, destructive: false,
    },
  };
  const mutation = canvasMutationPlanV1Schema.parse({
    ...mutationCandidate,
    compileHash: hashProductionValue(mutationCandidate),
  });
  const gateResult = productionGateResultSchema.parse({ valid: true, issues: [] });
  const session = {
    id: 'session-1', userId: 'user-1', projectId: 'project-1', canvasId: 'canvas-1',
    directorThreadId: 'director-1', lease: 3, status: 'RUNNING',
  };
  let canvasRevision = 0;
  let canvasGraph = emptyGraph;
  let eventSeq = 0;
  let commitRecord: Record<string, unknown> | null = null;
  let committedPlanRecord: Record<string, unknown> | null = null;
  const events: Array<{ type: string; payload: unknown }> = [];
  const readyPlanRecord = {
    id: plan.id, sessionId: plan.sessionId, userId: 'user-1', projectId: plan.projectId, canvasId: plan.canvasId,
    previousPlanId: 'draft-plan-1', schemaVersion: plan.schemaVersion, revision: plan.revision, state: plan.state,
    request: plan.request, baseline: plan.baseline, routing: plan.routing, artifactRefs: plan.artifacts,
    approvalIds: plan.approvalIds, reviewIds: plan.reviewIds, issueDispositions: plan.issueDispositions, planHash: plan.planHash,
  };
  const transaction = {
    agentSession: {
      findFirst: vi.fn().mockImplementation(async () => session),
      update: vi.fn().mockImplementation(async () => ({ nextEventSeq: ++eventSeq })),
    },
    agentProjectLock: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
    agentProductionPlan: {
      findFirst: vi.fn().mockImplementation(async ({ where }: { where: { state?: string } }) => (
        where.state === 'COMMITTED' ? committedPlanRecord : readyPlanRecord
      )),
      create: vi.fn().mockImplementation(async ({ data }: { data: Record<string, unknown> }) => {
        committedPlanRecord = data;
        return data;
      }),
    },
    agentPlanCommit: {
      findUnique: vi.fn().mockImplementation(async () => commitRecord),
      create: vi.fn().mockImplementation(async ({ data }: { data: Record<string, unknown> }) => {
        commitRecord = { id: 'commit-1', ...data };
        return commitRecord;
      }),
    },
    agentEvent: {
      findMany: vi.fn().mockImplementation(async ({ where }: { where: { type: string } }) => events
        .filter((event) => event.type === where.type).reverse().map((event) => ({ payload: event.payload }))),
      create: vi.fn().mockImplementation(async ({ data }: { data: { type: string; payload: unknown } }) => {
        events.push({ type: data.type, payload: data.payload });
        return { id: `event-${events.length}` };
      }),
    },
    canvas: {
      findUnique: vi.fn().mockImplementation(async () => ({
        id: 'canvas-1', projectId: 'project-1', revision: canvasRevision, graph: canvasGraph, productionContext: {},
        project: { settingsRevision: 0 },
      })),
      updateMany: vi.fn().mockImplementation(async ({ data }: { data: { graph: typeof canvasGraph } }) => {
        if (options.claimCanvas === false) return { count: 0 };
        canvasGraph = data.graph;
        canvasRevision += 1;
        return { count: 1 };
      }),
    },
    asset: { findMany: vi.fn().mockResolvedValue([]) },
    assetReference: { deleteMany: vi.fn().mockResolvedValue({ count: 0 }), createMany: vi.fn().mockResolvedValue({ count: 0 }) },
    canvasVersion: { create: vi.fn().mockResolvedValue({ id: 'canvas-version-1' }) },
    agentOperation: { create: vi.fn().mockResolvedValue({ id: 'operation-1' }) },
    agentPlanApproval: { findFirst: vi.fn().mockResolvedValue(null) },
    auditLog: { create: vi.fn().mockResolvedValue({ id: 'audit-1' }) },
  };
  const prisma = { $transaction: vi.fn((callback: (client: typeof transaction) => unknown) => callback(transaction)) };
  return {
    store: new AgentSessionStore(prisma as never),
    transaction,
    events,
    plan,
    mutation,
    compiledGraph,
    gateResult,
    binding: { userId: 'user-1', sessionId: 'session-1', threadId: 'director-1', lease: 3 },
    input: {
      requestId: 'compile-request-1', planId: plan.id, planHash: plan.planHash,
      compileHash: mutation.compileHash, baseRevision: 0, lease: 3,
    },
  };
}

describe('production plan atomic commit', () => {
  it('previews and atomically commits more than the legacy 12-operation limit exactly once', async () => {
    const harness = createHarness();
    const { compileHash: _compileHash, ...previewInput } = harness.input;
    const preview = await harness.store.saveProductionPreview(
      harness.binding,
      previewInput,
      harness.mutation,
      harness.gateResult,
    );
    const committed = await harness.store.commitProductionPlan(
      harness.binding,
      harness.input,
      harness.mutation,
      harness.compiledGraph,
      harness.gateResult,
    );
    const replayed = await harness.store.commitProductionPlan(
      harness.binding,
      harness.input,
      harness.mutation,
      harness.compiledGraph,
      harness.gateResult,
    );

    expect(preview).toMatchObject({ receipt: { compileHash: harness.mutation.compileHash }, requiresApproval: false });
    expect(committed).toMatchObject({ applied: true, commitId: 'commit-1', revision: 1 });
    expect(committed.operations).toHaveLength(13);
    expect(replayed).toMatchObject({ applied: false, commitId: 'commit-1', revision: 1 });
    expect(harness.transaction.canvas.updateMany).toHaveBeenCalledOnce();
    expect(harness.transaction.agentPlanCommit.create).toHaveBeenCalledOnce();
    expect(harness.transaction.agentProductionPlan.create).toHaveBeenCalledOnce();
    expect(harness.transaction.canvasVersion.create).toHaveBeenCalledOnce();

    await expect(harness.store.commitProductionPlan(
      { ...harness.binding, threadId: 'child-agent' },
      harness.input,
      harness.mutation,
      harness.compiledGraph,
      harness.gateResult,
    )).rejects.toMatchObject({ code: 'AGENT_TOOL_FORBIDDEN', status: 403 });
  });

  it('rejects an expired preview before touching the canvas', async () => {
    const harness = createHarness();
    const { compileHash: _compileHash, ...previewInput } = harness.input;
    await harness.store.saveProductionPreview(harness.binding, previewInput, harness.mutation, harness.gateResult);
    const previewEvent = harness.events.find((event) => event.type === 'production.preview.ready');
    if (!previewEvent || !previewEvent.payload || typeof previewEvent.payload !== 'object') throw new Error('missing preview event');
    const payload = previewEvent.payload as { receipt: { expiresAt: string } };
    payload.receipt.expiresAt = '2020-01-01T00:00:00.000Z';

    await expect(harness.store.commitProductionPlan(
      harness.binding, harness.input, harness.mutation, harness.compiledGraph, harness.gateResult,
    )).rejects.toMatchObject({ code: 'PRODUCTION_PREVIEW_EXPIRED', status: 409 });
    expect(harness.transaction.canvas.updateMany).not.toHaveBeenCalled();
    expect(harness.transaction.agentPlanCommit.create).not.toHaveBeenCalled();
  });

  it('aborts the transaction when the canvas revision claim loses a race', async () => {
    const harness = createHarness({ claimCanvas: false });
    const { compileHash: _compileHash, ...previewInput } = harness.input;
    await harness.store.saveProductionPreview(harness.binding, previewInput, harness.mutation, harness.gateResult);

    await expect(harness.store.commitProductionPlan(
      harness.binding, harness.input, harness.mutation, harness.compiledGraph, harness.gateResult,
    )).rejects.toMatchObject({ code: 'PRODUCTION_STALE_CANVAS_REVISION', status: 409 });
    expect(harness.transaction.canvasVersion.create).not.toHaveBeenCalled();
    expect(harness.transaction.agentPlanCommit.create).not.toHaveBeenCalled();
    expect(harness.transaction.agentProductionPlan.create).not.toHaveBeenCalled();
  });
});
