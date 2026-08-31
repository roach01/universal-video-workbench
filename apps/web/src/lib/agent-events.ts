import { agentEventSchema, type AgentEventDto } from '@uvb/contracts';
import { apiFetch } from './api';

export type AgentEventStreamState = 'idle' | 'connecting' | 'connected' | 'reconnecting' | 'closed';

export interface AgentEventStreamHandlers {
  onOpen?: () => void;
  onEvent: (event: AgentEventDto) => void;
  onGap: (gap: { expected: number; actual: number }) => void;
}

export async function openAgentEventStream(
  sessionId: string,
  after: number,
  signal: AbortSignal,
  handlers: AgentEventStreamHandlers,
): Promise<void> {
  const response = await apiFetch(`agent-sessions/${encodeURIComponent(sessionId)}/events?after=${after}`, {
    method: 'GET',
    headers: { Accept: 'text/event-stream' },
    signal,
  });
  handlers.onOpen?.();
  await parseAgentEventStream(response, handlers);
}

export async function parseAgentEventStream(response: Response, handlers: AgentEventStreamHandlers): Promise<void> {
  if (!response.body) throw new Error('Agent 事件流没有响应内容');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const consume = (frame: string) => {
    let eventType = 'message';
    const data: string[] = [];
    for (const line of frame.replaceAll('\r\n', '\n').split('\n')) {
      if (line.startsWith(':')) continue;
      const colon = line.indexOf(':');
      const field = colon < 0 ? line : line.slice(0, colon);
      const value = colon < 0 ? '' : line.slice(colon + 1).replace(/^ /, '');
      if (field === 'event') eventType = value;
      if (field === 'data') data.push(value);
    }
    if (!data.length) return;
    const parsed = JSON.parse(data.join('\n')) as unknown;
    if (eventType === 'gap') {
      const gap = parsed as { expected?: unknown; actual?: unknown };
      if (typeof gap.expected === 'number' && typeof gap.actual === 'number') handlers.onGap({ expected: gap.expected, actual: gap.actual });
      return;
    }
    handlers.onEvent(agentEventSchema.parse(parsed));
  };
  while (true) {
    const chunk = await reader.read();
    buffer += decoder.decode(chunk.value, { stream: !chunk.done });
    let boundary = buffer.search(/\r?\n\r?\n/);
    while (boundary >= 0) {
      const match = buffer.slice(boundary).match(/^\r?\n\r?\n/)!;
      consume(buffer.slice(0, boundary));
      buffer = buffer.slice(boundary + match[0].length);
      boundary = buffer.search(/\r?\n\r?\n/);
    }
    if (chunk.done) break;
  }
  if (buffer.trim()) consume(buffer);
}
