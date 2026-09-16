import type { CanvasAgentEventDto, CanvasAgentSessionDto } from '@uvb/contracts';
import { ArrowLeft, LoaderCircle } from 'lucide-react';
import { useLayoutEffect, useRef, useState } from 'react';
import type { WorkflowNode } from '../types';
import AgentMarkdown from './AgentMarkdown';
import CanvasAgentTimeline, { agentStatusLabels } from './CanvasAgentTimeline';
import AppModal from './ui/AppModal';

export default function CanvasAgentThreadModal({ threadId, threads, events, nodes, onClose }: {
  threadId: string; threads: CanvasAgentSessionDto['threads']; events: CanvasAgentEventDto[]; nodes: WorkflowNode[]; onClose: () => void;
}) {
  const [path, setPath] = useState([threadId]);
  const currentId = path.at(-1)!;
  const transcript = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { if (transcript.current?.parentElement) transcript.current.parentElement.scrollTop = 0; }, [currentId]);
  const thread = threads.find(item => item.id === currentId);
  const initialTask = events.find(event => event.threadId === currentId && event.type === 'thread.task');
  const assignment = events.find(event => event.type === 'collaboration' && typeof event.data.prompt === 'string' && (event.data.receiverThreadIds as string[] | undefined)?.includes(currentId));
  const prompt = String(initialTask?.data.text ?? assignment?.data.prompt ?? '');
  // Task snapshots may arrive after the first tool event. Keep the initial prompt first,
  // while subsequent instructions remain at their original positions in the timeline.
  const timeline = initialTask ? events.filter(event => !(event.threadId === currentId && event.type === 'thread.task' && (event.id === initialTask.id || (initialTask.data.itemId && event.data.itemId === initialTask.data.itemId)))) : events;
  return <AppModal title={<span title={thread?.name || '协作智能体'}>{thread?.name || '协作智能体'}</span>} description="任务提示词、执行状态与完整调用记录" className="canvas-agent-thread-modal" onClose={onClose} footer={<button type="button" className="button secondary" onClick={onClose}>关闭</button>}>
    <div className="canvas-agent-thread-context">
      {path.length > 1 && <button type="button" className="canvas-agent-back" onClick={() => setPath(value => value.slice(0, -1))}><ArrowLeft size={14} />返回上级智能体</button>}
      <span>{thread?.status === 'RUNNING' && <LoaderCircle className="spin" size={13} />}{agentStatusLabels[thread?.status ?? ''] ?? '正在读取状态'}</span>
    </div>
    <div key={currentId} ref={transcript} className="canvas-agent-thread-transcript">
      <article className="canvas-agent-message thread.task"><small>初始提示词</small>{prompt ? <AgentMarkdown>{prompt}</AgentMarkdown> : <p className="canvas-agent-empty">该历史记录未保存初始提示词。</p>}</article>
      <CanvasAgentTimeline events={timeline} threads={threads} threadId={currentId} nodes={nodes} onOpenThread={id => setPath(value => [...value, id])} />
    </div>
  </AppModal>;
}
