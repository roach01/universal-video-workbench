import { canvasGraphSchema, confirmSubmissionNotCreatedInputSchema } from '@uvb/contracts';
import { describe, expect, it, vi } from 'vitest';
import { RunsService } from '../src/runs/runs.service.js';

const evidence = '已在服务商控制台核对提交窗口、工作流、请求参数及扣费记录，确认未创建对应任务。';
const confirmation = { attempt: 1, confirmedNotCreated: true as const, evidence };
const now = new Date('2026-09-06T18:49:56.374Z');
const graph = canvasGraphSchema.parse({ nodes: [
  { id: 'reference', type: 'generate.image', name: '已完成参考', position: { x: 0, y: 0 }, config: { prompt: 'reference' } },
  { id: 'shot', type: 'generate.video', name: '待核实镜头', position: { x: 300, y: 0 }, config: { provider: 'autodl', prompt: 'original', durationSeconds: 8 } },
], edges: [{ id: 'edge', source: 'reference', target: 'shot' }], viewport: { x: 0, y: 0, zoom: 1 } });

function matches(record: Record<string, unknown>, where: Record<string, unknown>) {
  return Object.entries(where).every(([key, value]) => record[key] === value);
}

function setup() {
  const run = { id: 'run', userId: 'owner', canvasId: 'canvas', projectId: 'project', status: 'NEEDS_REVIEW', attempt: 1, canvasVersion: { graph }, updatedAt: now };
  const reference = { id: 'nr-reference', runId: 'run', nodeId: 'reference', nodeType: 'generate.image', attempt: 1, status: 'SUCCEEDED', provider: 'autodl', providerTaskId: null,
    input: { prompt: 'paid reference' }, output: { assetIds: ['reference-asset'] }, artifacts: [{ id: 'artifact-reference', assetId: 'reference-asset', kind: 'IMAGE', name: 'reference.png', mimeType: 'image/png', textContent: null, jsonContent: null }],
    startedAt: now, finishedAt: now, errorCategory: null, errorMessage: null };
  const shot = { id: 'nr-shot', runId: 'run', nodeId: 'shot', nodeType: 'generate.video', attempt: 1, status: 'NEEDS_REVIEW', provider: 'autodl', providerTaskId: null as string | null,
    input: { generationCount: 2, generationInputSnapshot: { inputHash: 'original-input', providerPrompt: 'original paid prompt' } },
    output: { assetIds: ['completed-first-draw'], generationCount: 2, _completedDraws: 1 },
    artifacts: [{ id: 'artifact-shot', assetId: 'completed-first-draw', kind: 'VIDEO', name: 'take-1.mp4', mimeType: 'video/mp4', textContent: null, jsonContent: null }],
    startedAt: new Date('2026-09-06T18:47:56.300Z'), finishedAt: now, errorCategory: 'AMBIGUOUS_SUBMISSION', errorMessage: 'Provider 提交超时，响应未知' };
  const nodes = [reference, shot];
  const prisma = {
    run: {
      findFirst: vi.fn(async ({ where }: { where: { id: string; userId: string } }) => where.id === run.id && where.userId === run.userId ? { ...run, nodeRuns: nodes.map(node => ({ ...node })) } : null),
      updateMany: vi.fn(async ({ where, data }: { where: Record<string, unknown>; data: object }) => {
        const matched = matches(run, where);
        if (matched) Object.assign(run, data);
        return { count: matched ? 1 : 0 };
      }),
      update: vi.fn(async ({ data }: { data: object }) => Object.assign(run, data)),
    },
    nodeRun: {
      findFirst: vi.fn(async ({ where }: { where: Record<string, unknown> }) => nodes.find(node => matches(node, where)) ?? null),
      updateMany: vi.fn(async ({ where, data }: { where: Record<string, unknown>; data: object }) => {
        const node = nodes.find(item => matches(item, where));
        if (node) Object.assign(node, data);
        return { count: node ? 1 : 0 };
      }),
      create: vi.fn(async ({ data }: { data: { nodeId: string } }) => ({ id: `retry-${data.nodeId}` })),
    },
    auditLog: { create: vi.fn().mockResolvedValue({ id: 'review-audit' }) },
    artifact: { createMany: vi.fn() },
  };
  // Simulate transaction rollback; database CAS predicates are asserted below.
  const transaction = vi.fn(async (work: (client: typeof prisma) => Promise<unknown>) => {
    const oldRun = structuredClone(run), oldNodes = structuredClone(nodes);
    try { return await work(prisma); }
    catch (error) { Object.assign(run, oldRun); nodes.forEach((node, i) => Object.assign(node, oldNodes[i])); throw error; }
  });
  const service = new RunsService({ ...prisma, $transaction: transaction } as never, {} as never);
  vi.spyOn(service, 'detail').mockImplementation(async () => ({ ...run, nodeRuns: nodes } as never));
  return { service, prisma, run, nodes, shot, reference, transaction };
}

