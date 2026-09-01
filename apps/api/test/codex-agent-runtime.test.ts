import { describe, expect, it, vi } from 'vitest';
import { CodexAgentRuntime, codexDynamicToolContent } from '../src/codex/codex-agent-runtime.js';

function fakeClient(options: {
  completionOnly?: boolean;
  neverCompletes?: boolean;
  visibleChannels?: boolean;
  tokenUsage?: boolean;
  persistedItems?: unknown[];
} = {}) {
  let notification: ((method: string, params: unknown) => void) | undefined;
  let requestHandler: ((method: string, params: unknown) => Promise<unknown>) | undefined;
  const request = vi.fn(async (method: string, _params?: unknown, _timeoutMs?: number) => {
    if (method === 'thread/start') return { thread: { id: 'thread-1' } };
    if (method === 'thread/items/list') return {
      data: (options.persistedItems ?? []).map((item) => ({ turnId: 'turn-1', item })),
      nextCursor: null,
      backwardsCursor: null,
    };
    if (method === 'turn/start') {
      if (options.neverCompletes) {
        queueMicrotask(() => {
          notification?.('turn/started', { threadId: 'thread-1', turn: { id: 'turn-1', status: 'inProgress' } });
          notification?.('item/completed', {
            threadId: 'thread-1', turnId: 'turn-1', completedAtMs: Date.now(),
            item: { type: 'userMessage', id: 'user-1', clientId: null, content: [] },
          });
        });
        return { turn: { id: 'turn-1' } };
      }
      queueMicrotask(() => {
        if (options.visibleChannels) {
          notification?.('item/plan/delta', { threadId: 'thread-1', turnId: 'turn-1', itemId: 'plan-1', delta: '先检查画布。' });
          notification?.('item/reasoning/summaryTextDelta', { threadId: 'thread-1', turnId: 'turn-1', itemId: 'reasoning-1', summaryIndex: 0, delta: '需要保持角色连续。' });
          notification?.('item/reasoning/textDelta', { threadId: 'thread-1', turnId: 'turn-1', itemId: 'private-1', contentIndex: 0, delta: '不应公开的内部推理' });
        }
        if (!options.completionOnly) {
          notification?.('item/agentMessage/delta', { threadId: 'thread-1', turnId: 'turn-1', itemId: 'item-1', delta: 'done' });
        }
        notification?.('item/completed', {
          threadId: 'thread-1', turnId: 'turn-1', completedAtMs: Date.now(),
          item: { type: 'agentMessage', id: 'item-1', text: 'done', phase: null, memoryCitation: null, delivery: null },
        });
        if (options.tokenUsage) notification?.('thread/tokenUsage/updated', {
          threadId: 'thread-1', turnId: 'turn-1',
          tokenUsage: {
            last: { totalTokens: 1_250, inputTokens: 1_000, cachedInputTokens: 200, cacheWriteInputTokens: 0, outputTokens: 250, reasoningOutputTokens: 50 },
            total: { totalTokens: 4_500, inputTokens: 3_600, cachedInputTokens: 800, cacheWriteInputTokens: 0, outputTokens: 900, reasoningOutputTokens: 200 },
            modelContextWindow: 128_000,
          },
        });
        notification?.('turn/completed', { threadId: 'thread-1', turn: { id: 'turn-1', status: 'completed', error: null } });
      });
      return { turn: { id: 'turn-1' } };
    }
    return {};
  });
  return {
    request,
    onNotification: vi.fn((listener: typeof notification) => { notification = listener; return () => undefined; }),
    setRequestHandler: vi.fn((handler: typeof requestHandler) => { requestHandler = handler; }),
    callTool: (params: unknown) => requestHandler?.('item/tool/call', params),
    emit: (method: string, params: unknown) => notification?.(method, params),
  };
}

