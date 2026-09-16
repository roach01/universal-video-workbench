import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CanvasAgentEventDto } from '@uvb/contracts';
import CanvasAgentTimeline, { agentActivityGroups, agentTimelineEntries } from '../components/CanvasAgentTimeline';

const event = (id: number, type: string, data: Record<string, unknown>): CanvasAgentEventDto => ({ id, type, data, threadId: 'root', createdAt: '2026-09-15T12:00:00Z' });
const props = { threads: [{ id: 'root', parentThreadId: null, name: '主智能体', status: 'RUNNING' }], threadId: null, nodes: [], onOpenThread: vi.fn() };
afterEach(cleanup);

describe('Agent execution timeline', () => {
  it('keeps the same expanded tool card when its running call completes', () => {
    const started = event(1, 'tool.started', { callId: 'read', tool: 'canvas_inspect', arguments: { nodeIds: ['reference'] } });
    const { container, rerender } = render(<CanvasAgentTimeline {...props} events={[started]} />);
    const group = container.querySelector<HTMLDetailsElement>('.canvas-agent-activity')!;
    const card = container.querySelector<HTMLDetailsElement>('.canvas-agent-tool')!;
    group.open = true;
    card.open = true;
    expect(card).toHaveTextContent('执行中');
    const completed = event(2, 'tool.completed', { callId: 'read', tool: 'canvas_inspect', success: true, durationMs: 50, output: [{ type: 'text', text: '{"name":"参考图"}' }] });
    rerender(<CanvasAgentTimeline {...props} events={[started, completed]} />);
    expect(container.querySelector('.canvas-agent-activity')).toBe(group);
    expect(group.open).toBe(true);
    expect(container.querySelector('.canvas-agent-tool')).toBe(card);
    expect(card.open).toBe(true);
    expect(card).toHaveTextContent('reference');
    expect(card).toHaveTextContent('参考图');
    expect(card).not.toHaveTextContent('执行中');
  });
  it('shows tool failures and their actual error details', () => {
    const { container } = render(<CanvasAgentTimeline {...props} events={[event(1, 'tool.completed', { callId: 'write', tool: 'canvas_apply', success: false, message: '提示词已被修改', details: { path: ['config', 'prompt'] } })]} />);
    expect(screen.getByText('1 项 · 1 项失败')).toBeVisible();
    fireEvent.click(container.querySelector('.canvas-agent-activity > summary')!);
    fireEvent.click(container.querySelector('.canvas-agent-tool > summary')!);
    expect(screen.getByRole('alert')).toHaveTextContent('提示词已被修改');
    expect(screen.getByText(/"config"/)).toHaveTextContent('prompt');
  });
  it('merges a child task snapshot with its notification and displays named references', () => {
    const task = { itemId: 'task', text: '设计三个构图方案' };
    const entries = agentTimelineEntries([event(1, 'thread.task', task), event(2, 'thread.task', task), event(3, 'user.message', { text: '参考 {{node:reference}}', references: [{ nodeId: 'reference', name: '参考图' }] })]);
    expect(entries).toHaveLength(2);
    expect(entries[1]?.text).toBe('参考 @参考图');
  });
  it('groups consecutive calls by AI stage names while preserving messages and historical calls', () => {
    const stage = { id: 'turn:0', name: '调研歌曲' };
    const entries = agentActivityGroups(agentTimelineEntries([
      event(1, 'tool.started', { callId: 'search', tool: 'music_search', stage }),
      event(2, 'tool.completed', { callId: 'search', tool: 'music_search', success: true }),
      event(3, 'tool.started', { callId: 'lyrics', tool: 'music_lyrics', stage }),
      event(4, 'tool.started', { callId: 'write', tool: 'canvas_apply', stage: { id: 'turn:1', name: '写入内容' } }),
      event(5, 'message', { itemId: 'reply', text: '已完成 **三个方案**。' }),
      event(6, 'tool.started', { callId: 'old', tool: 'canvas_inspect' }),
      event(7, 'tool.started', { callId: 'old2', tool: 'canvas_inspect_asset' }),
    ]));
    expect(entries).toHaveLength(4);
    expect(entries[0]).toMatchObject({ type: 'activity', name: '调研歌曲', entries: [{ complete: true }, { data: { tool: 'music_lyrics' } }] });
    expect(entries[1]).toMatchObject({ type: 'activity', name: '写入内容' });
    expect(entries[2]).toMatchObject({ type: 'message' });
    expect(entries[3]).toMatchObject({ type: 'activity', name: '读取画布与素材', entries: [{}, {}] });
  });
  it('keeps groups collapsed initially and marks an unfinished call as interrupted after stopping', () => {
    const { container } = render(<CanvasAgentTimeline {...props} threads={[{ ...props.threads[0]!, status: 'STOPPED' }]} events={[event(1, 'tool.started', { tool: 'canvas_apply', callId: 'stopped' })]} />);
    expect(container.querySelector('details')).not.toHaveAttribute('open');
    expect(screen.getByText('1 项 · 已中断')).toBeVisible();
  });
  it('shows native collaboration progress inline without hiding it in a tool group', () => {
    const started = event(1, 'collaboration', { itemId: 'spawn', tool: 'spawnAgent', status: 'inProgress' });
    const { container, rerender } = render(<CanvasAgentTimeline {...props} events={[started]} />);
    const group = container.querySelector('.canvas-agent-collaboration')!;
    expect(container.querySelector('.canvas-agent-activity')).toBeNull();
    expect(group.querySelector('.spin')).not.toBeNull();
    rerender(<CanvasAgentTimeline {...props} events={[started, event(2, 'collaboration', { itemId: 'spawn', status: 'failed' })]} />);
    expect(container.querySelector('.canvas-agent-collaboration')).toBe(group);
    expect(screen.getByText('失败')).toBeVisible();
    expect(group.querySelector('.spin')).toBeNull();
    rerender(<CanvasAgentTimeline {...props} events={[started, event(2, 'collaboration', { itemId: 'spawn', status: 'interrupted' })]} />);
    expect(screen.getByText('已中断')).toBeVisible();
  });
  it('places a collaborator between the messages that used it and opens its execution details', () => {
    const child = { id: 'child', parentThreadId: 'root', name: '分镜设计', status: 'RUNNING' };
    const events = [event(1, 'message', { itemId: 'before', text: '开始分工' }), event(2, 'collaboration', { itemId: 'spawn', tool: 'spawnAgent', receiverThreadIds: ['child'] }), event(3, 'message', { itemId: 'after', text: '继续整理' })];
    const { container, rerender } = render(<CanvasAgentTimeline {...props} events={events} threads={[...props.threads, child]} />);
    const card = screen.getByRole('button', { name: /分镜设计/ });
    expect(card).toHaveTextContent('工作中');
    expect(container.children[1]).toContainElement(card);
    fireEvent.click(card);
    expect(props.onOpenThread).toHaveBeenCalledWith('child');
    rerender(<CanvasAgentTimeline {...props} events={events} threads={[...props.threads, { ...child, status: 'DONE' }]} />);
    expect(card).toHaveTextContent('完成');
  });
});
