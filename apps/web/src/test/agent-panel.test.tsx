import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import AgentPanel, { availableAgentBrains } from '../components/AgentPanel';

afterEach(cleanup);

const storyProposal = {
  title: '神秘快递',
  logline: '白白误以为快递里藏着危险，最后发现是朋友准备的减脂玩笑。',
  durationSeconds: 30,
  aspectRatio: '9:16',
  characters: [{ name: '白白', role: '主角', goal: '安全打开来历不明的快递' }],
  conflict: '白白越谨慎，快递盒表现得越像危险物。',
  stakes: '判断错误就会当众出糗。',
  beats: [
    { timecode: '0–5s', action: '发现可疑快递', purpose: '建立悬念' },
    { timecode: '5–22s', action: '全副武装拆箱', purpose: '升级冲突' },
    { timecode: '22–30s', action: '胡萝卜弹出并揭示玩笑', purpose: '完成反转' },
  ],
  ending: '白白藏起薯片时，胡萝卜发出警报声。',
  dialogueNotes: '以动作喜剧为主。',
  productionNotes: ['单一客厅主场景', '快递盒跨镜一致'],
};


const workspaceNow = '2026-09-06T01:00:00.000Z';
const workspaceSession = {
  id: 'workspace-session', projectId: 'project-1', title: 'MV 制作', status: 'RUNNING' as const, prompt: '完成整支 MV',
  startRevision: 1, finalRevision: null, brainType: 'codex' as const, textProviderConfigId: null, lease: 1,
  modelId: 'gpt-6-astra', reasoningEffort: 'high', warnings: [], errorCode: null, errorMessage: null,
  startedAt: workspaceNow, finishedAt: null, undoneAt: null, createdAt: workspaceNow, updatedAt: workspaceNow,
};
const workspaceProps = { session: workspaceSession, onStart: vi.fn(), onStop: vi.fn(), onMessage: vi.fn(), onAnswer: vi.fn(), onUndo: vi.fn() };

