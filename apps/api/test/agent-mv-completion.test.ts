import { canvasGraphSchema, projectProductionContextSchema, sceneProductionContextSchema } from '@uvb/contracts';
import { describe, expect, it, vi } from 'vitest';
import { AgentSessionsService } from '../src/agent-sessions/agent-sessions.service.js';

const handoffMessage = '全片规划和视频节点已落画布；节点独立生成，等待用户初审，尚未交付成片。';
const plan = { id: 'plan', state: 'COMMITTED', routing: { profile: 'STORY_PRODUCTION', assignments: [], reasonCodes: ['MUSIC_VIDEO_WORKFLOW'] } };
const context = {
  canvas: { revision: 39, graph: canvasGraphSchema.parse({ nodes: [], edges: [], viewport: { x: 0, y: 0, zoom: 1 } }) },
  production: {
    project: { id: 'project', name: 'MV', settingsRevision: 2, context: projectProductionContextSchema.parse({ mvReviewMode: 'manual' }) },
    scene: { id: 'canvas', name: 'MV', revision: 39, context: sceneProductionContextSchema.parse({}) },
  },
  assets: [], skills: [], generationDefaults: { text: null, image: null, video: null }, textProviders: [], comfyUiConfigs: [], autoDl: { enabled: true, models: [] },
};

interface FinishResult {
  approved: boolean;
  warnings: string[];
  corrections: string[];
  delivery?: { complete: boolean; readyForUserReview?: boolean; message: string };
}
interface Internals {
  directorInstructions: (...args: unknown[]) => string;
  directorPrompt: (...args: unknown[]) => string;
  directorContinuationPrompt: (...args: unknown[]) => string;
  directorTools: (...args: unknown[]) => Array<{ name: string; description: string; tools?: Array<{ name: string; description: string }> }>;
  validateCanvas: (...args: unknown[]) => Promise<unknown>;
  contextSnapshot: (...args: unknown[]) => Promise<unknown>;
  finishCanvas: (...args: unknown[]) => Promise<FinishResult>;
  execute: (...args: unknown[]) => Promise<void>;
}

function setup() {
  const store = {
    getRecord: vi.fn().mockResolvedValue({ prompt: '制作完整纯音乐 MV', lease: 1 }),
    transition: vi.fn().mockResolvedValue(undefined),
    appendSessionEvent: vi.fn().mockResolvedValue(undefined),
    registerThread: vi.fn().mockResolvedValue(undefined),
    complete: vi.fn().mockResolvedValue(undefined), fail: vi.fn().mockResolvedValue(undefined),
  };
  const runtime = {
    startThread: vi.fn().mockResolvedValue('director'), retainThread: vi.fn().mockResolvedValue(vi.fn()),
    runTurn: vi.fn(), flushCollaborationEvents: vi.fn().mockResolvedValue(undefined),
    detachThreadTree: vi.fn().mockResolvedValue(undefined), interrupt: vi.fn().mockResolvedValue(true),
  };
  const production = { featureMode: () => 'on', begin: vi.fn().mockResolvedValue(plan) };
  const deliveryStatus = vi.fn().mockResolvedValue({ complete: false, readyForUserReview: true, message: handoffMessage });
  const mvTools = { deliveryStatus, execute: vi.fn() };
  const service = new AgentSessionsService(store as never, runtime as never, {} as never, {} as never, { auditLog: { create: vi.fn().mockResolvedValue(undefined) } } as never, undefined, production as never, mvTools as never);
  const internal = service as unknown as Internals;
  internal.contextSnapshot = vi.fn().mockResolvedValue(context);
  internal.validateCanvas = vi.fn().mockResolvedValue({ valid: true, warnings: ['后台视频仍在生成'] });
  return { internal, store, runtime, deliveryStatus, mvTools };
}

