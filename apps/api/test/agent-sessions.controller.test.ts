import { describe, expect, it, vi } from 'vitest';
import { AgentSessionsController, formatAgentSseEvent } from '../src/agent-sessions/agent-sessions.controller.js';

describe('formatAgentSseEvent', () => {
  it('lists canvas-bound conversation history for the authenticated owner', async () => {
    const sessions = { list: vi.fn().mockResolvedValue([{ id: 'session-1', title: '三幕预告片' }]) };
    const controller = new AgentSessionsController(sessions as never);

    await expect(controller.listForCanvas({ id: 'user-1' } as never, 'project-1', 'canvas-1')).resolves.toEqual([{ id: 'session-1', title: '三幕预告片' }]);
    expect(sessions.list).toHaveBeenCalledWith('user-1', 'project-1', 'canvas-1');
  });

  it('includes sequence, event type, and the complete event payload for fetch streaming', () => {
    const event = { seq: 7, type: 'canvas.operations' as const, payload: { revision: 3 }, createdAt: '2026-08-28T00:00:00.000Z' };
    expect(formatAgentSseEvent(event)).toBe(`id: 7\nevent: canvas.operations\ndata: ${JSON.stringify(event)}\n\n`);
  });

  it('forwards an alignment answer using the authenticated user and bound session', async () => {
    const sessions = { answer: vi.fn().mockResolvedValue(undefined) };
    const controller = new AgentSessionsController(sessions as never);
    const input = { questionId: 'question-1', kind: 'text' as const, text: '我想拆成 8 个镜头' };

    await controller.answer({ id: 'user-1' } as never, 'session-1', input);

    expect(sessions.answer).toHaveBeenCalledWith('user-1', 'session-1', input);
  });
});
