import type { CanvasAgentEventDto, CanvasAgentSessionDto } from '@uvb/contracts';
import { Bot, Check, ChevronRight, CircleAlert, LoaderCircle } from 'lucide-react';
import type { WorkflowNode } from '../types';
import AgentMarkdown from './AgentMarkdown';

export const agentStatusLabels: Record<string, string> = { IDLE: '就绪', RUNNING: '工作中', WAITING: '等待回答', STOPPED: '已停止', PAUSED: '待恢复', FAILED: '运行失败', INTERRUPTED: '已中断', DONE: '完成' };
export const canvasToolLabels: Record<string, string> = { canvas_inspect: '查看画布', canvas_capabilities: '查询节点配置', canvas_inspect_asset: '查看素材', canvas_analyze_audio: '识别音频', canvas_apply: '修改画布', music_search: '搜索歌曲', music_lyrics: '读取歌词', music_add_to_canvas: '添加歌曲素材', skill_read: '读取 Skill' };
const collaborationLabels: Record<string, string> = { spawnAgent: '创建子智能体', spawned: '创建子智能体', sendInput: '分配任务', followupTask: '分配任务', sendMessage: '发送消息', interacted: '协作消息', wait: '等待子智能体', resumeAgent: '继续子智能体', closeAgent: '结束子智能体', interruptAgent: '停止子智能体', completed: '子智能体完成', interrupted: '子智能体已停止', listAgents: '查看团队' };
type Thread = CanvasAgentSessionDto['threads'][number];
type Entry = { key: string; type: 'message' | 'tool' | 'collaboration'; role: string; text: string; data: Record<string, unknown>; complete?: boolean; time: string };
type ActivityGroup = { key: string; type: 'activity'; name: string; stageId: string; entries: Entry[] };
const pretty = (value: unknown): string => { if (typeof value === 'string') { try { return JSON.stringify(JSON.parse(value), null, 2); } catch { return value; } } return JSON.stringify(value, null, 2) ?? ''; };

function skillName(data: Record<string, unknown>): string | undefined {
  const args = data.arguments as { name?: unknown; guide?: unknown } | undefined;
  if (data.tool === 'skill_read' && typeof args?.name === 'string' && args.name.trim()) return args.name.trim();
  if (data.tool === 'canvas_capabilities' && args?.guide === 'minimax-h3') return 'h3-prompt-writing';
  return undefined;
}

function toolLabel(data: Record<string, unknown>): string {
  const name = skillName(data);
  if (name) return `${data.success === true ? '调用了' : '调用'} ${name} 技能`;
  return canvasToolLabels[String(data.tool)] ?? String(data.tool);
}

export function agentTimelineEntries(events: CanvasAgentEventDto[]): Entry[] {
  const entries: Entry[] = [], byKey = new Map<string, Entry>();
  for (const event of events) {
    const data = event.data;
    if (event.type === 'message' || event.type === 'message.delta') {
      const key = event.threadId + ':message:' + String(data.itemId);
      let entry = byKey.get(key);
      if (!entry) { entry = { key, type: 'message', role: 'agent', text: '', data: {}, time: event.createdAt }; byKey.set(key, entry); entries.push(entry); }
      entry.text = event.type === 'message' ? String(data.text ?? '') : entry.text + String(data.text ?? '');
    } else if (event.type === 'tool.started' || event.type === 'tool.completed' || event.type === 'collaboration') {
      const type = event.type === 'collaboration' ? 'collaboration' : 'tool';
      const key = event.threadId + ':' + type + ':' + String(data.callId ?? data.itemId ?? event.id);
      let entry = byKey.get(key);
      if (!entry) { entry = { key, type, role: '', text: '', data: {}, time: event.createdAt }; byKey.set(key, entry); entries.push(entry); }
      Object.assign(entry.data, Object.fromEntries(Object.entries(data).filter(([, value]) => value !== null && value !== undefined)));
      if (event.type === 'tool.completed') entry.complete = true;
    } else if (['user.message', 'error', 'answer', 'plan', 'thread.task', 'thread.status'].includes(event.type)) {
      let text = String(data.text ?? data.message ?? '');
      if (event.type === 'thread.status') text = agentStatusLabels[String(data.status)] ?? String(data.status);
      if (event.type === 'answer') text = Object.values(data.answers as Record<string, { answers: string[] }>).flatMap(answer => answer.answers).join('；');
      const references = (data.references ?? []) as Array<{ nodeId: string; name: string }>;
      text = text.replace(/\{\{node:([^{}]+)\}\}/g, (_, id: string) => '@' + (references.find(ref => ref.nodeId === id)?.name ?? id));
      const key = (event.type === 'thread.task' || event.type === 'plan') && data.itemId ? event.threadId + ':' + event.type + ':' + String(data.itemId) : String(event.id);
      const previous = byKey.get(key);
      if (previous) previous.text = text;
      else {
        const entry: Entry = { key, type: 'message', role: event.type === 'user.message' || event.type === 'answer' ? 'user' : event.type, text, data, time: event.createdAt };
        entries.push(entry); byKey.set(key, entry);
      }
    }
  }
  return entries;
}