describe('Director manual MV completion protocol', () => {
  it.each(['chatgpt', 'responses'])('requires the explicit finish call in every typed-plan prompt for %s', (runtimeType) => {
    const { internal } = setup();
    const finish = runtimeType === 'responses' ? 'canvas_finish' : 'canvas.finish';
    const instructions = internal.directorInstructions(runtimeType, false, plan, 'music-video');
    const initial = JSON.parse(internal.directorPrompt('制作完整 MV', context, [], runtimeType, 'music-video', false, true, undefined, [], plan));
    const continuation = JSON.parse(internal.directorContinuationPrompt('继续当前 MV', context, [], 'music-video', false, true, undefined, plan, runtimeType));
    for (const prompt of [instructions, initial.instruction, continuation.instruction]) {
      expect(prompt).toContain(`本轮结束必须显式调用 ${finish}`);
      expect(prompt).toContain('即使后台视频仍在生成或用户尚未审片');
      expect(prompt).toContain('尚未交付成片');
      expect(prompt).toContain('approved=false 时按 corrections 修复');
      expect(prompt).toContain('仍须完成生成、实际审片和 mv_export');
    }
    const tools = internal.directorTools(runtimeType, false, plan, 'music-video');
    const description = runtimeType === 'responses' ? tools.find(tool => tool.name === finish)?.description : tools.find(tool => tool.name === 'canvas')?.tools?.find(tool => tool.name === 'finish')?.description;
    expect(description).toContain('approved=true 不等于成片已交付');
  });

  it('returns a manual-review handoff receipt and warning without exporting or claiming a film exists', async () => {
    const { internal, mvTools } = setup();
    const control = { mvDeliveryRequired: true, finishRequested: false, warnings: [], productionPlanMode: 'on', productionPlan: plan };
    const result = await internal.finishCanvas({ userId: 'owner', sessionId: 'session' }, control);
    expect(result).toEqual({ approved: true, warnings: ['后台视频仍在生成', handoffMessage], corrections: [], delivery: { complete: false, readyForUserReview: true, message: handoffMessage } });
    expect(control.finishRequested).toBe(true);
    expect(control.warnings).toContain(handoffMessage);
    expect(mvTools.execute).not.toHaveBeenCalled();
  });

  it('continues to reject an incomplete plan or an unexported agent-review MV', async () => {
    const { internal, deliveryStatus } = setup();
    const control = { mvDeliveryRequired: true, finishRequested: false, warnings: [], productionPlanMode: 'on', productionPlan: plan };
    deliveryStatus.mockResolvedValue({ complete: false, message: '尚未满足完整规划或导出门禁' });
    expect(await internal.finishCanvas({ userId: 'owner', sessionId: 'session' }, control)).toMatchObject({ approved: false, corrections: ['尚未满足完整规划或导出门禁'], delivery: { complete: false } });
    expect(control.finishRequested).toBe(false);
    deliveryStatus.mockResolvedValue({ complete: true, message: '当前版本导出已校验' });
    expect(await internal.finishCanvas({ userId: 'owner', sessionId: 'session' }, control)).toMatchObject({ approved: true, delivery: { complete: true } });
  });

  it('does not bypass structural validation even if a manual-review handoff is available', async () => {
    const { internal, deliveryStatus } = setup();
    internal.validateCanvas = vi.fn().mockResolvedValue({ valid: false, warnings: [] });
    const control = { mvDeliveryRequired: true, finishRequested: false, warnings: [], productionPlanMode: 'on', productionPlan: plan };
    expect(await internal.finishCanvas({ userId: 'owner', sessionId: 'session' }, control)).toMatchObject({ approved: false, corrections: ['先修复画布结构错误'] });
    expect(control.finishRequested).toBe(false);
    expect(deliveryStatus).not.toHaveBeenCalled();
  });

  it.each(['chatgpt', 'responses'])('recovers a text-only handoff on the next turn through the existing finish gate for %s', async (runtimeType) => {
    const { internal, store, runtime, mvTools } = setup();
    runtime.runTurn.mockImplementation(async ({ message }: { message: string }) => {
      const turnNumber = runtime.runTurn.mock.calls.length;
      if (turnNumber === 1) return { turnId: 'turn-1', status: 'completed', text: '规划及生成提交已完成，本轮等待后台结果与用户初审。', error: null };
      expect(message).toContain('若用户明确要求暂停、等待部署或等通知');
      expect(message).toContain(`本轮结束必须显式调用 ${runtimeType === 'responses' ? 'canvas_finish' : 'canvas.finish'}`);
      const input = runtime.startThread.mock.calls[0]![0] as { toolHandler: (name: string, args: unknown, call: unknown) => Promise<FinishResult> };
      const receipt = await input.toolHandler(runtimeType === 'responses' ? 'canvas_finish' : 'canvas.finish', {}, { threadId: 'director', turnId: 'turn-2', callId: 'finish' });
      expect(receipt).toMatchObject({ approved: true, delivery: { complete: false, readyForUserReview: true } });
      return { turnId: 'turn-2', status: 'interrupted', text: '等待用户初审，尚未交付成片', error: null };
    });
    await internal.execute('owner', 'session', { brainType: 'codex', textProviderConfigId: null, modelId: 'model', reasoningEffort: 'medium', supportsVision: false, runtimeProfile: { type: runtimeType } }, []);
    expect(store.fail).not.toHaveBeenCalled();
    expect(store.complete).toHaveBeenCalledWith('owner', 'session', 1, ['后台视频仍在生成', handoffMessage]);
    expect(runtime.runTurn).toHaveBeenCalledTimes(2);
    expect(mvTools.execute).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(runtime.interrupt).toHaveBeenCalledWith('owner', 'director'));
  });

  it('never treats text alone as successful completion', async () => {
    const { internal, runtime, store, deliveryStatus } = setup();
    runtime.runTurn.mockResolvedValue({ turnId: 'turn', status: 'completed', text: '等待用户初审', error: null });
    await internal.execute('owner', 'session', { brainType: 'codex', textProviderConfigId: null, modelId: 'model', reasoningEffort: 'medium', supportsVision: false, runtimeProfile: { type: 'chatgpt' } }, []);
    expect(store.complete).not.toHaveBeenCalled();
    expect(deliveryStatus).not.toHaveBeenCalled();
    expect(store.fail).toHaveBeenCalledWith('owner', 'session', 1, 'DIRECTOR_DID_NOT_FINISH', 'Director 未调用 canvas.finish');
    expect(runtime.runTurn).toHaveBeenCalledTimes(3);
  });
});
