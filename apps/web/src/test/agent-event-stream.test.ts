import { describe, expect, it, vi } from 'vitest';
import { openAgentEventStream, parseAgentEventStream } from '../lib/agent-events';

describe('parseAgentEventStream', () => {
  it('continues through artifact revalidation and receives subsequent production and canvas events', async () => {
    const events = ['production.artifact.revalidated', 'production.role.completed', 'canvas.operations'].map((type, index) => ({ seq: index + 1, type, payload: {}, createdAt: '2026-09-05T13:26:49.000Z' }));
    const response = new Response(events.map(event => `id: ${event.seq}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(''));
    const onEvent = vi.fn();
    await parseAgentEventStream(response, { onEvent, onGap: vi.fn() });
    expect(onEvent.mock.calls.map(call => call[0])).toEqual(events);
  });
  it('parses split fetch-SSE frames and reports sequence gaps', async () => {
    const encoder = new TextEncoder();
    const chunks = [
      'id: 1\nevent: session.status\ndata: {"seq":1,"type":"session.status",',
      '"payload":{"status":"RUNNING"},"createdAt":"2026-08-28T00:00:00.000Z"}\n\n',
      'event: gap\ndata: {"expected":2,"actual":4}\n\n',
    ];
    const response = new Response(new ReadableStream({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
        controller.close();
      },
    }));
    const onEvent = vi.fn();
    const onGap = vi.fn();

    await parseAgentEventStream(response, { onEvent, onGap });

    expect(onEvent).toHaveBeenCalledWith(expect.objectContaining({ seq: 1, type: 'session.status' }));
    expect(onGap).toHaveBeenCalledWith({ expected: 2, actual: 4 });
  });
});

describe('openAgentEventStream', () => {
  it('reports a real connection only after the SSE response is open', async () => {
    const encoder = new TextEncoder();
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode(': connected\n\n'));
        controller.close();
      },
    }))));
    const onOpen = vi.fn();

    try {
      await openAgentEventStream('session-1', 0, new AbortController().signal, {
        onOpen,
        onEvent: vi.fn(),
        onGap: vi.fn(),
      });
    } finally {
      vi.unstubAllGlobals();
    }

    expect(onOpen).toHaveBeenCalledOnce();
  });
});
