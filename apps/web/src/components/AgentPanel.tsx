import {
  activeAgentSessionStatuses,
  agentQuestionSchema,
  type AgentBrain,
  type AgentEventDto,
  type AgentQuestion,
  type AgentSessionDto,
  type AgentSessionAnswerInput,
  type AgentSessionMessageInput,
  type AgentStoryProposal,
  type CanvasNode,
  type CodexProviderStatus,
  type CreateAgentSessionInput,
  type GenerationDefaults,
  type RichTextContent,
  type TextProviderConfigDto,
} from '@uvb/contracts';
import { ArrowDown, ArrowLeft, Bot, Check, ChevronRight, CircleAlert, History, ListTodo, LoaderCircle, MessageSquarePlus, RotateCcw, Send, Square, Wrench } from 'lucide-react';
import { memo, useEffect, useMemo, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import type { AgentEventStreamState } from '../lib/agent-events';
import { buildProductionPanelState } from '../lib/production-plan-events';
import { createReferenceTextFormatter } from '../lib/production-reference-labels';
import type { WorkflowNode } from '../types';
import ProductionPlanPanel from './ProductionPlanPanel';
import AssetReferenceList, { collectReferencedAssetIds, useAssetReferences } from './AssetReferenceList';
import RichTextEditor from './RichTextEditor';
import AppSelect from './ui/AppSelect';
import './AgentPanel.css';

type AgentPanelSession = Omit<AgentSessionDto, 'canvasId' | 'startSettingsRevision' | 'finalSettingsRevision'> & Partial<Pick<AgentSessionDto, 'canvasId' | 'startSettingsRevision' | 'finalSettingsRevision'>>;

interface AgentPanelProps {
  session: AgentPanelSession | null;
  sessions?: AgentPanelSession[];
  events: AgentEventDto[];
  streamState?: AgentEventStreamState;
  busy?: 'start' | 'stop' | 'message' | 'answer' | 'undo' | null;
  textProviderConfigs?: TextProviderConfigDto[];
  codexStatus?: CodexProviderStatus | null;
  generationDefaults?: GenerationDefaults;
  canvasNodes?: CanvasNode[];
  onStart: (input: CreateAgentSessionInput) => void;
  onStop: () => void;
  onMessage: (input: AgentSessionMessageInput) => void;
  onAnswer: (input: AgentSessionAnswerInput) => void | Promise<void>;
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
    description: '使用设置中的 Codex 模型与推理强度 · 支持按需识图',
    brain: { type: 'codex' },
  }] : [];
  for (const provider of input.textProviderConfigs) {
    if (provider.kind !== 'deepseek') continue;
    for (const model of provider.models) {
      if (!deepSeekResponsesModels.has(model.id)) continue;
      options.push({
        key: `text:${provider.id}:${model.id}`,
        label: `${provider.name} / ${model.id}`,
        description: `Responses API，无需 ChatGPT 登录 · ${model.supportsVision ? '已确认支持识图' : '仅文本'}`,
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
  QUEUED: '已排队', PLANNING: '正在规划', RUNNING: '正在处理', REVIEWING: '正在独立复核',
  STOPPING: '正在停止', STOPPED: '已停止', SUCCEEDED: '已完成', FAILED: '失败',
};
const roleLabels: Record<string, string> = {
  orchestrator: '编排器', story: 'Story Planner', architect: 'Canvas Architect', director: '主对话', reviewer: 'Continuity Reviewer', subagent: '子 Agent', user: '你',
};

const record = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};

interface ChildAgentInvocation {
  kind: 'agent';
  id: string;
  agentId: string;
  seq: number;
  spawn: AgentEventDto | undefined;
  spawnFinished: AgentEventDto | undefined;
  started: AgentEventDto | undefined;
  lifecycle: AgentEventDto | undefined;
  stopped: AgentEventDto | undefined;
  latestActivity: AgentEventDto | undefined;
  activityCount: number;
  events: AgentEventDto[];
}

type TimelineItem =
  | { kind: 'message'; role: string; agentId: string | null; name: string | null; turnId: string | null; channel: AgentTextChannel; text: string; seq: number; lastSeq: number; delta: boolean; createdAt: string; usage?: TimelineTokenUsage }
  | { kind: 'tool'; id: string; seq: number; started: AgentEventDto | undefined; finished: AgentEventDto | undefined; stopped?: AgentEventDto }
  | ChildAgentInvocation
  | { kind: 'event'; event: AgentEventDto; answer?: AgentEventDto };

type ToolTimelineItem = Extract<TimelineItem, { kind: 'tool' }>;
type ConversationItem = Exclude<TimelineItem, ChildAgentInvocation> | { kind: 'tool-group'; seq: number; tools: ToolTimelineItem[] };

function groupCompletedToolCalls(items: Exclude<TimelineItem, ChildAgentInvocation>[]): ConversationItem[] {
  const result: ConversationItem[] = [];
  let consecutive: ToolTimelineItem[] = [];
  const flush = () => {
    if (consecutive.length >= 3) result.push({ kind: 'tool-group', seq: consecutive[0]!.seq, tools: consecutive });
    else result.push(...consecutive);
    consecutive = [];
  };
  for (const item of items) {
    if (item.kind === 'tool' && item.finished?.type === 'tool.completed') consecutive.push(item);
    else { flush(); result.push(item); }
  }
  flush();
  return result;
}

type AgentTextChannel = 'message' | 'plan' | 'reasoning';
interface TimelineTokenUsage { totalTokens: number; inputTokens: number; outputTokens: number }
const childRoles = new Set(['subagent', 'story', 'architect', 'reviewer']);
const hiddenMainTools = new Set(['agent.spawn', 'agent.wait', 'agent.list', 'user.ask']);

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

function newChildInvocation(event: AgentEventDto, agentId: string): ChildAgentInvocation {
  return {
    kind: 'agent', id: `child-call:${event.seq}:${encodeURIComponent(agentId)}`, agentId,
    seq: event.seq, spawn: undefined, spawnFinished: undefined, started: undefined,
    lifecycle: undefined, stopped: undefined, latestActivity: undefined, activityCount: 0, events: [],
  };
}

function isFinishedInvocation(invocation: ChildAgentInvocation): boolean {
  return Boolean(invocation.lifecycle || invocation.stopped || invocation.spawnFinished?.type === 'tool.failed');
}

function endsExecution(event: AgentEventDto): boolean {
  const payload = record(event.payload);
  return event.type === 'session.status' && (payload.resumed === true || ['STOPPED', 'FAILED', 'SUCCEEDED'].includes(String(payload.status)));
}

function invocationTaskPrompt(invocation: ChildAgentInvocation): string | null {
  const payload = record((invocation.spawn ?? invocation.spawnFinished)?.payload);
  const input = record(payload.input);
  return typeof input.taskPrompt === 'string' ? input.taskPrompt : null;
}

function childTaskPrompt(payload: Record<string, unknown>): string | null {
  if (typeof payload.task === 'string') return payload.task;
  const input = record(payload.input);
  return typeof input.taskPrompt === 'string' ? input.taskPrompt : null;
}

function buildChildAgentInvocations(events: AgentEventDto[]): ChildAgentInvocation[] {
  const invocations: ChildAgentInvocation[] = [];
  const currentByAgent = new Map<string, ChildAgentInvocation>();
  const spawnByCallId = new Map<string, ChildAgentInvocation>();
  const bindAgent = (invocation: ChildAgentInvocation, agentId: string) => {
    invocation.agentId = agentId;
    currentByAgent.set(agentId, invocation);
  };
  const mergeIntoSpawn = (spawn: ChildAgentInvocation, child: ChildAgentInvocation) => {
    spawn.seq = Math.min(spawn.seq, child.seq);
    spawn.events.push(...child.events);
    spawn.events.sort((left, right) => left.seq - right.seq);
    spawn.started = child.started;
    spawn.lifecycle = child.lifecycle;
    spawn.stopped = child.stopped;
    spawn.latestActivity = child.latestActivity;
    spawn.activityCount += child.activityCount;
    const index = invocations.indexOf(child);
    if (index >= 0) invocations.splice(index, 1);
  };
  for (const event of [...events].sort((left, right) => left.seq - right.seq)) {
    if (endsExecution(event)) {
      for (const invocation of invocations) {
        if (!isFinishedInvocation(invocation)) invocation.stopped = event;
      }
      currentByAgent.clear();
      spawnByCallId.clear();
      continue;
    }
    const payload = record(event.payload);
    const name = String(payload.name ?? '');
    const callId = typeof payload.callId === 'string' ? payload.callId : null;
    const spawnEvent = event.type.startsWith('tool.') && name === 'agent.spawn' && !isChildAgentEvent(payload);
    if (spawnEvent && callId) {
      let invocation = spawnByCallId.get(callId);
      const receiverIds = Array.isArray(payload.receiverAgentIds)
        ? payload.receiverAgentIds.filter((id): id is string => typeof id === 'string')
        : [];
      // Old thin tool acknowledgements do not identify a separate task. Showing
      // an unbound placeholder here leaves a phantom task running forever.
      if (!invocation && event.type === 'tool.completed' && !receiverIds.length && !childTaskPrompt(payload)) continue;
      if (!invocation && event.type !== 'tool.started') {
        const prompt = childTaskPrompt(payload);
        const matches = [...currentByAgent.values()].filter((candidate) => !candidate.spawn && !candidate.spawnFinished
          && (receiverIds.includes(candidate.agentId) || Boolean(prompt && (childTaskPrompt(record(candidate.started?.payload)) === prompt
            || record(record(candidate.started?.payload).input).taskPrompt === prompt))));
        if (matches.length === 1) {
          invocation = matches[0];
          spawnByCallId.set(callId, invocation!);
        }
      }
      if (!invocation) {
        invocation = newChildInvocation(event, `spawn:${callId}`);
        invocation.spawn = event;
        invocations.push(invocation);
        spawnByCallId.set(callId, invocation);
      }
      invocation.events.push(event);
      if (event.type === 'tool.started') invocation.spawn = event;
      else invocation.spawnFinished = event;
      const receiverId = receiverIds[0];
      if (receiverId) {
        const existing = currentByAgent.get(receiverId);
        if (existing && existing !== invocation) mergeIntoSpawn(invocation, existing);
        bindAgent(invocation, receiverId);
      }
      continue;
    }
    const agentId = childAgentKey(payload);
    if (!agentId) continue;
    let invocation = currentByAgent.get(agentId);
    const pendingSpawns = [...spawnByCallId.values()].filter((candidate) => (
      candidate.agentId.startsWith('spawn:') && !isFinishedInvocation(candidate)
    ));
    const taskPrompt = childTaskPrompt(payload);
    const promptMatches = taskPrompt
      ? pendingSpawns.filter((candidate) => invocationTaskPrompt(candidate) === taskPrompt)
      : [];
    const pendingSpawn = promptMatches.length === 1
      ? promptMatches[0]
      : pendingSpawns.length === 1 ? pendingSpawns[0] : undefined;
    if ((!invocation || event.type === 'agent.started' && isFinishedInvocation(invocation)) && pendingSpawn) {
      invocation = pendingSpawn;
      bindAgent(invocation, agentId);
    } else if (!invocation || (event.type === 'agent.started' && (invocation.started || isFinishedInvocation(invocation)))) {
      invocation = newChildInvocation(event, agentId);
      invocations.push(invocation);
      currentByAgent.set(agentId, invocation);
    }
    invocation.events.push(event);
    if (event.type === 'agent.started') invocation.started = event;
    if (event.type === 'agent.completed' || event.type === 'agent.failed') invocation.lifecycle = event;
    if (event.type === 'agent.progress' || event.type === 'agent.text.delta' && payload.channel !== 'reasoning' || event.type.startsWith('tool.')) {
      invocation.latestActivity = event;
      if (event.type === 'agent.progress' || event.type.startsWith('tool.')) invocation.activityCount += 1;
    }
  }
  return invocations;
}

function buildTimeline(events: AgentEventDto[], invocations: ChildAgentInvocation[]): TimelineItem[] {
  const items: TimelineItem[] = [];
  const openTools = new Map<string, Extract<TimelineItem, { kind: 'tool' }>>();
  const childInvocationBySeq = new Map<number, ChildAgentInvocation>();
  const visibleSkillLoads = new Set<string>();
  const sorted = [...events].sort((left, right) => left.seq - right.seq);
  for (const invocation of invocations) {
    for (const event of invocation.events) childInvocationBySeq.set(event.seq, invocation);
  }
  const answersByQuestionId = new Map<string, AgentEventDto>();
  for (const event of sorted) {
    const payload = record(event.payload);
    if (event.type === 'user.answer' && typeof payload.questionId === 'string') {
      answersByQuestionId.set(payload.questionId, event);
    }
  }
  for (const event of sorted) {
    const payload = record(event.payload);
    if (endsExecution(event)) {
      for (const item of openTools.values()) item.stopped = event;
      openTools.clear();
      continue;
    }
    const childInvocation = childInvocationBySeq.get(event.seq);
    if (childInvocation) {
      if (childInvocation.seq === event.seq) items.push(childInvocation);
      continue;
    }
    if (event.type === 'agent.progress') {
      if (payload.state === 'skill_loaded') {
        const key = `${String(payload.skillName ?? '')}:${String(payload.skillVersion ?? '')}`;
        if (!visibleSkillLoads.has(key)) {
          visibleSkillLoads.add(key);
          items.push({ kind: 'event', event });
        }
      }
      continue;
    }
    if (event.type === 'agent.text.delta' || event.type === 'agent.message') {
      const role = typeof payload.role === 'string' ? payload.role : 'director';
      const agentId = typeof payload.agentId === 'string' ? payload.agentId : null;
      const name = typeof payload.name === 'string' ? payload.name : null;
      const turnId = typeof payload.turnId === 'string' ? payload.turnId : null;
      const channel = textChannel(payload);
      if (channel === 'reasoning') continue;
      const text = typeof payload.delta === 'string' ? payload.delta
        : typeof payload.text === 'string' ? payload.text : '';
      if (!text) continue;
      const previous = items.at(-1);
      if (event.type === 'agent.text.delta' && previous?.kind === 'message' && previous.delta && previous.role === role && previous.agentId === agentId && previous.turnId === turnId && previous.channel === channel) {
        previous.text += text;
        previous.lastSeq = event.seq;
      } else {
        items.push({ kind: 'message', role, agentId, name, turnId, channel, text, seq: event.seq, lastSeq: event.seq, delta: event.type === 'agent.text.delta', createdAt: event.createdAt });
      }
      continue;
    }
    if (event.type === 'tool.started' || event.type === 'tool.completed' || event.type === 'tool.failed') {
      if (event.type !== 'tool.failed' && hiddenMainTools.has(String(payload.name ?? ''))) continue;
      const id = typeof payload.callId === 'string'
        ? payload.callId
        : `${String(payload.role ?? 'director')}:${String(payload.name ?? 'tool')}`;
      if (event.type === 'tool.started') {
        const item: Extract<TimelineItem, { kind: 'tool' }> = { kind: 'tool', id, seq: event.seq, started: event, finished: undefined };
        openTools.set(id, item);
        items.push(item);
      } else {
        const item = openTools.get(id);
        if (item) {
          item.finished = event;
          openTools.delete(id);
        } else {
          items.push({ kind: 'tool', id, seq: event.seq, started: undefined, finished: event });
        }
      }
      continue;
    }
    if (event.type === 'session.status' || event.type === 'session.title' || event.type === 'agent.usage' || event.type === 'user.answer') continue;
    if ((event.type === 'agent.started' || event.type === 'agent.completed')
      && (payload.role === 'director' || payload.role === 'orchestrator')) continue;
    if (event.type === 'agent.question' || event.type === 'warning' || event.type === 'error' || event.type === 'agent.failed') {
      const answer = event.type === 'agent.question' && typeof payload.id === 'string'
        ? answersByQuestionId.get(payload.id)
        : undefined;
      items.push(answer ? { kind: 'event', event, answer } : { kind: 'event', event });
    }
  }
  const messages = items.filter((item): item is Extract<TimelineItem, { kind: 'message' }> => item.kind === 'message' && item.role !== 'user');
  let messageCursor = 0;
  let latestMessage: Extract<TimelineItem, { kind: 'message' }> | undefined;
  const latestByTurn = new Map<string, Extract<TimelineItem, { kind: 'message' }>>();
  for (const event of sorted) {
    if (event.type !== 'agent.usage') continue;
    const payload = record(event.payload);
    if (isChildAgentEvent(payload) || typeof payload.totalTokens !== 'number') continue;
    const turnId = typeof payload.turnId === 'string' ? payload.turnId : null;
    while (messageCursor < messages.length && messages[messageCursor]!.lastSeq < event.seq) {
      latestMessage = messages[messageCursor++]!;
      if (latestMessage.turnId) latestByTurn.set(latestMessage.turnId, latestMessage);
    }
    const target = turnId ? latestByTurn.get(turnId) : latestMessage;
    if (target) target.usage = {
      totalTokens: payload.totalTokens,
      inputTokens: typeof payload.inputTokens === 'number' ? payload.inputTokens : 0,
      outputTokens: typeof payload.outputTokens === 'number' ? payload.outputTokens : 0,
    };
  }
  return items;
}

type AgentTraceId = string;

interface AgentTrace {
  id: AgentTraceId;
  role: string;
  name: string;
  events: AgentEventDto[];
  spawn: AgentEventDto | undefined;
  started: AgentEventDto | undefined;
  completed: AgentEventDto | undefined;
  failed: AgentEventDto | undefined;
  stopped: AgentEventDto | undefined;
  streamedText: string;
}

const traceRoles = new Set(['story', 'architect', 'director', 'reviewer']);

function traceId(payload: Record<string, unknown>): AgentTraceId | null {
  if (typeof payload.agentId === 'string') return payload.agentId;
  return typeof payload.role === 'string' && traceRoles.has(payload.role) ? payload.role : null;
}

function buildAgentTrace(events: AgentEventDto[], invocations: ChildAgentInvocation[], id: AgentTraceId): AgentTrace {
  const invocation = invocations.find((item) => item.id === id);
  const related = invocation?.events ?? [...events].sort((left, right) => left.seq - right.seq).filter((event) => {
    const payload = record(event.payload);
    if (payload.agentId === id) return true;
    if (payload.agentId === undefined && payload.role === id) return true;
    return id === 'director' && (event.type.startsWith('tool.') || event.type === 'canvas.operations' || event.type === 'agent.question' || event.type === 'user.answer');
  });
  const started = related.find((event) => event.type === 'agent.started');
  const firstChildEvent = related.find((event) => isChildAgentEvent(record(event.payload)));
  const identity = record(started?.payload ?? firstChildEvent?.payload ?? invocation?.spawn?.payload ?? related[0]?.payload);
  const role = invocation && !firstChildEvent ? 'subagent' : typeof identity.role === 'string' ? identity.role : id;
  const identityName = firstChildEvent?.type.startsWith('tool.') && typeof identity.agentName === 'string'
    ? identity.agentName
    : typeof identity.name === 'string' ? identity.name : null;
  return {
    id,
    role,
    name: invocation && !firstChildEvent ? '子 Agent' : identityName ?? roleLabels[role] ?? role,
    events: related,
    spawn: invocation?.spawn ?? invocation?.spawnFinished,
    started,
    completed: [...related].reverse().find((event) => event.type === 'agent.completed'),
    failed: [...related].reverse().find((event) => event.type === 'agent.failed')
      ?? (invocation?.spawnFinished?.type === 'tool.failed' ? invocation.spawnFinished : undefined),
    stopped: invocation?.stopped,
    streamedText: related.filter((event) => event.type === 'agent.text.delta' && record(event.payload).channel !== 'reasoning').reduce((text, event, index, deltas) => {
      const payload = record(event.payload);
      const previous = index > 0 ? record(deltas[index - 1]?.payload) : null;
      const separator = previous && textChannel(previous) !== textChannel(payload) ? '\n\n' : '';
      return `${text}${separator}${String(payload.delta ?? '')}`;
    }, ''),
  };
}

const factLabels: Record<string, string> = {
  request: '请求', canvasRevision: '画布版本', canvasNodeCount: '已有节点', assetCount: '可用素材', referencedNodes: '引用节点',
  tools: '可用工具', scope: '任务范围',
  storyPlan: '叙事规划', architecturePlan: '画布规划', reviewRound: '复核轮次',
  beats: '叙事节拍', title: '标题', purpose: '作用', inputs: '输入素材', assetNeeds: '素材需求', constraints: '约束',
  nodes: '节点建议', type: '类型', name: '名称', configHints: '配置提示', connections: '连接建议', source: '来源', target: '目标', reason: '原因',
  warnings: '警告', approved: '通过', corrections: '修正意见', valid: '结构有效', revision: '画布版本', operationCount: '操作数',
  summary: '结论', message: '说明', description: '描述', shots: '镜头', durationMs: '时长（毫秒）',
  status: '状态', verdict: '评审结论', nextSteps: '后续步骤', recommendations: '建议', issues: '待解决问题',
  taskPrompt: '完整任务', inputArtifactIds: '输入产物标识', availableAssetIds: '素材标识', assignmentId: '任务标识',
};

const unchangedText = (text: string) => text;

function FactValue({ value, depth = 0, showIdentifiers = false, formatText = unchangedText }: { value: unknown; depth?: number; showIdentifiers?: boolean; formatText?: (text: string) => string }) {
  if (value === null || value === undefined) return <span className="agent-fact-empty">无</span>;
  if (typeof value === 'boolean') return <span className={`agent-fact-boolean ${value ? 'yes' : 'no'}`}>{value ? '是' : '否'}</span>;
  if (typeof value === 'string' || typeof value === 'number') return <span>{showIdentifiers ? String(value) : formatText(String(value))}</span>;
  if (Array.isArray(value)) {
    if (!value.length) return <span className="agent-fact-empty">无</span>;
    const scalar = value.every((item) => ['string', 'number', 'boolean'].includes(typeof item));
    return scalar
      ? <div className="agent-fact-tags">{value.map((item, index) => <span key={`${String(item)}-${index}`}>{showIdentifiers ? String(item) : formatText(String(item))}</span>)}</div>
      : <div className="agent-fact-list">{value.map((item, index) => <article key={index}><span className="agent-fact-index">{String(index + 1).padStart(2, '0')}</span><FactValue value={item} depth={depth + 1} showIdentifiers={showIdentifiers} formatText={formatText} /></article>)}</div>;
  }
  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>);
    const identifiers = showIdentifiers ? [] : entries.filter(([key]) => /(?:^id$|Id$|Ids$)/.test(key));
    const visible = entries.filter(([key]) => !identifiers.some(([hidden]) => hidden === key));
    return <><dl className={`agent-fact-record depth-${Math.min(depth, 2)}`}>{visible.map(([key, child]) => <div key={key}>
      <dt>{factLabels[key] ?? key}</dt><dd><FactValue value={child} depth={depth + 1} showIdentifiers={showIdentifiers} formatText={formatText} /></dd>
    </div>)}</dl>{identifiers.length > 0 && <details className="agent-technical-details"><summary>技术标识 · {identifiers.length} 项</summary><FactValue value={Object.fromEntries(identifiers)} depth={depth} showIdentifiers /></details>}</>;
  }
  return <span>{String(value)}</span>;
}

