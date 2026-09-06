import { describe, expect, it, vi } from 'vitest';
import { CodexAgentRuntime, codexDynamicToolContent } from '../src/codex/codex-agent-runtime.js';

function fakeClient(options: {
  completionOnly?: boolean;
  neverCompletes?: boolean;
  visibleChannels?: boolean;
  tokenUsage?: boolean;
  persistedItems?: unknown[];
  persistedTurnsByThread?: Record<string, unknown[]>;
  deferCompactionTurnCompletion?: boolean;
} = {}) {
  let notification: ((method: string, params: unknown) => void) | undefined;
  let requestHandler: ((method: string, params: unknown) => Promise<unknown>) | undefined;
  const request = vi.fn(async (method: string, params?: unknown, _timeoutMs?: number) => {
    if (method === 'thread/start') return { thread: { id: 'thread-1' } };
    if (method === 'thread/resume') return { thread: { id: 'thread-1' } };
    if (method === 'thread/compact/start') {
      queueMicrotask(() => {
        notification?.('item/started', {
          threadId: 'thread-1', turnId: 'compact-turn-1',
          item: { type: 'contextCompaction', id: 'compact-1' },
        });
        notification?.('item/completed', {
          threadId: 'thread-1', turnId: 'compact-turn-1', completedAtMs: Date.now(),
          item: { type: 'contextCompaction', id: 'compact-1' },
        });
        if (!options.deferCompactionTurnCompletion) {
          notification?.('turn/completed', {
            threadId: 'thread-1', turn: { id: 'compact-turn-1', status: 'completed', error: null },
          });
        }
      });
      return {};
    }
    if (method === 'thread/items/list') return {
      data: (options.persistedItems ?? []).map((item) => ({ turnId: 'turn-1', item })),
      nextCursor: null,
      backwardsCursor: null,
    };
    if (method === 'thread/turns/list') {
      const threadId = (params as { threadId?: string } | undefined)?.threadId ?? '';
      return {
        data: options.persistedTurnsByThread?.[threadId] ?? [],
        nextCursor: null,
        backwardsCursor: null,
      };
    }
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
  it('resumes a durable thread and rebinds its current tool handler', async () => {
    const client = fakeClient();
    const manager = { withClient: vi.fn((_userId: string, operation: (value: typeof client) => unknown) => operation(client)) };
    const runtime = new CodexAgentRuntime(manager as never);
    const toolHandler = vi.fn().mockResolvedValue({ revision: 8 });
    const profile = {
      type: 'responses' as const,
      id: 'provider-1',
      name: 'DeepSeek',
      baseUrl: 'https://api.deepseek.com',
      apiKey: 'secret',
      models: [{ id: 'deepseek-v4-pro', displayName: 'DeepSeek V4 Pro', efforts: ['low', 'high'] }],
    };

    const threadId = await runtime.resumeThread({
      userId: 'user-1', threadId: 'thread-1', modelId: 'deepseek-v4-pro', reasoningEffort: 'high',
      baseInstructions: 'Director.', runtimeProfile: profile, toolHandler,
    });
    const response = await client.callTool({
      threadId, turnId: 'turn-2', callId: 'inspect-2', namespace: 'canvas', tool: 'inspect', arguments: {},
    });

    expect(manager.withClient).toHaveBeenCalledWith('user-1', expect.any(Function), profile);
    expect(client.request).toHaveBeenCalledWith('thread/resume', expect.objectContaining({
      threadId: 'thread-1', model: 'deepseek-v4-pro', modelProvider: 'uvb_text',
      approvalPolicy: 'never', sandbox: 'read-only', excludeTurns: true,
    }), 30_000);
    expect(response).toEqual({ contentItems: [{ type: 'inputText', text: '{"revision":8}' }], success: true });
  });

  it('waits for native context compaction and reports it as visible progress', async () => {
    const client = fakeClient();
    const manager = { withClient: vi.fn((_userId: string, operation: (value: typeof client) => unknown) => operation(client)) };
    const runtime = new CodexAgentRuntime(manager as never);
    const events: Array<{ type: string; payload: Record<string, unknown> }> = [];
    const threadId = await runtime.startThread({
      userId: 'user-1', modelId: 'gpt-5.6-sol', reasoningEffort: 'high', baseInstructions: 'Director.',
      onCollaborationEvent: (event) => { events.push(event as never); },
    });

    await runtime.compactThread('user-1', threadId);
    await runtime.flushCollaborationEvents('user-1', threadId);

    expect(client.request).toHaveBeenCalledWith('thread/compact/start', { threadId }, 30_000);
    expect(events).toContainEqual({
      type: 'agent.progress',
      payload: { role: 'director', state: 'context_compacted', message: '上下文已压缩，继续执行' },
    });
  });

  it('does not start the next turn before the native compaction turn completes', async () => {
    const client = fakeClient({ deferCompactionTurnCompletion: true });
    const manager = { withClient: vi.fn((_userId: string, operation: (value: typeof client) => unknown) => operation(client)) };
    const runtime = new CodexAgentRuntime(manager as never);
    const threadId = await runtime.startThread({
      userId: 'user-1', modelId: 'gpt-5.6-sol', reasoningEffort: 'high', baseInstructions: 'Director.',
    });
    let settled = false;

    const compaction = runtime.compactThread('user-1', threadId).then(() => { settled = true; });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(settled).toBe(false);
    client.emit('turn/completed', {
      threadId, turn: { id: 'compact-turn-1', status: 'completed', error: null },
    });
    await compaction;
  });

  it('accepts an authoritative compacted item followed by idle without a redundant turn completion', async () => {
    const client = fakeClient({ deferCompactionTurnCompletion: true });
    const runtime = new CodexAgentRuntime({ withClient: (_u: string, op: (c: typeof client) => unknown) => op(client) } as never);
    await runtime.startThread({ userId: 'u', modelId: 'gpt-6-astra', reasoningEffort: 'high', baseInstructions: 'Director.' });
    const completed = runtime.compactThread('u', 'thread-1');
    await new Promise(resolve => setTimeout(resolve, 0));
    client.emit('thread/status/changed', { threadId: 'thread-1', status: { type: 'idle' } });
    await completed;
  });

  it('propagates a terminal compaction error immediately instead of waiting for the timeout', async () => {
    const client = fakeClient({ deferCompactionTurnCompletion: true });
    const runtime = new CodexAgentRuntime({ withClient: (_u: string, op: (c: typeof client) => unknown) => op(client) } as never);
    await runtime.startThread({ userId: 'u', modelId: 'gpt-6-astra', reasoningEffort: 'high', baseInstructions: 'Director.' });
    const completed = runtime.compactThread('u', 'thread-1');
    const rejected = expect(completed).rejects.toThrow('provider unavailable');
    client.emit('error', { threadId: 'thread-1', willRetry: false, error: { message: 'provider unavailable' } });
    await rejected;
  });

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
      developerInstructions: expect.stringContaining('first line starts with [UVB_ASSIGNMENT:'),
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

  it('returns the original tool validation error to Codex instead of a generic RPC failure', async () => {
    const client = fakeClient();
    const manager = { withClient: vi.fn((_userId: string, operation: (value: typeof client) => unknown) => operation(client)) };
    const runtime = new CodexAgentRuntime(manager as never);
    const threadId = await runtime.startThread({
      userId: 'user-1', modelId: 'gpt-5.6-sol', reasoningEffort: 'high', baseInstructions: 'Director.',
      dynamicTools: [{ type: 'namespace', name: 'canvas', description: 'Canvas tools', tools: [] }],
      toolHandler: vi.fn().mockRejectedValue(Object.assign(
        new Error('canvas.apply 参数错误：node.update 必须提交完整节点'),
        { code: 'AGENT_TOOL_INPUT_INVALID' },
      )),
    });

    const response = await client.callTool({
      threadId, turnId: 'turn-1', callId: 'invalid-update', namespace: 'canvas', tool: 'apply', arguments: {},
    });

    expect(response).toEqual({
      contentItems: [{
        type: 'inputText',
        text: JSON.stringify({
          error: {
            code: 'AGENT_TOOL_INPUT_INVALID',
            message: 'canvas.apply 参数错误：node.update 必须提交完整节点',
          },
        }),
      }],
      success: false,
    });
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

  it('interrupts a production leaf that tries to call a collaboration tool', async () => {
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
        id: 'child-production-1', parentThreadId: 'thread-1',
        preview: '[UVB_ASSIGNMENT:assignment-1]\n你是剧本编辑。',
        agentNickname: '剧本编辑', agentRole: 'worker',
      },
    });
    client.emit('turn/started', {
      threadId: 'child-production-1', turn: { id: 'child-turn-1', status: 'inProgress' },
    });
    client.emit('item/started', {
      threadId: 'child-production-1', turnId: 'child-turn-1',
      item: {
        type: 'collabAgentToolCall', id: 'leaf-wait-1', tool: 'wait', status: 'inProgress',
        senderThreadId: 'child-production-1', receiverThreadIds: [], prompt: null,
        model: null, reasoningEffort: null, agentsStates: {},
      },
    });
    client.emit('item/completed', {
      threadId: 'child-production-1', turnId: 'child-turn-1', completedAtMs: Date.now(),
      item: {
        type: 'collabAgentToolCall', id: 'leaf-wait-1', tool: 'wait', status: 'interrupted',
        senderThreadId: 'child-production-1', receiverThreadIds: [], prompt: null,
        model: null, reasoningEffort: null, agentsStates: {},
      },
    });
    await runtime.flushCollaborationEvents('user-1', 'thread-1');

    expect(client.request).toHaveBeenCalledWith('turn/interrupt', {
      threadId: 'child-production-1', turnId: 'child-turn-1',
    });
    expect(events.map((event) => event.type)).toEqual([
      'agent.started', 'agent.progress', 'tool.failed', 'agent.failed',
    ]);
    expect(events[2]?.payload).toMatchObject({
      code: 'PRODUCTION_LEAF_COLLABORATION_FORBIDDEN', name: 'agent.wait', role: 'subagent',
    });
    expect(events[3]?.payload).toMatchObject({
      agentId: 'child-production-1', error: expect.stringContaining('PRODUCTION_LEAF_COLLABORATION_FORBIDDEN'),
    });
  });

  it('gives an app-owned production leaf scoped-tool instructions and blocks root-level collaboration', async () => {
    const client = fakeClient();
    const manager = { withClient: vi.fn((_userId: string, operation: (value: typeof client) => unknown) => operation(client)) };
    const runtime = new CodexAgentRuntime(manager as never);
    const events: Array<{ type: string; payload: Record<string, unknown> }> = [];

    const threadId = await runtime.startThread({
      userId: 'user-1', modelId: 'deepseek-v4-flash', reasoningEffort: 'low', baseInstructions: 'Story worker.',
      threadMode: 'production-leaf', onCollaborationEvent: (event) => { events.push(event as never); },
    });
    client.emit('turn/started', { threadId, turn: { id: 'leaf-turn-1', status: 'inProgress' } });
    client.emit('item/started', {
      threadId, turnId: 'leaf-turn-1',
      item: {
        type: 'collabAgentToolCall', id: 'leaf-root-wait', tool: 'wait', status: 'inProgress',
        senderThreadId: threadId, receiverThreadIds: [], prompt: null,
        model: null, reasoningEffort: null, agentsStates: {},
      },
    });
    await runtime.flushCollaborationEvents('user-1', threadId);

    expect(client.request).toHaveBeenNthCalledWith(1, 'thread/start', expect.objectContaining({
      developerInstructions: expect.stringContaining('Use only the explicitly supplied specialist dynamic tools'),
    }), 30_000);
    expect(client.request).toHaveBeenCalledWith('turn/interrupt', { threadId, turnId: 'leaf-turn-1' });
    expect(events).toContainEqual(expect.objectContaining({
      type: 'tool.failed',
      payload: expect.objectContaining({ code: 'PRODUCTION_LEAF_COLLABORATION_FORBIDDEN', name: 'agent.wait' }),
    }));
  });

  it('blocks native collaboration from an application-orchestrated production Director', async () => {
    const client = fakeClient();
    const manager = { withClient: vi.fn((_userId: string, operation: (value: typeof client) => unknown) => operation(client)) };
    const runtime = new CodexAgentRuntime(manager as never);

    const threadId = await runtime.startThread({
      userId: 'user-1', modelId: 'deepseek-v4-flash', reasoningEffort: 'high', baseInstructions: 'Director.',
      threadMode: 'production-director',
    });
    client.emit('turn/started', { threadId, turn: { id: 'director-turn-1', status: 'inProgress' } });
    client.emit('item/started', {
      threadId, turnId: 'director-turn-1',
      item: {
        type: 'collabAgentToolCall', id: 'director-spawn', tool: 'spawnAgent', status: 'inProgress',
        senderThreadId: threadId, receiverThreadIds: [], prompt: 'Bypass app orchestration',
        model: null, reasoningEffort: null, agentsStates: {},
      },
    });

    expect(client.request).toHaveBeenNthCalledWith(1, 'thread/start', expect.objectContaining({
      developerInstructions: expect.stringContaining('Do not call native collaboration tools'),
    }), 30_000);
    expect(client.request).toHaveBeenCalledWith('turn/interrupt', { threadId, turnId: 'director-turn-1' });
  });

  it('restores a completed native subagent from durable thread items before story approval', async () => {
    const client = fakeClient({
      persistedItems: [
        { type: 'subAgentActivity', id: 'activity-started', kind: 'started', agentThreadId: 'child-1', agentPath: '/root/script_analysis' },
        { type: 'subAgentActivity', id: 'activity-completed', kind: 'completed', agentThreadId: 'child-1', agentPath: '/root/script_analysis' },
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
    expect(events.map((event) => event.type)).toEqual(['agent.started', 'agent.progress', 'agent.completed']);
    expect(events[2]?.payload).toMatchObject({
      agentId: 'child-1', task: '/root/script_analysis',
    });
    expect(response).toEqual({
      contentItems: [{ type: 'inputText', text: '{"observedEvents":["agent.started","agent.progress","agent.completed"]}' }],
      success: true,
    });
  });

  it('restores a completed native asset reviewer before an MV canvas write', async () => {
    const client = fakeClient({
      persistedItems: [
        { type: 'subAgentActivity', id: 'asset-review-started', kind: 'started', agentThreadId: 'child-asset-review', agentPath: '/root/mv_asset_gate_refresh' },
        { type: 'subAgentActivity', id: 'asset-review-completed', kind: 'completed', agentThreadId: 'child-asset-review', agentPath: '/root/mv_asset_gate_refresh' },
      ],
      persistedTurnsByThread: {
        'child-asset-review': [{
          id: 'child-turn-1', status: 'completed', error: null, startedAt: 1_788_433_619, completedAt: 1_788_433_631,
          durationMs: 11_986, itemsView: 'full',
          items: [{ type: 'agentMessage', id: 'child-answer-1', text: '资产审查通过；无需新增道具。', phase: 'final_answer', memoryCitation: null, delivery: null }],
        }],
      },
    });
    const manager = { withClient: vi.fn((_userId: string, operation: (value: typeof client) => unknown) => operation(client)) };
    const runtime = new CodexAgentRuntime(manager as never);
    const events: Array<{ type: string; payload: Record<string, unknown> }> = [];
    const toolHandler = vi.fn(async () => ({ observedEvents: events.map((event) => event.type) }));
    const threadId = await runtime.startThread({
      userId: 'user-1', modelId: 'gpt-5.6-sol', reasoningEffort: 'high', baseInstructions: 'Director.',
      dynamicTools: [{ type: 'namespace', name: 'canvas', description: 'Canvas tools', tools: [] }],
      toolHandler,
      onCollaborationEvent: (event) => { events.push(event as never); },
    });

    const response = await client.callTool({
      threadId, turnId: 'turn-1', callId: 'create-shot-1', namespace: 'canvas', tool: 'create', arguments: {},
    });

    expect(client.request).toHaveBeenCalledWith('thread/items/list', {
      threadId, cursor: null, limit: 100, sortDirection: 'asc',
    }, 10_000);
    expect(events.map((event) => event.type)).toEqual(['agent.started', 'agent.progress', 'agent.completed']);
    expect(events[2]?.payload).toMatchObject({
      agentId: 'child-asset-review', task: '/root/mv_asset_gate_refresh',
      output: '资产审查通过；无需新增道具。', durationMs: 11_986,
    });
    expect(client.request).toHaveBeenCalledWith('thread/turns/list', {
      threadId: 'child-asset-review', cursor: null, limit: 1, sortDirection: 'desc', itemsView: 'full',
    }, 10_000);
    expect(response).toEqual({
      contentItems: [{ type: 'inputText', text: '{"observedEvents":["agent.started","agent.progress","agent.completed"]}' }],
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

  it('detaches handlers from a durable thread tree without deleting its rollout', async () => {
    const client = fakeClient();
    const manager = { withClient: vi.fn((_userId: string, operation: (value: typeof client) => unknown) => operation(client)) };
    const runtime = new CodexAgentRuntime(manager as never);
    const threadId = await runtime.startThread({
      userId: 'user-1', modelId: 'gpt-5.6-sol', reasoningEffort: 'high', baseInstructions: 'Director.',
      dynamicTools: [{ type: 'namespace', name: 'canvas', description: 'Canvas tools', tools: [] }],
      toolHandler: vi.fn().mockResolvedValue({}),
    });
    client.emit('thread/started', {
      thread: { id: 'child-1', parentThreadId: threadId, preview: '只读检查', agentNickname: '检查员', agentRole: 'reviewer' },
    });

    await runtime.detachThreadTree('user-1', threadId);

    expect(client.request.mock.calls.filter(([method]) => method === 'thread/unsubscribe').map(([, params]) => params)).toEqual([
      { threadId: 'child-1' },
      { threadId: 'thread-1' },
    ]);
    expect(client.request.mock.calls.some(([method]) => method === 'thread/delete')).toBe(false);
    await expect(client.callTool({
      threadId, turnId: 'turn-2', callId: 'late-write', namespace: 'canvas', tool: 'apply', arguments: {},
    })).rejects.toThrow('root Director');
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

  it('interrupts a turn whose start response arrives after its owning session was stopped', async () => {
    const client = fakeClient({ neverCompletes: true });
    const runtime = new CodexAgentRuntime({ withClient: (_user: string, operation: (value: typeof client) => unknown) => operation(client) } as never);
    const threadId = await runtime.startThread({ userId: 'u', modelId: 'model', reasoningEffort: 'high', baseInstructions: 'Specialist.' });
    const original = client.request.getMockImplementation()!;
    let started!: () => void;
    client.request.mockImplementation(async (method, params, timeout) => {
      if (method === 'turn/start') return new Promise(resolve => { started = () => resolve({ turn: { id: 'late-start' } }); });
      if (method === 'turn/interrupt') {
        client.emit('turn/completed', { threadId, turn: { id: 'late-start', status: 'interrupted', error: null } });
        return {};
      }
      return original(method, params, timeout);
    });
    const abort = new AbortController();
    const pending = runtime.runTurn({ userId: 'u', threadId, message: 'Work.', signal: abort.signal });
    await vi.waitFor(() => expect(started).toBeDefined());
    abort.abort();
    started();
    await expect(pending).resolves.toMatchObject({ status: 'interrupted' });
    expect(client.request).toHaveBeenCalledWith('turn/interrupt', { threadId, turnId: 'late-start' });
    const calls = client.request.mock.calls.length;
    await expect(runtime.runTurn({ userId: 'u', threadId, message: 'Do not start.', signal: abort.signal })).rejects.toMatchObject({ name: 'AbortError' });
    expect(client.request).toHaveBeenCalledTimes(calls);
  });

  it('keeps an active turn running when the total deadline is disabled', async () => {
    vi.useFakeTimers();
    try {
      const client = fakeClient({ neverCompletes: true });
      const manager = { withClient: vi.fn((_userId: string, operation: (value: typeof client) => unknown) => operation(client)) };
      const runtime = new CodexAgentRuntime(manager as never);
      const threadId = await runtime.startThread({
        userId: 'user-1', modelId: 'deepseek-v4-flash', reasoningEffort: 'high', baseInstructions: 'Director.',
      });

      const pending = runtime.runTurn({
        userId: 'user-1', threadId, message: 'Start.', firstActivityTimeoutMs: 50, timeoutMs: null,
      });
      let settled = false;
      void pending.then(() => { settled = true; }, () => { settled = true; });
      await Promise.resolve();
      client.emit('item/agentMessage/delta', {
        threadId, turnId: 'turn-1', itemId: 'item-1', delta: '仍在执行。',
      });

      await vi.advanceTimersByTimeAsync(15 * 60_000 + 1);

      expect(settled).toBe(false);
      expect(client.request).not.toHaveBeenCalledWith('turn/interrupt', { threadId, turnId: 'turn-1' });
      client.emit('turn/completed', {
        threadId, turn: { id: 'turn-1', status: 'completed', error: null },
      });
      await expect(pending).resolves.toMatchObject({ status: 'completed' });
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
