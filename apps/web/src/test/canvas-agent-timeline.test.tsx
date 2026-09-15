import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CanvasAgentEventDto } from '@uvb/contracts';
import CanvasAgentTimeline, { agentTimelineEntries } from '../components/CanvasAgentTimeline';

const event = (id: number, type: string, data: Record<string, unknown>): CanvasAgentEventDto => ({ id, type, data, threadId: 'root', createdAt: '2026-09-15T12:00:00Z' });
const props = { threads: [{ id: 'root', parentThreadId: null, name: '主智能体', status: 'RUNNING' }], threadId: null, nodes: [], onOpenThread: vi.fn() };
afterEach(cleanup);

describe('Agent execution timeline', () => {
  it('keeps the same expanded tool card when its running call completes', () => {
    const started = event(1, 'tool.started', { callId: 'read', tool: 'canvas_inspect', arguments: { nodeIds: ['reference'] } });
    const { container, rerender } = render(<CanvasAgentTimeline {...props} events={[started]} />);
    const card = container.querySelector('details')!;
    card.open = true;
    expect(card).toHaveTextContent('执行中');
    const completed = event(2, 'tool.completed', { callId: 'read', tool: 'canvas_inspect', success: true, durationMs: 50, output: [{ type: 'text', text: '{"name":"参考图"}' }] });
    rerender(<CanvasAgentTimeline {...props} events={[started, completed]} />);
    expect(container.querySelector('details')).toBe(card);
    expect(card.open).toBe(true);
    expect(card).toHaveTextContent('reference');
    expect(card).toHaveTextContent('参考图');
    expect(card).not.toHaveTextContent('执行中');
  });
  it('shows tool failures and their actual error details', () => {
    render(<CanvasAgentTimeline {...props} events={[event(1, 'tool.completed', { callId: 'write', tool: 'canvas_apply', success: false, message: '提示词已被修改', details: { path: ['config', 'prompt'] } })]} />);
    expect(screen.getByRole('alert')).toHaveTextContent('提示词已被修改');
    expect(screen.getByText(/"config"/)).toHaveTextContent('prompt');
  });
  it('merges a child task snapshot with its notification and displays named references', () => {
    const task = { itemId: 'task', text: '设计三个构图方案' };
    const entries = agentTimelineEntries([event(1, 'thread.task', task), event(2, 'thread.task', task), event(3, 'user.message', { text: '参考 {{node:reference}}', references: [{ nodeId: 'reference', name: '参考图' }] })]);
    expect(entries).toHaveLength(2);
    expect(entries[1]?.text).toBe('参考 @参考图');
  });
});
