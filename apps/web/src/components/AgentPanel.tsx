import {
  activeAgentSessionStatuses,
  agentQuestionSchema,
  type AgentBrain,
  type AgentEventDto,
  type AgentQuestion,
  type AgentSessionDto,
  type AgentSessionAnswerInput,
  type AgentSessionMessageInput,
  type CanvasNode,
  type CodexProviderStatus,
  type CreateAgentSessionInput,
  type GenerationDefaults,
  type RichTextContent,
  type TextProviderConfigDto,
} from '@uvb/contracts';
import { ArrowLeft, Bot, ChevronRight, CircleAlert, History, LoaderCircle, MessageSquarePlus, RotateCcw, Send, Square, Wrench } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import type { WorkflowNode } from '../types';
import RichTextEditor from './RichTextEditor';
import AppSelect from './ui/AppSelect';

interface AgentPanelProps {
  session: AgentSessionDto | null;
  sessions?: AgentSessionDto[];
  events: AgentEventDto[];
  busy?: 'start' | 'stop' | 'message' | 'answer' | 'undo' | null;
  textProviderConfigs?: TextProviderConfigDto[];
  codexStatus?: CodexProviderStatus | null;
  generationDefaults?: GenerationDefaults;
  canvasNodes?: CanvasNode[];
  onStart: (input: CreateAgentSessionInput) => void;
  onStop: () => void;
  onMessage: (input: AgentSessionMessageInput) => void;
  onAnswer: (input: AgentSessionAnswerInput) => void;
  onUndo: () => void;
  onSelectSession?: (sessionId: string) => void;
  onNewConversation?: () => void;
}

const deepSeekResponsesModels = new Set(['deepseek-v4-flash', 'deepseek-v4-pro', 'deepseek-v4-flash-vision-exp']);

export interface AgentBrainOption {
  key: string;
  label: string;
  description: string;
  brain: AgentBrain;
}

export function availableAgentBrains(input: { codexConnected: boolean; textProviderConfigs: TextProviderConfigDto[] }): AgentBrainOption[] {
  const options: AgentBrainOption[] = input.codexConnected ? [{
    key: 'codex',
    label: 'Codex / ChatGPT',
    description: '使用设置中的 Codex 模型与推理强度',
    brain: { type: 'codex' },
  }] : [];
  for (const provider of input.textProviderConfigs) {
    if (provider.kind !== 'deepseek') continue;
    for (const model of provider.models) {
      if (!deepSeekResponsesModels.has(model.id)) continue;
      options.push({
        key: `text:${provider.id}:${model.id}`,
        label: `${provider.name} / ${model.id}`,
        description: 'Responses API，无需 ChatGPT 登录',
        brain: { type: 'text', textProviderConfigId: provider.id, modelId: model.id, reasoningEffort: 'high' },
      });
    }
  }
  return options;
}

const emptyRichText = (): RichTextContent => ({ html: '<p></p>', template: '', mentions: [] });

function mentionText(content: RichTextContent, nodes: WorkflowNode[]): string {
  const names = new Map(nodes.map((node) => [node.id, node.data.name]));
  return content.template.replace(/\{\{node:([^{}]+)\}\}/g, (_match, id: string) => `@${names.get(id) ?? id}`).trim();
}

const statusLabels: Record<AgentSessionDto['status'], string> = {
  QUEUED: '已排队', PLANNING: '正在规划', RUNNING: '正在修改画布', REVIEWING: '连续性复核',
  STOPPING: '正在停止', STOPPED: '已停止', SUCCEEDED: '已完成', FAILED: '失败',
};
const roleLabels: Record<string, string> = {
  orchestrator: '编排器', story: 'Story Planner', architect: 'Canvas Architect', director: 'Director', reviewer: 'Continuity Reviewer', subagent: '子 Agent', user: '你',
};

const record = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};

type TimelineItem =
  | { kind: 'message'; role: string; agentId: string | null; name: string | null; channel: AgentTextChannel; text: string; seq: number; lastSeq: number; delta: boolean; createdAt: string }
  | { kind: 'event'; event: AgentEventDto };

type AgentTextChannel = 'message' | 'plan' | 'reasoning';
const textChannelLabels: Record<AgentTextChannel, string> = { message: '播报', plan: '规划', reasoning: '思考摘要' };
const childRoles = new Set(['subagent', 'story', 'architect', 'reviewer']);
const lifecycleEvents = new Set(['agent.started', 'agent.completed', 'agent.failed']);

function textChannel(payload: Record<string, unknown>): AgentTextChannel {
  return payload.channel === 'plan' || payload.channel === 'reasoning' ? payload.channel : 'message';
}

