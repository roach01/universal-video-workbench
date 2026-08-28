import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import AgentPanel, { availableAgentBrains } from '../components/AgentPanel';

afterEach(cleanup);

describe('AgentPanel', () => {
  it('shows canvas conversation history and can open a fresh conversation', () => {
    const now = '2026-08-28T00:00:00.000Z';
    const current = {
      id: 'session-2', projectId: 'project-1', title: '三幕预告片编排', status: 'SUCCEEDED' as const, prompt: '做一条预告片',
      startRevision: 1, finalRevision: 3, brainType: 'text' as const, textProviderConfigId: 'provider-1', lease: 1,
      modelId: 'deepseek-v4-pro', reasoningEffort: 'high' as const, warnings: [], errorCode: null, errorMessage: null,
      startedAt: now, finishedAt: now, undoneAt: null, createdAt: now, updatedAt: now,
    };
    const previous = { ...current, id: 'session-1', title: '素材盘点与分镜', createdAt: '2026-08-27T00:00:00.000Z' };
    const onSelectSession = vi.fn();
    const onNewConversation = vi.fn();

    render(<AgentPanel
      session={current}
      sessions={[current, previous]}
      events={[]}
      onSelectSession={onSelectSession}
      onNewConversation={onNewConversation}
      onStart={vi.fn()} onStop={vi.fn()} onMessage={vi.fn()} onAnswer={vi.fn()} onUndo={vi.fn()}
    />);

    expect(screen.getAllByText('三幕预告片编排')).toHaveLength(2);
    fireEvent.click(screen.getByLabelText('Agent 对话历史'));
    fireEvent.click(screen.getByText('素材盘点与分镜'));
    expect(onSelectSession).toHaveBeenCalledWith('session-1');
    fireEvent.click(screen.getByRole('button', { name: '新建 Agent 对话' }));
    expect(onNewConversation).toHaveBeenCalledOnce();
  });

  it('offers a DeepSeek Responses model as a brain without requiring Codex login', () => {
    const options = availableAgentBrains({
      codexConnected: false,
      textProviderConfigs: [{
        id: 'provider-1', name: 'DeepSeek', kind: 'deepseek', baseUrl: 'https://api.deepseek.com', apiKeyHint: '••••1234',
        models: [{ id: 'deepseek-chat', source: 'discovered' }, { id: 'deepseek-v4-pro', source: 'discovered' }],
        modelsFetchedAt: null, createdAt: '2026-08-28T00:00:00.000Z', updatedAt: '2026-08-28T00:00:00.000Z',
      }],
    });

    expect(options).toEqual([expect.objectContaining({
      label: 'DeepSeek / deepseek-v4-pro',
      brain: { type: 'text', textProviderConfigId: 'provider-1', modelId: 'deepseek-v4-pro', reasoningEffort: 'high' },
    })]);
  });

  it('shows child activity and keeps stop available during an active session', () => {
    const onStop = vi.fn();
    render(<AgentPanel
      session={{
        id: 'session-1', projectId: 'project-1', title: '预告片编排', status: 'PLANNING', prompt: '做一条预告片', startRevision: 1, finalRevision: null,
        brainType: 'codex', textProviderConfigId: null,
        lease: 1, modelId: 'codex', reasoningEffort: 'medium', warnings: [], errorCode: null, errorMessage: null,
        startedAt: '2026-08-28T00:00:00.000Z', finishedAt: null, undoneAt: null,
        createdAt: '2026-08-28T00:00:00.000Z', updatedAt: '2026-08-28T00:00:00.000Z',
      }}
      events={[{ seq: 2, type: 'agent.started', payload: { role: 'story' }, createdAt: '2026-08-28T00:00:01.000Z' }]}
      onStart={vi.fn()} onStop={onStop} onMessage={vi.fn()} onAnswer={vi.fn()} onUndo={vi.fn()}
    />);

    expect(screen.getByText('Story Planner')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '停止 Agent' }));
    expect(onStop).toHaveBeenCalledOnce();
  });

  it('opens a child Agent detail page with its invocation input and factual output', () => {
    const now = '2026-08-28T00:00:00.000Z';
    render(<AgentPanel
      session={{
        id: 'session-1', projectId: 'project-1', title: '预告片编排', status: 'PLANNING', prompt: '做一条预告片', startRevision: 1, finalRevision: null,
        brainType: 'text', textProviderConfigId: 'provider-1', lease: 1, modelId: 'deepseek-v4-pro', reasoningEffort: 'high',
        warnings: [], errorCode: null, errorMessage: null, startedAt: now, finishedAt: null, undoneAt: null,
        createdAt: now, updatedAt: now,
      }}
      events={[
        { seq: 2, type: 'agent.started', payload: {
          role: 'story', parentRole: 'orchestrator', task: '提炼叙事节拍和素材需求', modelId: 'deepseek-v4-pro', reasoningEffort: 'low',
          input: { request: '做一条预告片', canvasRevision: 1 },
        }, createdAt: now },
        { seq: 3, type: 'agent.text.delta', payload: { role: 'story', delta: '正在分析素材。' }, createdAt: now },
        { seq: 4, type: 'agent.completed', payload: {
          role: 'story', status: 'completed', durationMs: 1_240, outputFormat: 'json',
          output: {
            beats: [{ title: '开场', purpose: '建立高塔氛围', inputs: ['白1.png'] }],
            assetNeeds: ['高塔环境音'], constraints: ['30 秒以内'],
          },
        }, createdAt: now },
      ]}
      onStart={vi.fn()} onStop={vi.fn()} onMessage={vi.fn()} onAnswer={vi.fn()} onUndo={vi.fn()}
    />);

    fireEvent.click(screen.getByRole('button', { name: '查看 Story Planner 事实输出' }));

    expect(screen.getByRole('button', { name: '返回执行轨迹' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Story Planner' })).toBeInTheDocument();
    expect(screen.getByText('调用输入')).toBeInTheDocument();
    expect(screen.getByText('做一条预告片')).toBeInTheDocument();
    expect(screen.getByText('事实输出')).toBeInTheDocument();
    expect(screen.getByText('开场')).toBeInTheDocument();
    expect(screen.getByText('建立高塔氛围')).toBeInTheDocument();
    expect(screen.getByText('白1.png')).toBeInTheDocument();
  });

  it('opens an AI-created subagent by its dynamic id and shows the exact delegated prompt', () => {
    const now = '2026-08-28T00:00:00.000Z';
    render(<AgentPanel
      session={{
        id: 'session-1', projectId: 'project-1', title: '预告片编排', status: 'RUNNING', prompt: '做一条预告片', startRevision: 1, finalRevision: null,
        brainType: 'text', textProviderConfigId: 'provider-1', lease: 1, modelId: 'deepseek-v4-flash', reasoningEffort: 'high',
        warnings: [], errorCode: null, errorMessage: null, startedAt: now, finishedAt: null, undoneAt: null,
        createdAt: now, updatedAt: now,
      }}
      events={[
        { seq: 2, type: 'agent.started', payload: {
          role: 'subagent', agentId: 'child-1', name: '素材核查', parentRole: 'director',
          task: '检查现有素材能否支撑三幕结构', modelId: 'deepseek-v4-flash', reasoningEffort: 'low',
          input: { taskPrompt: '检查现有素材能否支撑三幕结构，并列出缺口。' },
        }, createdAt: now },
        { seq: 3, type: 'agent.text.delta', payload: { role: 'subagent', agentId: 'child-1', name: '素材核查', delta: '现有四张图片足够。' }, createdAt: now },
        { seq: 4, type: 'agent.completed', payload: {
          role: 'subagent', agentId: 'child-1', name: '素材核查', status: 'completed', outputFormat: 'markdown',
          output: '现有四张图片足够；缺少环境音。',
        }, createdAt: now },
      ]}
      onStart={vi.fn()} onStop={vi.fn()} onMessage={vi.fn()} onAnswer={vi.fn()} onUndo={vi.fn()}
    />);

    fireEvent.click(screen.getByRole('button', { name: '查看 素材核查 事实输出' }));

    expect(screen.getByRole('heading', { name: '素材核查' })).toBeInTheDocument();
    expect(screen.getByText('检查现有素材能否支撑三幕结构，并列出缺口。')).toBeInTheDocument();
    expect(screen.getByText(/缺少环境音/)).toBeInTheDocument();
  });

  it('renders Markdown, tool calls, and agent output in exact event order', () => {
    const now = '2026-08-28T00:00:00.000Z';
    render(<AgentPanel
      session={{
        id: 'session-1', projectId: 'project-1', title: '画布编排', status: 'RUNNING', prompt: '编排', startRevision: 1, finalRevision: null,
        brainType: 'text', textProviderConfigId: 'provider-1', lease: 1, modelId: 'deepseek-v4-pro', reasoningEffort: 'high',
        warnings: [], errorCode: null, errorMessage: null, startedAt: now, finishedAt: null, undoneAt: null, createdAt: now, updatedAt: now,
      }}
      events={[
        { seq: 1, type: 'agent.text.delta', payload: { role: 'director', delta: '## 开始' }, createdAt: now },
        { seq: 2, type: 'tool.started', payload: { name: 'canvas.inspect', callId: 'call-1' }, createdAt: now },
        { seq: 3, type: 'tool.completed', payload: { name: 'canvas.inspect', callId: 'call-1' }, createdAt: now },
        { seq: 4, type: 'agent.text.delta', payload: { role: 'director', delta: '完成 **节点**' }, createdAt: now },
      ]}
      onStart={vi.fn()} onStop={vi.fn()} onMessage={vi.fn()} onAnswer={vi.fn()} onUndo={vi.fn()}
    />);

    const first = screen.getByRole('heading', { name: '开始' });
    const tool = screen.getAllByText('canvas.inspect', { selector: 'code' })[0]!;
    const second = screen.getByText('节点', { selector: 'strong' });
    expect(first.compareDocumentPosition(tool) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(tool.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('keeps child text and tools out of the main flow and shows them in the child detail', () => {
    const now = '2026-08-28T00:00:00.000Z';
    render(<AgentPanel
      session={{
        id: 'session-1', projectId: 'project-1', title: '画布编排', status: 'RUNNING', prompt: '编排', startRevision: 1, finalRevision: null,
        brainType: 'text', textProviderConfigId: 'provider-1', lease: 1, modelId: 'deepseek-v4-pro', reasoningEffort: 'high',
        warnings: [], errorCode: null, errorMessage: null, startedAt: now, finishedAt: null, undoneAt: null, createdAt: now, updatedAt: now,
      }}
      events={[
        { seq: 1, type: 'agent.text.delta', payload: { role: 'director', channel: 'plan', delta: '先检查画布结构。' }, createdAt: now },
        { seq: 2, type: 'tool.started', payload: { role: 'director', name: 'canvas.inspect', callId: 'director-tool' }, createdAt: now },
        { seq: 3, type: 'agent.started', payload: {
          role: 'subagent', agentId: 'child-1', name: '素材核查', parentRole: 'director', task: '核查素材', input: { taskPrompt: '核查素材并列出缺口' },
        }, createdAt: now },
        { seq: 4, type: 'agent.progress', payload: { role: 'subagent', agentId: 'child-1', name: '素材核查', message: '正在逐项检查素材' }, createdAt: now },
        { seq: 5, type: 'tool.started', payload: { role: 'subagent', agentId: 'child-1', agentName: '素材核查', name: 'agent.list', callId: 'child-tool' }, createdAt: now },
        { seq: 6, type: 'agent.text.delta', payload: { role: 'subagent', agentId: 'child-1', name: '素材核查', channel: 'reasoning', delta: '四张图的风格一致。' }, createdAt: now },
        { seq: 7, type: 'tool.completed', payload: { role: 'subagent', agentId: 'child-1', agentName: '素材核查', name: 'agent.list', callId: 'child-tool' }, createdAt: now },
        { seq: 8, type: 'agent.completed', payload: { role: 'subagent', agentId: 'child-1', name: '素材核查', output: '素材足够。' }, createdAt: now },
      ]}
      onStart={vi.fn()} onStop={vi.fn()} onMessage={vi.fn()} onAnswer={vi.fn()} onUndo={vi.fn()}
    />);

    expect(screen.getByText('先检查画布结构。')).toBeInTheDocument();
    expect(screen.getByText('规划')).toBeInTheDocument();
    expect(screen.getByText('canvas.inspect', { selector: 'code' })).toBeInTheDocument();
    expect(screen.queryByText('四张图的风格一致。')).not.toBeInTheDocument();
    expect(screen.queryByText('agent.list', { selector: 'code' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '查看 素材核查 详情' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '查看 素材核查 事实输出' }));

    expect(screen.getByText('四张图的风格一致。')).toBeInTheDocument();
    expect(screen.getAllByText('agent.list', { selector: 'code' })).toHaveLength(2);
    expect(screen.getByText('正在逐项检查素材')).toBeInTheDocument();
  });

  it('expands tool calls to show their arguments and returned facts', () => {
    const now = new Date().toISOString();
    render(<AgentPanel
      session={{
        id: 'session-1', projectId: 'project-1', title: '画布编排', status: 'RUNNING', prompt: '编排', startRevision: 1, finalRevision: null,
        brainType: 'text', textProviderConfigId: 'provider-1', lease: 1, modelId: 'deepseek-v4-pro', reasoningEffort: 'high',
        warnings: [], errorCode: null, errorMessage: null, startedAt: now, finishedAt: null, undoneAt: null, createdAt: now, updatedAt: now,
      }}
      events={[
        { seq: 1, type: 'tool.started', payload: { role: 'director', name: 'canvas.apply', callId: 'call-1', arguments: { requestId: 'write-1' } }, createdAt: now },
        { seq: 2, type: 'tool.completed', payload: { role: 'director', name: 'canvas.apply', callId: 'call-1', result: { status: '写入成功' } }, createdAt: now },
      ]}
      onStart={vi.fn()} onStop={vi.fn()} onMessage={vi.fn()} onAnswer={vi.fn()} onUndo={vi.fn()}
    />);

    const tools = screen.getAllByText('canvas.apply', { selector: 'code' });
    fireEvent.click(tools[0]!);
    expect(screen.getByText('write-1')).toBeInTheDocument();
    fireEvent.click(tools[1]!);
    expect(screen.getByText('写入成功')).toBeInTheDocument();
  });

  it('shows live phase timing and makes a quiet model wait explicit', () => {
    const now = Date.now();
    render(<AgentPanel
      session={{
        id: 'session-1', projectId: 'project-1', title: '画布编排', status: 'PLANNING', prompt: '编排', startRevision: 1, finalRevision: null,
        brainType: 'text', textProviderConfigId: 'provider-1', lease: 1, modelId: 'deepseek-v4-flash', reasoningEffort: 'high',
        warnings: [], errorCode: null, errorMessage: null,
        startedAt: new Date(now - 45_000).toISOString(), finishedAt: null, undoneAt: null,
        createdAt: new Date(now - 46_000).toISOString(), updatedAt: new Date(now - 45_000).toISOString(),
      }}
      events={[
        {
          seq: 1,
          type: 'agent.progress',
          payload: { role: 'director', state: 'thinking', message: 'Director 正在综合画布结构' },
          createdAt: new Date(now - 25_000).toISOString(),
        },
        {
          seq: 2,
          type: 'agent.progress',
          payload: { role: 'story', state: 'thinking', message: '正在提炼叙事节拍与素材需求' },
          createdAt: new Date(now - 15_000).toISOString(),
        },
      ]}
      onStart={vi.fn()} onStop={vi.fn()} onMessage={vi.fn()} onAnswer={vi.fn()} onUndo={vi.fn()}
    />);

    expect(screen.getByLabelText('Agent 实时进度')).toHaveTextContent('Director 正在综合画布结构');
    expect(screen.getByLabelText('Agent 实时进度')).not.toHaveTextContent('正在提炼叙事节拍与素材需求');
    expect(screen.getByLabelText('Agent 实时进度')).toHaveTextContent(/已运行 00:4\d/);
    expect(screen.getByLabelText('Agent 实时进度')).toHaveTextContent('仍在等待模型响应');
  });

  it('renders 1–3 alignment choices plus a free-form answer and submits either shape', () => {
    const onAnswer = vi.fn();
    const now = new Date().toISOString();
    render(<AgentPanel
      session={{
        id: 'session-1', projectId: 'project-1', title: '画布编排', status: 'RUNNING', prompt: '编排', startRevision: 1, finalRevision: null,
        brainType: 'text', textProviderConfigId: 'provider-1', lease: 1, modelId: 'deepseek-v4-pro', reasoningEffort: 'high',
        warnings: [], errorCode: null, errorMessage: null, startedAt: now, finishedAt: null, undoneAt: null, createdAt: now, updatedAt: now,
      }}
      events={[{
        seq: 3,
        type: 'agent.question',
        payload: {
          id: 'question-1', header: '粒度对齐', question: '希望拆到什么粒度？',
          options: [
            { id: 'option-1', label: '精简', description: '只保留主干' },
            { id: 'option-2', label: '细致', description: '每个镜头拆分' },
          ],
        },
        createdAt: now,
      }]}
      onStart={vi.fn()} onStop={vi.fn()} onMessage={vi.fn()} onAnswer={onAnswer} onUndo={vi.fn()}
    />);

    expect(screen.getByRole('button', { name: /精简/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /细致/ })).toBeInTheDocument();
    expect(screen.getByLabelText('自己回答')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /细致/ }));
    expect(onAnswer).toHaveBeenCalledWith({ questionId: 'question-1', kind: 'option', optionId: 'option-2' });

    fireEvent.change(screen.getByLabelText('自己回答'), { target: { value: '按 45 秒成片拆分' } });
    fireEvent.click(screen.getByRole('button', { name: '提交自定义回答' }));
    expect(onAnswer).toHaveBeenCalledWith({ questionId: 'question-1', kind: 'text', text: '按 45 秒成片拆分' });
  });
});
