import { useQuery } from '@tanstack/react-query';
import type { CanvasAgentEventDto, CanvasAgentQuestion, CanvasAgentSessionDto, CanvasAgentSettings, CodexProviderStatus, RichTextContent } from '@uvb/contracts';
import { ArrowLeft, ChevronDown, ChevronRight, History, LoaderCircle, Plus, Send, Square, Users } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { apiFetch, apiJson } from '../lib/api';
import type { WorkflowNode } from '../types';
import RichTextEditor from './RichTextEditor';
import CanvasAgentTimeline, { agentStatusLabels, agentThreadActivity } from './CanvasAgentTimeline';
import AgentMarkdown from './AgentMarkdown';
import AppSelect from './ui/AppSelect';

interface Props {
  projectId: string; canvasId: string; open: boolean; nodes: WorkflowNode[];
  selectedNodeIds: string[]; beforeSend: () => Promise<boolean>;
  onCanvasChange: () => void;
}
const emptyContent: RichTextContent = { html: '', template: '', mentions: [] };
export default function CanvasAgentPanel({ projectId, canvasId, open, nodes, selectedNodeIds, beforeSend, onCanvasChange }: Props) {
  const [sessionId, setSessionId] = useState<string | null>(() => localStorage.getItem('canvas-agent:' + canvasId));
  const [session, setSession] = useState<CanvasAgentSessionDto | null>(null);
  const [events, setEvents] = useState<CanvasAgentEventDto[]>([]);
  const [content, setContent] = useState<RichTextContent>(emptyContent);
  const [editorRevision, setEditorRevision] = useState(0);
  const [threadId, setThreadId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [connected, setConnected] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const changeRef = useRef(onCanvasChange);
  changeRef.current = onCanvasChange;
  const settings = useQuery({ queryKey: ['canvas-agent-settings'], queryFn: () => apiJson<CanvasAgentSettings>('canvas-agent/settings'), enabled: open });
  const codex = useQuery({ queryKey: ['agent-codex'], queryFn: () => apiJson<CodexProviderStatus>('agent-providers/codex'), enabled: open, retry: false });
  const sessions = useQuery({
    queryKey: ['canvas-agent-sessions', canvasId],
    queryFn: () => apiJson<CanvasAgentSessionDto[]>('canvas-agent/sessions?projectId=' + projectId + '&canvasId=' + canvasId),
    enabled: open,
  });
  const brain = session?.brain ?? settings.data?.brain;
  const threads = session?.threads ?? [];
  const children = threads.filter(thread => thread.parentThreadId);
  const selectedThread = threads.find(thread => thread.id === threadId);
  const authenticated = brain?.provider !== 'codex' || codex.data?.state === 'CONNECTED';
  useEffect(() => {
    if (!sessionId) { setSession(null); setEvents([]); setConnected(false); return; }
    localStorage.setItem('canvas-agent:' + canvasId, sessionId);
    const controller = new AbortController();
    let after = 0;
    setSession(null); setEvents([]); setError(''); setThreadId(null);
    const receive = (payload: { type: string; session?: CanvasAgentSessionDto; event?: CanvasAgentEventDto; message?: string }) => {
      if (payload.type === 'snapshot' && payload.session) setSession(payload.session);
      if (payload.type === 'event' && payload.event) {
        const event = payload.event;
        after = Math.max(after, event.id);
        setEvents(items => items.some(item => item.id === event.id) ? items : [...items, event]);
        if (event.type === 'tool.completed' && event.data.changeSet) changeRef.current();
      }
      if (payload.type === 'stream.error') setError(payload.message ?? '连接中断');
    };
    void (async () => {
      while (!controller.signal.aborted) {
        try {
          const response = await apiFetch('canvas-agent/sessions/' + sessionId + '/events?after=' + after, { signal: controller.signal });
          if (!response.body) throw new Error('会话事件流不可用');
          setConnected(true); setError('');
          const reader = response.body.getReader(), decoder = new TextDecoder();
          let buffer = '';
          while (!controller.signal.aborted) {
            const chunk = await reader.read();
            if (chunk.done) break;
            buffer += decoder.decode(chunk.value, { stream: true }).replace(/\r\n/g, '\n');
            let boundary: number;
            while ((boundary = buffer.indexOf('\n\n')) >= 0) {
              const frame = buffer.slice(0, boundary); buffer = buffer.slice(boundary + 2);
              const data = frame.split('\n').filter(line => line.startsWith('data: ')).map(line => line.slice(6)).join('\n');
              if (data) receive(JSON.parse(data));
            }
          }
        } catch (error) {
          if (!controller.signal.aborted) { setConnected(false); setError(error instanceof Error ? error.message : '会话连接中断'); }
        }
        if (!controller.signal.aborted) await new Promise(resolve => { const timer = window.setTimeout(resolve, 2_000); controller.signal.addEventListener('abort', () => { clearTimeout(timer); resolve(undefined); }, { once: true }); });
      }
    })();
    return () => controller.abort();
  }, [sessionId, canvasId]);

  useEffect(() => { if (following.current && scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight; }, [events, session?.questions.length, open, threadId]);
  const openThread = (id: string | null) => { following.current = true; setThreadId(id); };
  const run = async (action: () => Promise<void>) => {
    if (busy) return;
    setBusy(true); setError('');
    try { await action(); } catch (error) { setError(error instanceof Error ? error.message : '操作失败'); } finally { setBusy(false); }
  };
  const send = () => run(async () => {
    if (!brain) throw new Error('请先在系统设置中配置智能体');
    if (!(await beforeSend())) throw new Error('请先处理画布保存问题，再发送任务');
    let current = sessionId;
    if (!current) {
      const created = await apiJson<CanvasAgentSessionDto>('canvas-agent/sessions', { method: 'post', json: { projectId, canvasId, brain } });
      current = created.id; setSession(created); setSessionId(created.id);
      void sessions.refetch();
    }
    const updated = await apiJson<CanvasAgentSessionDto>('canvas-agent/sessions/' + current + '/messages', { method: 'post', json: { text: content.template, selectedNodeIds } });
    setSession(updated); setContent(emptyContent); setEditorRevision(value => value + 1); openThread(null);
  });
  const active = session?.status === 'RUNNING' || session?.status === 'WAITING';
  const task = threadId ? [...events].reverse().find(event => event.type === 'collaboration' && typeof event.data.prompt === 'string' && (event.data.receiverThreadIds as string[] | undefined)?.includes(threadId))?.data.prompt : null;
  return <section className="canvas-agent-panel" hidden={!open} aria-label="画布智能体">
    <header className="canvas-agent-header"><span><strong>对话</strong><small>{session ? agentStatusLabels[session.status] ?? session.status : '新会话'}</small></span><button type="button" className="icon-button quiet" title="新会话" disabled={busy} onClick={() => { setSessionId(null); setSession(null); setContent(emptyContent); setEditorRevision(value => value + 1); setThreadId(null); setError(''); localStorage.removeItem('canvas-agent:' + canvasId); }}><Plus size={15} /></button></header>
    <div className="canvas-agent-configuration"><small>{brain ? (brain.provider === 'codex' ? 'Codex' : 'DeepSeek') + ' · ' + brain.modelId + ' · ' + brain.reasoningEffort : settings.isLoading ? '正在读取配置…' : '尚未配置智能体'}</small><Link to="/settings#canvas-agent-settings">设置</Link></div>
    {(settings.error || codex.error) && <p className="canvas-agent-error" role="alert">{settings.error?.message ?? codex.error?.message}<button type="button" onClick={() => { void settings.refetch(); void codex.refetch(); }}>重试</button></p>}
    {brain?.provider === 'codex' && !authenticated && <p className="canvas-agent-config-notice">{codex.isLoading ? '正在检查 Codex 登录状态…' : codex.data?.issue ?? 'Codex 尚未登录，请到设置页完成设备码登录。'} <Link to="/settings#canvas-agent-settings">前往设置</Link></p>}
    {!!sessions.data?.length && <details className="canvas-agent-history"><summary><History size={13} />历史会话<ChevronDown size={13} /></summary><AppSelect ariaLabel="历史会话" value={sessionId ?? 'new'} options={[{ value: 'new', label: '新会话' }, ...sessions.data.map(item => ({ value: item.id, label: new Date(item.createdAt).toLocaleString() + ' · ' + item.brain.modelId }))]} onValueChange={value => { setSessionId(value === 'new' ? null : value); setSession(null); setThreadId(null); }} /></details>}
    {!!children.length && <details className="canvas-agent-team" open><summary><Users size={13} /><span>协作智能体</span><small>{children.length}</small><ChevronDown size={13} /></summary><div className="canvas-agent-team-list">{children.map(thread => <button type="button" key={thread.id} aria-pressed={threadId === thread.id} onClick={() => openThread(thread.id)}><span><strong title={thread.name ?? '协作智能体'}>{thread.name || '协作智能体'}</strong><small>{agentThreadActivity(thread, events)}</small></span><small className="canvas-agent-thread-status">{agentStatusLabels[thread.status] ?? thread.status}</small><ChevronRight size={13} /></button>)}</div></details>}
    {threadId && <header className="canvas-agent-thread-header"><button type="button" className="icon-button quiet" aria-label="返回主对话" onClick={() => openThread(null)}><ArrowLeft size={15} /></button><strong>{selectedThread?.name ?? '协作智能体'}</strong><small>{agentStatusLabels[selectedThread?.status ?? ''] ?? ''}</small></header>}
    <div className="canvas-agent-conversation" ref={scrollRef} onScroll={() => { const element = scrollRef.current; if (element) following.current = element.scrollHeight - element.scrollTop - element.clientHeight < 60; }}>
      {typeof task === 'string' && !events.some(event => event.threadId === threadId && event.type === 'thread.task') && <details className="canvas-agent-tool"><summary>分配的任务</summary><AgentMarkdown>{task}</AgentMarkdown></details>}
      <CanvasAgentTimeline events={events} threads={threads} threadId={threadId} nodes={nodes} onOpenThread={openThread} />
      {session?.questions.map(question => <AgentQuestionCard key={question.id} question={question} busy={busy} onAnswer={answers => run(async () => {
        const updated = await apiJson<CanvasAgentSessionDto>('canvas-agent/sessions/' + session.id + '/answers/' + question.id, { method: 'post', json: { answers } }); setSession(updated);
      })} />)}
      {(threadId ? selectedThread?.status === 'RUNNING' : session?.status === 'RUNNING') && <div className="canvas-agent-working"><LoaderCircle className="spin" size={13} />{threadId ? '子智能体正在工作' : '正在处理画布'}</div>}
    </div>
    {error && <div className="canvas-agent-error" role="alert">{error}</div>}
    {sessionId && !connected && <small className="canvas-agent-connection">正在连接会话，已提交的任务会继续保留。</small>}
    <form className="canvas-agent-composer" onSubmit={event => { event.preventDefault(); if (content.template.trim()) void send(); }}>
      <RichTextEditor value={content} fallback="" upstream={nodes} ariaLabel="告诉智能体如何修改画布" placeholder="描述任务，输入 @ 选择节点…" showToolbar={false} readOnly={Boolean(session?.questions.length)} externalRevision={editorRevision} onChange={setContent} onHighlight={() => undefined} />
      <footer><small>{content.mentions.length ? '引用 ' + content.mentions.length + ' 个节点' : selectedNodeIds.length ? '已选中 ' + selectedNodeIds.length + ' 个节点' : '当前画布'}</small><div>
        {active && <button type="button" className="button secondary" disabled={busy} onClick={() => void run(async () => setSession(await apiJson<CanvasAgentSessionDto>('canvas-agent/sessions/' + sessionId + '/stop', { method: 'post' })))}><Square size={12} />停止</button>}
        {session && ['PAUSED', 'STOPPED', 'FAILED'].includes(session.status) && !session.questions.length && <button type="button" className="button secondary" disabled={busy || !authenticated} onClick={() => void run(async () => {
          if (!(await beforeSend())) throw new Error('请先处理画布保存问题');
          setSession(await apiJson<CanvasAgentSessionDto>('canvas-agent/sessions/' + sessionId + '/resume', { method: 'post' }));
        })}>继续</button>}
        <button type="submit" className="button primary" disabled={busy || active || !content.template.trim() || !brain || !authenticated}>{busy ? <LoaderCircle className="spin" size={14} /> : <Send size={14} />}发送</button>
      </div></footer>
    </form>
  </section>;
}

export function AgentQuestionCard({ question, busy, onAnswer }: { question: CanvasAgentQuestion; busy: boolean; onAnswer: (answers: Record<string, { answers: string[] }>) => Promise<void> }) {
  const [values, setValues] = useState<Record<string, string>>({});
  const [free, setFree] = useState<Record<string, string>>({});
  const complete = question.questions.every(item => (values[item.id] === '__free__' ? free[item.id] : values[item.id])?.trim());
  return <form className="canvas-agent-question" onSubmit={event => { event.preventDefault(); if (complete) void onAnswer(Object.fromEntries(question.questions.map(item => [item.id, { answers: [values[item.id] === '__free__' ? free[item.id]! : values[item.id]!] }]))); }}>
    <strong>需要你确认方向</strong>
    {question.questions.map(item => <fieldset key={item.id}><legend>{item.question}</legend>
      {item.options?.map(option => <label key={option.label} className={'canvas-agent-option' + (values[item.id] === option.label ? ' selected' : '')}><input type="radio" name={question.id + item.id} checked={values[item.id] === option.label} onChange={() => setValues(current => ({ ...current, [item.id]: option.label }))} /><span>{option.label}<small>{option.description}</small></span></label>)}
      {(item.isOther || !item.options?.length) && <label className="canvas-agent-free">{!!item.options?.length && <span><input type="radio" name={question.id + item.id} checked={values[item.id] === '__free__'} onChange={() => setValues(current => ({ ...current, [item.id]: '__free__' }))} />自行说明</span>}<input type={item.isSecret ? 'password' : 'text'} aria-label={item.question + '：自行说明'} value={free[item.id] ?? ''} onFocus={() => setValues(current => ({ ...current, [item.id]: '__free__' }))} onChange={event => { setValues(current => ({ ...current, [item.id]: '__free__' })); setFree(current => ({ ...current, [item.id]: event.target.value })); }} /></label>}
    </fieldset>)}
    <footer><small>回答前，团队暂停修改画布。</small><button type="submit" className="button primary" disabled={busy || !complete}>提交回答</button></footer>
  </form>;
}
