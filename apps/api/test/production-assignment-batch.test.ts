import { describe, expect, it, vi } from 'vitest';
import { productionAssignmentBatchSchema } from '../src/agent-sessions/production-assignment-batch.js';
import { AgentSessionsService } from '../src/agent-sessions/agent-sessions.service.js';

describe('independent production task waves', () => {
  const inputs = { assignments: [
    { role: 'CINEMATOGRAPHER', shotIds: ['shot-1'] },
    { role: 'CINEMATOGRAPHER', shotIds: ['shot-2'] },
  ] };

  it('rejects overlapping scopes, implicit batches and shared prompt ownership', () => {
    expect(productionAssignmentBatchSchema.safeParse(inputs).success).toBe(true);
    expect(productionAssignmentBatchSchema.safeParse({ assignments: [inputs.assignments[0], inputs.assignments[0]] }).success).toBe(false);
    expect(productionAssignmentBatchSchema.safeParse({ assignments: [{ role: 'CINEMATOGRAPHER' }, inputs.assignments[1]] }).success).toBe(false);
    expect(productionAssignmentBatchSchema.safeParse({ assignments: [{ role: 'PROMPT_AUTHOR', shotIds: ['a'] }, { role: 'PROMPT_AUTHOR', shotIds: ['b'] }] }).success).toBe(false);
    expect(productionAssignmentBatchSchema.safeParse({ assignments: Array(4).fill(inputs.assignments[0]) }).success).toBe(false);
  });

  it('starts independent workers together, reads context once and preserves a successful sibling after failure', async () => {
    const store = { appendSessionEvent: vi.fn().mockResolvedValue(undefined) };
    const production = { prepareAssignment: vi.fn(async (_user, _session, _plan, input) => {
      if (input.shotIds[0] === 'shot-3') throw new Error('missing accepted upstream');
      return { assignmentId: input.shotIds[0], role: input.role, scope: { shotIds: input.shotIds } };
    }) };
    const service = new AgentSessionsService(store as never, {} as never, {} as never, {} as never, {} as never, undefined, production as never);
    const internal = service as unknown as { contextSnapshot: (...args: unknown[]) => Promise<unknown>; handleDirectorTool: (...args: unknown[]) => Promise<any>; directorTools: (...args: unknown[]) => any[] };
    const snapshot = vi.spyOn(internal, 'contextSnapshot').mockResolvedValue({ canvas: { graph: { nodes: [] } }, assets: [], generationDefaults: { text: null, image: null, video: null }, production: { project: { context: {} } } });
    let completeFirst!: (value: unknown) => void;
    let failSecond!: (error: Error) => void;
    const runner = vi.fn((assignment) => new Promise((resolve, reject) => {
      if (assignment.assignmentId === 'shot-1') completeFirst = resolve;
      else failSecond = reject;
    }));
    const plan = { id: 'plan', state: 'ANALYZING', request: { originalPrompt: 'MV' }, routing: { profile: 'MULTI_SHOT' } };
    const control = { warnings: [], focusMode: false, focusNodeIds: new Set(), productionPlanMode: 'on', productionPlan: plan, productionAssignmentRunner: runner };
    const pending = internal.handleDirectorTool({ userId: 'u', sessionId: 's', threadId: 'director', lease: 1 }, 'production.prepareAssignments', { assignments: [...inputs.assignments, { role: 'CINEMATOGRAPHER', shotIds: ['shot-3'] }] }, { callId: 'batch', threadId: 'director' }, control);
    await vi.waitFor(() => expect(runner).toHaveBeenCalledTimes(2));
    completeFirst({ assignmentId: 'shot-1', status: 'SUCCEEDED', artifactIds: ['saved-original'] });
    failSecond(new Error('temporarily unavailable'));
    expect(await pending).toMatchObject({ assignments: [
      { status: 'SUCCEEDED', artifactIds: ['saved-original'] },
      { assignmentId: 'shot-2', status: 'FAILED', errorMessage: 'temporarily unavailable' },
      { role: 'CINEMATOGRAPHER', status: 'FAILED', scope: { shotIds: ['shot-3'] }, errorMessage: 'missing accepted upstream' },
    ] });
    expect(snapshot).toHaveBeenCalledTimes(1);
    expect(runner).toHaveBeenCalledTimes(2);
    expect(internal.directorTools('responses', false, plan).some(tool => tool.name === 'production_prepare_assignments')).toBe(true);
    expect(internal.directorTools('chatgpt', false, plan).find(tool => tool.name === 'production')?.tools.some((tool: { name: string }) => tool.name === 'prepareAssignments')).toBe(true);
  });

  it('does not start a late worker turn after stop missed its pending thread allocation', async () => {
    let allocated!: (threadId: string) => void;
    const runtime = { startThread: vi.fn(() => new Promise<string>(resolve => { allocated = resolve; })), runTurn: vi.fn(),
      interrupt: vi.fn().mockResolvedValue(false), detachThreadTree: vi.fn().mockResolvedValue(undefined) };
    const store = { appendSessionEvent: vi.fn().mockResolvedValue(undefined),
      beginStop: vi.fn().mockResolvedValue({ session: { status: 'STOPPING' }, threadIds: [] }), finishStop: vi.fn().mockResolvedValue({ status: 'STOPPED' }) };
    const production = { bindAssignmentWorker: vi.fn(), failAssignmentWorker: vi.fn().mockResolvedValue({ status: 'FAILED' }) };
    const service = new AgentSessionsService(store as never, runtime as never, {} as never, {} as never, {} as never, undefined, production as never);
    const internal = service as unknown as { directorControls: Map<string, unknown>; runProductionAssignment: (...args: unknown[]) => Promise<unknown> };
    const control = { activeProductionWorkerThreadIds: new Set<string>() };
    internal.directorControls.set('s', control);
    const pending = internal.runProductionAssignment({ userId: 'u', sessionId: 's', threadId: 'director', lease: 1 },
      { modelId: 'model', reasoningEffort: 'high', supportsVision: false, runtimeProfile: { type: 'chatgpt' } }, control,
      { assignmentId: 'worker', role: 'CRITIC', visibleName: '质检', taskPrompt: 'read', outputJsonSchema: { type: 'object', properties: {} } });
    const stopped = expect(pending).rejects.toMatchObject({ code: 'AGENT_TOOL_LEASE_EXPIRED' });
    await vi.waitFor(() => expect(allocated).toBeDefined());
    await service.stop('u', 's');
    allocated('late-worker');
    await stopped;
    expect(runtime.runTurn).not.toHaveBeenCalled();
    expect(production.bindAssignmentWorker).not.toHaveBeenCalled();
    expect(runtime.detachThreadTree).toHaveBeenCalledWith('u', 'late-worker');
  });
});
