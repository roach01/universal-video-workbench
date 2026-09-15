import { useQuery } from '@tanstack/react-query';
import type { CanvasAgentBrain, CanvasAgentEventDto, CanvasAgentQuestion, CanvasAgentSessionDto, CodexModel, CodexProviderStatus, TextProviderConfigDto } from '@uvb/contracts';
import { Bot, Check, LoaderCircle, Plus, Send, Settings2, Square, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { apiFetch, apiJson, apiVoid } from '../lib/api';
import AppModal from './ui/AppModal';

const statusLabels: Record<string, string> = { IDLE: '就绪', RUNNING: '工作中', WAITING: '等待回答', STOPPED: '已停止', PAUSED: '待恢复', FAILED: '运行失败', INTERRUPTED: '已中断', DONE: '完成' };
const toolLabels: Record<string, string> = { canvas_inspect: '查看画布', canvas_capabilities: '查询节点配置', canvas_inspect_asset: '查看素材', canvas_apply: '修改画布' };
interface Props {
  projectId: string; canvasId: string; open: boolean; onClose: () => void;
  textProviderConfigs: TextProviderConfigDto[];
  selectedNodeIds: string[]; beforeSend: () => Promise<boolean>;
  onCanvasChange: () => void;
}
export default function CanvasAgentPanel({ projectId, canvasId, open, onClose, textProviderConfigs, selectedNodeIds, beforeSend, onCanvasChange }: Props) {
  const [sessionId, setSessionId] = useState<string | null>(() => localStorage.getItem('canvas-agent:' + canvasId));
  const [session, setSession] = useState<CanvasAgentSessionDto | null>(null);
  const [events, setEvents] = useState<CanvasAgentEventDto[]>([]);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [connected, setConnected] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [brain, setBrain] = useState<CanvasAgentBrain>({ provider: 'codex', modelId: '', reasoningEffort: 'high' });
  const [proxy, setProxy] = useState('');
  const scrollRef = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const changeRef = useRef(onCanvasChange);
  changeRef.current = onCanvasChange;
  const codex = useQuery({
    queryKey: ['agent-codex'], queryFn: () => apiJson<CodexProviderStatus>('agent-providers/codex'),
    enabled: open || settingsOpen,
    refetchInterval: query => query.state.data?.state === 'CONNECTING' ? 2_000 : false,
    retry: false,
  });
  const models = useQuery({
    queryKey: ['agent-codex-models'], queryFn: () => apiJson<CodexModel[]>('agent-providers/codex/models'),
    enabled: (open || settingsOpen) && codex.data?.state === 'CONNECTED', retry: false,
  });
  const sessions = useQuery({
    queryKey: ['canvas-agent-sessions', canvasId],
    queryFn: () => apiJson<CanvasAgentSessionDto[]>('canvas-agent/sessions?projectId=' + projectId + '&canvasId=' + canvasId),
    enabled: open,
  });
  const deepseek = textProviderConfigs.find(config => config.kind === 'deepseek');
  const selectedModel = models.data?.find(model => model.id === brain.modelId);
  const choices = brain.provider === 'codex' ? (models.data ?? []).map(model => ({ id: model.id, label: model.displayName })) : (deepseek?.models ?? []).map(model => ({ id: model.id, label: model.id }));
  const efforts = brain.provider === 'codex' ? selectedModel?.supportedReasoningEfforts.map(effort => effort.effort) ?? [] : ['low', 'high', 'max'];

  useEffect(() => {
    if (sessionId || brain.modelId) return;
    const preferred = models.data?.find(model => model.id === codex.data?.preferences?.modelId) ?? models.data?.find(model => model.isDefault) ?? models.data?.[0];
    if (brain.provider === 'codex' && preferred) setBrain({ provider: 'codex', modelId: preferred.id, reasoningEffort: codex.data?.preferences?.modelId === preferred.id ? codex.data.preferences.reasoningEffort : preferred.defaultReasoningEffort });
    else if (brain.provider === 'deepseek' && deepseek?.models[0]) setBrain({ provider: 'deepseek', providerConfigId: deepseek.id, modelId: deepseek.models[0].id, reasoningEffort: 'high' });
  }, [brain, codex.data, deepseek, models.data, sessionId]);
  useEffect(() => { if (codex.data) setProxy(codex.data.proxyUrl ?? ''); }, [codex.data?.proxyUrl]);

  useEffect(() => {
    if (!sessionId) { setSession(null); setEvents([]); setConnected(false); return; }
    localStorage.setItem('canvas-agent:' + canvasId, sessionId);
    const controller = new AbortController();
    let after = 0;
    setEvents([]); setError('');
    const receive = (payload: { type: string; session?: CanvasAgentSessionDto; event?: CanvasAgentEventDto; message?: string }) => {
      if (payload.type === 'snapshot' && payload.session) { setSession(payload.session); setBrain(payload.session.brain); }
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

  const messages = useMemo(() => {
    const result: Array<{ key: string; role: string; text: string; threadId: string | null }> = [];
    const byItem = new Map<string, number>();
    for (const event of events) {
      if (event.type === 'message' || event.type === 'message.delta') {
        const key = event.threadId + ':' + String(event.data.itemId);
        let index = byItem.get(key);
        if (index === undefined) { index = result.length; byItem.set(key, index); result.push({ key, role: 'agent', text: '', threadId: event.threadId }); }
        result[index]!.text = event.type === 'message' ? String(event.data.text ?? '') : result[index]!.text + String(event.data.text ?? '');
      } else if (event.type === 'user.message') result.push({ key: String(event.id), role: 'user', text: String(event.data.text), threadId: null });
      else if (event.type === 'tool.completed') {
        const change = event.data.changeSet as { changes?: unknown[] } | undefined;
        result.push({ key: String(event.id), role: event.data.success ? 'operation' : 'error', text: (toolLabels[String(event.data.tool)] ?? String(event.data.tool)) + (event.data.success ? change ? ' · 已更新 ' + (change.changes?.length ?? 0) + ' 处' : ' · 完成' : '：' + String(event.data.message ?? '失败')), threadId: event.threadId });
      } else if (event.type === 'error') result.push({ key: String(event.id), role: 'error', text: String(event.data.message), threadId: event.threadId });
      else if (event.type === 'answer') {
        const answers = event.data.answers as Record<string, { answers: string[] }>;
        result.push({ key: String(event.id), role: 'user', text: Object.values(answers).flatMap(answer => answer.answers).join('；'), threadId: null });
      }
    }
    return result;
  }, [events]);
  useEffect(() => { if (following.current && scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight; }, [messages, session?.questions.length, open]);

  const run = async (action: () => Promise<void>) => {
    if (busy) return;
    setBusy(true); setError('');
    try { await action(); } catch (error) { setError(error instanceof Error ? error.message : '操作失败'); } finally { setBusy(false); }
  };
  const send = () => run(async () => {
    if (!(await beforeSend())) throw new Error('请先处理画布保存问题，再发送任务');
    let current = sessionId;
    if (!current) {
      const created = await apiJson<CanvasAgentSessionDto>('canvas-agent/sessions', { method: 'post', json: { projectId, canvasId, brain } });
      current = created.id; setSession(created); setSessionId(created.id);
      void sessions.refetch();
    }
    const updated = await apiJson<CanvasAgentSessionDto>('canvas-agent/sessions/' + current + '/messages', { method: 'post', json: { text, selectedNodeIds } });
    setSession(updated); setText('');
  });
  const active = session?.status === 'RUNNING' || session?.status === 'WAITING';
  return <section className="canvas-agent-panel" hidden={!open} aria-label="画布智能体">
    <header className="canvas-agent-header"><span><Bot size={16} /><strong>画布智能体</strong><small>{session ? statusLabels[session.status] ?? session.status : '新会话'}</small></span><div>
      <button type="button" className="icon-button quiet" title="新会话" disabled={busy} onClick={() => { setSessionId(null); setSession(null); setText(''); setError(''); localStorage.removeItem('canvas-agent:' + canvasId); }}><Plus size={15} /></button>
      <button type="button" className="icon-button quiet" title="Agent 设置" onClick={() => setSettingsOpen(true)}><Settings2 size={15} /></button>
      <button type="button" className="icon-button quiet" title="收起智能体" onClick={onClose}><X size={15} /></button>
    </div></header>
    <div className="canvas-agent-models">
      <select aria-label="Agent 供应商" disabled={Boolean(sessionId)} value={brain.provider} onChange={event => setBrain({ provider: event.target.value as CanvasAgentBrain['provider'], modelId: '', reasoningEffort: 'high', ...(event.target.value === 'deepseek' && deepseek ? { providerConfigId: deepseek.id } : {}) })}><option value="codex">Codex</option><option value="deepseek">DeepSeek</option></select>
      <select aria-label="Agent 模型" disabled={Boolean(sessionId)} value={brain.modelId} onChange={event => {
        const model = models.data?.find(model => model.id === event.target.value);
        setBrain({ ...brain, modelId: event.target.value, reasoningEffort: brain.provider === 'codex' ? model?.defaultReasoningEffort ?? 'high' : 'high' });
      }}><option value="">选择模型</option>{choices.map(model => <option key={model.id} value={model.id}>{model.label}</option>)}{sessionId && !choices.some(model => model.id === brain.modelId) && <option value={brain.modelId}>{brain.modelId}</option>}</select>
      <select aria-label="推理强度" disabled={Boolean(sessionId)} value={brain.reasoningEffort} onChange={event => setBrain({ ...brain, reasoningEffort: event.target.value })}>{[...new Set([...efforts, brain.reasoningEffort])].map(effort => <option key={effort}>{effort}</option>)}</select>
    </div>
    {!!sessions.data?.length && <select className="canvas-agent-history" aria-label="历史会话" value={sessionId ?? ''} onChange={event => { setSessionId(event.target.value || null); setSession(null); }}><option value="">新会话</option>{sessions.data.map(item => <option key={item.id} value={item.id}>{new Date(item.createdAt).toLocaleString()} · {item.brain.modelId}</option>)}</select>}
    {!!session?.threads.filter(thread => thread.parentThreadId).length && <details className="canvas-agent-team"><summary>协作智能体 · {session.threads.filter(thread => thread.parentThreadId).length}</summary>{session.threads.filter(thread => thread.parentThreadId).map(thread => <div key={thread.id}><span>{thread.name || '协作智能体 ' + thread.id.slice(0, 6)}</span><small>{statusLabels[thread.status] ?? thread.status}</small></div>)}</details>}
    <div className="canvas-agent-conversation" ref={scrollRef} onScroll={() => { const element = scrollRef.current; if (element) following.current = element.scrollHeight - element.scrollTop - element.clientHeight < 60; }}>
      {!messages.length && <p className="canvas-agent-empty">告诉我你想如何修改画布。需求较宽泛时，我会先问清楚，再创建或调整节点。</p>}
      {messages.map(message => <div key={message.key} className={'canvas-agent-message ' + message.role}>
        {message.role === 'agent' && <small>{session?.threads.find(thread => thread.id === message.threadId)?.name ?? '智能体'}</small>}
        <p>{message.role === 'operation' && <Check size={12} />}{message.text}</p>
      </div>)}
      {session?.questions.map(question => <AgentQuestionCard key={question.id} question={question} busy={busy} onAnswer={answers => run(async () => {
        const updated = await apiJson<CanvasAgentSessionDto>('canvas-agent/sessions/' + session.id + '/answers/' + question.id, { method: 'post', json: { answers } });
        setSession(updated);
      })} />)}
      {session?.status === 'RUNNING' && <div className="canvas-agent-working"><LoaderCircle className="spin" size={13} />正在处理画布</div>}
    </div>
    {error && <div className="canvas-agent-error" role="alert">{error}</div>}
    {sessionId && !connected && <small className="canvas-agent-connection">正在连接会话，已提交的任务会继续保留。</small>}
    <form className="canvas-agent-composer" onSubmit={event => { event.preventDefault(); if (text.trim()) void send(); }}>
      <textarea aria-label="告诉智能体如何修改画布" placeholder="描述任务，或选中节点后告诉我怎么改…" value={text} onChange={event => setText(event.target.value)} rows={3} disabled={Boolean(session?.questions.length)} />
      <footer><small>{selectedNodeIds.length ? '已选中 ' + selectedNodeIds.length + ' 个节点' : '当前画布'}</small><div>
        {active && <button type="button" className="button secondary" disabled={busy} onClick={() => void run(async () => setSession(await apiJson<CanvasAgentSessionDto>('canvas-agent/sessions/' + sessionId + '/stop', { method: 'post' })))}><Square size={12} />停止</button>}
        {session && ['PAUSED', 'STOPPED', 'FAILED'].includes(session.status) && !session.questions.length && <button type="button" className="button secondary" disabled={busy} onClick={() => void run(async () => {
          if (!(await beforeSend())) throw new Error('请先处理画布保存问题');
          setSession(await apiJson<CanvasAgentSessionDto>('canvas-agent/sessions/' + sessionId + '/resume', { method: 'post' }));
        })}>继续</button>}
        <button type="submit" className="button primary" disabled={busy || active || !text.trim() || !brain.modelId}>{busy ? <LoaderCircle className="spin" size={14} /> : <Send size={14} />}发送</button>
      </div></footer>
    </form>
    {settingsOpen && <AppModal title="Agent 设置" description="Codex 使用设备码登录；DeepSeek 使用系统设置中的服务配置。" onClose={() => setSettingsOpen(false)} closeDisabled={busy} onSubmit={event => { event.preventDefault(); void run(async () => { await apiJson('agent-providers/codex/proxy', { method: 'put', json: { proxyUrl: proxy.trim() || null } }); await codex.refetch(); setSettingsOpen(false); }); }} footer={<><button type="button" className="button secondary" disabled={busy} onClick={() => setSettingsOpen(false)}>取消</button><button type="submit" className="button primary" disabled={busy}>保存设置</button></>}>
      <div className="canvas-agent-account"><strong>Codex</strong><p>{codex.data?.account ? (codex.data.account.email ?? '已登录') + ' · ' + codex.data.account.plan : codex.data?.state === 'CONNECTING' ? '等待设备码授权' : '尚未登录'}</p>
        {codex.data?.login?.verificationUrl && <div className="canvas-agent-device"><a href={codex.data.login.verificationUrl} target="_blank" rel="noreferrer">打开授权页面</a><code>{codex.data.login.userCode}</code><small>在授权页面输入此设备码。</small></div>}
        <div className="canvas-agent-account-actions">
          {codex.data?.state !== 'CONNECTED' && codex.data?.state !== 'CONNECTING' && <button type="button" className="button secondary" disabled={busy} onClick={() => void run(async () => { await apiJson('agent-providers/codex', { method: 'post' }); await codex.refetch(); })}>设备码登录</button>}
          {codex.data?.login && <button type="button" className="button secondary" disabled={busy} onClick={() => void run(async () => { await apiVoid('agent-providers/codex/connect/' + codex.data!.login!.id + '/cancel', { method: 'post' }); await codex.refetch(); })}>取消授权</button>}
          {codex.data?.state === 'CONNECTED' && <button type="button" className="button secondary" disabled={busy} onClick={() => void run(async () => { await apiVoid('agent-providers/codex', { method: 'delete' }); await codex.refetch(); })}>退出登录</button>}
        </div>{codex.data?.issue && <p role="alert">{codex.data.issue}</p>}
      </div>
      <label className="field">Agent 代理地址<input value={proxy} onChange={event => setProxy(event.target.value)} placeholder="留空直连，例如 http://host.docker.internal:7890" /></label>
      <p className="canvas-agent-setting-note">修改代理前请停止正在运行或等待回答的会话。</p>
      <div className="canvas-agent-account"><strong>DeepSeek</strong><p>{deepseek ? deepseek.name + ' · ' + deepseek.models.length + ' 个模型' : '尚未配置，可在系统设置的生文服务中添加。'}</p></div>
      {error && <p role="alert" className="canvas-agent-error">{error}</p>}
    </AppModal>}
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