function isChildAgentEvent(payload: Record<string, unknown>): boolean {
  return typeof payload.role === 'string' && childRoles.has(payload.role);
}

function childAgentKey(payload: Record<string, unknown>): string | null {
  if (!isChildAgentEvent(payload)) return null;
  if (typeof payload.agentId === 'string') return payload.agentId;
  return typeof payload.role === 'string' ? payload.role : null;
}

function buildTimeline(events: AgentEventDto[]): TimelineItem[] {
  const items: TimelineItem[] = [];
  const sorted = [...events].sort((left, right) => left.seq - right.seq);
  const latestChildLifecycle = new Map<string, number>();
  for (const event of sorted) {
    const payload = record(event.payload);
    const key = lifecycleEvents.has(event.type) ? childAgentKey(payload) : null;
    if (key) latestChildLifecycle.set(key, event.seq);
  }
  for (const event of sorted) {
    const payload = record(event.payload);
    const childKey = childAgentKey(payload);
    if (childKey) {
      if (lifecycleEvents.has(event.type) && latestChildLifecycle.get(childKey) === event.seq) {
        items.push({ kind: 'event', event });
      }
      continue;
    }
    if (event.type === 'agent.text.delta' || event.type === 'agent.message' || event.type === 'user.answer') {
      const role = event.type === 'user.answer' ? 'user' : typeof payload.role === 'string' ? payload.role : 'director';
      const agentId = typeof payload.agentId === 'string' ? payload.agentId : null;
      const name = typeof payload.name === 'string' ? payload.name : null;
      const channel = textChannel(payload);
      const text = typeof payload.delta === 'string' ? payload.delta
        : typeof payload.text === 'string' ? payload.text
          : typeof payload.answer === 'string' ? payload.answer : '';
      if (!text) continue;
      const previous = items.at(-1);
      if (event.type === 'agent.text.delta' && previous?.kind === 'message' && previous.delta && previous.role === role && previous.agentId === agentId && previous.channel === channel) {
        previous.text += text;
        previous.lastSeq = event.seq;
      } else {
        items.push({ kind: 'message', role, agentId, name, channel, text, seq: event.seq, lastSeq: event.seq, delta: event.type === 'agent.text.delta', createdAt: event.createdAt });
      }
      continue;
    }
    items.push({ kind: 'event', event });
  }
  return items;
}

type AgentTraceId = string;

interface AgentTrace {
  id: AgentTraceId;
  role: string;
  name: string;
  events: AgentEventDto[];
  started: AgentEventDto | undefined;
  completed: AgentEventDto | undefined;
  failed: AgentEventDto | undefined;
  streamedText: string;
}

const traceRoles = new Set(['story', 'architect', 'director', 'reviewer']);

function traceId(payload: Record<string, unknown>): AgentTraceId | null {
  if (typeof payload.agentId === 'string') return payload.agentId;
  return typeof payload.role === 'string' && traceRoles.has(payload.role) ? payload.role : null;
}

function buildAgentTrace(events: AgentEventDto[], id: AgentTraceId): AgentTrace {
  const related = [...events].sort((left, right) => left.seq - right.seq).filter((event) => {
    const payload = record(event.payload);
    if (payload.agentId === id) return true;
    if (payload.agentId === undefined && payload.role === id) return true;
    return id === 'director' && (event.type.startsWith('tool.') || event.type === 'canvas.operations' || event.type === 'agent.question' || event.type === 'user.answer');
  });
  const started = related.find((event) => event.type === 'agent.started');
  const startedPayload = record(started?.payload);
  const role = typeof startedPayload.role === 'string' ? startedPayload.role : id;
  return {
    id,
    role,
    name: typeof startedPayload.name === 'string' ? startedPayload.name : roleLabels[role] ?? role,
    events: related,
    started,
    completed: [...related].reverse().find((event) => event.type === 'agent.completed'),
    failed: [...related].reverse().find((event) => event.type === 'agent.failed'),
    streamedText: related.filter((event) => event.type === 'agent.text.delta').reduce((text, event, index, deltas) => {
      const payload = record(event.payload);
      const previous = index > 0 ? record(deltas[index - 1]?.payload) : null;
      const separator = previous && textChannel(previous) !== textChannel(payload) ? `\n\n**${textChannelLabels[textChannel(payload)]}**\n\n` : '';
      return `${text}${separator}${String(payload.delta ?? '')}`;
    }, ''),
  };
}