function EventStamp({ event }: { event: AgentEventDto }) {
  const date = new Date(event.createdAt);
  const time = Number.isNaN(date.getTime()) ? '' : date.toLocaleTimeString('zh-CN', { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' });
  return time ? <small className="agent-event-stamp">{time}</small> : null;
}

function formatTokenCount(value: number): string {
  if (value < 1_000) return String(Math.max(0, Math.round(value)));
  if (value < 1_000_000) return `${Number((value / 1_000).toFixed(1))}k`;
  return `${Number((value / 1_000_000).toFixed(1))}m`;
}

function MessageStamp({ createdAt, usage }: { createdAt: string; usage?: TimelineTokenUsage }) {
  const date = new Date(createdAt);
  const time = Number.isNaN(date.getTime()) ? '' : date.toLocaleTimeString('zh-CN', { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' });
  if (!time) return null;
  const title = usage ? `输入 ${formatTokenCount(usage.inputTokens)} · 输出 ${formatTokenCount(usage.outputTokens)}` : undefined;
  return <small className="agent-event-stamp" title={title}>{time}{usage ? ` · ${formatTokenCount(usage.totalTokens)} Token` : ''}</small>;
}

function outputSummary(output: unknown): string | null {
  if (typeof output === 'string') {
    try { return outputSummary(JSON.parse(output)); } catch { return compactSummary(output); }
  }
  const value = record(output);
  if (Array.isArray(value.beats)) return `${value.beats.length} 个叙事节拍`;
  if (Array.isArray(value.nodes)) return `${value.nodes.length} 个节点建议`;
  if (typeof value.approved === 'boolean') return value.approved ? '复核通过' : '需要修正';
  if (Array.isArray(value.shots)) return `已整理 ${value.shots.length} 个镜头`;
  if (typeof value.summary === 'string') return compactSummary(value.summary);
  if (typeof value.title === 'string') return compactSummary(value.title);
  if (typeof value.message === 'string') return compactSummary(value.message);
  return null;
}

function compactSummary(text: string): string {
  return text.replace(/[#*`]/g, '').replace(/\s+/g, ' ').trim().slice(0, 140);
}

function childActivitySummary(event: AgentEventDto | undefined): string {
  if (!event) return '已开始处理';
  const payload = record(event.payload);
  if (event.type === 'agent.progress' && typeof payload.message === 'string') return payload.message;
  if (event.type === 'agent.text.delta') return '正在输出';
  if (event.type === 'tool.started') return `正在调用 ${String(payload.name ?? '工具')}`;
  if (event.type === 'tool.completed') return `${String(payload.name ?? '工具')} 已返回，继续处理`;
  if (event.type === 'tool.failed') return `${String(payload.name ?? '工具')} 调用失败`;
  return '正在处理';
}

function TimelineAgentCall({ item, onOpenAgent }: { item: Extract<TimelineItem, { kind: 'agent' }>; onOpenAgent: (id: AgentTraceId) => void }) {
  const spawn = record((item.spawn ?? item.spawnFinished)?.payload);
  const started = record(item.started?.payload);
  const lifecycle = record(item.lifecycle?.payload);
  const activity = record(item.latestActivity?.payload);
  const role = String(started.role ?? lifecycle.role ?? activity.role ?? 'subagent');
  const activityName = item.latestActivity?.type.startsWith('tool.') ? activity.agentName : activity.name;
  const label = String(started.name ?? lifecycle.name ?? activityName ?? roleLabels[role] ?? role);
  const completed = item.lifecycle?.type === 'agent.completed';
  const failed = item.lifecycle?.type === 'agent.failed' || item.spawnFinished?.type === 'tool.failed';
  const summary = failed
    ? compactSummary(String(lifecycle.message ?? lifecycle.error ?? record(item.spawnFinished?.payload).message ?? '执行失败'))
    : completed ? outputSummary(lifecycle.output) ?? '已返回结果'
      : item.stopped ? '执行已结束，未返回结果'
      : item.latestActivity ? childActivitySummary(item.latestActivity) : item.started ? '执行中，等待结构化结果' : item.spawnFinished ? '已委派，等待 Agent 返回进度' : '正在启动';
  const accessibleLabel = failed ? `查看 ${label} 错误详情`
    : completed ? `查看 ${label} 事实输出` : item.stopped ? `查看 ${label} 已结束过程` : `查看 ${label} 实时过程`;
  const stamp = completed || item.lifecycle?.type === 'agent.failed' ? item.lifecycle : item.stopped ?? item.latestActivity ?? item.started ?? item.spawnFinished ?? item.spawn;
  const spawnInput = record(spawn.input);
  const task = typeof started.task === 'string' ? started.task
    : typeof lifecycle.task === 'string' ? lifecycle.task
      : typeof spawnInput.taskPrompt === 'string' ? spawnInput.taskPrompt : null;
  return <button type="button" className={`agent-timeline-event agent-timeline-agent ${failed ? 'agent-failed' : completed ? 'agent-completed' : item.stopped ? 'stopped' : 'running'}`} aria-label={accessibleLabel} onClick={() => onOpenAgent(item.id)}>
    <span className="agent-event-icon">{failed ? <CircleAlert size={13} /> : completed ? <Check size={13} /> : item.stopped ? <Square size={11} /> : <LoaderCircle className="spin" size={13} />}</span>
    <span className="agent-event-copy"><strong>{label}<small>{failed ? '需处理' : completed ? '已返回' : item.stopped ? '已结束' : '进行中'}</small></strong>{task && <em>{compactSummary(task)}</em>}<span>{summary}</span></span>
    <span className="agent-task-trailing">{stamp && <EventStamp event={stamp} />}<ChevronRight className="agent-event-chevron" size={13} /></span>
  </button>;
}

function AgentTaskBoard({ items, showHistory, onShowHistory, onOpenAgent }: { items: ChildAgentInvocation[]; showHistory: boolean; onShowHistory: () => void; onOpenAgent: (id: AgentTraceId) => void }) {
  const running = items.filter((item) => !isFinishedInvocation(item)).length;
  const completed = items.filter((item) => item.lifecycle?.type === 'agent.completed').length;
  const recentIds = new Set(items.slice(-6).map((item) => item.id));
  const visible = showHistory ? items : items.filter((item) => !isFinishedInvocation(item) || item.lifecycle?.type === 'agent.failed' || item.spawnFinished?.type === 'tool.failed' || recentIds.has(item.id));
  return <section className="agent-task-board" aria-label="协作任务">
    <header><span><ListTodo size={14} />协作任务</span><small>{running > 0 ? `${running} 进行中 · ` : ''}{completed}/{items.length} 已返回</small></header>
    <div className="agent-task-list">{visible.map((item) => <TimelineAgentCall key={item.id} item={item} onOpenAgent={onOpenAgent} />)}</div>
    {visible.length < items.length && <button type="button" className="agent-history-toggle" onClick={onShowHistory}>查看较早的 {items.length - visible.length} 项任务</button>}
  </section>;
}

const TimelineMessage = memo(function TimelineMessage({ item }: { item: Extract<TimelineItem, { kind: 'message' }> }) {
  return <article className={`agent-message role-${item.role}`}><div className="agent-message-heading">{item.role === 'user' && <strong>你</strong>}<MessageStamp createdAt={item.createdAt} {...(item.usage ? { usage: item.usage } : {})} /></div><div className="agent-markdown"><ReactMarkdown>{item.text}</ReactMarkdown></div></article>;
}, (previous, next) => previous.item.text === next.item.text && previous.item.role === next.item.role
  && previous.item.createdAt === next.item.createdAt && previous.item.usage?.totalTokens === next.item.usage?.totalTokens
  && previous.item.usage?.inputTokens === next.item.usage?.inputTokens && previous.item.usage?.outputTokens === next.item.usage?.outputTokens);

function StoryProposalCard({ proposal, label }: { proposal: AgentStoryProposal; label: string }) {
  return <div className="agent-story-proposal" aria-label={label}>
    <header>
      <div><small>剧本方案</small><strong>{proposal.title}</strong></div>
      <span>{proposal.durationSeconds} 秒 · {proposal.aspectRatio} · {proposal.beats.length} 个节拍</span>
    </header>
    <p className="agent-story-logline">{proposal.logline}</p>
    <dl className="agent-story-facts">
      <div><dt>人物</dt><dd>{proposal.characters.map((character) => `${character.name}（${character.role}）：${character.goal}`).join('；')}</dd></div>
      <div><dt>冲突</dt><dd>{proposal.conflict}</dd></div>
      <div><dt>代价</dt><dd>{proposal.stakes}</dd></div>
      <div><dt>结局</dt><dd>{proposal.ending}</dd></div>
    </dl>
    <ol className="agent-story-beats">{proposal.beats.map((beat) => <li key={`${beat.timecode}-${beat.action}`}>
      <time>{beat.timecode}</time><span><strong>{beat.action}</strong><small>{beat.purpose}</small></span>
    </li>)}</ol>
    <div className="agent-story-notes"><strong>对白与制作</strong><span>{proposal.dialogueNotes}</span>{proposal.productionNotes.length > 0 && <span>{proposal.productionNotes.join(' · ')}</span>}</div>
  </div>;
}

function TimelineEvent({ event, answer, onOpenAgent }: { event: AgentEventDto; answer?: AgentEventDto; onOpenAgent: (id: AgentTraceId) => void }) {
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
    const summary = event.type === 'agent.started'
      ? '调用子 Agent'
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
    const answered = Boolean(answer);
    const answerPayload = record(answer?.payload);
    const answerText = typeof answerPayload.answer === 'string' ? answerPayload.answer : '';
    const action = answerPayload.action;
    const destructive = parsed.data.purpose === 'destructive-approval';
    const state = answered ? action === 'approve' ? destructive ? '已授权' : '已确认' : action === 'revise' ? destructive ? '已拒绝' : '需调整' : '已回答' : '等待你';
    return <article className={`agent-timeline-event agent-timeline-question${answered ? ' answered' : ''}`}><Bot size={12} /><div className="agent-event-copy"><strong>{parsed.data.header}</strong><span>{parsed.data.question}</span>{answered && parsed.data.proposal && <details className="agent-production-artifact-details"><summary>{action === 'approve' ? '查看已确认剧本' : '查看待修改剧本'}</summary><StoryProposalCard proposal={parsed.data.proposal} label={action === 'approve' ? '已确认剧本方案' : '待修改剧本方案'} /></details>}{answered && answerText && <span className="agent-question-answer"><strong>你</strong><span>{answerText}</span>{answer && <EventStamp event={answer} />}</span>}</div><small className="agent-question-state">{state}</small><EventStamp event={event} /></article>;
  }
  if (event.type === 'tool.started' || event.type === 'tool.completed' || event.type === 'tool.failed') {
    const details = event.type === 'tool.started'
      ? payload.arguments ?? payload.input
      : event.type === 'tool.completed' ? payload.result ?? payload.input : payload.message ?? payload.error;
    const caller = typeof payload.agentName === 'string' ? payload.agentName : null;
    return <details className={`agent-timeline-event agent-timeline-tool ${event.type.replace('.', '-')}`}>
      <summary><span className="agent-event-icon"><Wrench size={12} /></span><span className="agent-event-copy"><small>{event.type === 'tool.started' ? caller ? `${caller} 调用工具` : '调用工具' : event.type === 'tool.completed' ? caller ? `${caller} 收到工具结果` : '工具结果已返回' : '工具调用失败'}</small><code>{String(payload.name ?? 'tool')}</code></span>{typeof payload.operationCount === 'number' && <small>{payload.operationCount} 项</small>}{typeof payload.revision === 'number' && <small>rev {payload.revision}</small>}<EventStamp event={event} /><ChevronRight className="agent-event-chevron" size={13} /></summary>
      {details !== undefined && <div className="agent-event-payload"><FactValue value={details} /></div>}
    </details>;
  }
  if (event.type === 'canvas.operations') {
    const operations = Array.isArray(payload.operations) ? payload.operations.length : 0;
    return <details className="agent-timeline-event agent-timeline-canvas"><summary><Wrench size={12} /><span className="agent-event-copy"><small>写入画布</small><strong>画布已更新</strong></span><small>{operations} 项操作</small>{typeof payload.revision === 'number' && <small>rev {payload.revision}</small>}<EventStamp event={event} /><ChevronRight className="agent-event-chevron" size={13} /></summary><div className="agent-event-payload"><FactValue value={payload.operations} /></div></details>;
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

function TimelineToolCall({ item }: { item: Extract<TimelineItem, { kind: 'tool' }> }) {
  const [expanded, setExpanded] = useState(false);
  const started = record(item.started?.payload);
  const finished = record(item.finished?.payload);
  const name = String(started.name ?? finished.name ?? 'tool');
  const input = started.arguments ?? started.input;
  const output = item.finished?.type === 'tool.failed'
    ? finished.message ?? finished.error
    : finished.result ?? finished.output ?? finished.input;
  const failed = item.finished?.type === 'tool.failed';
  const stamp = item.finished ?? item.stopped ?? item.started;
  const state = failed ? '工具调用失败' : item.finished ? '工具结果已返回' : item.stopped ? '调用已结束，未返回结果' : '正在调用工具';
  return <details onToggle={(event) => setExpanded(event.currentTarget.open)} className={`agent-timeline-event agent-timeline-tool-call ${failed ? 'failed' : item.finished ? 'returned' : item.stopped ? 'stopped' : 'running'}`}>
    <summary>
      <span className="agent-event-icon"><Wrench size={12} /></span>
      <span className="agent-event-copy"><small>{state}</small><code>{name}</code></span>
      {typeof finished.operationCount === 'number' && <small>{finished.operationCount} 项</small>}
      {typeof finished.revision === 'number' && <small>rev {finished.revision}</small>}
      {stamp && <EventStamp event={stamp} />}
      <ChevronRight className="agent-event-chevron" size={13} />
    </summary>
    {expanded && (input !== undefined || output !== undefined) && <div className="agent-tool-call-payload">
      {input !== undefined && <section><span>输入</span><div className="agent-event-payload"><FactValue value={input} /></div></section>}
      {output !== undefined && <section><span>{failed ? '错误' : '结果'}</span><div className="agent-event-payload"><FactValue value={output} /></div></section>}
    </div>}
  </details>;
}

function TimelineToolGroup({ tools }: { tools: ToolTimelineItem[] }) {
  const [expanded, setExpanded] = useState(false);
  return <details className="agent-tool-group" onToggle={(event) => setExpanded(event.currentTarget.open)}>
    <summary><Wrench size={12} /><span>已完成 {tools.length} 项工具操作</span><ChevronRight size={12} /></summary>
    {expanded && <div>{tools.map((item) => <TimelineToolCall key={`${item.id}:${item.seq}`} item={item} />)}</div>}
  </details>;
}

function AgentTraceDetail({ trace, canvasNodes, onBack }: { trace: AgentTrace; canvasNodes: CanvasNode[]; onBack: () => void }) {
  const [showActivity, setShowActivity] = useState(false);
  const spawn = record(trace.spawn?.payload);
  const started = record(trace.started?.payload);
  const completed = record(trace.completed?.payload);
  const failed = record(trace.failed?.payload);
  const spawnInput = record(spawn.input);
  const task = typeof started.task === 'string' ? started.task
    : typeof spawnInput.taskPrompt === 'string' ? spawnInput.taskPrompt : '历史事件未保存任务说明';
  const input = Object.keys(record(started.input)).length ? started.input
    : Object.keys(spawnInput).length ? spawnInput : { request: '历史事件未保存调用输入' };
  const output = completed.output ?? failed.output;
  const inputRecord = record(input);
  const { taskPrompt, availableAssetIds, inputArtifactIds, assignmentId, scope, ...inputSummary } = inputRecord;
  const technicalInputs = { assignmentId, inputArtifactIds, availableAssetIds, scope };
  const scopeRecord = record(scope);
  const scopeSummary = [
    Array.isArray(scopeRecord.shotIds) && scopeRecord.shotIds.length ? `${scopeRecord.shotIds.length} 个指定镜头` : null,
    Array.isArray(scopeRecord.reviewArtifactIds) && scopeRecord.reviewArtifactIds.length ? `${scopeRecord.reviewArtifactIds.length} 份待审原稿` : null,
    Array.isArray(scopeRecord.remainingShotIds) && scopeRecord.remainingShotIds.length ? `另有 ${scopeRecord.remainingShotIds.length} 镜待处理` : null,
  ].filter(Boolean).join(' · ');
  const visibleInputs = { ...inputSummary, ...(scopeSummary ? { scope: scopeSummary } : {}) };
  const sourceCounts = [Array.isArray(inputArtifactIds) && inputArtifactIds.length ? `${inputArtifactIds.length} 份原稿` : null, Array.isArray(availableAssetIds) && availableAssetIds.length ? `${availableAssetIds.length} 份可用素材` : null].filter(Boolean).join(' · ');
  const latestProgress = [...trace.events].reverse().find(event => event.type === 'agent.progress');
  const progressMessage = record(latestProgress?.payload).message;
  const latestActivity = [...trace.events].reverse().find(event => event.type === 'agent.usage'
    || event.type === 'agent.progress' || event.type.startsWith('tool.')
    || event.type === 'agent.text.delta' && record(event.payload).channel !== 'reasoning');
  const activityTime = latestActivity ? new Date(latestActivity.createdAt).toLocaleTimeString('zh-CN', { hour12: false }) : null;
  let structuredOutput: unknown = output;
  if (typeof output === 'string') {
    try { structuredOutput = JSON.parse(output); } catch { /* Text results and incomplete drafts remain readable. */ }
  }
  const label = trace.name;
  const state = trace.failed ? '失败' : trace.completed ? '已完成' : trace.stopped ? '已结束' : trace.streamedText ? '正在输出' : latestProgress ? '处理中' : '等待模型';
  const duration = typeof completed.durationMs === 'number' ? completed.durationMs : typeof failed.durationMs === 'number' ? failed.durationMs : null;
  const durationLabel = duration === null ? trace.failed ? '已失败' : trace.completed ? '已完成' : trace.stopped ? '已结束' : '进行中' : formatElapsed(duration);
  const hasOutput = typeof output === 'string' ? Boolean(output.trim()) : output !== undefined;
  const sourceAssetIds = collectReferencedAssetIds(input);
  const outputAssetIds = collectReferencedAssetIds(structuredOutput);
  const referencedAssets = useAssetReferences([...sourceAssetIds, ...outputAssetIds]);
  const referenceNames = Object.fromEntries([...canvasNodes.map(node => [node.id, node.name]), ...referencedAssets.items.map(asset => [asset.id, asset.originalName])]);
  const formatReferenceText = createReferenceTextFormatter(referenceNames);
  const nextStep = trace.failed ? '主对话可根据下方错误修正任务；已保存的草稿仍可查看。'
    : trace.completed ? '结果已交回主对话，后续制作进度可返回协作任务查看。'
      : trace.stopped ? '可在下方补充要求继续会话，已保存的输入和结果会保留。'
        : '正在处理这项任务；结果将在此处更新，可返回查看其他任务。';
  const activityItems = useMemo(() => {
    const items: Array<Extract<TimelineItem, { kind: 'tool' }> | { kind: 'event'; event: AgentEventDto }> = [];
    const tools = new Map<string, Extract<TimelineItem, { kind: 'tool' }>>();
    for (const event of trace.events) {
      const payload = record(event.payload);
      if (event.type === 'agent.progress') {
        const previous = items.at(-1);
        if (previous?.kind === 'event' && record(previous.event.payload).message === payload.message) previous.event = event;
        else items.push({ kind: 'event', event });
      } else if (event.type.startsWith('tool.') && payload.name !== 'agent.spawn') {
        const id = String(payload.callId ?? `${payload.name}:${event.seq}`);
        const existing = tools.get(id);
        if (event.type !== 'tool.started' && existing) existing.finished = event;
        else {
          const item: Extract<TimelineItem, { kind: 'tool' }> = { kind: 'tool', id, seq: event.seq, started: event.type === 'tool.started' ? event : undefined, finished: event.type === 'tool.started' ? undefined : event, ...(trace.stopped ? { stopped: trace.stopped } : {}) };
          items.push(item);
          tools.set(id, item);
        }
      }
    }
    return items;
  }, [trace.events, trace.stopped]);
  return <div className="agent-trace-detail">
    <button type="button" className="agent-trace-back" aria-label="返回执行轨迹" onClick={onBack}><ArrowLeft size={14} />协作任务</button>
    <header className="agent-trace-hero">
      <span className={`agent-trace-avatar ${trace.completed ? 'done' : trace.failed ? 'failed' : trace.stopped ? 'stopped' : 'active'}`}><Bot size={16} /></span>
      <div><h3>{label}</h3><p>{task}</p></div>
      <strong>{state}</strong>
    </header>
    <div className="agent-trace-next-step"><span>下一步</span><p>{nextStep}</p></div>
    <section className="agent-trace-section agent-trace-result" aria-label="任务结果"><div className="agent-trace-section-title"><span>事实输出</span><small>{trace.failed ? '未通过校验的草稿' : hasOutput ? '该任务已保存的结果' : '随任务更新'}</small></div>{trace.failed && <p className="agent-trace-error">{String(failed.error ?? failed.message ?? 'Agent 执行失败')}</p>}<div className="agent-trace-facts">{hasOutput
      ? typeof structuredOutput === 'string' ? <div className="agent-markdown"><ReactMarkdown>{formatReferenceText(structuredOutput)}</ReactMarkdown></div> : <FactValue value={structuredOutput} formatText={formatReferenceText} />
      : trace.failed ? <span className="agent-fact-empty">未返回完整草稿</span>
        : trace.completed || trace.stopped ? <span className="agent-fact-empty">该次执行未保存事实输出</span>
          : <span className="agent-fact-empty">等待 Agent 返回可核查结果</span>}</div>{outputAssetIds.length > 0 && <AssetReferenceList assetIds={outputAssetIds} assets={referencedAssets.items} loading={referencedAssets.loading} />}{referencedAssets.error && <p className="agent-trace-error" role="alert">{referencedAssets.error} <button type="button" onClick={referencedAssets.retry}>重试素材信息</button></p>}</section>
    {!trace.completed && !trace.failed && typeof progressMessage === 'string' && <p className="agent-trace-progress" role="status">{progressMessage}</p>}
    <section className="agent-trace-section"><div className="agent-trace-section-title"><span>调用输入</span><small>任务范围与来源</small></div><div className="agent-trace-facts"><FactValue value={visibleInputs} formatText={formatReferenceText} />{sourceCounts && <details className="agent-technical-details"><summary>输入来源 · {sourceCounts}</summary><FactValue value={technicalInputs} showIdentifiers /></details>}{typeof taskPrompt === 'string' && <details><summary>查看完整任务说明</summary><pre className="agent-trace-prompt">{taskPrompt}</pre></details>}</div>{sourceAssetIds.length > 0 && <AssetReferenceList assetIds={sourceAssetIds} assets={referencedAssets.items} loading={referencedAssets.loading} />}</section>
    <section className="agent-trace-section"><div className="agent-trace-section-title"><span>实时输出</span><small>模型主动输出的正文</small></div>{trace.streamedText
      ? trace.completed || trace.failed ? <details><summary>查看原始流式记录</summary><pre className="agent-trace-prompt">{trace.streamedText}</pre></details> : <pre className="agent-trace-stream agent-trace-prompt">{trace.streamedText.slice(-12000)}</pre>
      : trace.stopped ? <div className="agent-trace-wait">执行已结束；本次未保存实时文本或完成结果。</div>
        : trace.completed || trace.failed
        ? <div className="agent-trace-wait">本次历史恢复未记录实时文本分片，可查看上方事实输出。</div>
        : <div className="agent-trace-wait">{latestActivity ? '尚未返回正文；最近活动时间来自实际模型或工具响应。' : '尚未收到模型或工具响应。'}</div>}</section>
    {activityItems.length > 0 && <details className="agent-trace-section agent-trace-process" onToggle={(event) => setShowActivity(event.currentTarget.open)}><summary>查看执行记录 · {activityItems.length} 项</summary>{showActivity && <div className="agent-timeline agent-trace-activity">{activityItems.map((item) => item.kind === 'tool' ? <TimelineToolCall key={`tool-${item.seq}`} item={item} /> : <TimelineEvent key={item.event.seq} event={item.event} onOpenAgent={() => undefined} />)}</div>}</details>}
    <div className="agent-trace-metadata">
      <span>模型 <b>{String(started.modelId ?? spawn.modelId ?? '—')}</b></span><span>推理 <b>{String(started.reasoningEffort ?? spawn.reasoningEffort ?? '—')}</b></span><span>耗时 <b>{durationLabel}</b></span>
    </div>
    {activityTime && <p className="agent-trace-last-activity"><span>最近活动</span> <time dateTime={latestActivity!.createdAt}>{activityTime}</time></p>}
  </div>;
}

function findPendingQuestion(events: AgentEventDto[]): AgentQuestion | null {
  const pending = new Map<string, AgentQuestion>();
  for (const event of [...events].sort((left, right) => left.seq - right.seq)) {
    if (event.type === 'session.status') {
      const payload = record(event.payload);
      const status = payload.status;
      if (payload.resumed === true || status === 'STOPPED' || status === 'SUCCEEDED' || status === 'FAILED') {
        pending.clear();
      }
    }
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

type AgentLivePhase = '准备中' | '思考中' | '输出中' | '调用工具' | '等待你' | '停止中';

function activityFromEvent(event: AgentEventDto | undefined, status: AgentSessionDto['status']): { actor: string | null; phase: AgentLivePhase; message: string; at: number } {
  if (!event) return { actor: null, phase: '准备中', message: statusLabels[status], at: Date.now() };
  const payload = record(event.payload);
  const role = typeof payload.role === 'string' ? roleLabels[payload.role] ?? payload.role : '编排器';
  const childName = event.type.startsWith('tool.') && typeof payload.agentName === 'string'
    ? payload.agentName
    : typeof payload.name === 'string' ? payload.name : role;
  const actor = isChildAgentEvent(payload) ? childName : null;
  let phase: AgentLivePhase = '思考中';
  let message = statusLabels[status];
  if (event.type === 'agent.progress' && typeof payload.message === 'string') {
    message = payload.message.replace(/^Director\s*/, '').replace(/^主 Agent\s*/, '');
    phase = payload.state === 'streaming' ? '输出中' : payload.state === 'context' || payload.state === 'ready' || payload.state === 'starting' ? '准备中' : '思考中';
  } else if (event.type === 'agent.question' && typeof payload.question === 'string') {
    phase = '等待你';
    message = `等待你确认：${payload.question}`;
  } else if (event.type === 'agent.text.delta') {
    phase = '输出中';
    message = '正在输出内容';
  }
  else if (event.type === 'agent.started') message = actor ? '已开始处理委派任务' : `${role} 已开始工作`;
  else if (event.type === 'agent.completed') message = actor ? '已完成，主 Agent 正在继续' : `${role} 已完成本轮`;
  else if (event.type === 'tool.started') {
    phase = '调用工具';
    message = `正在调用 ${String(payload.name ?? '工具')}`;
  }
  else if (event.type === 'tool.completed') {
    phase = '思考中';
    message = `${String(payload.name ?? '工具')} 结果已返回，正在继续处理`;
  }
  else if (event.type === 'canvas.operations') message = `画布已更新到 rev ${String(payload.revision ?? '')}`.trim();
  else if (event.type === 'user.answer') message = '已收到你的回答，正在继续';
  return { actor, phase, message, at: Date.parse(event.createdAt) || Date.now() };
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
  stopping,
  onAnswer,
  onStop,
}: { question: AgentQuestion; busy: boolean; stopping: boolean; onAnswer: (input: AgentSessionAnswerInput) => void | Promise<void>; onStop: () => void }) {
  const [text, setText] = useState('');
  const [customOpen, setCustomOpen] = useState(false);
  const [submitting, setSubmitting] = useState<string | null>(null);
  useEffect(() => { setText(''); setCustomOpen(false); setSubmitting(null); }, [question.id]);
  const locked = busy || stopping || submitting !== null;
  const submit = (key: string, input: AgentSessionAnswerInput) => {
    if (locked) return;
    setSubmitting(key);
    try {
      void Promise.resolve(onAnswer(input)).catch(() => setSubmitting(null));
    } catch {
      setSubmitting(null);
    }
  };
  const storyApproval = question.purpose === 'story-approval' && question.proposal;
  const destructiveApproval = question.purpose === 'destructive-approval';
  return <section className={`agent-question-composer${destructiveApproval ? ' destructive' : ''}`} aria-label="Agent 对齐问题">
    <div className="agent-question-heading"><span>{question.header}</span><strong>{question.question}</strong><small>{destructiveApproval ? '确认前不会删除、覆盖或使现有结果失效' : '选择或提交回答前，Agent 将保持暂停'}</small></div>
    {storyApproval && <StoryProposalCard proposal={question.proposal!} label="待确认剧本方案" />}
    <div className="agent-question-options" aria-label="回答选项">{question.options.map((option) => <button
      key={option.id}
      type="button"
      disabled={locked}
      aria-busy={submitting === option.id}
      aria-label={`${option.label}：${option.description}`}
      onClick={() => submit(option.id, { questionId: question.id, kind: 'option', optionId: option.id })}
    >{submitting === option.id
        ? <span className="agent-question-submitting"><LoaderCircle className="spin" size={14} />正在提交</span>
        : <><strong>{option.label}</strong><small>{option.description}</small></>}</button>)}
      {!customOpen ? <button
        type="button"
        className="agent-question-custom-trigger"
        disabled={locked}
        aria-label="用户作答：输入自己的回答"
        aria-expanded="false"
        onClick={() => setCustomOpen(true)}
      ><strong>用户作答</strong><small>以上选项都不准确时，输入你自己的答案</small></button> : <div className="agent-question-custom-option">
        <div><strong>用户作答</strong><small>这条内容将作为当前问题的唯一回答提交</small></div>
        <div className="agent-question-own-answer">
          <textarea aria-label="自己回答" value={text} disabled={locked} placeholder={storyApproval ? '说明希望怎么修改，或补充新的要求…' : destructiveApproval ? '说明哪些现有内容不能删除或覆盖…' : '输入你自己的回答…'} onChange={(event) => setText(event.target.value)} />
        <button type="button" aria-label="提交自定义回答" aria-busy={submitting === 'custom'} disabled={locked || !text.trim()} onClick={() => {
          const answer = text.trim();
          if (answer) submit('custom', { questionId: question.id, kind: 'text', text: answer });
        }}>{submitting === 'custom' || busy ? <><LoaderCircle className="spin" size={14} /><span>正在提交</span></> : <Send size={14} />}</button>
        </div>
      </div>}
    </div>
    <div className="agent-question-footer"><span>未回答时不会继续运行</span><button type="button" className="agent-inline-stop" aria-label="停止 Agent" disabled={stopping} onClick={onStop}><Square size={12} fill="currentColor" /></button></div>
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
  const [conversationView, setConversationView] = useState<'list' | 'detail' | 'new'>(() => {
    const initiallyActive = Boolean(session && activeAgentSessionStatuses.includes(session.status as (typeof activeAgentSessionStatuses)[number]));
    return session && (initiallyActive || sessions.length === 0) ? 'detail' : 'list';
  });
  const [openingSessionId, setOpeningSessionId] = useState<string | null>(null);
  const [historyLimit, setHistoryLimit] = useState(80);
  const [hasNewMessages, setHasNewMessages] = useState(false);
  const [showTaskHistory, setShowTaskHistory] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const followStreamRef = useRef(true);
  const conversationScrollRef = useRef(0);
  const returningToTasksRef = useRef(false);
  const active = Boolean(session && activeAgentSessionStatuses.includes(session.status as (typeof activeAgentSessionStatuses)[number]));
  const conversationSessions = useMemo(() => session && !sessions.some((item) => item.id === session.id) ? [session, ...sessions] : sessions, [session, sessions]);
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
  const childInvocations = useMemo(() => buildChildAgentInvocations(events), [events]);
  const timeline = useMemo(() => buildTimeline(events, childInvocations).filter((item) => item.kind !== 'agent'), [events, childInvocations]);
  const visibleTimeline = useMemo(() => groupCompletedToolCalls(timeline.slice(-historyLimit)), [timeline, historyLimit]);
  const lastConversationItem = timeline.at(-1);
  const lastConversationChange = lastConversationItem?.kind === 'message' ? `message:${lastConversationItem.lastSeq}`
    : lastConversationItem?.kind === 'tool' ? `tool:${lastConversationItem.finished?.seq ?? lastConversationItem.seq}`
      : lastConversationItem?.kind === 'event' ? `event:${lastConversationItem.event.seq}` : '';
  const productionPlan = useMemo(() => buildProductionPanelState(events), [events]);
  const selectedTrace = useMemo(() => selectedAgentId ? buildAgentTrace(events, childInvocations, selectedAgentId) : null, [events, childInvocations, selectedAgentId]);
  const pendingQuestion = useMemo(() => findPendingQuestion(events), [events]);
  const latestEvent = events.reduce<AgentEventDto | undefined>((latest, event) => {
    if (event.type === 'agent.usage' || event.type === 'agent.text.delta' && record(event.payload).channel === 'reasoning') return latest;
    return !latest || event.seq > latest.seq ? event : latest;
  }, undefined);
  const activity = session ? activityFromEvent(latestEvent, session.status) : null;
  const livePhase: AgentLivePhase = session?.status === 'STOPPING' ? '停止中' : pendingQuestion ? '等待你' : activity?.phase ?? '准备中';
  const liveStatusText = activity?.actor
    ? `${activity.actor} · ${livePhase} · ${activity.message}`
    : activity?.message ? `${livePhase} · ${activity.message}` : livePhase;
  const runningChildren = childInvocations.filter((item) => !isFinishedInvocation(item)).length;
  const restoredContextSeq = events.reduce((latest, event) => event.type === 'agent.progress'
    && record(event.payload).role === 'orchestrator' && record(event.payload).state === 'context_checkpoint_restored'
    ? Math.max(latest, event.seq) : latest, -1);
  const warningEvents = events.filter((event) => event.type === 'warning').flatMap((event) => {
    const payload = record(event.payload);
    return typeof payload.message === 'string' ? [{ message: payload.message, seq: event.seq, role: payload.role }] : [];
  });
  // A later successful checkpoint resolves only this runtime warning. Keep the
  // original timeline entry, unrelated warnings and any new failure visible.
  const warnings = [...new Set([...(session?.warnings ?? []), ...warningEvents.map(event => event.message)])].filter(message => {
    if (!message.startsWith('原生上下文压缩未完成，保留制作计划并更新运行上下文：')) return true;
    const occurrences = warningEvents.filter(event => event.message === message);
    return !occurrences.length || occurrences.some(event => event.role !== 'orchestrator' || event.seq >= restoredContextSeq);
  });
  const canContinue = Boolean(session && !session.undoneAt && ['STOPPED', 'SUCCEEDED', 'FAILED'].includes(session.status));
  const openingSession = openingSessionId ? conversationSessions.find((item) => item.id === openingSessionId) : null;
  const detailTitle = openingSession?.title ?? session?.title ?? '新建会话';
  const openAgent = (id: AgentTraceId) => {
    conversationScrollRef.current = scrollRef.current?.scrollTop ?? 0;
    setSelectedAgentId(id);
  };
  const returnToTasks = () => {
    returningToTasksRef.current = true;
    setSelectedAgentId(null);
  };
  const jumpToLatest = () => {
    followStreamRef.current = true;
    setHasNewMessages(false);
    scrollRef.current?.scrollTo?.({ top: scrollRef.current.scrollHeight, behavior: 'smooth' });
  };
  const openConversation = (item: AgentPanelSession) => {
    setSelectedAgentId(null);
    followStreamRef.current = true;
    setConversationView('detail');
    if (session?.id === item.id) {
      setOpeningSessionId(null);
      return;
    }
    setOpeningSessionId(item.id);
    onSelectSession?.(item.id);
  };
  const returnToConversationList = () => {
    setConversationView('list');
    setOpeningSessionId(null);
    setSelectedAgentId(null);
    followStreamRef.current = true;
  };
  const conversationList = <div className="agent-conversation-index">
    <header className="agent-conversation-index-header">
      <span><History size={15} /></span>
      <div><h3>画布对话</h3><p>选择一段会话查看完整内容</p></div>
      <small>{conversationSessions.length}</small>
    </header>
    <ul className="agent-conversation-list" aria-label="会话名称列表">
      {conversationSessions.map((item) => {
        const current = session?.id === item.id;
        const date = new Date(item.updatedAt);
        const dateLabel = Number.isNaN(date.getTime()) ? '' : date.toLocaleDateString('zh-CN');
        return <li key={item.id}><button
          type="button"
          className={current ? 'current' : ''}
          aria-current={current ? 'page' : undefined}
          aria-label={`打开会话：${item.title}`}
          disabled={active && !current}
          onClick={() => openConversation(item)}
        >
          <span className={`agent-conversation-state ${active && current ? 'active' : ''}`} />
          <span className="agent-conversation-copy"><strong>{item.title}</strong><small>{statusLabels[item.status]}{dateLabel ? ` · ${dateLabel}` : ''}</small></span>
          <ChevronRight size={14} />
        </button></li>;
      })}
      {conversationSessions.length === 0 && <li className="agent-conversation-list-empty">还没有画布会话</li>}
      <li className="agent-conversation-create-row"><button type="button" className="agent-conversation-create" aria-label="新建 Agent 对话" disabled={active} onClick={() => {
        setOpeningSessionId(null);
        setSelectedAgentId(null);
        setConversationView('new');
        onNewConversation?.();
      }}>
        <MessageSquarePlus size={15} />
        <span><strong>新建会话</strong><small>{active ? '请先停止当前会话' : '开始新的画布编排'}</small></span>
        <ChevronRight size={14} />
      </button></li>
    </ul>
  </div>;
  const conversationDetailHeader = <header className="agent-conversation-detail-header">
    <button type="button" aria-label={`返回会话列表：${detailTitle}`} onClick={returnToConversationList}><ArrowLeft size={15} /><span>{detailTitle}</span></button>
  </header>;

  useEffect(() => {
    setSelectedAgentId(null);
    setHistoryLimit(80);
    setShowTaskHistory(false);
    setHasNewMessages(false);
    conversationScrollRef.current = 0;
    returningToTasksRef.current = false;
    followStreamRef.current = true;
  }, [session?.id]);
  useEffect(() => {
    if (openingSessionId && session?.id === openingSessionId) setOpeningSessionId(null);
  }, [openingSessionId, session?.id]);
  useEffect(() => {
    if (active) setConversationView('detail');
  }, [active, session?.id]);
  useEffect(() => {
    const scroll = scrollRef.current;
    if (selectedAgentId || !scroll) return;
    if (returningToTasksRef.current) {
      returningToTasksRef.current = false;
      scroll.scrollTop = conversationScrollRef.current;
      return;
    }
    if (!followStreamRef.current) {
      if (lastConversationChange) setHasNewMessages(true);
      return;
    }
    // Only main-conversation content follows the stream. Child heartbeats and
    // results update their own task cards without taking the reader to the end.
    if (lastConversationChange) scroll.scrollTo?.({ top: scroll.scrollHeight, behavior: 'instant' });
  }, [lastConversationChange, selectedAgentId]);

  useEffect(() => {
    if (selectedAgentId && scrollRef.current) scrollRef.current.scrollTop = 0;
  }, [selectedAgentId]);

  const submitMessage = () => {
    const value = mentionText(message, mentionCandidates);
    if (!value) return;
    onMessage({ message: value, referencedNodeIds: message.mentions });
    setMessage(emptyRichText());
    setMessageRevision((revision) => revision + 1);
  };

  if (conversationView === 'list') return <section className="agent-panel">{conversationList}</section>;

  if (openingSessionId && session?.id !== openingSessionId) return <section className="agent-panel">
    {conversationDetailHeader}
    <div className="agent-conversation-loading"><LoaderCircle className="spin" size={16} /><span>正在读取会话</span></div>
  </section>;

  if (!session) return <section className="agent-panel">
    {conversationDetailHeader}
    <div className="agent-empty">
      <span><Bot size={22} /></span>
      <h3>让 Agent 直接编排画布</h3>
      <p>复杂制作会先分工、评审和预览，再写入画布。MV 可在项目授权额度内继续生成、审片和合成。</p>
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
    {conversationDetailHeader}
    <div className="agent-workspace-bar">
      <div className={`agent-workspace-status${session.status === 'FAILED' ? ' failed' : ''}`} aria-label={active ? 'Agent 进行中' : 'Agent 会话状态'}>
        {active && !pendingQuestion ? <LoaderCircle className="spin" size={13} /> : pendingQuestion || session.status === 'FAILED' ? <CircleAlert size={13} /> : <Bot size={13} />}
        <span title={active ? pendingQuestion ? pendingQuestion.question : liveStatusText : statusLabels[session.status]}>{active ? pendingQuestion ? `等待你 · ${pendingQuestion.header}` : liveStatusText : statusLabels[session.status]}</span>
      </div>
      {childInvocations.length > 0 && <button type="button" aria-label="定位协作任务" onClick={() => {
        followStreamRef.current = false;
        if (selectedAgentId) { conversationScrollRef.current = 0; returnToTasks(); }
        else if (scrollRef.current) scrollRef.current.scrollTop = 0;
      }}><ListTodo size={13} /><span>{runningChildren ? `${runningChildren} 项进行中` : `${childInvocations.length} 项任务`}</span></button>}
    </div>
    <div className="agent-panel-scroll" ref={scrollRef} onScroll={(event) => {
      if (selectedAgentId) return;
      const element = event.currentTarget;
      followStreamRef.current = element.scrollHeight - element.scrollTop - element.clientHeight < 96;
      if (followStreamRef.current) setHasNewMessages(false);
    }}>
      {selectedTrace ? <AgentTraceDetail key={selectedTrace.id} trace={selectedTrace} canvasNodes={canvasNodes} onBack={returnToTasks} /> : <>
        {childInvocations.length > 0 && <AgentTaskBoard items={childInvocations} showHistory={showTaskHistory} onShowHistory={() => setShowTaskHistory(true)} onOpenAgent={openAgent} />}
        <article className="agent-request agent-user-message"><header><strong>你</strong><small>任务</small></header><p>{session.prompt}</p></article>
        {productionPlan && <ProductionPlanPanel state={productionPlan} sessionId={session.id} canvasNodes={canvasNodes} />}
        {timeline.length > 0 && <div className="agent-timeline-wrap">
          <div className="agent-timeline-heading"><span>主对话</span></div>
          {timeline.length > historyLimit && <button className="agent-history-toggle" type="button" onClick={() => { followStreamRef.current = false; setHistoryLimit((limit) => limit + 80); }}>查看更早的记录 · 还有 {timeline.length - historyLimit} 项</button>}
          <div className="agent-timeline agent-transcript" aria-label="Agent 主对话">{visibleTimeline.map((item) => item.kind === 'message'
            ? <TimelineMessage key={`message-${item.seq}`} item={item} />
            : item.kind === 'tool' ? <TimelineToolCall key={`tool-${item.id}-${item.seq}`} item={item} />
              : item.kind === 'tool-group' ? <TimelineToolGroup key={`tools-${item.seq}`} tools={item.tools} />
              : <TimelineEvent key={`event-${item.event.seq}`} event={item.event} {...(item.answer ? { answer: item.answer } : {})} onOpenAgent={openAgent} />)}</div>
        </div>}
        {timeline.length === 0 && <div className="agent-transcript-empty"><Bot size={14} /><span><strong>尚未发出可见内容</strong><small>模型文本或工具调用到达后，会按发生顺序显示在这里。</small></span></div>}
        {(warnings.length > 0 || session.errorMessage) && <div className="agent-warnings"><span>提醒</span>{session.errorMessage && <p><CircleAlert size={12} />{session.errorMessage}</p>}{warnings.map((warning) => <p key={warning}><CircleAlert size={12} />{warning}</p>)}</div>}
      </>}
    </div>
    {!selectedTrace && hasNewMessages && <button type="button" className="agent-new-messages" onClick={jumpToLatest}><ArrowDown size={13} />查看最新对话</button>}
    {active && pendingQuestion ? <AgentQuestionComposer question={pendingQuestion} busy={busy === 'answer'} stopping={busy === 'stop' || session.status === 'STOPPING'} onAnswer={onAnswer} onStop={onStop} /> : active ? <div className="agent-steer" aria-label="Agent 输入操作">
      <RichTextEditor ariaLabel="补充 Agent 要求" placeholder="补充要求，支持 @ 引用节点" value={message} fallback="" upstream={[]} mentionCandidates={mentionCandidates} externalRevision={messageRevision} onChange={setMessage} onHighlight={() => undefined} />
      <div className="agent-steer-actions">
        <button aria-label="发送补充要求" disabled={!mentionText(message, mentionCandidates) || busy === 'message'} onClick={submitMessage}>{busy === 'message' ? <LoaderCircle className="spin" size={14} /> : <Send size={14} />}</button>
        <button className="agent-inline-stop" aria-label="停止 Agent" disabled={busy === 'stop' || session.status === 'STOPPING'} onClick={onStop}><Square size={12} fill="currentColor" /></button>
      </div>
    </div> : canContinue ? <div className="agent-terminal-composer" aria-label="继续 Agent 对话">
      <RichTextEditor ariaLabel="继续 Agent 对话消息" placeholder="继续这段对话，或说明需要纠正的方向…" value={message} fallback="" upstream={[]} mentionCandidates={mentionCandidates} externalRevision={messageRevision} onChange={setMessage} onHighlight={() => undefined} />
      <div className="agent-terminal-actions">
        <button className="agent-continue-send" aria-label="发送补充要求" disabled={!mentionText(message, mentionCandidates) || busy === 'message'} onClick={submitMessage}>{busy === 'message' ? <LoaderCircle className="spin" size={14} /> : <Send size={14} />}</button>
        <button className="agent-compact-undo" aria-label="撤销本次修改" disabled={busy === 'undo'} onClick={onUndo}><RotateCcw size={13} /><span>{busy === 'undo' ? '撤销中…' : '撤销'}</span></button>
      </div>
    </div> : <footer className="agent-finished-actions">
      <button className="agent-compact-undo" aria-label="已撤销" disabled><RotateCcw size={13} /><span>已撤销</span></button>
    </footer>}
  </section>;
}
