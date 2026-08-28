import { describe, expect, it, vi } from 'vitest';
import { applyCanvasOperationBatch, type CanvasGraph } from '@uvb/contracts';
import { AgentSessionsService } from '../src/agent-sessions/agent-sessions.service.js';

describe('AgentSessionsService', () => {
  it('blocks user.ask until the owner answers one option', async () => {
    const store = { appendSessionEvent: vi.fn().mockResolvedValue(undefined) };
    const service = new AgentSessionsService(store as never, {} as never, {} as never, {} as never, {} as never);
    const invokeTool = (service as unknown as {
      handleDirectorTool: (...args: unknown[]) => Promise<unknown>;
    }).handleDirectorTool.bind(service);
    const resultPromise = invokeTool(
      { userId: 'user-1', sessionId: 'session-1', threadId: 'director', lease: 3 },
      'user.ask',
      {
        header: '粒度对齐',
        question: '你希望画布拆到什么粒度？',
        options: [
          { label: '精简', description: '只保留主干节点' },
          { label: '细致', description: '每个镜头单独成节点' },
        ],
      },
      { threadId: 'director', turnId: 'turn-1', callId: 'ask-1' },
      { finishRequested: false, reviewCount: 0, reviewerThreadId: null, warnings: [] },
      {}, '', {}, {}, new Set(),
    );

    await vi.waitFor(() => expect(store.appendSessionEvent).toHaveBeenCalledWith(
      'user-1', 'session-1', 3, 'agent.question', expect.objectContaining({ question: '你希望画布拆到什么粒度？' }),
    ));
    const questionPayload = store.appendSessionEvent.mock.calls.find((call) => call[3] === 'agent.question')?.[4] as {
      id: string;
      options: Array<{ id: string }>;
    };
    const settled = vi.fn();
    void resultPromise.then(settled);
    await Promise.resolve();
    expect(settled).not.toHaveBeenCalled();

    await expect(service.answer('user-2', 'session-1', {
      questionId: questionPayload.id, kind: 'option', optionId: questionPayload.options[0]!.id,
    })).rejects.toMatchObject({ code: 'AGENT_QUESTION_NOT_PENDING' });
    await service.answer('user-1', 'session-1', {
      questionId: questionPayload.id, kind: 'option', optionId: questionPayload.options[1]!.id,
    });

    await expect(resultPromise).resolves.toMatchObject({ answer: '细致', kind: 'option' });
    expect(store.appendSessionEvent.mock.calls.map((call) => call[3])).toEqual([
      'tool.started', 'agent.question', 'user.answer', 'tool.completed',
    ]);
  });

  it('cancels a pending user question after the stop lease is invalidated', async () => {
    const store = {
      appendSessionEvent: vi.fn().mockResolvedValue(undefined),
      beginStop: vi.fn().mockResolvedValue({ session: { id: 'session-1', status: 'STOPPING' }, threadIds: ['director'] }),
      finishStop: vi.fn().mockResolvedValue({ id: 'session-1', status: 'STOPPED' }),
    };
    const runtime = { interrupt: vi.fn().mockResolvedValue(true), forgetThread: vi.fn().mockResolvedValue(undefined) };
    const service = new AgentSessionsService(store as never, runtime as never, {} as never, {} as never, {} as never);
    const invokeTool = (service as unknown as {
      handleDirectorTool: (...args: unknown[]) => Promise<unknown>;
    }).handleDirectorTool.bind(service);
    const questionResult = invokeTool(
      { userId: 'user-1', sessionId: 'session-1', threadId: 'director', lease: 3 },
      'user.ask',
      { header: '方向', question: '选哪个方向？', options: [{ label: 'A', description: '方向 A' }] },
      { threadId: 'director', turnId: 'turn-1', callId: 'ask-1' },
      { finishRequested: false, reviewCount: 0, reviewerThreadId: null, warnings: [] },
      {}, '', {}, {}, new Set(),
    );
    const rejected = expect(questionResult).rejects.toMatchObject({ code: 'AGENT_QUESTION_CANCELLED' });
    await vi.waitFor(() => expect(store.appendSessionEvent).toHaveBeenCalledWith(
      'user-1', 'session-1', 3, 'agent.question', expect.any(Object),
    ));

    await service.stop('user-1', 'session-1');

    await rejected;
    expect(store.beginStop).toHaveBeenCalledBefore(runtime.interrupt);
    expect(runtime.interrupt).toHaveBeenCalledWith('user-1', 'director');
  });

  it('resolves @ node references against the bound canvas before steering Director', async () => {
    const store = {
      getRecord: vi.fn().mockResolvedValue({ directorThreadId: 'director', status: 'RUNNING', lease: 2 }),
      inspectCanvas: vi.fn().mockResolvedValue({
        revision: 4,
        graph: {
          nodes: [{ id: 'node-1', type: 'input.text', name: '开场', position: { x: 0, y: 0 }, config: { text: '夜色城市' } }],
          edges: [], groups: [], viewport: { x: 0, y: 0, zoom: 1 },
        },
      }),
      appendSessionEvent: vi.fn().mockResolvedValue(undefined),
    };
    const runtime = { steer: vi.fn().mockResolvedValue(true) };
    const service = new AgentSessionsService(store as never, runtime as never, {} as never, {} as never, {} as never);

    await service.message('user-1', 'session-1', { message: '把 @开场 调整得更紧张', referencedNodeIds: ['node-1'] });

    expect(runtime.steer).toHaveBeenCalledWith('user-1', 'director', expect.stringContaining('"id":"node-1"'));
    expect(runtime.steer.mock.calls[0]?.[2]).toContain('"name":"开场"');
    expect(store.appendSessionEvent).toHaveBeenCalledWith('user-1', 'session-1', 2, 'agent.message', expect.objectContaining({
      text: '把 @开场 调整得更紧张', referencedNodeIds: ['node-1'],
    }));
  });

  it('invalidates the lease before interrupting every registered thread', async () => {
    const order: string[] = [];
    const stopping = { id: 'session-1', status: 'STOPPING' };
    const stopped = { id: 'session-1', status: 'STOPPED' };
    const store = {
      beginStop: vi.fn(async () => { order.push('lease'); return { session: stopping, threadIds: ['director', 'story'] }; }),
      finishStop: vi.fn(async () => { order.push('finish'); return stopped; }),
    };
    const runtime = {
      interrupt: vi.fn(async (_userId: string, threadId: string) => { order.push(`interrupt:${threadId}`); return true; }),
      forgetThread: vi.fn().mockResolvedValue(undefined),
    };
    const service = new AgentSessionsService(store as never, runtime as never, {} as never, {} as never, {} as never);

    const result = await service.stop('user-1', 'session-1');

    expect(order[0]).toBe('lease');
    expect(order.slice(1, 3).sort()).toEqual(['interrupt:director', 'interrupt:story']);
    expect(order[3]).toBe('finish');
    expect(result).toBe(stopped);
  });

  it('starts Director first and lets Director create the subagent task prompt', async () => {
    const graph: CanvasGraph = { nodes: [], edges: [], groups: [], viewport: { x: 0, y: 0, zoom: 1 } };
    let currentGraph = graph;
    let revision = 7;
    let settle!: (value: 'completed' | 'failed') => void;
    const settled = new Promise<'completed' | 'failed'>((resolve) => { settle = resolve; });
    const now = new Date('2026-08-28T00:00:00.000Z').toISOString();
    const queued = {
      id: 'session-1', projectId: 'project-1', title: '正在归纳标题…', status: 'QUEUED', prompt: '做一张三幕故事画布',
      brainType: 'text', textProviderConfigId: 'provider-1',
      startRevision: revision, finalRevision: null, lease: 1, modelId: 'deepseek-v4-flash', reasoningEffort: 'high',
      warnings: [], errorCode: null, errorMessage: null, startedAt: null, finishedAt: null, undoneAt: null,
      createdAt: now, updatedAt: now,
    } as const;
    const store = {
      create: vi.fn().mockResolvedValue(queued),
      getRecord: vi.fn().mockResolvedValue({ ...queued, lease: 1 }),
      transition: vi.fn().mockResolvedValue(queued),
      registerThread: vi.fn().mockResolvedValue(undefined),
      appendSessionEvent: vi.fn().mockResolvedValue(undefined),
      setTitle: vi.fn(async (_binding, title) => ({ ...queued, title })),
      inspectCanvas: vi.fn(async () => ({ revision, graph: currentGraph })),
      applyOperations: vi.fn(async (_binding, input) => {
        const result = applyCanvasOperationBatch(currentGraph, input, { createId: () => 'node-1' });
        currentGraph = result.graph;
        revision += 1;
        return { applied: result.applied, revision, operations: result.operations, idMap: result.idMap };
      }),
      complete: vi.fn(async () => { settle('completed'); return queued; }),
      fail: vi.fn(async () => { settle('failed'); return queued; }),
    };

    type StartedThread = {
      id: string;
      input: {
        baseInstructions: string;
        runtimeProfile?: { type: string; id?: string; proxyUrl?: string | null };
        dynamicTools?: Array<{ type: string; name: string; tools?: Array<{ name: string }> }>;
        toolHandler?: (name: string, args: unknown, context: { threadId: string; turnId: string; callId: string }) => Promise<unknown>;
        onCollaborationEvent?: (event: { type: string; payload: Record<string, unknown> }) => Promise<void> | void;
      };
    };
    const started: StartedThread[] = [];
    const runtime = {
      startThread: vi.fn(async (input: StartedThread['input']) => {
        const id = 'director-thread';
        started.push({ id, input });
        return id;
      }),
      runTurn: vi.fn(async ({ threadId, message, onDelta }: { threadId: string; message: string; onDelta?: (delta: string) => void }) => {
        const director = started[0]!;
        await director.input.onCollaborationEvent?.({
          type: 'agent.started',
          payload: {
            role: 'subagent', agentId: 'child-1', name: '素材核查', parentRole: 'director',
            task: '核查素材是否足够', input: { taskPrompt: '根据当前需求核查已有素材，并列出缺口。' },
            modelId: 'deepseek-v4-flash', reasoningEffort: 'low',
          },
        });
        await director.input.onCollaborationEvent?.({
          type: 'agent.completed',
          payload: { role: 'subagent', agentId: 'child-1', name: '素材核查', status: 'completed', output: '素材足够。' },
        });
        onDelta?.('Director 已汇总子 Agent 结果。');
        await director.input.toolHandler?.('session_set_title', { title: '三幕故事画布' }, { threadId, turnId: 'director-turn', callId: 'title-1' });
        await director.input.toolHandler?.('canvas_apply', {
          requestId: 'director-write-1',
          operations: [{
            type: 'node.add',
            node: { id: 'tmp-node', type: 'input.text', name: '故事需求', position: { x: 80, y: 80 }, config: { text: '三幕故事' } },
          }],
        }, { threadId, turnId: 'director-turn', callId: 'apply-1' });
        await director.input.toolHandler?.('canvas_finish', {}, { threadId, turnId: 'director-turn', callId: 'finish-1' });
        return { turnId: 'director-turn', status: 'completed', text: message, error: null };
      }),
      flushCollaborationEvents: vi.fn().mockResolvedValue(undefined),
      forgetThreadTree: vi.fn().mockResolvedValue(undefined),
      forgetThread: vi.fn().mockResolvedValue(undefined),
    };
    const providers = {
      getStatus: vi.fn().mockResolvedValue({ state: 'CONNECTED' }),
      models: vi.fn().mockResolvedValue([{
        id: 'codex-model', displayName: 'Codex', description: '', isDefault: true,
        defaultReasoningEffort: 'medium',
        supportedReasoningEfforts: [{ effort: 'low', description: '' }, { effort: 'medium', description: '' }],
      }]),
    };
    const prisma = {
      agentProviderSetting: {
        findUnique: vi.fn().mockResolvedValue({ proxyUrl: 'http://127.0.0.1:7890' }),
        upsert: vi.fn(),
      },
      asset: { findMany: vi.fn().mockResolvedValue([]) },
      skill: { findMany: vi.fn().mockResolvedValue([]) },
      user: { findUnique: vi.fn().mockResolvedValue({ generationDefaults: { text: null, image: null, video: null } }) },
      textProviderConfig: { findMany: vi.fn().mockResolvedValue([]) },
      comfyUiConfig: { findMany: vi.fn().mockResolvedValue([]) },
      skillVersion: { count: vi.fn().mockResolvedValue(0) },
    };
    const textProviders = {
      resolveAgentConnection: vi.fn().mockResolvedValue({
        connection: { kind: 'deepseek', name: 'DeepSeek', baseUrl: 'https://api.deepseek.com', apiKey: 'secret' },
        availableModels: ['deepseek-v4-flash'],
      }),
    };

    const service = new AgentSessionsService(store as never, runtime as never, providers as never, textProviders as never, prisma as never);
    const session = await service.start('user-1', 'project-1', {
      prompt: queued.prompt,
      brain: { type: 'text', textProviderConfigId: 'provider-1', modelId: 'deepseek-v4-flash', reasoningEffort: 'high' },
      referencedNodeIds: [],
    });

    expect(session).toBe(queued);
    await expect(settled).resolves.toBe('completed');
    expect(store.fail).not.toHaveBeenCalled();
    expect(store.applyOperations).toHaveBeenCalledOnce();
    expect(currentGraph.nodes).toHaveLength(1);
    expect(currentGraph.nodes[0]?.id).toBe('node-1');
    expect(providers.getStatus).not.toHaveBeenCalled();
    expect(store.create).toHaveBeenCalledWith('user-1', 'project-1', expect.objectContaining({
      brainType: 'text', textProviderConfigId: 'provider-1', modelId: 'deepseek-v4-flash', reasoningEffort: 'high',
    }));

    expect(started).toHaveLength(1);
    const director = started[0]!;
    expect(director.input.runtimeProfile).toMatchObject({ type: 'responses', id: 'provider-1', proxyUrl: 'http://127.0.0.1:7890' });
    expect(director.input.baseInstructions).toContain('你自己决定是否以及何时委派子 Agent');
    expect(director.input.baseInstructions).toContain('每次调用工具或委派子 Agent 前');
    expect(director.input.baseInstructions).toContain('图片提示词只定义画面是什么');
    expect(director.input.baseInstructions).toContain('视频提示词只定义画面怎么动');
    expect(director.input.dynamicTools?.map((tool) => `${tool.type}:${tool.name}`)).toEqual([
      'function:canvas_inspect',
      'function:canvas_apply',
      'function:canvas_validate',
      'function:canvas_finish',
      'function:assets_search',
      'function:user_ask',
      'function:session_set_title',
    ]);
    expect(store.setTitle).toHaveBeenCalledWith(
      { userId: 'user-1', sessionId: 'session-1', threadId: 'director-thread', lease: 1 },
      '三幕故事画布',
    );
    expect(store.registerThread).toHaveBeenCalledWith(
      'user-1', 'session-1', 1, 'director', 'director-thread', expect.any(Object),
    );
    expect(store.appendSessionEvent).toHaveBeenCalledWith(
      'user-1', 'session-1', 1, 'agent.started', expect.objectContaining({
        role: 'subagent', agentId: 'child-1', name: '素材核查',
        input: { taskPrompt: '根据当前需求核查已有素材，并列出缺口。' },
      }),
    );
    expect(runtime.runTurn.mock.calls[0]?.[0]).not.toHaveProperty('outputSchema');
    expect(runtime.runTurn.mock.calls[0]?.[0].message).not.toContain('storyPlan');
    expect(store.appendSessionEvent).toHaveBeenCalledWith(
      'user-1', 'session-1', 1, 'tool.started',
      expect.objectContaining({ role: 'director', name: 'canvas.apply', arguments: expect.objectContaining({ requestId: 'director-write-1' }) }),
    );
  });
});