describe('AgentPanel', () => {
  it('updates a task in place without scrolling the main conversation for child events', () => {
    const initial = [
      { seq: 1, type: 'agent.message' as const, payload: { role: 'director', text: '已安排音乐分析。' }, createdAt: workspaceNow },
      { seq: 2, type: 'agent.started' as const, payload: { role: 'subagent', agentId: 'music', name: '音乐分析', task: '核对原曲时长与段落' }, createdAt: workspaceNow },
    ];
    const { container, rerender } = render(<AgentPanel {...workspaceProps} events={initial} />);
    const scroll = container.querySelector('.agent-panel-scroll') as HTMLDivElement;
    const scrollTo = vi.fn();
    scroll.scrollTo = scrollTo;
    const originalCard = screen.getByRole('button', { name: '查看 音乐分析 实时过程' });
    const progress = { seq: 3, type: 'agent.progress' as const, payload: { role: 'subagent', agentId: 'music', name: '音乐分析', message: '已找到原曲，正在校准段落' }, createdAt: workspaceNow };
    rerender(<AgentPanel {...workspaceProps} events={[...initial, progress]} />);
    expect(screen.getByRole('button', { name: '查看 音乐分析 实时过程' })).toBe(originalCard);
    expect(originalCard).toHaveTextContent('已找到原曲，正在校准段落');
    expect(scrollTo).not.toHaveBeenCalled();
    expect(screen.getByLabelText('协作任务')).toContainElement(originalCard);
    expect(screen.getByLabelText('Agent 主对话')).not.toContainElement(originalCard);
    rerender(<AgentPanel {...workspaceProps} events={[...initial, progress, { seq: 4, type: 'agent.message', payload: { role: 'director', text: '开始制作分镜。' }, createdAt: workspaceNow }]} />);
    expect(scrollTo).toHaveBeenCalledOnce();
  });

  it('restores the reading position after a task detail and offers new messages without moving the reader', () => {
    const initial = [
      { seq: 1, type: 'agent.message' as const, payload: { role: 'director', text: '制作进度。' }, createdAt: workspaceNow },
      { seq: 2, type: 'agent.started' as const, payload: { role: 'subagent', agentId: 'music', name: '音乐分析', task: '分析段落' }, createdAt: workspaceNow },
    ];
    const { container, rerender } = render(<AgentPanel {...workspaceProps} events={initial} />);
    const scroll = container.querySelector('.agent-panel-scroll') as HTMLDivElement;
    Object.defineProperties(scroll, { scrollHeight: { value: 2000 }, clientHeight: { value: 500 } });
    scroll.scrollTop = 340;
    scroll.scrollTo = vi.fn();
    fireEvent.scroll(scroll);
    fireEvent.click(screen.getByRole('button', { name: '查看 音乐分析 实时过程' }));
    expect(scroll.scrollTop).toBe(0);
    fireEvent.click(screen.getByRole('button', { name: '返回执行轨迹' }));
    expect(scroll.scrollTop).toBe(340);
    rerender(<AgentPanel {...workspaceProps} events={[...initial, { seq: 3, type: 'agent.message', payload: { role: 'director', text: '新的制作结果。' }, createdAt: workspaceNow }]} />);
    expect(scroll.scrollTo).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '查看最新对话' }));
    expect(scroll.scrollTo).toHaveBeenCalledWith({ top: 2000, behavior: 'smooth' });
    fireEvent.click(screen.getByRole('button', { name: '定位协作任务' }));
    expect(scroll.scrollTop).toBe(0);
  });

  it('does not revive completed tasks on late usage or create unbound tasks from thin acknowledgements', () => {
    render(<AgentPanel {...workspaceProps} events={[
      { seq: 1, type: 'agent.started', payload: { role: 'subagent', agentId: 'music', name: '音乐分析', task: '分析段落' }, createdAt: workspaceNow },
      { seq: 2, type: 'agent.completed', payload: { role: 'subagent', agentId: 'music', name: '音乐分析', output: '已完成 6 段分析。' }, createdAt: workspaceNow },
      { seq: 3, type: 'agent.usage', payload: { role: 'subagent', agentId: 'music', totalTokens: 500 }, createdAt: workspaceNow },
      { seq: 4, type: 'tool.completed', payload: { role: 'director', name: 'agent.spawn', callId: 'thin-call' }, createdAt: workspaceNow },
    ]} />);
    expect(within(screen.getByLabelText('协作任务')).getAllByRole('button')).toHaveLength(1);
    expect(screen.getByRole('button', { name: '查看 音乐分析 事实输出' })).toHaveTextContent('已完成 6 段分析。');
    expect(screen.getByRole('button', { name: '定位协作任务' })).toHaveTextContent('1 项任务');
    expect(screen.queryByRole('button', { name: /实时过程/ })).not.toBeInTheDocument();
  });

  it('folds consecutive successful tool calls while leaving failures immediately visible', async () => {
    render(<AgentPanel {...workspaceProps} events={[
      ...Array.from({ length: 4 }, (_, index) => ({ seq: index + 1, type: 'tool.completed' as const, payload: { role: 'director', name: `production.check${index + 1}`, callId: `tool-${index}`, result: { message: `第 ${index + 1} 项已完成` } }, createdAt: workspaceNow })),
      { seq: 5, type: 'tool.failed', payload: { role: 'director', name: 'production.preview', callId: 'failed-tool', message: '时间轴仍有缺口' }, createdAt: workspaceNow },
    ]} />);
    expect(screen.getByText('已完成 4 项工具操作')).toBeVisible();
    expect(screen.queryByText('production.check1')).not.toBeInTheDocument();
    expect(screen.getByText('工具调用失败')).toBeVisible();
    fireEvent.click(screen.getByText('已完成 4 项工具操作'));
    await waitFor(() => expect(screen.getByText('production.check1')).toBeVisible());
    expect(screen.queryByText('第 1 项已完成')).not.toBeInTheDocument();
    fireEvent.click(screen.getByText('production.check1'));
    await waitFor(() => expect(screen.getByText('第 1 项已完成')).toBeVisible());
  });

  it('attaches a delayed delegation receipt to the already visible task without duplicating it', () => {
    const initial = [{ seq: 1, type: 'agent.started' as const, payload: { role: 'subagent', agentId: 'music', name: '音乐分析', task: '拆分音乐段落', input: { taskPrompt: '使用原曲拆分段落并核对时长' } }, createdAt: workspaceNow }];
    const { rerender } = render(<AgentPanel {...workspaceProps} events={initial} />);
    const originalCard = screen.getByRole('button', { name: '查看 音乐分析 实时过程' });
    rerender(<AgentPanel {...workspaceProps} events={[...initial, { seq: 2, type: 'tool.completed', payload: { role: 'director', name: 'agent.spawn', callId: 'late-call', input: { taskPrompt: '使用原曲拆分段落并核对时长' } }, createdAt: workspaceNow }]} />);
    expect(within(screen.getByLabelText('协作任务')).getAllByRole('button')).toHaveLength(1);
    expect(screen.getByRole('button', { name: '查看 音乐分析 实时过程' })).toBe(originalCard);
  });

  it('prioritizes saved results over inputs and hides technical references by default', () => {
    render(<AgentPanel {...workspaceProps} events={[
      { seq: 1, type: 'agent.started', payload: { role: 'subagent', agentId: 'editor', name: '剪辑', task: '安排全片节奏', input: { request: '按原曲时长拆分' } }, createdAt: workspaceNow },
      { seq: 2, type: 'agent.completed', payload: { role: 'subagent', agentId: 'editor', name: '剪辑', output: { title: '全片节奏表', artifactId: 'long-internal-artifact-identifier', summary: '副歌安排三次切镜' } }, createdAt: workspaceNow },
    ]} />);
    fireEvent.click(screen.getByRole('button', { name: '查看 剪辑 事实输出' }));
    const result = screen.getByLabelText('任务结果');
    expect(result).toHaveTextContent('副歌安排三次切镜');
    expect(result.compareDocumentPosition(screen.getByText('调用输入')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByText('long-internal-artifact-identifier')).not.toBeVisible();
    expect(screen.getByText('下一步')).toBeVisible();
  });

  it('renders bounded conversation history and never mounts reasoning text', () => {
    const messages = Array.from({ length: 145 }, (_, index) => ({ seq: index + 1, type: 'agent.message' as const, payload: { role: 'director', text: `制作记录 ${index + 1}` }, createdAt: workspaceNow }));
    render(<AgentPanel {...workspaceProps} events={[...messages, { seq: 146, type: 'agent.text.delta', payload: { role: 'director', channel: 'reasoning', delta: '内部推理内容' }, createdAt: workspaceNow }]} />);
    expect(screen.getByLabelText('Agent 主对话').querySelectorAll('.agent-message')).toHaveLength(80);
    expect(screen.queryByText('制作记录 1')).not.toBeInTheDocument();
    expect(screen.getByText('制作记录 145')).toBeVisible();
    expect(screen.queryByText('内部推理内容')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '查看更早的记录 · 还有 65 项' }));
    expect(screen.getByLabelText('Agent 主对话').querySelectorAll('.agent-message')).toHaveLength(145);
    expect(screen.getByText('制作记录 1')).toBeVisible();
  });

  it('resolves the old compaction banner only after an orchestrator checkpoint while retaining the history and new failures', () => {
    const now = '2026-09-06T01:00:00.000Z';
    const warning = '原生上下文压缩未完成，保留制作计划并更新运行上下文：Codex context compaction timed out';
    const session = { id: 's', projectId: 'p', title: 'MV', status: 'RUNNING' as const, prompt: '做MV', startRevision: 1, finalRevision: null, brainType: 'codex' as const, textProviderConfigId: null, lease: 1, modelId: 'gpt-6-astra', reasoningEffort: 'high', warnings: [warning, '仍需选择候选'], errorCode: null, errorMessage: null, startedAt: now, finishedAt: null, undoneAt: null, createdAt: now, updatedAt: now };
    const props = { session, onStart: vi.fn(), onStop: vi.fn(), onMessage: vi.fn(), onAnswer: vi.fn(), onUndo: vi.fn() };
    const failed = { seq: 1, type: 'warning' as const, payload: { role: 'orchestrator', message: warning }, createdAt: now };
    const restored = { seq: 2, type: 'agent.progress' as const, payload: { role: 'orchestrator', state: 'context_checkpoint_restored', message: '精简上下文已恢复' }, createdAt: now };
    const { container, rerender } = render(<AgentPanel {...props} events={[failed]} />);
    const banner = () => container.querySelector('.agent-warnings');
    expect(banner()).toHaveTextContent(warning);
    rerender(<AgentPanel {...props} events={[failed, { ...restored, payload: { ...restored.payload, role: 'subagent' } }]} />);
    expect(banner()).toHaveTextContent(warning);
    rerender(<AgentPanel {...props} events={[restored, failed]} />);
    expect(banner()).not.toHaveTextContent(warning);
    expect(banner()).toHaveTextContent('仍需选择候选');
    expect(screen.getByText(warning)).toBeVisible();
    rerender(<AgentPanel {...props} events={[failed, restored, { ...failed, seq: 3 }]} />);
    expect(banner()).toHaveTextContent(warning);
    rerender(<AgentPanel {...props} events={[restored]} />);
    expect(banner()).toHaveTextContent(warning);
  });

  it('keeps a specialist detail live and exposes its inputs, tools and rejected draft', () => {
    const now = '2026-09-06T01:00:00.000Z';
    const session = { id: 's', projectId: 'p', title: 'MV', status: 'RUNNING' as const, prompt: '做MV', startRevision: 1, finalRevision: null, brainType: 'codex' as const, textProviderConfigId: null, lease: 1, modelId: 'gpt-6-astra', reasoningEffort: 'high', warnings: [], errorCode: null, errorMessage: null, startedAt: now, finishedAt: null, undoneAt: null, createdAt: now, updatedAt: now };
    const events = [
      { seq: 1, type: 'agent.started' as const, payload: { role: 'subagent', agentId: 'editor', name: '剪辑师', task: '核查全片分段', input: { tools: ['production_timeline_check'], taskPrompt: '内部完整任务与原稿', inputArtifactIds: ['raw-artifact-id'], scope: { reviewArtifactIds: ['raw-review-id'], shotIds: [], remainingShotIds: [] } } }, createdAt: now },
      { seq: 2, type: 'agent.progress' as const, payload: { role: 'subagent', agentId: 'editor', message: '正在核查原曲时长' }, createdAt: now },
    ];
    const props = { session, onStart: vi.fn(), onStop: vi.fn(), onMessage: vi.fn(), onAnswer: vi.fn(), onUndo: vi.fn() };
    const { rerender } = render(<AgentPanel {...props} events={events} />);
    const scroll = screen.getByRole('button', { name: '查看 剪辑师 实时过程' }).closest('.agent-panel-scroll') as HTMLDivElement;
    scroll.scrollTop = 240;
    fireEvent.click(screen.getByRole('button', { name: '查看 剪辑师 实时过程' }));
    expect(scroll.scrollTop).toBe(0);
    expect(screen.getByText('production_timeline_check')).toBeVisible();
    expect(screen.getByText('最近活动')).toBeVisible();
    expect(screen.getByText('1 份待审原稿')).toBeVisible();
    expect(screen.getByText('raw-review-id')).not.toBeVisible();
    expect(screen.getByText('内部完整任务与原稿')).not.toBeVisible();
    fireEvent.click(screen.getByText('查看完整任务说明'));
    expect(screen.getByText('内部完整任务与原稿')).toBeVisible();
    const usageTime = '2026-09-06T01:04:23.000Z';
    rerender(<AgentPanel {...props} events={[...events,
      { seq: 3, type: 'agent.usage', payload: { role: 'subagent', agentId: 'editor', totalTokens: 700 }, createdAt: usageTime },
    ]} />);
    expect(screen.getByText(new Date(usageTime).toLocaleTimeString('zh-CN', { hour12: false }))).toBeVisible();
    rerender(<AgentPanel {...props} events={[...events,
      { seq: 3, type: 'agent.text.delta', payload: { role: 'subagent', agentId: 'editor', channel: 'reasoning', delta: '不要展示隐藏推理' }, createdAt: now },
      { seq: 4, type: 'agent.failed', payload: { role: 'subagent', agentId: 'editor', outputFormat: 'json', output: '{"title":"保留错误草稿"}', message: '最后一段不足5秒' }, createdAt: now },
    ]} />);
    expect(screen.getByRole('heading', { name: '剪辑师' })).toBeVisible();
    expect(screen.getByText('保留错误草稿')).toBeVisible();
    expect(screen.getByText('最后一段不足5秒')).toBeVisible();
    expect(screen.queryByText('不要展示隐藏推理')).toBeNull();
  });

  it('closes unfinished calls at a session boundary while keeping resumed work active', () => {
    const now = '2026-09-05T09:00:00.000Z';
    render(<AgentPanel
      session={{
        id: 'session-1', projectId: 'project-1', title: '完整 MV', status: 'RUNNING', prompt: '制作 MV', startRevision: 1, finalRevision: null,
        brainType: 'codex', textProviderConfigId: null, lease: 2, modelId: 'gpt-6-astra', reasoningEffort: 'high',
        warnings: [], errorCode: null, errorMessage: null, startedAt: now, finishedAt: null, undoneAt: null, createdAt: now, updatedAt: now,
      }}
      events={[
        { seq: 1, type: 'tool.started', payload: { role: 'director', name: 'production.prepareAssignment', callId: 'old-call' }, createdAt: now },
        { seq: 2, type: 'agent.started', payload: { role: 'subagent', agentId: 'old-child', name: '旧剪辑任务' }, createdAt: now },
        { seq: 3, type: 'session.status', payload: { status: 'STOPPED' }, createdAt: now },
        { seq: 4, type: 'session.status', payload: { status: 'RUNNING', resumed: true }, createdAt: now },
        { seq: 5, type: 'tool.started', payload: { role: 'director', name: 'production.prepareAssignment', callId: 'new-call' }, createdAt: now },
        { seq: 6, type: 'agent.started', payload: { role: 'subagent', agentId: 'new-child', name: '新剪辑任务' }, createdAt: now },
      ]}
      onStart={vi.fn()} onStop={vi.fn()} onMessage={vi.fn()} onAnswer={vi.fn()} onUndo={vi.fn()}
    />);
    expect(screen.getByText('调用已结束，未返回结果')).toBeVisible();
    expect(screen.getAllByText('正在调用工具')).toHaveLength(1);
    const old = screen.getByRole('button', { name: '查看 旧剪辑任务 已结束过程' });
    expect(old.querySelector('.spin')).toBeNull();
    expect(screen.getByRole('button', { name: '查看 新剪辑任务 实时过程' }).querySelector('.spin')).not.toBeNull();
    fireEvent.click(old);
    expect(screen.getByText('执行已结束；本次未保存实时文本或完成结果。')).toBeVisible();
    expect(screen.getByText('该次执行未保存事实输出')).toBeVisible();
    expect(screen.queryByText('等待 Agent 返回可核查结果')).not.toBeInTheDocument();
  });

  it('uses a conversation-name list as level one and opens full content at level two', () => {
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

    const panel = <AgentPanel
      session={current}
      sessions={[current, previous]}
      events={[]}
      onSelectSession={onSelectSession}
      onNewConversation={onNewConversation}
      onStart={vi.fn()} onStop={vi.fn()} onMessage={vi.fn()} onAnswer={vi.fn()} onUndo={vi.fn()}
    />;
    const view = render(panel);

    expect(screen.getByRole('list', { name: '会话名称列表' })).toBeVisible();
    expect(screen.getByRole('button', { name: '打开会话：三幕预告片编排' })).toBeVisible();
    expect(screen.getByRole('button', { name: '打开会话：素材盘点与分镜' })).toBeVisible();
    expect(screen.queryByText('做一条预告片')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '打开会话：素材盘点与分镜' }));
    expect(onSelectSession).toHaveBeenCalledWith('session-1');
    view.rerender(<AgentPanel
      session={previous}
      sessions={[current, previous]}
      events={[]}
      onSelectSession={onSelectSession}
      onNewConversation={onNewConversation}
      onStart={vi.fn()} onStop={vi.fn()} onMessage={vi.fn()} onAnswer={vi.fn()} onUndo={vi.fn()}
    />);
    expect(screen.getByRole('button', { name: '返回会话列表：素材盘点与分镜' })).toBeVisible();
    expect(screen.getByText('做一条预告片')).toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: '返回会话列表：素材盘点与分镜' }));
    expect(screen.getByRole('list', { name: '会话名称列表' })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: '新建 Agent 对话' }));
    expect(onNewConversation).toHaveBeenCalledOnce();
    view.rerender(<AgentPanel
      session={null}
      sessions={[current, previous]}
      events={[]}
      onSelectSession={onSelectSession}
      onNewConversation={onNewConversation}
      onStart={vi.fn()} onStop={vi.fn()} onMessage={vi.fn()} onAnswer={vi.fn()} onUndo={vi.fn()}
    />);
    expect(screen.getByRole('button', { name: '返回会话列表：新建会话' })).toBeVisible();
    expect(screen.getByLabelText('Agent 任务')).toBeVisible();
  });

  it('keeps a compact continuation composer after stop and leaves undo as a secondary action', () => {
    const now = '2026-08-31T04:00:00.000Z';
    render(<AgentPanel
      session={{
        id: 'session-1', projectId: 'project-1', title: '短剧编排', status: 'STOPPED', prompt: '制作短剧',
        startRevision: 1, finalRevision: 3, brainType: 'codex', textProviderConfigId: null, lease: 2,
        modelId: 'gpt-5.6-sol', reasoningEffort: 'high', warnings: [], errorCode: null, errorMessage: null,
        startedAt: now, finishedAt: now, undoneAt: null, createdAt: now, updatedAt: now,
      }}
      events={[]}
      onStart={vi.fn()} onStop={vi.fn()} onMessage={vi.fn()} onAnswer={vi.fn()} onUndo={vi.fn()}
    />);

    const controls = screen.getByLabelText('继续 Agent 对话');
    expect(within(controls).getByRole('button', { name: '发送补充要求' })).toBeInTheDocument();
    expect(within(controls).getByRole('button', { name: '撤销本次修改' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '停止 Agent' })).not.toBeInTheDocument();
  });

  it('offers a DeepSeek Responses model as a brain without requiring Codex login', () => {
    const options = availableAgentBrains({
      codexConnected: false,
      textProviderConfigs: [{
        id: 'provider-1', name: 'DeepSeek', kind: 'deepseek', baseUrl: 'https://api.deepseek.com', apiKeyHint: '••••1234',
        models: [{ id: 'deepseek-chat', source: 'discovered', supportsVision: false }, { id: 'deepseek-v4-pro', source: 'discovered', supportsVision: true }],
        modelsFetchedAt: null, createdAt: '2026-08-28T00:00:00.000Z', updatedAt: '2026-08-28T00:00:00.000Z',
      }],
    });

    expect(options).toEqual([expect.objectContaining({
      label: 'DeepSeek / deepseek-v4-pro',
      description: expect.stringContaining('已确认支持识图'),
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
    const controls = screen.getByLabelText('Agent 输入操作');
    expect(within(controls).getByRole('button', { name: '发送补充要求' })).toBeInTheDocument();
    fireEvent.click(within(controls).getByRole('button', { name: '停止 Agent' }));
    expect(onStop).toHaveBeenCalledOnce();
  });

  it('keeps the loaded MV Skill visible in the main timeline without repeating the same version', () => {
    const now = '2026-09-04T00:00:00.000Z';
    render(<AgentPanel
      session={{
        id: 'session-mv', projectId: 'project-1', title: 'MV 编排', status: 'RUNNING', prompt: '制作 MV', startRevision: 1, finalRevision: null,
        brainType: 'codex', textProviderConfigId: null, lease: 1, modelId: 'gpt-5.6-sol', reasoningEffort: 'high',
        warnings: [], errorCode: null, errorMessage: null, startedAt: now, finishedAt: null, undoneAt: null, createdAt: now, updatedAt: now,
      }}
      events={[
        { seq: 1, type: 'agent.progress', payload: {
          role: 'orchestrator', name: 'MV Skill', state: 'skill_loaded', skillName: 'mv-production-directing', skillVersion: '1.1.0',
          message: '已加载 MV Skill · mv-production-directing v1.1.0',
        }, createdAt: now },
        { seq: 2, type: 'agent.progress', payload: {
          role: 'orchestrator', name: 'MV Skill', state: 'skill_loaded', skillName: 'mv-production-directing', skillVersion: '1.1.0',
          message: '已加载 MV Skill · mv-production-directing v1.1.0',
        }, createdAt: now },
      ]}
      onStart={vi.fn()} onStop={vi.fn()} onMessage={vi.fn()} onAnswer={vi.fn()} onUndo={vi.fn()}
    />);

    expect(screen.getByText('MV Skill', { selector: 'strong' })).toBeVisible();
    expect(screen.getAllByText('已加载 MV Skill · mv-production-directing v1.1.0')).toHaveLength(1);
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

  it('groups the child task above the conversation while preserving separate Director messages', () => {
    const now = '2026-09-04T00:00:00.000Z';
    render(<AgentPanel
      session={{
        id: 'session-1', projectId: 'project-1', title: 'MV 编排', status: 'RUNNING', prompt: '制作 MV', startRevision: 1, finalRevision: null,
        brainType: 'codex', textProviderConfigId: null, lease: 1, modelId: 'gpt-5.6-sol', reasoningEffort: 'high',
        warnings: [], errorCode: null, errorMessage: null, startedAt: now, finishedAt: null, undoneAt: null,
        createdAt: now, updatedAt: now,
      }}
      events={[
        { seq: 1, type: 'agent.text.delta', payload: { role: 'director', turnId: 'turn-1', channel: 'message', delta: '现在交给独立 Agent 复核。' }, createdAt: now },
        { seq: 2, type: 'agent.started', payload: {
          role: 'subagent', agentId: 'child-review', name: 'H3 最终验收', parentRole: 'director',
          task: '逐镜核查 H3 时序', input: { taskPrompt: '逐镜核查 H3 时序并返回修正项。' },
        }, createdAt: now },
        { seq: 3, type: 'agent.text.delta', payload: { role: 'director', turnId: 'turn-1', channel: 'message', delta: '复核完成后再决定是否修正。' }, createdAt: now },
        { seq: 4, type: 'agent.progress', payload: { role: 'subagent', agentId: 'child-review', name: 'H3 最终验收', message: '正在逐镜检查时序' }, createdAt: now },
        { seq: 5, type: 'agent.completed', payload: { role: 'subagent', agentId: 'child-review', name: 'H3 最终验收', output: '全部通过。' }, createdAt: now },
      ]}
      onStart={vi.fn()} onStop={vi.fn()} onMessage={vi.fn()} onAnswer={vi.fn()} onUndo={vi.fn()}
    />);

    const transcript = screen.getByLabelText('Agent 主对话');
    const messages = transcript.querySelectorAll('.agent-message');
    const call = screen.getByRole('button', { name: '查看 H3 最终验收 事实输出' });
    expect(messages).toHaveLength(2);
    expect(screen.getByLabelText('协作任务')).toContainElement(call);
    expect(call.compareDocumentPosition(messages[0]!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(call.compareDocumentPosition(messages[1]!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('shows a delegated Agent immediately before its child thread id is known', () => {
    const now = new Date().toISOString();
    render(<AgentPanel
      session={{
        id: 'session-1', projectId: 'project-1', title: 'MV 编排', status: 'RUNNING', prompt: '制作 MV', startRevision: 1, finalRevision: null,
        brainType: 'codex', textProviderConfigId: null, lease: 1, modelId: 'gpt-5.6-sol', reasoningEffort: 'high',
        warnings: [], errorCode: null, errorMessage: null, startedAt: now, finishedAt: null, undoneAt: null,
        createdAt: now, updatedAt: now,
      }}
      events={[{
        seq: 1, type: 'tool.started', payload: {
          role: 'director', name: 'agent.spawn', callId: 'spawn-review', input: { taskPrompt: '逐镜核查 H3 时序' },
        }, createdAt: now,
      }]}
      onStart={vi.fn()} onStop={vi.fn()} onMessage={vi.fn()} onAnswer={vi.fn()} onUndo={vi.fn()}
    />);

    const call = screen.getByRole('button', { name: '查看 子 Agent 实时过程' });
    expect(call).toHaveTextContent('正在启动');
    expect(screen.getByText('逐镜核查 H3 时序')).toBeInTheDocument();
    fireEvent.click(call);
    expect(screen.getByRole('heading', { name: '子 Agent' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'agent.spawn' })).not.toBeInTheDocument();
  });

  it('keeps a recovered child result in its original task card', () => {
    const now = '2026-09-04T00:00:00.000Z';
    render(<AgentPanel
      session={{
        id: 'session-1', projectId: 'project-1', title: 'MV 编排', status: 'RUNNING', prompt: '制作 MV', startRevision: 1, finalRevision: null,
        brainType: 'codex', textProviderConfigId: null, lease: 1, modelId: 'gpt-5.6-sol', reasoningEffort: 'high',
        warnings: [], errorCode: null, errorMessage: null, startedAt: now, finishedAt: null, undoneAt: null,
        createdAt: now, updatedAt: now,
      }}
      events={[
        { seq: 1, type: 'agent.text.delta', payload: { role: 'director', turnId: 'turn-1', delta: '现在开始独立验收。' }, createdAt: now },
        { seq: 2, type: 'tool.started', payload: {
          role: 'director', name: 'agent.spawn', callId: 'spawn-review', input: { taskPrompt: '逐镜核查 H3 时序' },
        }, createdAt: now },
        { seq: 3, type: 'agent.text.delta', payload: { role: 'director', turnId: 'turn-1', delta: '验收后再继续。' }, createdAt: now },
        { seq: 4, type: 'tool.completed', payload: {
          role: 'director', name: 'agent.spawn', callId: 'spawn-review', receiverAgentIds: ['child-review'], input: { taskPrompt: '逐镜核查 H3 时序' },
        }, createdAt: now },
        { seq: 5, type: 'agent.started', payload: { role: 'subagent', agentId: 'child-review', name: 'H3 最终验收' }, createdAt: now },
        { seq: 6, type: 'agent.progress', payload: { role: 'subagent', agentId: 'child-review', name: 'H3 最终验收', message: '正在检查时序' }, createdAt: now },
        { seq: 7, type: 'agent.completed', payload: { role: 'subagent', agentId: 'child-review', name: 'H3 最终验收', output: '验收通过。' }, createdAt: now },
      ]}
      onStart={vi.fn()} onStop={vi.fn()} onMessage={vi.fn()} onAnswer={vi.fn()} onUndo={vi.fn()}
    />);

    const transcript = screen.getByLabelText('Agent 主对话');
    const messages = transcript.querySelectorAll('.agent-message');
    const call = screen.getByRole('button', { name: '查看 H3 最终验收 事实输出' });
    expect(messages).toHaveLength(2);
    expect(screen.getByLabelText('协作任务')).toContainElement(call);
    expect(call.compareDocumentPosition(messages[0]!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(call.compareDocumentPosition(messages[1]!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(call);
    expect(screen.getAllByText('逐镜核查 H3 时序').length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText('验收通过。')).toBeInTheDocument();
  });

  it('keeps repeated calls to the same child Agent as separate timeline entries and traces', () => {
    const now = '2026-09-04T00:00:00.000Z';
    render(<AgentPanel
      session={{
        id: 'session-1', projectId: 'project-1', title: 'MV 编排', status: 'RUNNING', prompt: '制作 MV', startRevision: 1, finalRevision: null,
        brainType: 'codex', textProviderConfigId: null, lease: 1, modelId: 'gpt-5.6-sol', reasoningEffort: 'high',
        warnings: [], errorCode: null, errorMessage: null, startedAt: now, finishedAt: null, undoneAt: null,
        createdAt: now, updatedAt: now,
      }}
      events={[
        { seq: 1, type: 'agent.started', payload: {
          role: 'subagent', agentId: 'child-review', name: 'H3 最终验收', task: '检查前半段', input: { taskPrompt: '检查前半段' },
        }, createdAt: now },
        { seq: 2, type: 'agent.completed', payload: {
          role: 'subagent', agentId: 'child-review', name: 'H3 最终验收', output: '前半段通过。',
        }, createdAt: now },
        { seq: 3, type: 'agent.text.delta', payload: { role: 'director', turnId: 'turn-1', delta: '继续补齐后半段。' }, createdAt: now },
        { seq: 4, type: 'agent.started', payload: {
          role: 'subagent', agentId: 'child-review', name: 'H3 最终验收', task: '检查后半段', input: { taskPrompt: '检查后半段' },
        }, createdAt: now },
        { seq: 5, type: 'agent.completed', payload: {
          role: 'subagent', agentId: 'child-review', name: 'H3 最终验收', output: '后半段通过。',
        }, createdAt: now },
      ]}
      onStart={vi.fn()} onStop={vi.fn()} onMessage={vi.fn()} onAnswer={vi.fn()} onUndo={vi.fn()}
    />);

    const calls = screen.getAllByRole('button', { name: '查看 H3 最终验收 事实输出' });
    expect(calls).toHaveLength(2);
    const message = screen.getByText('继续补齐后半段。').closest('.agent-message')!;
    expect(calls[0]!.compareDocumentPosition(message) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(calls[1]!.compareDocumentPosition(message) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(calls[0]!.compareDocumentPosition(calls[1]!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    fireEvent.click(calls[0]!);
    expect(screen.getAllByText('检查前半段')).toHaveLength(2);
    expect(screen.getByText('前半段通过。')).toBeInTheDocument();
    expect(screen.queryByText('后半段通过。')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '返回执行轨迹' }));
    fireEvent.click(screen.getAllByRole('button', { name: '查看 H3 最终验收 事实输出' })[1]!);
    expect(screen.getAllByText('检查后半段')).toHaveLength(2);
    expect(screen.getByText('后半段通过。')).toBeInTheDocument();
    expect(screen.queryByText('前半段通过。')).not.toBeInTheDocument();
  });

  it('keeps overlapping Agent spawns paired when child callbacks arrive out of order', () => {
    const now = '2026-09-04T00:00:00.000Z';
    render(<AgentPanel
      session={{
        id: 'session-1', projectId: 'project-1', title: '并发复核', status: 'RUNNING', prompt: '并发复核', startRevision: 1, finalRevision: null,
        brainType: 'codex', textProviderConfigId: null, lease: 1, modelId: 'gpt-5.6-sol', reasoningEffort: 'high',
        warnings: [], errorCode: null, errorMessage: null, startedAt: now, finishedAt: null, undoneAt: null,
        createdAt: now, updatedAt: now,
      }}
      events={[
        { seq: 1, type: 'tool.started', payload: {
          role: 'director', name: 'agent.spawn', callId: 'spawn-a', input: { taskPrompt: '检查画面连续性' },
        }, createdAt: now },
        { seq: 2, type: 'tool.started', payload: {
          role: 'director', name: 'agent.spawn', callId: 'spawn-b', input: { taskPrompt: '检查音乐卡点' },
        }, createdAt: now },
        { seq: 3, type: 'agent.started', payload: {
          role: 'subagent', agentId: 'child-b', name: '音乐复核', task: '检查音乐卡点',
        }, createdAt: now },
        { seq: 4, type: 'agent.started', payload: {
          role: 'subagent', agentId: 'child-a', name: '画面复核', task: '检查画面连续性',
        }, createdAt: now },
        { seq: 5, type: 'tool.completed', payload: {
          role: 'director', name: 'agent.spawn', callId: 'spawn-b', receiverAgentIds: ['child-b'], input: { taskPrompt: '检查音乐卡点' },
        }, createdAt: now },
        { seq: 6, type: 'tool.completed', payload: {
          role: 'director', name: 'agent.spawn', callId: 'spawn-a', receiverAgentIds: ['child-a'], input: { taskPrompt: '检查画面连续性' },
        }, createdAt: now },
        { seq: 7, type: 'agent.completed', payload: {
          role: 'subagent', agentId: 'child-a', name: '画面复核', output: '画面连续性通过。',
        }, createdAt: now },
        { seq: 8, type: 'agent.completed', payload: {
          role: 'subagent', agentId: 'child-b', name: '音乐复核', output: '音乐卡点通过。',
        }, createdAt: now },
      ]}
      onStart={vi.fn()} onStop={vi.fn()} onMessage={vi.fn()} onAnswer={vi.fn()} onUndo={vi.fn()}
    />);

    fireEvent.click(screen.getByRole('button', { name: '查看 画面复核 事实输出' }));
    expect(screen.getByText('画面连续性通过。')).toBeInTheDocument();
    expect(screen.queryByText('音乐卡点通过。')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '返回执行轨迹' }));
    fireEvent.click(screen.getByRole('button', { name: '查看 音乐复核 事实输出' }));
    expect(screen.getByText('音乐卡点通过。')).toBeInTheDocument();
    expect(screen.queryByText('画面连续性通过。')).not.toBeInTheDocument();
  });

  it('shows the active child Agent and its latest progress in the live loader', () => {
    const now = new Date().toISOString();
    render(<AgentPanel
      session={{
        id: 'session-1', projectId: 'project-1', title: 'MV 编排', status: 'RUNNING', prompt: '制作 MV', startRevision: 1, finalRevision: null,
        brainType: 'codex', textProviderConfigId: null, lease: 1, modelId: 'gpt-5.6-sol', reasoningEffort: 'high',
        warnings: [], errorCode: null, errorMessage: null, startedAt: now, finishedAt: null, undoneAt: null,
        createdAt: now, updatedAt: now,
      }}
      events={[
        { seq: 1, type: 'agent.started', payload: {
          role: 'subagent', agentId: 'child-review', name: 'H3 最终验收', parentRole: 'director', task: '逐镜核查 H3 时序',
        }, createdAt: now },
        { seq: 2, type: 'agent.progress', payload: {
          role: 'subagent', agentId: 'child-review', name: 'H3 最终验收', message: '正在逐镜检查时序',
        }, createdAt: now },
      ]}
      onStart={vi.fn()} onStop={vi.fn()} onMessage={vi.fn()} onAnswer={vi.fn()} onUndo={vi.fn()}
    />);

    const loader = screen.getByLabelText('Agent 进行中');
    expect(loader).toHaveTextContent('H3 最终验收');
    expect(loader).toHaveTextContent('正在逐镜检查时序');
  });

  it('does not describe a completed subagent without SSE deltas as still waiting', () => {
    const now = '2026-09-03T11:07:27.000Z';
    render(<AgentPanel
      session={{
        id: 'session-1', projectId: 'project-1', title: 'MV 编排', status: 'RUNNING', prompt: '继续', startRevision: 55, finalRevision: null,
        brainType: 'codex', textProviderConfigId: null, lease: 1, modelId: 'gpt-5.6-sol', reasoningEffort: 'high',
        warnings: [], errorCode: null, errorMessage: null, startedAt: now, finishedAt: null, undoneAt: null,
        createdAt: now, updatedAt: now,
      }}
      events={[
        { seq: 1, type: 'agent.started', payload: {
          role: 'subagent', agentId: 'child-review', name: 'shot01_h3_review', parentRole: 'director',
          task: '/root/shot01_h3_review', modelId: 'gpt-5.6-sol', reasoningEffort: 'low', input: { taskPrompt: '/root/shot01_h3_review' },
        }, createdAt: now },
        { seq: 2, type: 'agent.completed', payload: {
          role: 'subagent', agentId: 'child-review', name: 'shot01_h3_review',
          output: '时间覆盖完整，必须修改项：无。',
        }, createdAt: now },
      ]}
      onStart={vi.fn()} onStop={vi.fn()} onMessage={vi.fn()} onAnswer={vi.fn()} onUndo={vi.fn()}
    />);

    fireEvent.click(screen.getByRole('button', { name: '查看 shot01_h3_review 事实输出' }));

    expect(screen.getAllByText('已完成')).toHaveLength(2);
    expect(screen.getByText('耗时').parentElement).toHaveTextContent('已完成');
    expect(screen.getByText(/未记录实时文本分片/)).toBeInTheDocument();
    expect(screen.queryByText(/连接仍在等待模型/)).not.toBeInTheDocument();
    expect(screen.getByText(/时间覆盖完整/)).toBeInTheDocument();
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
    expect(screen.getByLabelText('Agent 进行中')).toHaveTextContent('输出中');
    expect(screen.queryByLabelText('Agent 运行状态')).not.toBeInTheDocument();
    const transcript = within(screen.getByLabelText('Agent 主对话'));
    expect(transcript.queryByText('Director')).not.toBeInTheDocument();
    expect(transcript.queryByText('播报')).not.toBeInTheDocument();
    const stamps = [...screen.getByLabelText('Agent 主对话').querySelectorAll('.agent-event-stamp')];
    expect(stamps.length).toBeGreaterThan(0);
    expect(stamps.every((stamp) => !stamp.textContent?.includes('#'))).toBe(true);
    expect(stamps.some((stamp) => /\d{2}:\d{2}:\d{2}/.test(stamp.textContent ?? ''))).toBe(true);
    expect(screen.queryByText('3 条')).not.toBeInTheDocument();
  });

  it('keeps child text and paired tools out of the main flow until execution records are expanded', async () => {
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
        { seq: 6, type: 'agent.text.delta', payload: { role: 'subagent', agentId: 'child-1', name: '素材核查', channel: 'message', delta: '四张图的风格一致。' }, createdAt: now },
        { seq: 7, type: 'tool.completed', payload: { role: 'subagent', agentId: 'child-1', agentName: '素材核查', name: 'agent.list', callId: 'child-tool' }, createdAt: now },
        { seq: 8, type: 'tool.completed', payload: { role: 'director', name: 'agent.spawn', callId: 'spawn-child-1' }, createdAt: now },
        { seq: 9, type: 'agent.completed', payload: { role: 'subagent', agentId: 'child-1', name: '素材核查', output: '素材足够。' }, createdAt: now },
      ]}
      onStart={vi.fn()} onStop={vi.fn()} onMessage={vi.fn()} onAnswer={vi.fn()} onUndo={vi.fn()}
    />);

    expect(screen.getByText('先检查画布结构。')).toBeInTheDocument();
    expect(within(screen.getByLabelText('Agent 主对话')).queryByText('规划')).not.toBeInTheDocument();
    expect(screen.getByText('canvas.inspect', { selector: 'code' })).toBeInTheDocument();
    expect(screen.queryByText('四张图的风格一致。')).not.toBeInTheDocument();
    expect(screen.queryByText('agent.list', { selector: 'code' })).not.toBeInTheDocument();
    expect(screen.queryByText('agent.spawn', { selector: 'code' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '查看 素材核查 详情' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '查看 素材核查 事实输出' }));

    expect(screen.getByText('四张图的风格一致。')).toBeInTheDocument();
    expect(screen.queryByText('agent.list', { selector: 'code' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByText(/查看执行记录/));
    await waitFor(() => expect(screen.getAllByText('agent.list', { selector: 'code' })).toHaveLength(1));
    expect(screen.getAllByText('正在逐项检查素材').length).toBeGreaterThan(0);
    expect(screen.queryByText('思考摘要')).not.toBeInTheDocument();
  });

  it('shows a failed hidden confirmation tool instead of leaving only a loader', async () => {
    const now = new Date().toISOString();
    render(<AgentPanel
      session={{
        id: 'session-1', projectId: 'project-1', title: '短剧编排', status: 'RUNNING', prompt: '生成短剧', startRevision: 1, finalRevision: null,
        brainType: 'codex', textProviderConfigId: null, lease: 1, modelId: 'gpt-5.6-sol', reasoningEffort: 'high',
        warnings: [], errorCode: null, errorMessage: null, startedAt: now, finishedAt: null, undoneAt: null, createdAt: now, updatedAt: now,
      }}
      events={[
        { seq: 1, type: 'tool.started', payload: { role: 'director', name: 'user.ask', callId: 'ask-1' }, createdAt: now },
        { seq: 2, type: 'tool.failed', payload: {
          role: 'director', name: 'user.ask', callId: 'ask-1',
          message: '提交短剧方案前，必须先完成至少一次只读子 Agent 剧本分析。',
        }, createdAt: now },
      ]}
      onStart={vi.fn()} onStop={vi.fn()} onMessage={vi.fn()} onAnswer={vi.fn()} onUndo={vi.fn()}
    />);

    expect(screen.getByText('工具调用失败')).toBeInTheDocument();
    expect(screen.getByText('user.ask', { selector: 'code' })).toBeInTheDocument();
    fireEvent.click(screen.getByText('user.ask', { selector: 'code' }));
    await waitFor(() => expect(screen.getByText(/必须先完成至少一次只读子 Agent 剧本分析/)).toBeInTheDocument());
  });

  it('mounts tool facts only while expanded, so long production histories stay usable', async () => {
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
        { seq: 3, type: 'canvas.operations', payload: { revision: 2, operations: [{ type: 'node.move' }] }, createdAt: now },
      ]}
      onStart={vi.fn()} onStop={vi.fn()} onMessage={vi.fn()} onAnswer={vi.fn()} onUndo={vi.fn()}
    />);

    const tools = screen.getAllByText('canvas.apply', { selector: 'code' });
    expect(tools).toHaveLength(1);
    expect(screen.getByText('工具结果已返回')).toBeInTheDocument();
    expect(screen.queryByText('工具结果已返回，Agent 处理中')).not.toBeInTheDocument();
    expect(screen.queryByText('工具调用完成')).not.toBeInTheDocument();
    expect(screen.queryByText('write-1')).not.toBeInTheDocument();
    expect(screen.queryByText('写入成功')).not.toBeInTheDocument();
    fireEvent.click(tools[0]!);
    await waitFor(() => expect(screen.getByText('write-1')).toBeInTheDocument());
    expect(screen.getByText('写入成功')).toBeInTheDocument();
    expect(screen.queryByText('画布已更新')).not.toBeInTheDocument();
    fireEvent.click(tools[0]!);
    await waitFor(() => expect(screen.queryByText('写入成功')).not.toBeInTheDocument());
  });

  it('keeps compact live status above the scrolling task workspace', () => {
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

    const child = screen.getByRole('button', { name: '查看 Story Planner 实时过程' });
    const loader = screen.getByLabelText('Agent 进行中');
    expect(loader).toHaveTextContent('思考中');
    expect(loader).toHaveTextContent('正在提炼叙事节拍与素材需求');
    expect(loader.compareDocumentPosition(child) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(loader.closest('.agent-panel-scroll')).toBeNull();
    expect(screen.queryByLabelText('Agent 运行状态')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Agent 实时进度')).not.toBeInTheDocument();
  });

  it('shows the exact tool name in the live loader while a tool call is pending', () => {
    const now = new Date().toISOString();
    render(<AgentPanel
      session={{
        id: 'session-1', projectId: 'project-1', title: '画布编排', status: 'RUNNING', prompt: '编排', startRevision: 1, finalRevision: null,
        brainType: 'codex', textProviderConfigId: null, lease: 1, modelId: 'gpt-5.6-sol', reasoningEffort: 'high',
        warnings: [], errorCode: null, errorMessage: null, startedAt: now, finishedAt: null, undoneAt: null,
        createdAt: now, updatedAt: now,
      }}
      events={[{
        seq: 1,
        type: 'tool.started',
        payload: { role: 'director', name: 'canvas.inspect', callId: 'inspect-1' },
        createdAt: now,
      }]}
      onStart={vi.fn()} onStop={vi.fn()} onMessage={vi.fn()} onAnswer={vi.fn()} onUndo={vi.fn()}
    />);

    expect(screen.getByLabelText('Agent 进行中')).toHaveTextContent('正在调用 canvas.inspect');
  });

  it('keeps transport diagnostics out of the conversation UI', () => {
    const now = new Date().toISOString();
    render(<AgentPanel
      session={{
        id: 'session-1', projectId: 'project-1', title: '画布编排', status: 'RUNNING', prompt: '编排', startRevision: 1, finalRevision: null,
        brainType: 'text', textProviderConfigId: 'provider-1', lease: 1, modelId: 'deepseek-v4-flash', reasoningEffort: 'high',
        warnings: [], errorCode: null, errorMessage: null, startedAt: now, finishedAt: null, undoneAt: null, createdAt: now, updatedAt: now,
      }}
      events={[]}
      streamState="connected"
      onStart={vi.fn()} onStop={vi.fn()} onMessage={vi.fn()} onAnswer={vi.fn()} onUndo={vi.fn()}
    />);

    expect(screen.queryByLabelText('Agent SSE 状态')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Agent 诊断')).not.toBeInTheDocument();
    expect(screen.queryByText('连接与事件诊断')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Agent 进行中')).toHaveTextContent('准备中');
    expect(screen.queryByText(/SSE LIVE/)).not.toBeInTheDocument();
  });

  it('shows the model turn token count beside the message time', () => {
    const now = '2026-08-31T07:35:10.000Z';
    render(<AgentPanel
      session={{
        id: 'session-1', projectId: 'project-1', title: '画布编排', status: 'SUCCEEDED', prompt: '编排', startRevision: 1, finalRevision: 2,
        brainType: 'codex', textProviderConfigId: null, lease: 1, modelId: 'gpt-5.6-sol', reasoningEffort: 'high',
        warnings: [], errorCode: null, errorMessage: null, startedAt: now, finishedAt: now, undoneAt: null, createdAt: now, updatedAt: now,
      }}
      events={[
        { seq: 1, type: 'agent.text.delta', payload: { role: 'director', turnId: 'turn-1', channel: 'message', delta: '已经整理好人物锚点。' }, createdAt: now },
        { seq: 2, type: 'agent.usage', payload: { role: 'director', turnId: 'turn-1', totalTokens: 12_480, inputTokens: 10_000, outputTokens: 2_480 }, createdAt: now },
      ]}
      onStart={vi.fn()} onStop={vi.fn()} onMessage={vi.fn()} onAnswer={vi.fn()} onUndo={vi.fn()}
    />);

    const message = screen.getByText('已经整理好人物锚点。').closest('.agent-message') as HTMLElement;
    expect(within(message).getByText(/12\.5k Token/)).toHaveAttribute('title', '输入 10k · 输出 2.5k');
  });

  it('renders 1–4 alignment choices plus an in-list user answer option', () => {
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
            { id: 'option-3', label: '镜头级', description: '关键帧与视频成对' },
            { id: 'option-4', label: '资产级', description: '再补齐一致性锚点' },
          ],
        },
        createdAt: now,
      }]}
      onStart={vi.fn()} onStop={vi.fn()} onMessage={vi.fn()} onAnswer={onAnswer} onUndo={vi.fn()}
    />);

    expect(screen.getByRole('button', { name: /精简/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /细致/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /镜头级/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /资产级/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /用户作答/ })).toBeInTheDocument();
    expect(screen.queryByLabelText('自己回答')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /用户作答/ }));
    expect(screen.getByLabelText('自己回答')).toBeInTheDocument();
    expect(screen.getByLabelText('回答选项')).toContainElement(screen.getByLabelText('自己回答'));
    expect(within(screen.getByLabelText('Agent 对齐问题')).getByRole('button', { name: '停止 Agent' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /细致/ }));
    expect(onAnswer).toHaveBeenCalledWith({ questionId: 'question-1', kind: 'option', optionId: 'option-2' });
    expect(screen.getByRole('button', { name: /细致/ })).toHaveTextContent('正在提交');
    expect(screen.getByRole('button', { name: /精简/ })).toBeDisabled();
  });

  it('shows a complete story proposal together with approve, revise, and free-form controls', () => {
    const now = new Date().toISOString();
    render(<AgentPanel
      session={{
        id: 'session-1', projectId: 'project-1', title: '白白30秒短剧', status: 'RUNNING', prompt: '@白白.png 30秒短剧', startRevision: 1, finalRevision: null,
        brainType: 'codex', textProviderConfigId: null, lease: 1, modelId: 'gpt-5.6-sol', reasoningEffort: 'high',
        warnings: [], errorCode: null, errorMessage: null, startedAt: now, finishedAt: null, undoneAt: null, createdAt: now, updatedAt: now,
      }}
      events={[{
        seq: 3,
        type: 'agent.question',
        payload: {
          id: 'story-question', purpose: 'story-approval', header: '确认剧本方案', question: '这个故事是否可以进入制作？',
          proposal: storyProposal,
          options: [
            { id: 'approve', label: '确认制作', description: '按此方案进入画布制作', action: 'approve' },
            { id: 'revise', label: '继续修改', description: '继续打磨故事', action: 'revise' },
          ],
        },
        createdAt: now,
      }]}
      onStart={vi.fn()} onStop={vi.fn()} onMessage={vi.fn()} onAnswer={vi.fn()} onUndo={vi.fn()}
    />);

    const proposal = screen.getByLabelText('待确认剧本方案');
    expect(within(proposal).getByText('神秘快递')).toBeInTheDocument();
    expect(proposal).toHaveTextContent('30 秒 · 9:16 · 3 个节拍');
    expect(proposal).toHaveTextContent('白白越谨慎，快递盒表现得越像危险物');
    expect(proposal).toHaveTextContent('0–5s发现可疑快递建立悬念');
    expect(screen.getByRole('button', { name: /确认制作/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /继续修改/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /用户作答/ }));
    expect(screen.getByLabelText('自己回答')).toHaveAttribute('placeholder', '说明希望怎么修改，或补充新的要求…');
  });

  it('shows loading while submitting a user-written alignment answer', () => {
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
          id: 'question-2', header: '补充说明', question: '还有哪些必须保留的内容？',
          options: [{ id: 'option-1', label: '没有', description: '按当前信息继续' }],
        },
        createdAt: now,
      }]}
      onStart={vi.fn()} onStop={vi.fn()} onMessage={vi.fn()} onAnswer={onAnswer} onUndo={vi.fn()}
    />);

    fireEvent.click(screen.getByRole('button', { name: /用户作答/ }));
    fireEvent.change(screen.getByLabelText('自己回答'), { target: { value: '按 45 秒成片拆分' } });
    fireEvent.click(screen.getByRole('button', { name: '提交自定义回答' }));
    expect(onAnswer).toHaveBeenCalledWith({ questionId: 'question-2', kind: 'text', text: '按 45 秒成片拆分' });
    expect(screen.getByRole('button', { name: '提交自定义回答' })).toHaveTextContent('正在提交');
    expect(screen.getByLabelText('自己回答')).toBeDisabled();
  });

  it('marks a historical alignment question as answered once its matching answer arrives', () => {
    const now = new Date().toISOString();
    render(<AgentPanel
      session={{
        id: 'session-1', projectId: 'project-1', title: '白白30秒短剧', status: 'RUNNING', prompt: '编排', startRevision: 1, finalRevision: null,
        brainType: 'text', textProviderConfigId: 'provider-1', lease: 1, modelId: 'deepseek-v4-pro', reasoningEffort: 'high',
        warnings: [], errorCode: null, errorMessage: null, startedAt: now, finishedAt: null, undoneAt: null, createdAt: now, updatedAt: now,
      }}
      events={[
        {
          seq: 3,
          type: 'agent.question',
          payload: {
            id: 'question-1', header: '短剧基调', question: '你希望“白白”的30秒短剧是哪种方向？',
            options: [{ id: 'option-1', label: '搞笑反转', description: '结尾制造反差' }],
          },
          createdAt: now,
        },
        {
          seq: 4,
          type: 'user.answer',
          payload: { questionId: 'question-1', kind: 'option', optionId: 'option-1', answer: '搞笑反转' },
          createdAt: now,
        },
      ]}
      onStart={vi.fn()} onStop={vi.fn()} onMessage={vi.fn()} onAnswer={vi.fn()} onUndo={vi.fn()}
    />);

    const question = screen.getByText('你希望“白白”的30秒短剧是哪种方向？').closest('.agent-timeline-question') as HTMLElement;
    expect(question).toHaveTextContent('已回答');
    expect(question).not.toHaveTextContent('等待你');
    expect(within(question).getByText('搞笑反转')).toBeInTheDocument();
    expect(question.querySelector('.agent-question-answer')).toHaveTextContent('你搞笑反转');
    expect(document.querySelector('.agent-message.role-user')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Agent 对齐问题')).not.toBeInTheDocument();
  });

  it('does not revive an unanswered question after the session ended and resumed', () => {
    const now = new Date().toISOString();
    render(<AgentPanel
      session={{
        id: 'session-1', projectId: 'project-1', title: '画布编排', status: 'RUNNING', prompt: '编排', startRevision: 1, finalRevision: null,
        brainType: 'codex', textProviderConfigId: null, lease: 2, modelId: 'gpt-5.6-sol', reasoningEffort: 'high',
        warnings: [], errorCode: null, errorMessage: null, startedAt: now, finishedAt: null, undoneAt: null, createdAt: now, updatedAt: now,
      }}
      events={[
        {
          seq: 3,
          type: 'agent.question',
          payload: {
            id: 'stale-question', header: '画布写接口仍报错', question: '请确认修复部署后再继续。',
            options: [{ id: 'retry', label: '已部署，立即重试', description: '继续执行' }],
          },
          createdAt: now,
        },
        { seq: 4, type: 'session.status', payload: { status: 'FAILED' }, createdAt: now },
        { seq: 5, type: 'session.status', payload: { status: 'QUEUED', resumed: true, lease: 2 }, createdAt: now },
        { seq: 6, type: 'session.status', payload: { status: 'RUNNING' }, createdAt: now },
      ]}
      onStart={vi.fn()} onStop={vi.fn()} onMessage={vi.fn()} onAnswer={vi.fn()} onUndo={vi.fn()}
    />);

    expect(screen.queryByLabelText('Agent 对齐问题')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Agent 输入操作')).toBeInTheDocument();
    expect(screen.getByLabelText('Agent 进行中')).not.toHaveTextContent('等待你');
  });

  it('keeps the approved story proposal in history and marks it as confirmed', () => {
    const now = new Date().toISOString();
    render(<AgentPanel
      session={{
        id: 'session-1', projectId: 'project-1', title: '白白30秒短剧', status: 'RUNNING', prompt: '@白白.png 30秒短剧', startRevision: 1, finalRevision: null,
        brainType: 'codex', textProviderConfigId: null, lease: 1, modelId: 'gpt-5.6-sol', reasoningEffort: 'high',
        warnings: [], errorCode: null, errorMessage: null, startedAt: now, finishedAt: null, undoneAt: null, createdAt: now, updatedAt: now,
      }}
      events={[
        {
          seq: 3,
          type: 'agent.question',
          payload: {
            id: 'story-question', purpose: 'story-approval', header: '确认剧本方案', question: '这个故事是否可以进入制作？',
            proposal: storyProposal,
            options: [
              { id: 'approve', label: '确认制作', description: '按此方案进入画布制作', action: 'approve' },
              { id: 'revise', label: '继续修改', description: '继续打磨故事', action: 'revise' },
            ],
          },
          createdAt: now,
        },
        {
          seq: 4,
          type: 'user.answer',
          payload: { questionId: 'story-question', purpose: 'story-approval', kind: 'option', optionId: 'approve', action: 'approve', answer: '确认制作' },
          createdAt: now,
        },
      ]}
      onStart={vi.fn()} onStop={vi.fn()} onMessage={vi.fn()} onAnswer={vi.fn()} onUndo={vi.fn()}
    />);

    const proposal = screen.getByLabelText('已确认剧本方案');
    expect(proposal.closest('details')).not.toHaveAttribute('open');
    fireEvent.click(screen.getByText('查看已确认剧本'));
    expect(proposal.closest('details')).toHaveAttribute('open');
    expect(proposal).toHaveTextContent('神秘快递');
    expect(proposal.closest('.agent-timeline-question')).toHaveTextContent('已确认');
    expect(screen.queryByLabelText('Agent 对齐问题')).not.toBeInTheDocument();
  });

  it.each([false, true])('shows typed production roles and clearly labels pilot=%s without claiming a complete MV', (pilot) => {
    const now = new Date().toISOString();
    const hash = 'a'.repeat(64);
    render(<AgentPanel
      session={{
        id: 'session-1', projectId: 'project-1', title: '多镜头制片', status: 'RUNNING', prompt: '制作一条短片', startRevision: 0, finalRevision: null,
        brainType: 'codex', textProviderConfigId: null, lease: 1, modelId: 'gpt-5.6-sol', reasoningEffort: 'high',
        warnings: [], errorCode: null, errorMessage: null, startedAt: now, finishedAt: null, undoneAt: null, createdAt: now, updatedAt: now,
      }}
      events={[
        { seq: 1, type: 'production.routing.completed', payload: { planId: 'plan-1', profile: 'MULTI_SHOT', assignments: [{ role: 'STORY_EDITOR', required: true }, { role: 'PROMPT_AUTHOR', required: true }, { role: 'CRITIC', required: true }] }, createdAt: now },
        { seq: 2, type: 'production.role.started', payload: { role: 'STORY_EDITOR' }, createdAt: now },
        { seq: 3, type: 'production.role.completed', payload: { role: 'STORY_EDITOR' }, createdAt: now },
        { seq: 4, type: 'production.artifact.accepted', payload: { artifactId: 'story-1', kind: 'STORY', version: 1, contentHash: hash }, createdAt: now },
        { seq: 5, type: 'production.role.completed', payload: { role: 'PROMPT_AUTHOR' }, createdAt: now },
        { seq: 6, type: 'production.artifact.accepted', payload: { artifactId: 'prompt-1', kind: 'PROMPT_PACKAGE', version: 1, contentHash: hash }, createdAt: now },
        { seq: 7, type: 'production.role.completed', payload: { role: 'CRITIC' }, createdAt: now },
        { seq: 8, type: 'production.review.completed', payload: { reviewId: 'review-1', verdict: 'PASS', issueCount: 0 }, createdAt: now },
        { seq: 9, type: 'production.gate.passed', payload: { phase: 'REVIEW_ADOPTION' }, createdAt: now },
        { seq: 10, type: 'production.preview.ready', payload: {
          receipt: { schemaVersion: 'production-preview-receipt.v1', requestId: 'request-1', sessionId: 'session-1', planId: 'plan-1', planHash: hash, compileHash: hash, baseRevision: 0, expiresAt: now },
          gateResult: { valid: true, issues: [] },
          summary: { ...(pilot ? { pilotShotIds: ['shot-1'] } : {}), createNodes: 5, updateNodes: 0, deleteNodes: 0, createGroups: 0, updateGroups: 0, deleteGroups: 0, connectEdges: 4, disconnectEdges: 0, totalDurationMs: 5_000, shotCount: 1, timeline: [{ shotId: 'shot-1', editStartMs: 0, editEndMs: 5_000, editDurationMs: 5_000, generationDurationMs: 5_000, sourceStartMs: 0, sourceEndMs: 5_000 }], destructive: false },
          stableKeyMap: { 'production:shot': 'node-1' }, warnings: [], requiresApproval: false,
        }, createdAt: now },
        { seq: 11, type: 'production.commit.completed', payload: { resultRevision: 1 }, createdAt: now },
      ]}
      onStart={vi.fn()} onStop={vi.fn()} onMessage={vi.fn()} onAnswer={vi.fn()} onUndo={vi.fn()}
    />);

    const plan = screen.getByLabelText('制片计划进度');
    expect(plan).toHaveTextContent('多镜头');
    expect(plan).toHaveTextContent('已写入画布');
    expect(plan).toHaveTextContent('剧本编辑必需完成');
    expect(plan).toHaveTextContent('生成提示词必需完成');
    expect(within(screen.getByLabelText('制片产物与评审')).getByText('剧本')).toBeInTheDocument();
    expect(screen.getByLabelText('编译预览摘要')).toHaveTextContent(pilot ? '镜头1全曲5s变更9风险纯新增' : '镜头1时长5s变更9风险纯新增');
    if (pilot) { expect(screen.getByLabelText('编译预览摘要')).toHaveTextContent('本批节点预览'); expect(screen.getByLabelText('编译预览摘要')).toHaveTextContent('完整 MV 尚未完成'); }
    expect(screen.getByLabelText('镜头时长覆盖')).toHaveTextContent('15s');
    expect(screen.getByLabelText('编译预览摘要')).toHaveTextContent('已原子写入 revision 1');
  });

  it('surfaces gate fixes and makes destructive preview approval explicit', () => {
    const now = new Date().toISOString();
    const hash = 'b'.repeat(64);
    render(<AgentPanel
      session={{
        id: 'session-1', projectId: 'project-1', title: '风险预览', status: 'RUNNING', prompt: '重做现有短片', startRevision: 4, finalRevision: null,
        brainType: 'codex', textProviderConfigId: null, lease: 1, modelId: 'gpt-5.6-sol', reasoningEffort: 'high',
        warnings: [], errorCode: null, errorMessage: null, startedAt: now, finishedAt: null, undoneAt: null, createdAt: now, updatedAt: now,
      }}
      events={[
        { seq: 1, type: 'production.routing.completed', payload: { planId: 'plan-2', profile: 'MULTI_SHOT', assignments: [{ role: 'CINEMATOGRAPHER', required: true }] }, createdAt: now },
        { seq: 2, type: 'production.gate.failed', payload: { issues: [{ gate: 'CONTINUITY', severity: 'BLOCKER', code: 'PRODUCTION_SHOT_STATE_DISCONTINUITY', message: '镜头状态不连续', artifactId: 'shot-2', targetPath: 'content.startState', suggestedFix: '让下一镜承接上一镜终态' }] }, createdAt: now },
        { seq: 3, type: 'production.preview.ready', payload: {
          receipt: { schemaVersion: 'production-preview-receipt.v1', requestId: 'request-2', sessionId: 'session-1', planId: 'plan-2', planHash: hash, compileHash: hash, baseRevision: 4, expiresAt: now },
          gateResult: { valid: true, issues: [] },
          summary: { createNodes: 1, updateNodes: 2, deleteNodes: 3, createGroups: 0, updateGroups: 0, deleteGroups: 0, connectEdges: 1, disconnectEdges: 2, totalDurationMs: 10_000, shotCount: 2, destructive: true },
          stableKeyMap: {}, warnings: [], requiresApproval: true,
        }, createdAt: now },
        { seq: 4, type: 'agent.question', payload: {
          id: 'destructive-question', purpose: 'destructive-approval', header: '确认覆盖现有结果', question: '预览会删除 3 个节点，是否继续？',
          options: [{ id: 'approve', label: '继续提交', description: '按当前预览写入', action: 'approve' }, { id: 'revise', label: '返回修改', description: '保留现有内容', action: 'revise' }],
        }, createdAt: now },
      ]}
      onStart={vi.fn()} onStop={vi.fn()} onMessage={vi.fn()} onAnswer={vi.fn()} onUndo={vi.fn()}
    />);

    expect(screen.getByLabelText('制片计划进度')).toHaveTextContent('门禁阻塞');
    expect(screen.getByLabelText('编译预览摘要')).toHaveTextContent('风险需确认');
    expect(screen.getByText('镜头状态不连续')).toBeVisible();
    expect(screen.getByText(/PRODUCTION_SHOT_STATE_DISCONTINUITY/)).not.toBeVisible();
    expect(screen.getByText('让下一镜承接上一镜终态')).toBeInTheDocument();
    expect(screen.getByLabelText('Agent 对齐问题')).toHaveTextContent('确认前不会删除、覆盖或使现有结果失效');
    fireEvent.click(screen.getByRole('button', { name: /用户作答/ }));
    expect(screen.getByLabelText('自己回答')).toHaveAttribute('placeholder', '说明哪些现有内容不能删除或覆盖…');
  });
});