export function agentThreadActivity(thread: Thread, events: CanvasAgentEventDto[]): string {
  const own = events.filter(event => event.threadId === thread.id);
  const latest = [...own].reverse().find(event => ['tool.started', 'tool.completed', 'message', 'thread.task'].includes(event.type));
  if (!latest) return thread.status === 'RUNNING' ? '正在接收任务' : '展开查看执行过程';
  if (latest.type.startsWith('tool.')) {
    const started = typeof latest.data.callId === 'string' ? [...own].reverse().find(event => event.type === 'tool.started' && event.data.callId === latest.data.callId) : undefined;
    return toolLabel({ ...started?.data, ...latest.data }) + (latest.type === 'tool.started' ? '…' : latest.data.success ? ' · 完成' : ' · 失败');
  }
  return String(latest.data.text ?? '').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/[#*_`>|]/g, '').replace(/\s+/g, ' ').trim().slice(0, 120);
}

export function agentActivityGroups(entries: Entry[]): Array<Entry | ActivityGroup> {
  const output: Array<Entry | ActivityGroup> = [];
  for (const entry of entries) {
    if (entry.type !== 'tool' || entry.data.tool === 'skill_read' || skillName(entry.data)) { output.push(entry); continue; }
    const stage = entry.data.stage as { id: string; name: string } | undefined;
    const fallback = ['canvas_apply', 'music_add_to_canvas'].includes(String(entry.data.tool)) ? '写入画布' : String(entry.data.tool).startsWith('music_') ? '查询歌曲' : '读取画布与素材';
    const stageId = stage?.id ?? fallback;
    const previous = output.at(-1);
    if (previous?.type === 'activity' && previous.stageId === stageId) previous.entries.push(entry);
    else output.push({ key: 'activity:' + entry.key, type: 'activity', name: stage?.name || fallback, stageId, entries: [entry] });
  }
  return output;
}

function ToolEntry({ entry, thread, nodes }: { entry: Entry; thread: Thread | undefined; nodes: WorkflowNode[] }) {
  const label = toolLabel(entry.data);
  const interrupted = !entry.complete && thread && !['RUNNING', 'WAITING'].includes(thread.status);
  const state = entry.complete ? entry.data.success ? '完成' : '失败' : interrupted ? '已中断' : '执行中';
  const changes = (entry.data.changeSet as { changes?: Array<{ entity: string; id: string; path: string[]; before?: unknown; after?: unknown }> } | undefined)?.changes;
  const output = entry.data.output as Array<{ type: string; text: string }> | undefined;
  return <details className={'canvas-agent-tool ' + (state === '失败' ? 'failed' : '')}>
    <summary>{state === '执行中' ? <LoaderCircle className="spin" size={13} /> : state === '完成' ? <Check size={13} /> : <CircleAlert size={13} />}<span>{label}</span><small>{state}{typeof entry.data.durationMs === 'number' ? ' · ' + (entry.data.durationMs / 1000).toFixed(1) + ' 秒' : ''}</small><ChevronRight className="disclosure" size={13} /></summary>
    <div className="canvas-agent-tool-detail">
      {changes && <div><strong>实际修改 · {changes.length} 处</strong><ul>{changes.map((change, index) => {
        const object = (change.after ?? change.before) as { name?: string } | undefined;
        const name = nodes.find(node => node.id === change.id)?.data.name ?? object?.name ?? (change.entity === 'edge' ? '连线' : change.entity === 'group' ? '分组' : '节点');
        return <li key={index}>{name} · {change.path.length ? change.path.join('.') : change.after === undefined ? '删除' : '创建'}</li>;
      })}</ul></div>}
      <details><summary>调用参数</summary><pre>{entry.data.arguments === undefined ? '该次调用未记录参数。' : pretty(entry.data.arguments)}</pre></details>
      {entry.complete && <details><summary>返回结果</summary>{output?.length ? output.map((item, index) => <pre key={index}>{pretty(item.text)}</pre>) : <pre>{pretty(entry.data.changeSet ?? entry.data.details ?? entry.data.message ?? (entry.data.success ? '调用成功' : '调用失败'))}</pre>}</details>}
      {!entry.complete && <p>{interrupted ? '任务已结束，该调用没有返回结果。' : '正在等待工具返回结果。'}</p>}
      {entry.data.success === false && <p role="alert">{String(entry.data.message ?? '工具调用失败')}</p>}
    </div>
  </details>;
}

export default function CanvasAgentTimeline({ events, threads, threadId, nodes, onOpenThread }: { events: CanvasAgentEventDto[]; threads: Thread[]; threadId: string | null; nodes: WorkflowNode[]; onOpenThread: (id: string) => void }) {
  const root = threads.find(thread => !thread.parentThreadId);
  const target = threadId ?? root?.id;
  const visible = events.filter(event => event.threadId === target || (!threadId && !event.threadId));
  // Older sessions can have a child snapshot without its parent's spawn event.
  // Place that child at its first recorded activity, rather than in a separate roster.
  for (const child of threads.filter(item => item.parentThreadId === target)) {
    if (visible.some(event => event.type === 'collaboration' && (event.data.receiverThreadIds as string[] | undefined)?.includes(child.id))) continue;
    const first = events.find(event => event.threadId === child.id);
    if (first) visible.push({ ...first, threadId: target ?? null, type: 'collaboration', data: { itemId: 'child:' + child.id, kind: 'spawned', receiverThreadIds: [child.id] } });
  }
  visible.sort((a, b) => a.id - b.id);
  const entries = agentActivityGroups(agentTimelineEntries(visible));
  const thread = threads.find(thread => thread.id === target);
  return <>
    {!entries.length && <p className="canvas-agent-empty">{threadId ? '正在等待该智能体的执行记录。' : '告诉我你想如何修改画布。输入 @ 可以选择节点；需求较宽泛时，我会先问清楚。'}</p>}
    {entries.map(entry => {
      if (entry.type === 'tool') return <ToolEntry key={entry.key} entry={entry} thread={thread} nodes={nodes} />;
      if (entry.type === 'collaboration') return <section key={entry.key} className="canvas-agent-collaboration">
        <div className="canvas-agent-collaboration-label"><Bot size={14} /><span>{collaborationLabels[String(entry.data.tool ?? entry.data.kind)] ?? '协作调度'}</span>{entry.data.status === 'inProgress' ? <LoaderCircle className="spin" size={13} /> : entry.data.status === 'failed' ? <small>失败</small> : entry.data.status === 'interrupted' ? <small>已中断</small> : null}</div>
        {(entry.data.receiverThreadIds as string[] | undefined)?.map(id => {
          const child = threads.find(item => item.id === id);
          return <button type="button" className="canvas-agent-collaborator" key={id} onClick={() => onOpenThread(id)}>
            <span><strong title={child?.name ?? '协作智能体'}>{child?.name || '协作智能体'}</strong><small>{child ? agentThreadActivity(child, events) : '查看执行过程'}</small></span><small>{agentStatusLabels[child?.status ?? ''] ?? ''}</small><ChevronRight size={14} />
          </button>;
        })}
        {typeof entry.data.prompt === 'string' && <details className="canvas-agent-assignment"><summary>本次指令</summary><AgentMarkdown>{entry.data.prompt}</AgentMarkdown></details>}
      </section>;
      if (entry.type === 'message' && entry.role === 'thread.status') return threadId ? <div key={entry.key} className="canvas-agent-state"><span>{entry.text}</span><time>{new Date(entry.time).toLocaleTimeString()}</time></div> : null;
      if (entry.type !== 'activity') return <article key={entry.key} className={'canvas-agent-message ' + entry.role}><small title={entry.role === 'agent' ? thread?.name ?? '智能体' : undefined}>{entry.role === 'user' ? '你' : entry.role === 'thread.task' ? '分配的任务' : entry.role === 'plan' ? '工作计划' : entry.role === 'agent' ? thread?.name ?? '智能体' : '运行提示'}</small><AgentMarkdown>{entry.text}</AgentMarkdown></article>;
      const failed = entry.entries.filter(item => item.type === 'tool' ? item.complete && item.data.success === false : item.data.status === 'failed').length;
      const unfinished = entry.entries.some(item => item.type === 'tool' ? !item.complete : item.data.status === 'inProgress');
      const running = unfinished && (!thread || ['RUNNING', 'WAITING'].includes(thread.status));
      const interrupted = (unfinished && !running) || entry.entries.some(item => item.data.status === 'interrupted');
      return <details key={entry.key} className={'canvas-agent-activity' + (failed ? ' has-failure' : '')}>
        <summary><ChevronRight className="disclosure" size={14} /><span title={entry.name}>{entry.name}</span><small>{entry.entries.length} 项{failed ? ' · ' + failed + ' 项失败' : interrupted ? ' · 已中断' : ''}</small>{running ? <LoaderCircle className="spin" size={13} /> : failed || interrupted ? <CircleAlert size={13} /> : <Check size={13} />}</summary>
        <div className="canvas-agent-activity-items">{entry.entries.map(item => <ToolEntry key={item.key} entry={item} thread={thread} nodes={nodes} />)}</div>
      </details>;
    })}
  </>;
}