describe('manual resolution of ambiguous paid submissions', () => {
  it('abandons an uncertain submission without asserting that it was never created or queuing another attempt', async () => {
    const { service, prisma, run, shot, reference } = setup();
    const retained = structuredClone({ input: shot.input, output: shot.output, artifacts: shot.artifacts, reference });
    await service.abandonSubmission('owner', 'run', 'nr-shot', { attempt: 1 });
    expect(run).toMatchObject({ status: 'CANCELLED', attempt: 1 });
    expect(shot).toMatchObject({ status: 'CANCELLED', errorCategory: 'PROVIDER_SUBMISSION_ABANDONED', providerTaskId: null });
    expect({ input: shot.input, output: shot.output, artifacts: shot.artifacts, reference }).toEqual(retained);
    expect(prisma.auditLog.create).toHaveBeenCalledWith({ data: expect.objectContaining({
      action: 'RUN_SUBMISSION_ABANDONED', entityId: 'nr-shot', data: expect.objectContaining({
        original: expect.objectContaining({ errorCategory: 'AMBIGUOUS_SUBMISSION', errorMessage: 'Provider 提交超时，响应未知' }),
      }),
    }) });
    expect(prisma.nodeRun.create).not.toHaveBeenCalled();
    expect(prisma.artifact.createMany).not.toHaveBeenCalled();
    // A duplicate click may not create a second decision or any generation.
    await service.abandonSubmission('owner', 'run', 'nr-shot', { attempt: 1 });
    expect(prisma.auditLog.create).toHaveBeenCalledOnce();
  });

  it.each(['FAILED', 'CANCELLED'])('can abandon an unresolved node inside a %s run', async status => {
    const { service, run, shot } = setup();
    run.status = status;
    await service.abandonSubmission('owner', 'run', 'nr-shot', { attempt: 1 });
    expect(shot.status).toBe('CANCELLED');
  });

  it.each([
    { userId: 'other', attempt: 1 }, { userId: 'owner', attempt: 2 },
  ])('does not abandon another user or attempt ($userId, $attempt)', async ({ userId, attempt }) => {
    const { service, prisma } = setup();
    await expect(service.abandonSubmission(userId, 'run', 'nr-shot', { attempt })).rejects.toMatchObject({ code: 'SUBMISSION_REVIEW_STALE' });
    expect(prisma.nodeRun.updateMany).not.toHaveBeenCalled();
    expect(prisma.auditLog.create).not.toHaveBeenCalled();
  });

  it('retains other unresolved nodes and only unlocks the abandoned submission', async () => {
    const { service, nodes, run, shot } = setup();
    nodes.push({ ...shot, id: 'other-uncertain', nodeId: 'other-shot' });
    await service.abandonSubmission('owner', 'run', 'nr-shot', { attempt: 1 });
    expect(run.status).toBe('NEEDS_REVIEW');
    expect(shot.status).toBe('CANCELLED');
    expect(nodes[2]?.status).toBe('NEEDS_REVIEW');
  });

  it('keeps a known provider task and rejects a concurrent receipt arriving during abandonment', async () => {
    const { service, prisma, shot, run } = setup();
    shot.providerTaskId = 'known-task';
    await expect(service.abandonSubmission('owner', 'run', 'nr-shot', { attempt: 1 })).rejects.toMatchObject({ code: 'SUBMISSION_REVIEW_NOT_ALLOWED' });
    shot.providerTaskId = null;
    prisma.nodeRun.updateMany.mockResolvedValueOnce({ count: 0 });
    await expect(service.abandonSubmission('owner', 'run', 'nr-shot', { attempt: 1 })).rejects.toMatchObject({ code: 'SUBMISSION_REVIEW_STALE' });
    expect(run.status).toBe('NEEDS_REVIEW');
    expect(prisma.auditLog.create).not.toHaveBeenCalled();
  });

  it('permits an explicit retry after abandonment while retaining completed results', async () => {
    const { service, prisma } = setup();
    await service.abandonSubmission('owner', 'run', 'nr-shot', { attempt: 1 });
    await service.retry('owner', 'run');
    expect(prisma.nodeRun.create).toHaveBeenCalledWith({ data: expect.objectContaining({ nodeId: 'reference', status: 'SUCCEEDED', provider: 'cache' }) });
    expect(prisma.nodeRun.create).toHaveBeenCalledWith({ data: expect.objectContaining({ nodeId: 'shot', status: 'WAITING', attempt: 2, providerTaskId: null }) });
  });

  it('unlocks a new canvas run with the edited prompt instead of replaying the abandoned snapshot', async () => {
    const { service, nodes } = setup();
    const edited = canvasGraphSchema.parse({ nodes: [{ id: 'shot', type: 'generate.video', name: '修改后的镜头', position: { x: 0, y: 0 },
      config: { provider: 'autodl', autoDlModel: 'minimax_h3_lightx2v_v5_15s', resolution: '768p', durationSeconds: 9, prompt: '修改后的提示词' } }],
      edges: [], viewport: { x: 0, y: 0, zoom: 1 } });
    const transaction = {
      canvasVersion: { upsert: vi.fn().mockResolvedValue({ id: 'current-version' }) },
      run: { create: vi.fn().mockResolvedValue({ id: 'new-run', projectId: 'project', canvasId: 'canvas', mode: 'NODE', targetNodeId: 'shot', status: 'QUEUED', progress: 0, attempt: 1,
        errorCategory: null, errorMessage: null, createdAt: now, updatedAt: now, nodeRuns: [{ id: 'new-node-run', nodeId: 'shot' }] }) },
    };
    const prisma = {
      canvas: { findFirst: vi.fn().mockResolvedValue({ id: 'canvas', revision: 2, graph: edited, project: { id: 'project' } }) },
      run: { findFirst: vi.fn(async ({ where }: { where: { nodeRuns?: { some: { nodeId: { in: string[] }; status: string; errorCategory: string } } } }) => {
        const filter = where.nodeRuns?.some;
        return filter && nodes.some(node => filter.nodeId.in.includes(node.nodeId) && node.status === filter.status && node.errorCategory === filter.errorCategory) ? { id: 'run' } : null;
      }) },
      autoDlConfig: { findUnique: vi.fn().mockResolvedValue({ id: 'autodl', enabled: true, apiTokenHint: 'configured' }) },
      $transaction: vi.fn((work: (client: typeof transaction) => unknown) => work(transaction)),
    };
    const creator = new RunsService(prisma as never, {} as never);
    const request = { projectId: 'project', canvasId: 'canvas', mode: 'NODE' as const, targetNodeId: 'shot' };
    await expect(creator.create('owner', request)).rejects.toMatchObject({ code: 'RUN_RETRY_REQUIRES_REVIEW' });
    await service.abandonSubmission('owner', 'run', 'nr-shot', { attempt: 1 });
    await expect(creator.create('owner', request)).resolves.toMatchObject({ id: 'new-run', status: 'QUEUED' });
    expect(transaction.run.create).toHaveBeenCalledOnce();
    expect(transaction.run.create.mock.calls[0]![0].data.inputSnapshot.graph.nodes[0].config.prompt).toBe('修改后的提示词');
  });

  it('requires an explicit assertion and a substantive audit note', () => {
    expect(confirmSubmissionNotCreatedInputSchema.safeParse(confirmation).success).toBe(true);
    for (const invalid of [{ ...confirmation, confirmedNotCreated: false }, { attempt: 1, evidence }, { ...confirmation, evidence: '   ' }, { ...confirmation, evidence: '没看到' }, { ...confirmation, attempt: 0 }, { ...confirmation, providerTaskId: 'invented' }]) {
      expect(confirmSubmissionNotCreatedInputSchema.safeParse(invalid).success).toBe(false);
    }
  });

  it('records the original failure without queuing, changing snapshots or deleting partial paid results', async () => {
    const { service, prisma, run, shot, reference } = setup();
    const retained = structuredClone({ input: shot.input, output: shot.output, artifacts: shot.artifacts, reference });
    await service.confirmSubmissionNotCreated('owner', 'run', 'nr-shot', confirmation);
    expect(run).toMatchObject({ status: 'FAILED', attempt: 1 });
    expect(shot).toMatchObject({ status: 'FAILED', errorCategory: 'PROVIDER_SUBMISSION_NOT_CREATED' });
    expect({ input: shot.input, output: shot.output, artifacts: shot.artifacts, reference }).toEqual(retained);
    expect(prisma.auditLog.create).toHaveBeenCalledWith({ data: expect.objectContaining({
      userId: 'owner', action: 'RUN_SUBMISSION_CONFIRMED_NOT_CREATED', entityId: 'nr-shot', data: expect.objectContaining({
        runId: 'run', attempt: 1, evidence, original: { status: 'NEEDS_REVIEW', errorCategory: 'AMBIGUOUS_SUBMISSION', errorMessage: 'Provider 提交超时，响应未知', providerTaskId: null, startedAt: '2026-09-06T18:47:56.300Z', finishedAt: now.toISOString() },
      }),
    }) });
    expect(prisma.nodeRun.create).not.toHaveBeenCalled();
    expect(prisma.artifact.createMany).not.toHaveBeenCalled();
    expect(prisma.run.updateMany).toHaveBeenCalledWith({ where: { id: 'run', userId: 'owner', attempt: 1, status: 'NEEDS_REVIEW' }, data: { updatedAt: expect.any(Date) } });
  });

  it.each([
    { userId: 'other', attempt: 1 },
    { userId: 'owner', attempt: 2 },
  ])('rejects an unauthorized or stale confirmation ($userId, attempt $attempt)', async ({ userId, attempt }) => {
    const { service, prisma, run } = setup();
    await expect(service.confirmSubmissionNotCreated(userId, 'run', 'nr-shot', { ...confirmation, attempt })).rejects.toMatchObject({ code: 'SUBMISSION_REVIEW_STALE' });
    expect(prisma.nodeRun.updateMany).not.toHaveBeenCalled();
    expect(prisma.auditLog.create).not.toHaveBeenCalled();
    expect(run.status).toBe('NEEDS_REVIEW');
  });

  it.each([
    { providerTaskId: 'known-paid-task' }, { errorCategory: 'AUTODL_TASK_TIMEOUT' }, { status: 'RUNNING' }, { attempt: 2 }, { runId: 'another-run' },
  ])('does not resolve a different, active or already identified task: %j', async (change) => {
    const { service, prisma, shot } = setup();
    Object.assign(shot, change);
    await expect(service.confirmSubmissionNotCreated('owner', 'run', 'nr-shot', confirmation)).rejects.toMatchObject({ code: 'SUBMISSION_REVIEW_NOT_ALLOWED' });
    expect(prisma.auditLog.create).not.toHaveBeenCalled();
    expect(prisma.nodeRun.updateMany).not.toHaveBeenCalled();
  });

  it('accepts a confirmation once and rejects a duplicate without another audit or queued attempt', async () => {
    const { service, prisma } = setup();
    await service.confirmSubmissionNotCreated('owner', 'run', 'nr-shot', confirmation);
    await expect(service.confirmSubmissionNotCreated('owner', 'run', 'nr-shot', confirmation)).rejects.toMatchObject({ code: 'SUBMISSION_REVIEW_STALE' });
    expect(prisma.auditLog.create).toHaveBeenCalledTimes(1);
    expect(prisma.nodeRun.create).not.toHaveBeenCalled();
  });

  it('keeps other unresolved submissions blocked', async () => {
    const { service, nodes, shot, run, prisma } = setup();
    nodes.push({ ...shot, id: 'other-ambiguous', nodeId: 'other-shot' });
    await service.confirmSubmissionNotCreated('owner', 'run', 'nr-shot', confirmation);
    expect(run.status).toBe('NEEDS_REVIEW');
    await expect(service.retry('owner', 'run')).rejects.toMatchObject({ code: 'RUN_RETRY_REQUIRES_REVIEW' });
    expect(prisma.nodeRun.create).not.toHaveBeenCalled();
  });

  it('rejects a late provider receipt winning the node CAS and leaves the run unresolved', async () => {
    const { service, prisma, run } = setup();
    prisma.nodeRun.updateMany.mockResolvedValueOnce({ count: 0 });
    await expect(service.confirmSubmissionNotCreated('owner', 'run', 'nr-shot', confirmation)).rejects.toMatchObject({ code: 'SUBMISSION_REVIEW_STALE' });
    expect(run.status).toBe('NEEDS_REVIEW');
    expect(prisma.auditLog.create).not.toHaveBeenCalled();
    expect(prisma.nodeRun.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'nr-shot', runId: 'run', attempt: 1, status: 'NEEDS_REVIEW', errorCategory: 'AMBIGUOUS_SUBMISSION', providerTaskId: null } }));
  });

  it('rolls back the resolution if the required audit cannot be saved', async () => {
    const { service, prisma, run, shot } = setup();
    prisma.auditLog.create.mockRejectedValue(new Error('audit unavailable'));
    await expect(service.confirmSubmissionNotCreated('owner', 'run', 'nr-shot', confirmation)).rejects.toThrow('audit unavailable');
    expect(run.status).toBe('NEEDS_REVIEW');
    expect(shot).toMatchObject({ status: 'NEEDS_REVIEW', errorCategory: 'AMBIGUOUS_SUBMISSION' });
  });

  it('only a separate retry creates one new attempt, retaining completed references and partial draws', async () => {
    const { service, prisma, shot } = setup();
    await service.confirmSubmissionNotCreated('owner', 'run', 'nr-shot', confirmation);
    expect(prisma.nodeRun.create).not.toHaveBeenCalled();
    await service.retry('owner', 'run');
    expect(prisma.run.updateMany).toHaveBeenLastCalledWith(expect.objectContaining({ where: { id: 'run', userId: 'owner', attempt: 1, status: 'FAILED' }, data: expect.objectContaining({ status: 'QUEUED', attempt: 2 }) }));
    expect(prisma.nodeRun.create).toHaveBeenCalledWith({ data: expect.objectContaining({ nodeId: 'reference', status: 'SUCCEEDED', provider: 'cache', output: { assetIds: ['reference-asset'] } }) });
    expect(prisma.nodeRun.create).toHaveBeenCalledWith({ data: expect.objectContaining({ nodeId: 'shot', status: 'WAITING', attempt: 2, providerTaskId: null, input: shot.input, output: shot.output }) });
    expect(prisma.artifact.createMany).toHaveBeenCalledWith({ data: [expect.objectContaining({ assetId: 'completed-first-draw', nodeRunId: 'retry-shot' })] });
    await expect(service.retry('owner', 'run')).rejects.toMatchObject({ code: 'RUN_NOT_RETRYABLE' });
    expect(prisma.nodeRun.create).toHaveBeenCalledTimes(2);
  });

  it('does not create nodes when a concurrent retry wins the run CAS', async () => {
    const { service, prisma } = setup();
    await service.confirmSubmissionNotCreated('owner', 'run', 'nr-shot', confirmation);
    prisma.run.updateMany.mockResolvedValueOnce({ count: 0 });
    await expect(service.retry('owner', 'run')).rejects.toMatchObject({ code: 'RUN_RETRY_STALE' });
    expect(prisma.nodeRun.create).not.toHaveBeenCalled();
  });

  it.each(['NODE', 'THROUGH', 'ALL', 'BATCH'] as const)('blocks a new %s run from bypassing an unresolved submission', async (mode) => {
    const prisma = {
      agentProjectLock: { findUnique: vi.fn().mockResolvedValue(null) },
      canvas: { findFirst: vi.fn().mockResolvedValue({ id: 'canvas', revision: 1, graph, project: { id: 'project' } }) },
      run: { findFirst: vi.fn(async ({ where }: { where: { nodeRuns?: unknown } }) => where.nodeRuns ? { id: 'ambiguous-run' } : null) },
      $transaction: vi.fn(),
    };
    await expect(new RunsService(prisma as never, {} as never).create('owner', { projectId: 'project', canvasId: 'canvas', mode, ...(['NODE', 'THROUGH'].includes(mode) ? { targetNodeId: 'shot' } : {}) })).rejects.toMatchObject({ code: 'RUN_RETRY_REQUIRES_REVIEW', details: { runId: 'ambiguous-run' } });
    expect(prisma.run.findFirst).toHaveBeenLastCalledWith(expect.objectContaining({ where: { userId: 'owner', canvasId: 'canvas', nodeRuns: { some: { nodeId: { in: expect.arrayContaining(['shot']) }, status: 'NEEDS_REVIEW', errorCategory: 'AMBIGUOUS_SUBMISSION' } } } }));
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('still blocks unresolved node submissions after their parent run has been cancelled', async () => {
    const prisma = {
      agentProjectLock: { findUnique: vi.fn().mockResolvedValue(null) },
      canvas: { findFirst: vi.fn().mockResolvedValue({ id: 'canvas', revision: 1, graph, project: { id: 'project' } }) },
      run: { findFirst: vi.fn(async ({ where }: { where: { nodeRuns?: unknown; status?: string | { in: string[] } } }) => {
        const cancelledMatches = !where.status || (typeof where.status === 'string' ? where.status === 'CANCELLED' : where.status.in.includes('CANCELLED'));
        return where.nodeRuns && cancelledMatches ? { id: 'cancelled-with-ambiguous-node' } : null;
      }) },
      $transaction: vi.fn(),
    };
    await expect(new RunsService(prisma as never, {} as never).create('owner', { projectId: 'project', mode: 'NODE', targetNodeId: 'shot' })).rejects.toMatchObject({ code: 'RUN_RETRY_REQUIRES_REVIEW', details: { runId: 'cancelled-with-ambiguous-node' } });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
});