describe('CodexAgentRuntime', () => {
  it('keeps a Responses provider profile bound to its thread for later turns', async () => {
    const client = fakeClient();
    const manager = { withClient: vi.fn((_userId: string, operation: (value: typeof client) => unknown) => operation(client)) };
    const runtime = new CodexAgentRuntime(manager as never);
    const profile = {
      type: 'responses' as const,
      id: 'provider-1',
      name: 'DeepSeek',
      baseUrl: 'https://api.deepseek.com',
      apiKey: 'secret',
      models: [{ id: 'deepseek-v4-pro', displayName: 'DeepSeek V4 Pro', efforts: ['low', 'high', 'max'] }],
    };

    const threadId = await runtime.startThread({
      userId: 'user-1', modelId: 'deepseek-v4-pro', reasoningEffort: 'high', baseInstructions: 'Read only.', runtimeProfile: profile,
    });
    await runtime.runTurn({ userId: 'user-1', threadId, message: 'Plan.' });

    expect(manager.withClient).toHaveBeenNthCalledWith(1, 'user-1', expect.any(Function), profile);
    expect(manager.withClient).toHaveBeenNthCalledWith(2, 'user-1', expect.any(Function), profile);
    expect(client.request).toHaveBeenNthCalledWith(1, 'thread/start', expect.objectContaining({
      model: 'deepseek-v4-pro', modelProvider: 'uvb_text',
    }), 30_000);
  });

  it('retains the runtime profile bound to a waiting thread', async () => {
    const client = fakeClient();
    const release = vi.fn();
    const manager = {
      withClient: vi.fn((_userId: string, operation: (value: typeof client) => unknown) => operation(client)),
      retain: vi.fn().mockResolvedValue(release),
    };
    const runtime = new CodexAgentRuntime(manager as never);
    const profile = {
      type: 'responses' as const,
      id: 'provider-1',
      name: 'DeepSeek',
      baseUrl: 'https://api.deepseek.com',
      apiKey: 'secret',
      models: [{ id: 'deepseek-v4-pro', displayName: 'DeepSeek V4 Pro', efforts: ['low', 'high', 'max'] }],
    };

    const threadId = await runtime.startThread({
      userId: 'user-1', modelId: 'deepseek-v4-pro', reasoningEffort: 'high', baseInstructions: 'Director.', runtimeProfile: profile,
    });
    const retainedRelease = await runtime.retainThread('user-1', threadId);

    expect(manager.retain).toHaveBeenCalledWith('user-1', profile);
    expect(retainedRelease).toBe(release);
  });

  it('starts a read-only no-tool child thread and collects streamed text', async () => {
    const client = fakeClient();
    const manager = { withClient: vi.fn((_userId: string, operation: (value: typeof client) => unknown) => operation(client)) };
    const runtime = new CodexAgentRuntime(manager as never);

    const threadId = await runtime.startThread({
      userId: 'user-1', modelId: 'gpt-5.4', reasoningEffort: 'low', baseInstructions: 'Read only.',
    });
    const deltas: string[] = [];
    const result = await runtime.runTurn({ userId: 'user-1', threadId, message: 'Plan.', onDelta: (delta) => deltas.push(delta) });

    expect(client.request).toHaveBeenNthCalledWith(1, 'thread/start', expect.objectContaining({
      approvalPolicy: 'never', sandbox: 'read-only', environments: [], runtimeWorkspaceRoots: [],
      ephemeral: false, historyMode: 'paginated',
    }), 30_000);
    expect(client.request.mock.calls[0]?.[1]).not.toHaveProperty('dynamicTools');
    expect(result).toMatchObject({ turnId: 'turn-1', status: 'completed', text: 'done' });
    expect(deltas).toEqual(['done']);
  });

  it('surfaces the completed agent message when a Responses provider omits delta notifications', async () => {
    const client = fakeClient({ completionOnly: true });
    const manager = { withClient: vi.fn((_userId: string, operation: (value: typeof client) => unknown) => operation(client)) };
    const runtime = new CodexAgentRuntime(manager as never);
    const threadId = await runtime.startThread({
      userId: 'user-1', modelId: 'deepseek-v4-pro', reasoningEffort: 'low', baseInstructions: 'Read only.',
    });
    const deltas: string[] = [];

    const result = await runtime.runTurn({ userId: 'user-1', threadId, message: 'Plan.', onDelta: (delta) => deltas.push(delta) });

    expect(result.text).toBe('done');
    expect(deltas).toEqual(['done']);
  });

  it('streams public plan and reasoning summaries without exposing private reasoning text', async () => {
    const client = fakeClient({ visibleChannels: true });
    const manager = { withClient: vi.fn((_userId: string, operation: (value: typeof client) => unknown) => operation(client)) };
    const runtime = new CodexAgentRuntime(manager as never);
    const threadId = await runtime.startThread({
      userId: 'user-1', modelId: 'deepseek-v4-pro', reasoningEffort: 'high', baseInstructions: 'Director.',
    });
    const deltas: Array<{ delta: string; channel: string | undefined }> = [];

    const result = await runtime.runTurn({
      userId: 'user-1', threadId, message: 'Plan.', onDelta: (delta, channel) => deltas.push({ delta, channel }),
    });

    expect(result.text).toBe('done');
    expect(deltas).toEqual([
      { delta: '先检查画布。', channel: 'plan' },
      { delta: '需要保持角色连续。', channel: 'reasoning' },
      { delta: 'done', channel: 'message' },
    ]);
  });

  it('routes only registered dynamic tools and returns a constrained tool response', async () => {
    const client = fakeClient();
    const manager = { withClient: vi.fn((_userId: string, operation: (value: typeof client) => unknown) => operation(client)) };
    const runtime = new CodexAgentRuntime(manager as never);
    const toolHandler = vi.fn().mockResolvedValue({ revision: 2 });
    const threadId = await runtime.startThread({
      userId: 'user-1', modelId: 'gpt-5.4', reasoningEffort: 'medium', baseInstructions: 'Director.',
      dynamicTools: [{ type: 'namespace', name: 'canvas', description: 'Canvas tools', tools: [] }],
      toolHandler,
    });

    const response = await client.callTool({
      threadId, turnId: 'turn-1', callId: 'call-1', namespace: 'canvas', tool: 'inspect', arguments: {},
    });

    expect(toolHandler).toHaveBeenCalledWith('canvas.inspect', {}, expect.objectContaining({ threadId, turnId: 'turn-1' }));
    expect(response).toEqual({ contentItems: [{ type: 'inputText', text: '{"revision":2}' }], success: true });
  });

  it('forwards app-server token usage for the matching model turn', async () => {
    const client = fakeClient({ tokenUsage: true });
    const manager = { withClient: vi.fn((_userId: string, operation: (value: typeof client) => unknown) => operation(client)) };
    const runtime = new CodexAgentRuntime(manager as never);
    const threadId = await runtime.startThread({
      userId: 'user-1', modelId: 'gpt-5.6-sol', reasoningEffort: 'high', baseInstructions: 'Director.',
    });
    const usage = vi.fn();

    await runtime.runTurn({ userId: 'user-1', threadId, message: 'Plan.', onUsage: usage });

    expect(usage).toHaveBeenCalledWith({
      turnId: 'turn-1', totalTokens: 1_250, inputTokens: 1_000, cachedInputTokens: 200,
      outputTokens: 250, reasoningOutputTokens: 50, cumulativeTotalTokens: 4_500, modelContextWindow: 128_000,
    });
  });

  it('can return an image to a vision-capable Agent without serializing it as text', async () => {
    const client = fakeClient();
    const manager = { withClient: vi.fn((_userId: string, operation: (value: typeof client) => unknown) => operation(client)) };
    const runtime = new CodexAgentRuntime(manager as never);
    const threadId = await runtime.startThread({
      userId: 'user-1', modelId: 'gpt-5.4', reasoningEffort: 'medium', baseInstructions: 'Director.',
      dynamicTools: [{ type: 'namespace', name: 'canvas', description: 'Canvas tools', tools: [] }],
      toolHandler: vi.fn().mockResolvedValue(codexDynamicToolContent([
        { type: 'inputText', text: '{"nodeId":"image-1","assetId":"asset-1"}' },
        { type: 'inputImage', imageUrl: 'data:image/png;base64,AAAA' },
      ])),
    });

    await expect(client.callTool({
      threadId, turnId: 'turn-1', callId: 'vision-1', namespace: 'canvas', tool: 'image', arguments: { action: 'inspect' },
    })).resolves.toEqual({
      contentItems: [
        { type: 'inputText', text: '{"nodeId":"image-1","assetId":"asset-1"}' },
        { type: 'inputImage', imageUrl: 'data:image/png;base64,AAAA' },
      ],
      success: true,
    });
  });

  it('reports native subagent prompts, streamed output, and completion to the host in order', async () => {
    const client = fakeClient();
    const manager = { withClient: vi.fn((_userId: string, operation: (value: typeof client) => unknown) => operation(client)) };
    const runtime = new CodexAgentRuntime(manager as never);
    const events: Array<{ type: string; payload: Record<string, unknown> }> = [];

    await runtime.startThread({
      userId: 'user-1', modelId: 'deepseek-v4-flash', reasoningEffort: 'high', baseInstructions: 'Director.',
      onCollaborationEvent: (event) => { events.push(event as never); },
    });
    client.emit('thread/started', {
      thread: {
        id: 'child-1', parentThreadId: 'thread-1', preview: '检查现有素材能否支撑三幕结构',
        agentNickname: '素材核查', agentRole: 'explorer',
      },
    });
    client.emit('turn/started', { threadId: 'child-1', turn: { id: 'child-turn-1', status: 'inProgress' } });
    client.emit('item/agentMessage/delta', { threadId: 'child-1', turnId: 'child-turn-1', itemId: 'child-message-1', delta: '素材足够。' });
    client.emit('item/completed', {
      threadId: 'thread-1', turnId: 'turn-1', completedAtMs: Date.now(),
      item: {
        type: 'collabAgentToolCall', id: 'collab-1', tool: 'spawnAgent', status: 'completed',
        senderThreadId: 'thread-1', receiverThreadIds: ['child-1'], prompt: '检查现有素材能否支撑三幕结构',
        model: 'deepseek-v4-flash', reasoningEffort: 'low', agentsStates: {},
      },
    });
    client.emit('item/completed', {
      threadId: 'thread-1', turnId: 'turn-1', completedAtMs: Date.now(),
      item: { type: 'subAgentActivity', id: 'activity-1', kind: 'completed', agentThreadId: 'child-1', agentPath: '素材核查' },
    });
    await runtime.flushCollaborationEvents('user-1', 'thread-1');

    expect(events.map((event) => event.type)).toEqual([
      'agent.started', 'agent.progress', 'agent.text.delta', 'tool.completed', 'agent.completed',
    ]);
    expect(events[0]?.payload).toMatchObject({
      agentId: 'child-1', name: '素材核查', parentRole: 'director',
      input: { taskPrompt: '检查现有素材能否支撑三幕结构' },
    });
    expect(events[2]?.payload).toMatchObject({ agentId: 'child-1', delta: '素材足够。' });
    expect(events[4]?.payload).toMatchObject({ agentId: 'child-1', output: '素材足够。' });
  });

  it('restores a completed native subagent from durable thread items before story approval', async () => {
    const client = fakeClient({
      persistedItems: [
        {
          type: 'collabAgentToolCall', id: 'spawn-1', tool: 'spawnAgent', status: 'completed',
          senderThreadId: 'thread-1', receiverThreadIds: ['child-1'], prompt: '只读分析短剧剧本的冲突、节拍与结局',
          model: 'gpt-5.6-sol', reasoningEffort: 'low', agentsStates: {},
        },
        { type: 'subAgentActivity', id: 'activity-1', kind: 'completed', agentThreadId: 'child-1', agentPath: '剧本分析' },
      ],
    });
    const manager = { withClient: vi.fn((_userId: string, operation: (value: typeof client) => unknown) => operation(client)) };
    const runtime = new CodexAgentRuntime(manager as never);
    const events: Array<{ type: string; payload: Record<string, unknown> }> = [];
    const toolHandler = vi.fn(async () => ({ observedEvents: events.map((event) => event.type) }));
    const threadId = await runtime.startThread({
      userId: 'user-1', modelId: 'gpt-5.6-sol', reasoningEffort: 'high', baseInstructions: 'Director.',
      dynamicTools: [{ type: 'namespace', name: 'user', description: 'User tools', tools: [] }],
      toolHandler,
      onCollaborationEvent: (event) => { events.push(event as never); },
    });

    const response = await client.callTool({
      threadId, turnId: 'turn-1', callId: 'approve-1', namespace: 'user', tool: 'ask',
      arguments: { purpose: 'story-approval' },
    });

    expect(client.request).toHaveBeenCalledWith('thread/items/list', {
      threadId, cursor: null, limit: 100, sortDirection: 'asc',
    }, 10_000);
    expect(events.map((event) => event.type)).toEqual(['agent.started', 'tool.completed', 'agent.completed']);
    expect(events[2]?.payload).toMatchObject({
      agentId: 'child-1', task: '只读分析短剧剧本的冲突、节拍与结局',
    });
    expect(response).toEqual({
      contentItems: [{ type: 'inputText', text: '{"observedEvents":["agent.started","tool.completed","agent.completed"]}' }],
      success: true,
    });
  });

  it('reports a failed spawn as both a failed tool call and a failed child Agent', async () => {
    const client = fakeClient();
    const manager = { withClient: vi.fn((_userId: string, operation: (value: typeof client) => unknown) => operation(client)) };
    const runtime = new CodexAgentRuntime(manager as never);
    const events: Array<{ type: string; payload: Record<string, unknown> }> = [];

    await runtime.startThread({
      userId: 'user-1', modelId: 'gpt-5.6-sol', reasoningEffort: 'high', baseInstructions: 'Director.',
      onCollaborationEvent: (event) => { events.push(event as never); },
    });
    client.emit('item/completed', {
      threadId: 'thread-1', turnId: 'turn-1', completedAtMs: Date.now(),
      item: {
        type: 'collabAgentToolCall', id: 'spawn-failed', tool: 'spawnAgent', status: 'failed',
        senderThreadId: 'thread-1', receiverThreadIds: [], prompt: '分析剧本节拍、冲突与反转',
        model: 'gpt-5.6-sol', reasoningEffort: 'low', agentsStates: {},
      },
    });
    await runtime.flushCollaborationEvents('user-1', 'thread-1');

    expect(events.map((event) => event.type)).toEqual(['agent.started', 'tool.failed', 'agent.failed']);
    expect(events[1]?.payload).toMatchObject({
      callId: 'spawn-failed', name: 'agent.spawn', message: expect.any(String),
    });
    expect(events[2]?.payload).toMatchObject({
      role: 'subagent', task: '分析剧本节拍、冲突与反转', error: expect.any(String),
    });
  });

  it('deletes durable child threads and their root when forgetting a Session tree', async () => {
    const client = fakeClient();
    const manager = { withClient: vi.fn((_userId: string, operation: (value: typeof client) => unknown) => operation(client)) };
    const runtime = new CodexAgentRuntime(manager as never);
    const threadId = await runtime.startThread({
      userId: 'user-1', modelId: 'gpt-5.6-sol', reasoningEffort: 'high', baseInstructions: 'Director.',
    });
    client.emit('thread/started', {
      thread: {
        id: 'child-1', parentThreadId: threadId, preview: '只读检查剧本',
        agentNickname: '剧本检查', agentRole: 'reviewer',
      },
    });

    await runtime.forgetThreadTree('user-1', threadId);

    expect(client.request.mock.calls.filter(([method]) => method === 'thread/delete').map(([, params]) => params)).toEqual([
      { threadId: 'child-1' },
      { threadId: 'thread-1' },
    ]);
  });

  it('interrupts a silent turn after the first-activity deadline instead of waiting for an hour', async () => {
    vi.useFakeTimers();
    try {
      const client = fakeClient({ neverCompletes: true });
      const manager = { withClient: vi.fn((_userId: string, operation: (value: typeof client) => unknown) => operation(client)) };
      const runtime = new CodexAgentRuntime(manager as never);
      const threadId = await runtime.startThread({
        userId: 'user-1', modelId: 'deepseek-v4-flash', reasoningEffort: 'high', baseInstructions: 'Director.',
      });

      const pending = runtime.runTurn({
        userId: 'user-1', threadId, message: 'Start.', firstActivityTimeoutMs: 50, timeoutMs: 500,
      });
      const rejection = expect(pending).rejects.toMatchObject({ name: 'CodexTurnTimeoutError', kind: 'firstActivity' });
      await vi.advanceTimersByTimeAsync(51);

      await rejection;
      expect(client.request).toHaveBeenCalledWith('turn/interrupt', { threadId: 'thread-1', turnId: 'turn-1' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('interrupts the Director and every active native child while keeping canvas tools root-only', async () => {
    const client = fakeClient({ neverCompletes: true });
    const manager = { withClient: vi.fn((_userId: string, operation: (value: typeof client) => unknown) => operation(client)) };
    const runtime = new CodexAgentRuntime(manager as never);
    const threadId = await runtime.startThread({
      userId: 'user-1', modelId: 'deepseek-v4-flash', reasoningEffort: 'high', baseInstructions: 'Director.',
      dynamicTools: [{ type: 'namespace', name: 'canvas', description: 'Canvas tools', tools: [] }],
      toolHandler: vi.fn().mockResolvedValue({}),
    });
    const pending = runtime.runTurn({ userId: 'user-1', threadId, message: 'Start.', firstActivityTimeoutMs: 5_000, timeoutMs: 10_000 });
    await Promise.resolve();
    client.emit('thread/started', { thread: { id: 'child-1', parentThreadId: threadId, preview: '只读检查', agentNickname: '检查员', agentRole: 'reviewer' } });
    client.emit('turn/started', { threadId: 'child-1', turn: { id: 'child-turn-1', status: 'inProgress' } });

    await expect(client.callTool({
      threadId: 'child-1', turnId: 'child-turn-1', callId: 'write-1', namespace: 'canvas', tool: 'apply', arguments: {},
    })).rejects.toThrow('root Director');
    await expect(runtime.interrupt('user-1', threadId)).resolves.toBe(true);

    expect(client.request).toHaveBeenCalledWith('turn/interrupt', { threadId, turnId: 'turn-1' });
    expect(client.request).toHaveBeenCalledWith('turn/interrupt', { threadId: 'child-1', turnId: 'child-turn-1' });
    client.emit('turn/completed', { threadId, turn: { id: 'turn-1', status: 'interrupted', error: null } });
    await expect(pending).resolves.toMatchObject({ status: 'interrupted' });
  });
});
