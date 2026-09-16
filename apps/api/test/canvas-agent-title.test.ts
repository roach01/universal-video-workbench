import { describe, expect, it, vi } from 'vitest';
import type { CodexAppServerClient } from '../src/codex/codex-app-server.client.js';
import { generateCanvasAgentTitle } from '../src/canvas-agent/canvas-agent-title.js';

function harness(reply = '{"title":"歌曲故事与分镜"}', status = 'completed') {
  const listeners = new Set<(method: string, params: unknown) => void>();
  const close = new Set<(error: Error) => void>();
  const emit = (method: string, params: unknown) => listeners.forEach(listener => listener(method, params));
  const request = vi.fn(async (method: string, params: any) => {
    if (method === 'thread/start') return { thread: { id: 'naming' } };
    if (method === 'turn/start') {
      emit('item/completed', { threadId: 'main', item: { type: 'agentMessage', text: '{"title":"不能用其他线程的内容"}' } });
      emit('turn/started', { threadId: 'naming', turn: { id: 'title-turn' } });
      emit('item/completed', { threadId: 'naming', item: { type: 'agentMessage', text: reply } });
      if (status !== 'running') emit('turn/completed', { threadId: 'naming', turn: { id: 'title-turn', status } });
      return { turn: { id: 'title-turn' } };
    }
    return {};
  });
  const client = { request, onNotification: (listener: any) => { listeners.add(listener); return () => listeners.delete(listener); }, onClose: (listener: any) => { close.add(listener); return () => close.delete(listener); } } as unknown as CodexAppServerClient;
  return { client, request, listeners, close };
}

describe('model-generated canvas session titles', () => {
  it.each(['codex', 'deepseek'] as const)('uses %s in an isolated tool-free turn, including completion before the RPC response', async provider => {
    const test = harness();
    expect(await generateCanvasAgentTitle(test.client, { provider, modelId: 'selected-model', reasoningEffort: 'high' }, '按这首歌设计分镜', new AbortController().signal)).toBe('歌曲故事与分镜');
    expect(test.request).toHaveBeenCalledWith('thread/start', expect.objectContaining({ ephemeral: true, dynamicTools: [], model: 'selected-model', modelProvider: provider === 'codex' ? 'openai' : 'uvb_text' }));
    expect(test.request.mock.calls.find(([method]) => method === 'turn/start')?.[1].input[0].text).toBe('按这首歌设计分镜');
    expect(test.request.mock.calls.some(([method]) => method === 'turn/interrupt')).toBe(false);
    expect(test.listeners.size + test.close.size).toBe(0);
  });
  it.each([['invalid JSON', 'completed'], ['{"title":""}', 'completed'], ['{}', 'failed']])('rejects invalid or failed naming without leaking listeners', async (reply, status) => {
    const test = harness(reply, status);
    await expect(generateCanvasAgentTitle(test.client, { provider: 'codex', modelId: 'model', reasoningEffort: 'high' }, '问题', new AbortController().signal)).rejects.toThrow();
    expect(test.listeners.size + test.close.size).toBe(0);
    expect(test.request).toHaveBeenCalledWith('thread/unsubscribe', { threadId: 'naming' }, 5_000);
  });
  it('cancels an unfinished naming turn on shutdown and releases the thread', async () => {
    const test = harness('', 'running'), controller = new AbortController();
    const work = generateCanvasAgentTitle(test.client, { provider: 'codex', modelId: 'model', reasoningEffort: 'high' }, '问题', controller.signal);
    await vi.waitFor(() => expect(test.request.mock.calls.some(([method]) => method === 'turn/start')).toBe(true));
    controller.abort();
    await expect(work).rejects.toThrow('取消');
    expect(test.request).toHaveBeenCalledWith('turn/interrupt', { threadId: 'naming', turnId: 'title-turn' }, 5_000);
    expect(test.listeners.size + test.close.size).toBe(0);
  });
});