const factLabels: Record<string, string> = {
  request: '请求', canvasRevision: '画布版本', canvasNodeCount: '已有节点', assetCount: '可用素材', referencedNodes: '引用节点',
  storyPlan: '叙事规划', architecturePlan: '画布规划', reviewRound: '复核轮次',
  beats: '叙事节拍', title: '标题', purpose: '作用', inputs: '输入素材', assetNeeds: '素材需求', constraints: '约束',
  nodes: '节点建议', type: '类型', name: '名称', configHints: '配置提示', connections: '连接建议', source: '来源', target: '目标', reason: '原因',
  warnings: '警告', approved: '通过', corrections: '修正意见', valid: '结构有效', revision: '画布版本', operationCount: '操作数',
};

function FactValue({ value, depth = 0 }: { value: unknown; depth?: number }) {
  if (value === null || value === undefined) return <span className="agent-fact-empty">无</span>;
  if (typeof value === 'boolean') return <span className={`agent-fact-boolean ${value ? 'yes' : 'no'}`}>{value ? '是' : '否'}</span>;
  if (typeof value === 'string' || typeof value === 'number') return <span>{String(value)}</span>;
  if (Array.isArray(value)) {
    if (!value.length) return <span className="agent-fact-empty">无</span>;
    const scalar = value.every((item) => ['string', 'number', 'boolean'].includes(typeof item));
    return scalar
      ? <div className="agent-fact-tags">{value.map((item, index) => <span key={`${String(item)}-${index}`}>{String(item)}</span>)}</div>
      : <div className="agent-fact-list">{value.map((item, index) => <article key={index}><span className="agent-fact-index">{String(index + 1).padStart(2, '0')}</span><FactValue value={item} depth={depth + 1} /></article>)}</div>;
  }
  if (typeof value === 'object') {
    return <dl className={`agent-fact-record depth-${Math.min(depth, 2)}`}>{Object.entries(value as Record<string, unknown>).map(([key, child]) => <div key={key}>
      <dt>{factLabels[key] ?? key}</dt><dd><FactValue value={child} depth={depth + 1} /></dd>
    </div>)}</dl>;
  }
  return <span>{String(value)}</span>;
}

function EventStamp({ event }: { event: AgentEventDto }) {
  const date = new Date(event.createdAt);
  const time = Number.isNaN(date.getTime()) ? '' : date.toLocaleTimeString('zh-CN', { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' });
  return <small className="agent-event-stamp"><b>#{event.seq}</b>{time}</small>;
}

function outputSummary(output: unknown): string | null {
  const value = record(output);
  if (Array.isArray(value.beats)) return `${value.beats.length} 个叙事节拍`;
  if (Array.isArray(value.nodes)) return `${value.nodes.length} 个节点建议`;
  if (typeof value.approved === 'boolean') return value.approved ? '复核通过' : '需要修正';
  return null;
}

function TimelineEvent({ event, onOpenAgent }: { event: AgentEventDto; onOpenAgent: (id: AgentTraceId) => void }) {
  const payload = record(event.payload);
  if (event.type === 'agent.started' || event.type === 'agent.completed' || event.type === 'agent.failed') {
    const id = traceId(payload);
    if (!id) return null;
    const role = typeof payload.role === 'string' ? payload.role : id;
    const label = typeof payload.name === 'string' ? payload.name : roleLabels[role] ?? role;
    if (role === 'director' || role === 'orchestrator') {
      const message = event.type === 'agent.started' ? `${label} 已开始处理`
        : event.type === 'agent.completed' ? `${label} 已完成本轮` : `${label} 执行失败`;
      return <article className={`agent-timeline-event agent-timeline-progress ${event.type.replace('.', '-')}`}><span className="agent-event-pulse" /><span className="agent-event-copy"><strong>{label}</strong><span>{message}</span></span><EventStamp event={event} /></article>;
    }
    const parent = typeof payload.parentRole === 'string' ? roleLabels[payload.parentRole] ?? payload.parentRole : '编排器';
    const summary = event.type === 'agent.started'
      ? `${parent} 调用子 Agent`
      : event.type === 'agent.completed' ? outputSummary(payload.output) ?? '已返回结果' : '执行失败';
    const accessibleLabel = event.type === 'agent.started' ? `查看 ${label} 详情`
      : event.type === 'agent.completed' ? `查看 ${label} 事实输出` : `查看 ${label} 错误详情`;
    return <button type="button" className={`agent-timeline-event agent-timeline-agent ${event.type.replace('.', '-')}`} aria-label={accessibleLabel} onClick={() => onOpenAgent(id)}>
      <span className="agent-event-icon"><Bot size={12} /></span>
      <span className="agent-event-copy"><small>{summary}</small><strong>{label}</strong>{event.type === 'agent.started' && typeof payload.task === 'string' && <em>{payload.task}</em>}</span>
      <EventStamp event={event} /><ChevronRight className="agent-event-chevron" size={13} />
    </button>;
  }
  if (event.type === 'agent.progress') {
    const role = typeof payload.role === 'string' ? payload.role : 'orchestrator';
    const label = typeof payload.name === 'string' ? payload.name : roleLabels[role] ?? role;
    return <article className="agent-timeline-event agent-timeline-progress"><span className="agent-event-pulse" /><span className="agent-event-copy"><strong>{label}</strong><span>{String(payload.message ?? '正在处理')}</span></span><EventStamp event={event} /></article>;
  }
  if (event.type === 'agent.question') {
    const parsed = agentQuestionSchema.safeParse(payload);
    if (!parsed.success) return null;
    return <article className="agent-timeline-event agent-timeline-question"><Bot size={12} /><span className="agent-event-copy"><strong>{parsed.data.header}</strong><span>{parsed.data.question}</span></span><small>等待你</small><EventStamp event={event} /></article>;
  }
  if (event.type === 'tool.started' || event.type === 'tool.completed' || event.type === 'tool.failed') {
    const details = event.type === 'tool.started'
      ? payload.arguments ?? payload.input
      : event.type === 'tool.completed' ? payload.result ?? payload.input : payload.message ?? payload.error;
    const caller = typeof payload.agentName === 'string' ? payload.agentName : 'Director';
    return <details className={`agent-timeline-event agent-timeline-tool ${event.type.replace('.', '-')}`}>
      <summary><span className="agent-event-icon"><Wrench size={12} /></span><span className="agent-event-copy"><small>{event.type === 'tool.started' ? `${caller} 调用工具` : event.type === 'tool.completed' ? `工具返回 ${caller}` : '工具调用失败'}</small><code>{String(payload.name ?? 'tool')}</code></span>{typeof payload.operationCount === 'number' && <small>{payload.operationCount} 项</small>}{typeof payload.revision === 'number' && <small>rev {payload.revision}</small>}<EventStamp event={event} /><ChevronRight className="agent-event-chevron" size={13} /></summary>
      {details !== undefined && <div className="agent-event-payload"><FactValue value={details} /></div>}
    </details>;
  }
  if (event.type === 'canvas.operations') {
    const operations = Array.isArray(payload.operations) ? payload.operations.length : 0;
    return <details className="agent-timeline-event agent-timeline-canvas"><summary><Wrench size={12} /><span className="agent-event-copy"><small>Director 写入画布</small><strong>画布已更新</strong></span><small>{operations} 项操作</small>{typeof payload.revision === 'number' && <small>rev {payload.revision}</small>}<EventStamp event={event} /><ChevronRight className="agent-event-chevron" size={13} /></summary><div className="agent-event-payload"><FactValue value={payload.operations} /></div></details>;
  }
  if (event.type === 'warning' || event.type === 'error') {
    return <article className={`agent-timeline-event agent-timeline-${event.type}`}><CircleAlert size={12} /><span className="agent-event-copy">{String(payload.message ?? event.type)}</span><EventStamp event={event} /></article>;
  }
  if (event.type === 'session.status') {
    const status = typeof payload.status === 'string' ? payload.status : '';
    return <article className="agent-timeline-event agent-timeline-status"><i /><span className="agent-event-copy">{statusLabels[status as AgentSessionDto['status']] ?? status}</span><EventStamp event={event} /></article>;
  }
  return null;
}

function AgentTraceDetail({ trace, onBack }: { trace: AgentTrace; onBack: () => void }) {
  const started = record(trace.started?.payload);
  const completed = record(trace.completed?.payload);
  const failed = record(trace.failed?.payload);
  const output = completed.output;
  const label = trace.name;
  const state = trace.failed ? '失败' : trace.completed ? '已完成' : trace.streamedText ? '正在输出' : '等待模型';
  const duration = typeof completed.durationMs === 'number' ? completed.durationMs : typeof failed.durationMs === 'number' ? failed.durationMs : null;
  const activityEvents = trace.events.filter((event) => event.type === 'agent.progress' || event.type.startsWith('tool.'));
  return <div className="agent-trace-detail">
    <button type="button" className="agent-trace-back" aria-label="返回执行轨迹" onClick={onBack}><ArrowLeft size={14} />执行轨迹</button>
    <header className="agent-trace-hero">
      <span className={`agent-trace-avatar ${trace.completed ? 'done' : trace.failed ? 'failed' : 'active'}`}><Bot size={17} /></span>
      <div><span>{typeof started.parentRole === 'string' ? `${roleLabels[started.parentRole] ?? started.parentRole} / 子 Agent` : 'Agent'}</span><h3>{label}</h3><p>{typeof started.task === 'string' ? started.task : '历史事件未保存任务说明'}</p></div>
      <strong>{state}</strong>
    </header>
    <div className="agent-trace-metadata">
      <span>模型 <b>{String(started.modelId ?? '—')}</b></span><span>推理 <b>{String(started.reasoningEffort ?? '—')}</b></span><span>耗时 <b>{duration === null ? '进行中' : formatElapsed(duration)}</b></span>
    </div>
    <section className="agent-trace-section"><div className="agent-trace-section-title"><span>调用输入</span><small>传给该 Agent 的可见上下文</small></div><div className="agent-trace-facts"><FactValue value={started.input ?? { request: '历史事件未保存调用输入' }} /></div></section>
    <section className="agent-trace-section"><div className="agent-trace-section-title"><span>实时输出</span><small>SSE 文本分片按顺序合并</small></div>{trace.streamedText
      ? <div className="agent-trace-stream agent-markdown"><ReactMarkdown>{trace.streamedText}</ReactMarkdown></div>
      : <div className="agent-trace-wait"><span className="agent-event-pulse" />尚未收到第一个文本分片，连接仍在等待模型。</div>}</section>
    <section className="agent-trace-section"><div className="agent-trace-section-title"><span>事实输出</span><small>Agent 完成后保存的原始结果</small></div><div className="agent-trace-facts">{output !== undefined
      ? typeof output === 'string' ? <div className="agent-markdown"><ReactMarkdown>{output}</ReactMarkdown></div> : <FactValue value={output} />
      : trace.failed ? <p className="agent-trace-error">{String(failed.error ?? failed.message ?? 'Agent 执行失败')}</p>
        : <span className="agent-fact-empty">等待 Agent 返回可核查结果</span>}</div></section>
    {activityEvents.length > 0 && <section className="agent-trace-section"><div className="agent-trace-section-title"><span>调用过程</span><small>{activityEvents.length} 条活动</small></div><div className="agent-timeline agent-trace-activity">{activityEvents.map((event) => <TimelineEvent key={event.seq} event={event} onOpenAgent={() => undefined} />)}</div></section>}
    <details className="agent-trace-raw-events"><summary>原始事件序列 · {trace.events.length} 条</summary><ol className="agent-trace-events">{trace.events.map((event) => <li key={event.seq}><b>#{event.seq}</b><code>{event.type}</code><time>{new Date(event.createdAt).toLocaleTimeString('zh-CN', { hour12: false })}</time></li>)}</ol></details>
  </div>;
}

function findPendingQuestion(events: AgentEventDto[]): AgentQuestion | null {
  const pending = new Map<string, AgentQuestion>();
  for (const event of [...events].sort((left, right) => left.seq - right.seq)) {
    if (event.type === 'agent.question') {
      const parsed = agentQuestionSchema.safeParse(event.payload);
      if (parsed.success) pending.set(parsed.data.id, parsed.data);
    }
    if (event.type === 'user.answer') {
      const payload = record(event.payload);
      if (typeof payload.questionId === 'string') pending.delete(payload.questionId);
    }
  }
  return [...pending.values()].at(-1) ?? null;
}

function activityFromEvent(event: AgentEventDto | undefined, status: AgentSessionDto['status']): { role: string; message: string; at: number } {
  if (!event) return { role: '编排器', message: statusLabels[status], at: Date.now() };
  const payload = record(event.payload);
  const role = typeof payload.name === 'string'
    ? payload.name
    : typeof payload.role === 'string' ? roleLabels[payload.role] ?? payload.role : '编排器';
  let message = statusLabels[status];
  if (event.type === 'agent.progress' && typeof payload.message === 'string') message = payload.message;
  else if (event.type === 'agent.question' && typeof payload.question === 'string') message = `等待你确认：${payload.question}`;
  else if (event.type === 'agent.text.delta') message = `${role} 正在输出`;
  else if (event.type === 'agent.started') message = `${role} 已开始工作`;
  else if (event.type === 'agent.completed') message = `${role} 已完成本轮`;
  else if (event.type === 'tool.started') message = `Director 正在调用 ${String(payload.name ?? '工具')}`;
  else if (event.type === 'tool.completed') message = `${String(payload.name ?? '工具')} 调用完成`;
  else if (event.type === 'canvas.operations') message = `画布已更新到 rev ${String(payload.revision ?? '')}`.trim();
  else if (event.type === 'user.answer') message = '已收到你的回答，Director 正在继续';
  return { role, message, at: Date.parse(event.createdAt) || Date.now() };
}

function formatElapsed(milliseconds: number): string {
  const seconds = Math.max(0, Math.floor(milliseconds / 1_000));
  const hours = Math.floor(seconds / 3_600);
  const minutes = Math.floor((seconds % 3_600) / 60);
  const remainder = seconds % 60;
  return [hours, minutes, remainder].map((part) => String(part).padStart(2, '0')).slice(hours ? 0 : 1).join(':');
}

function AgentQuestionComposer({
  question,
  busy,
  onAnswer,
}: { question: AgentQuestion; busy: boolean; onAnswer: (input: AgentSessionAnswerInput) => void }) {
  const [text, setText] = useState('');
  useEffect(() => setText(''), [question.id]);
  return <section className="agent-question-composer" aria-label="Agent 对齐问题">
    <div className="agent-question-heading"><span>{question.header}</span><strong>{question.question}</strong><small>选一个，或者用自己的话回答</small></div>
    <div className="agent-question-options">{question.options.map((option) => <button
      key={option.id}
      type="button"
      disabled={busy}
      aria-label={`${option.label}：${option.description}`}
      onClick={() => onAnswer({ questionId: question.id, kind: 'option', optionId: option.id })}
    ><strong>{option.label}</strong><small>{option.description}</small></button>)}</div>
    <div className="agent-question-own-answer">
      <textarea aria-label="自己回答" value={text} disabled={busy} placeholder="我的想法是…" onChange={(event) => setText(event.target.value)} />
      <button type="button" aria-label="提交自定义回答" disabled={busy || !text.trim()} onClick={() => {
        const answer = text.trim();
        if (answer) onAnswer({ questionId: question.id, kind: 'text', text: answer });
      }}>{busy ? <LoaderCircle className="spin" size={14} /> : <Send size={14} />}</button>
    </div>
  </section>;
}

export default function AgentPanel({
  session,
  sessions = [],
  events,
  busy = null,
  textProviderConfigs = [],
  codexStatus = null,
  generationDefaults,
  canvasNodes = [],
  onStart,
  onStop,
  onMessage,
  onAnswer,
  onUndo,
  onSelectSession,
  onNewConversation,
}: AgentPanelProps) {
  const [prompt, setPrompt] = useState<RichTextContent>(emptyRichText);
  const [message, setMessage] = useState<RichTextContent>(emptyRichText);
  const [messageRevision, setMessageRevision] = useState(0);
  const [brainKey, setBrainKey] = useState('');
  const [reasoningEffort, setReasoningEffort] = useState('high');
  const [selectedAgentId, setSelectedAgentId] = useState<AgentTraceId | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const followStreamRef = useRef(true);
  const active = Boolean(session && activeAgentSessionStatuses.includes(session.status as (typeof activeAgentSessionStatuses)[number]));
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return undefined;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, [active]);
  const mentionCandidates = useMemo<WorkflowNode[]>(() => canvasNodes.map((node) => ({
    id: node.id,
    type: 'workbench',
    position: node.position,
    data: {
      name: node.name,
      kind: node.type,
      glyph: 'NODE',
      summary: node.type,
      nodeType: node.type,
      config: node.config as Record<string, unknown>,
      ...(node.resultSnapshot ? { resultSnapshot: node.resultSnapshot } : {}),
    },
  })), [canvasNodes]);
  const brainOptions = useMemo(() => availableAgentBrains({
    codexConnected: codexStatus?.state === 'CONNECTED',
    textProviderConfigs,
  }), [codexStatus?.state, textProviderConfigs]);
  const defaultBrainKey = useMemo(() => {
    const textDefault = generationDefaults?.text;
    if (textDefault) {
      const match = brainOptions.find((option) => option.brain.type === 'text'
        && option.brain.textProviderConfigId === textDefault.textProviderConfigId
        && option.brain.modelId === textDefault.textModelId);
      if (match) return match.key;
    }
    return brainOptions.find((option) => option.brain.type === 'codex')?.key ?? brainOptions[0]?.key ?? '';
  }, [brainOptions, generationDefaults?.text]);
  const selectedBrainKey = brainOptions.some((option) => option.key === brainKey) ? brainKey : defaultBrainKey;
  const selectedBrain = brainOptions.find((option) => option.key === selectedBrainKey)?.brain;
  const timeline = useMemo(() => buildTimeline(events), [events]);
  const selectedTrace = useMemo(() => selectedAgentId ? buildAgentTrace(events, selectedAgentId) : null, [events, selectedAgentId]);
  const pendingQuestion = useMemo(() => findPendingQuestion(events), [events]);
  const latestEvent = events.reduce<AgentEventDto | undefined>((latest, event) => {
    const payload = record(event.payload);
    if (isChildAgentEvent(payload) && !lifecycleEvents.has(event.type)) return latest;
    return !latest || event.seq > latest.seq ? event : latest;
  }, undefined);
  const activity = session ? activityFromEvent(latestEvent, session.status) : null;
  const startedAt = session ? Date.parse(session.startedAt ?? session.createdAt) : now;
  const quietForSeconds = activity ? Math.max(0, Math.floor((now - activity.at) / 1_000)) : 0;
  const warningEvents = events.filter((event) => event.type === 'warning').flatMap((event) => {
    const payload = record(event.payload);
    return typeof payload.message === 'string' ? [payload.message] : [];
  });
  const warnings = [...new Set([...(session?.warnings ?? []), ...warningEvents])];
  const conversationNav = (sessions.length > 0 || onNewConversation) ? <div className="agent-conversation-nav">
    <span className="agent-conversation-label"><History size={13} />画布对话</span>
    <AppSelect
      ariaLabel="Agent 对话历史"
      value={session?.id ?? ''}
      placeholder="新对话"
      disabled={active || sessions.length === 0}
      onValueChange={(sessionId) => onSelectSession?.(sessionId)}
      options={sessions.map((item) => ({
        value: item.id,
        label: item.title,
        description: `${statusLabels[item.status]} · ${new Date(item.createdAt).toLocaleDateString('zh-CN')}`,
      }))}
    />
    <button type="button" className="agent-new-conversation" aria-label="新建 Agent 对话" disabled={active} onClick={onNewConversation}><MessageSquarePlus size={14} />新对话</button>
  </div> : null;

  useEffect(() => {
    setSelectedAgentId(null);
    followStreamRef.current = true;
  }, [session?.id]);
  useEffect(() => {
    const scroll = scrollRef.current;
    if (selectedAgentId || !followStreamRef.current || !scroll || typeof scroll.scrollTo !== 'function') return;
    scroll.scrollTo({ top: scroll.scrollHeight, behavior: 'smooth' });
  }, [events.length, selectedAgentId]);

  if (!session) return <section className="agent-panel">
    {conversationNav}
    <div className="agent-empty">
      <span><Bot size={22} /></span>
      <h3>让 Agent 直接编排画布</h3>
      <p>Director 会渐进添加和调整节点，但不会执行节点。开始后仍可随时停止。</p>
      <label className="agent-brain-field"><span>智能体大脑</span><AppSelect ariaLabel="智能体大脑" value={selectedBrainKey} onValueChange={(value) => {
        setBrainKey(value);
        const brain = brainOptions.find((option) => option.key === value)?.brain;
        if (brain?.type === 'text') setReasoningEffort(brain.reasoningEffort);
      }} options={brainOptions.map((option) => ({ value: option.key, label: option.label, description: option.description }))} /></label>
      {selectedBrain?.type === 'text' && <label className="agent-brain-field"><span>推理强度</span><AppSelect ariaLabel="Agent 推理强度" value={reasoningEffort} onValueChange={setReasoningEffort} options={['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'].map((effort) => ({ value: effort, label: effort }))} /></label>}
      {!brainOptions.length && <p className="agent-brain-empty">请先在设置中连接 Codex，或添加包含 DeepSeek V4 Responses 模型的生文配置。</p>}
      <label className="agent-composer-label"><span>你想构建什么？支持键入 @ 引用画布节点</span><RichTextEditor ariaLabel="Agent 任务" placeholder="例如：用现有素材构建三幕故事，键入 @ 引用节点" value={prompt} fallback="" upstream={[]} mentionCandidates={mentionCandidates} onChange={setPrompt} onHighlight={() => undefined} /></label>
      <button className="button primary" disabled={!mentionText(prompt, mentionCandidates) || !selectedBrain || busy === 'start'} onClick={() => {
        const value = mentionText(prompt, mentionCandidates);
        if (!value || !selectedBrain) return;
        onStart({
          prompt: value,
          brain: selectedBrain.type === 'text' ? { ...selectedBrain, reasoningEffort } : selectedBrain,
          referencedNodeIds: prompt.mentions,
        });
      }}>
        {busy === 'start' ? <LoaderCircle className="spin" size={14} /> : <Bot size={14} />}{busy === 'start' ? '正在启动…' : '开始编排'}
      </button>
    </div>
  </section>;

  return <section className="agent-panel">
    {conversationNav}
    <header className="agent-session-header">
      <div><span className={`agent-live-dot ${active ? 'active' : ''}`} /><strong>{session.title || statusLabels[session.status]}</strong><small>{statusLabels[session.status]} · {session.modelId} / {session.reasoningEffort}</small></div>
      {active && <button className="button danger-button agent-stop" aria-label="停止 Agent" disabled={busy === 'stop' || session.status === 'STOPPING'} onClick={onStop}><Square size={12} fill="currentColor" />{session.status === 'STOPPING' ? '停止中' : '停止'}</button>}
    </header>
    <div className="agent-panel-scroll" ref={scrollRef} onScroll={(event) => {
      const element = event.currentTarget;
      followStreamRef.current = element.scrollHeight - element.scrollTop - element.clientHeight < 96;
    }}>
      {selectedTrace ? <AgentTraceDetail trace={selectedTrace} onBack={() => { setSelectedAgentId(null); followStreamRef.current = true; }} /> : <>
        <div className="agent-request"><span>任务</span><p>{session.prompt}</p></div>
        {active && activity && <div className={`agent-live-progress ${quietForSeconds >= 60 ? 'slow' : ''}`} aria-label="Agent 实时进度">
          <div><span>实时进度</span><time>已运行 {formatElapsed(now - startedAt)}</time></div>
          <strong>{activity.message}</strong>
          <small>{activity.role} · {quietForSeconds < 2 ? '刚刚有活动' : `${quietForSeconds} 秒前有活动`}</small>
          {!pendingQuestion && quietForSeconds >= 20 && <p>{quietForSeconds >= 60 ? '超过 1 分钟没有新事件，模型或网络响应较慢；可以继续等待或停止。' : '仍在等待模型响应，你仍可随时停止。'}</p>}
          {pendingQuestion && <p className="waiting-user">当前已暂停修改，等待你回答后原地继续。</p>}
        </div>}
        {timeline.length > 0 && <div className="agent-timeline-wrap">
          <div className="agent-timeline-heading"><span>执行轨迹</span><small><i className={active ? 'active' : ''} />SSE {active ? 'LIVE' : 'CLOSED'} · {events.length} EVENTS</small></div>
          <div className="agent-timeline" aria-label="Agent 事件流">{timeline.map((item) => item.kind === 'message'
            ? <article key={`message-${item.seq}`} className={`agent-message role-${item.role}`}><div className="agent-message-heading"><strong>{item.name ?? roleLabels[item.role] ?? item.role}</strong><em>{textChannelLabels[item.channel]}</em><small className="agent-event-stamp"><b>#{item.seq}{item.lastSeq > item.seq ? `–${item.lastSeq}` : ''}</b>{new Date(item.createdAt).toLocaleTimeString('zh-CN', { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' })}</small></div><div className="agent-markdown"><ReactMarkdown>{item.text}</ReactMarkdown></div></article>
            : <TimelineEvent key={`event-${item.event.seq}`} event={item.event} onOpenAgent={setSelectedAgentId} />)}</div>
        </div>}
        {(warnings.length > 0 || session.errorMessage) && <div className="agent-warnings"><span>提醒</span>{session.errorMessage && <p><CircleAlert size={12} />{session.errorMessage}</p>}{warnings.map((warning) => <p key={warning}><CircleAlert size={12} />{warning}</p>)}</div>}
      </>}
    </div>
    {active && pendingQuestion ? <AgentQuestionComposer question={pendingQuestion} busy={busy === 'answer'} onAnswer={onAnswer} /> : active ? <div className="agent-steer">
      <RichTextEditor ariaLabel="给 Director 消息" placeholder="补充要求，支持 @ 引用节点" value={message} fallback="" upstream={[]} mentionCandidates={mentionCandidates} externalRevision={messageRevision} onChange={setMessage} onHighlight={() => undefined} />
      <button aria-label="发送给 Director" disabled={!mentionText(message, mentionCandidates) || busy === 'message'} onClick={() => {
        const value = mentionText(message, mentionCandidates);
        if (!value) return;
        onMessage({ message: value, referencedNodeIds: message.mentions });
        setMessage(emptyRichText());
        setMessageRevision((revision) => revision + 1);
      }}>{busy === 'message' ? <LoaderCircle className="spin" size={14} /> : <Send size={14} />}</button>
    </div> : <footer className="agent-finished-actions">
      <button className="button secondary" disabled={Boolean(session.undoneAt) || busy === 'undo'} onClick={onUndo}><RotateCcw size={13} />{session.undoneAt ? '已撤销' : busy === 'undo' ? '撤销中…' : '撤销本次修改'}</button>
    </footer>}
  </section>;
}
