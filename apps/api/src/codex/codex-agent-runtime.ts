import { Injectable } from '@nestjs/common';
import type { JsonValue } from './generated/serde_json/JsonValue.js';
import type { DynamicToolCallParams } from './generated/v2/DynamicToolCallParams.js';
import type { DynamicToolCallOutputContentItem } from './generated/v2/DynamicToolCallOutputContentItem.js';
import type { DynamicToolCallResponse } from './generated/v2/DynamicToolCallResponse.js';
import type { DynamicToolSpec } from './generated/v2/DynamicToolSpec.js';
import type { ContextCompactedNotification } from './generated/v2/ContextCompactedNotification.js';
import type { ItemCompletedNotification } from './generated/v2/ItemCompletedNotification.js';
import type { ItemStartedNotification } from './generated/v2/ItemStartedNotification.js';
import type { ThreadItem } from './generated/v2/ThreadItem.js';
import type { ThreadItemsListResponse } from './generated/v2/ThreadItemsListResponse.js';
import type { ThreadTurnsListResponse } from './generated/v2/ThreadTurnsListResponse.js';
import type { ThreadStartedNotification } from './generated/v2/ThreadStartedNotification.js';
import type { ThreadResumeParams } from './generated/v2/ThreadResumeParams.js';
import type { ThreadResumeResponse } from './generated/v2/ThreadResumeResponse.js';
import type { ThreadStartParams } from './generated/v2/ThreadStartParams.js';
import type { ThreadStartResponse } from './generated/v2/ThreadStartResponse.js';
import type { TurnCompletedNotification } from './generated/v2/TurnCompletedNotification.js';
import type { TurnStartedNotification } from './generated/v2/TurnStartedNotification.js';
import type { ThreadTokenUsageUpdatedNotification } from './generated/v2/ThreadTokenUsageUpdatedNotification.js';
import type { TurnStartParams } from './generated/v2/TurnStartParams.js';
import type { TurnStartResponse } from './generated/v2/TurnStartResponse.js';
import type { TurnStatus } from './generated/v2/TurnStatus.js';
import { CodexAppServerClient, CodexAppServerRpcError } from './codex-app-server.client.js';
import { CodexRuntimeManager, type CodexRuntimeProfile } from './codex-runtime.manager.js';

const DEFAULT_FIRST_ACTIVITY_TIMEOUT_MS = 90_000;
const DEFAULT_TURN_TIMEOUT_MS = 15 * 60_000;
const CODEX_AGENT_DEVELOPER_INSTRUCTIONS = [
  'Do not use shell, files, network or providers directly. Scoped MV generation is allowed only through the supplied mv_generate tool and its server-enforced project budget.',
  'Use only the supplied canvas dynamic tools and native collaboration tools.',
  'Subagents are advisory and read-only. Only the root Director may call canvas write tools.',
  'A task whose first line starts with [UVB_ASSIGNMENT: is a production leaf assignment. For that task, use only the explicitly supplied specialist dynamic tools. Never delegate or call collaboration actions. Report public progress through production_progress and return exactly one final raw JSON object matching the supplied schema.',
  'Before each root tool call or delegation, emit a concise user-visible Markdown update; expose plans and conclusions, never hidden chain-of-thought.',
  '画布节点名称和用户可见的图片、视频提示词默认使用中文；只保留必要模型标签、固定协议句式和原语言对白。引用节点必须使用工具协议要求的规范 token，禁止直接展示裸节点 ID。',
].join(' ');
const CODEX_PRODUCTION_LEAF_DEVELOPER_INSTRUCTIONS = [
  'You are a production leaf specialist, not a Director or orchestrator.',
  'Use only the explicitly supplied specialist dynamic tools. Do not spawn, message, follow up, interrupt, list, or wait for another agent.',
  'Do not use shell, files, network, providers, node execution, canvas tools, or database tools.',
  'Complete only the supplied [UVB_ASSIGNMENT:...] task yourself.',
  'Use production_progress for concise public progress, production_read_artifact for explicit source detail, and the supplied verification tools to check facts and repair errors in this thread. Never expose hidden reasoning. Return exactly one final raw JSON object matching the supplied JSON Schema, without Markdown or code fences.',
].join(' ');
const CODEX_PRODUCTION_DIRECTOR_DEVELOPER_INSTRUCTIONS = [
  CODEX_AGENT_DEVELOPER_INSTRUCTIONS,
  'This is an application-orchestrated Production Plan. Do not call native collaboration tools.',
  'Run every typed specialist role only through the supplied production assignment tools: prepareAssignment for one task, or prepareAssignments for a supported independent batch. They return schema-validated artifact or review identifiers.',
].join(' ');

export type CodexAgentThreadMode = 'director' | 'production-director' | 'production-leaf';

export interface CodexDynamicToolContext {
  threadId: string;
  turnId: string;
  callId: string;
}

export interface CodexDynamicToolContent {
  readonly __codexDynamicToolContent: true;
  readonly contentItems: DynamicToolCallOutputContentItem[];
}

export function codexDynamicToolContent(contentItems: DynamicToolCallOutputContentItem[]): CodexDynamicToolContent {
  return { __codexDynamicToolContent: true, contentItems };
}

export type CodexDynamicToolHandler = (name: string, input: JsonValue, context: CodexDynamicToolContext) => Promise<unknown>;

export interface CodexCollaborationEvent {
  type: string;
  payload: Record<string, unknown>;
}

export type CodexCollaborationEventHandler = (event: CodexCollaborationEvent) => void | Promise<void>;
export type CodexVisibleDeltaChannel = 'message' | 'plan' | 'reasoning';

export interface StartCodexAgentThread {
  userId: string;
  modelId: string;
  reasoningEffort: string;
  baseInstructions: string;
  runtimeProfile?: CodexRuntimeProfile;
  dynamicTools?: DynamicToolSpec[];
  toolHandler?: CodexDynamicToolHandler;
  onCollaborationEvent?: CodexCollaborationEventHandler;
  threadMode?: CodexAgentThreadMode;
}

export interface ResumeCodexAgentThread extends Omit<StartCodexAgentThread, 'dynamicTools'> {
  threadId: string;
}

export interface RunCodexAgentTurn {
  userId: string;
  threadId: string;
  message: string;
  imageUrls?: string[];
  outputSchema?: JsonValue;
  reasoningEffort?: string;
  onDelta?: (delta: string, channel: CodexVisibleDeltaChannel, context: { turnId: string }) => unknown | Promise<unknown>;
  onUsage?: (usage: CodexTurnTokenUsage) => unknown | Promise<unknown>;
  firstActivityTimeoutMs?: number;
  timeoutMs?: number | null;
  signal?: AbortSignal;
}

export interface CodexTurnTokenUsage {
  turnId: string;
  totalTokens: number;
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  reasoningOutputTokens: number;
  cumulativeTotalTokens: number;
  modelContextWindow: number;
}

export interface CodexAgentTurnResult {
  turnId: string;
  status: TurnStatus;
  text: string;
  error: string | null;
}

export class CodexTurnTimeoutError extends Error {
  readonly name = 'CodexTurnTimeoutError';

  constructor(readonly kind: 'firstActivity' | 'total') {
    super(kind === 'firstActivity'
      ? '模型在规定时间内没有返回任何内容或工具调用'
      : 'Agent 本轮运行超过最长时间');
  }
}

interface CompletionWaiter {
  resolve: (notification: TurnCompletedNotification) => void;
  reject: (error: Error) => void;
  firstActivityTimer: NodeJS.Timeout | null;
  totalTimer: NodeJS.Timeout | null;
  threadId: string;
  turnId: string;
}

interface CompactionWaiter {
  resolve: () => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
  turnId: string | null;
  itemCompleted: boolean;
}

interface AgentTrace {
  rootThreadId: string;
  parentThreadId: string;
  name: string;
  taskPrompt: string;
  modelId: string | null;
  reasoningEffort: string | null;
  output: string;
  durationMs?: number;
  status: 'running' | 'completed' | 'failed';
}

interface ClientState {
  activeTurns: Map<string, string>;
  completed: Map<string, TurnCompletedNotification>;
  deltas: Map<string, string>;
  deltaListeners: Map<string, NonNullable<RunCodexAgentTurn['onDelta']>>;
  usageListeners: Map<string, NonNullable<RunCodexAgentTurn['onUsage']>>;
  efforts: Map<string, string>;
  models: Map<string, string>;
  toolHandlers: Map<string, CodexDynamicToolHandler>;
  waiters: Map<string, CompletionWaiter>;
  activityBeforeWaiter: Set<string>;
  threadRoots: Map<string, string>;
  threadChildren: Map<string, Set<string>>;
  observers: Map<string, CodexCollaborationEventHandler>;
  eventQueues: Map<string, Promise<void>>;
  agents: Map<string, AgentTrace>;
  threadModes: Map<string, CodexAgentThreadMode>;
  collaborationViolations: Map<string, string>;
  processedCollaborationItems: Map<string, Set<string>>;
  collaborationReconciliations: Map<string, Promise<void>>;
  compactionWaiters: Map<string, CompactionWaiter>;
}

@Injectable()
export class CodexAgentRuntime {
  private readonly clients = new WeakMap<CodexAppServerClient, ClientState>();
  private readonly threadProfiles = new Map<string, CodexRuntimeProfile>();

  constructor(private readonly runtime: CodexRuntimeManager) {}

  async startThread(input: StartCodexAgentThread): Promise<string> {
    const profile = input.runtimeProfile ?? { type: 'chatgpt' };
    return this.runtime.withClient(input.userId, async (client) => {
      const state = this.stateFor(client);
      const params: ThreadStartParams = {
        model: input.modelId,
        ...(profile.type === 'responses' ? { modelProvider: 'uvb_text' } : {}),
        approvalPolicy: 'never',
        sandbox: 'read-only',
        baseInstructions: input.baseInstructions,
        developerInstructions: input.threadMode === 'production-leaf'
          ? CODEX_PRODUCTION_LEAF_DEVELOPER_INSTRUCTIONS
          : input.threadMode === 'production-director'
            ? CODEX_PRODUCTION_DIRECTOR_DEVELOPER_INSTRUCTIONS
            : CODEX_AGENT_DEVELOPER_INSTRUCTIONS,
        ephemeral: false,
        historyMode: 'paginated',
        environments: [],
        runtimeWorkspaceRoots: [],
        ...(input.dynamicTools ? { dynamicTools: input.dynamicTools } : {}),
      };
      const response = await client.request<ThreadStartResponse>('thread/start', params, 30_000);
      const threadId = response.thread.id;
      this.bindRootThread(state, input, threadId, profile);
      return threadId;
    }, profile);
  }

  async resumeThread(input: ResumeCodexAgentThread): Promise<string> {
    const profile = input.runtimeProfile ?? { type: 'chatgpt' };
    return this.runtime.withClient(input.userId, async (client) => {
      const state = this.stateFor(client);
      const params: ThreadResumeParams = {
        threadId: input.threadId,
        model: input.modelId,
        ...(profile.type === 'responses' ? { modelProvider: 'uvb_text' } : {}),
        approvalPolicy: 'never',
        sandbox: 'read-only',
        baseInstructions: input.baseInstructions,
        developerInstructions: input.threadMode === 'production-leaf'
          ? CODEX_PRODUCTION_LEAF_DEVELOPER_INSTRUCTIONS
          : input.threadMode === 'production-director'
            ? CODEX_PRODUCTION_DIRECTOR_DEVELOPER_INSTRUCTIONS
            : CODEX_AGENT_DEVELOPER_INSTRUCTIONS,
        runtimeWorkspaceRoots: [],
        excludeTurns: true,
      };
      const response = await client.request<ThreadResumeResponse>('thread/resume', params, 30_000);
      const threadId = response.thread.id;
      this.bindRootThread(state, input, threadId, profile);
      return threadId;
    }, profile);
  }

  async runTurn(input: RunCodexAgentTurn): Promise<CodexAgentTurnResult> {
    input.signal?.throwIfAborted();
    const profile = this.profileFor(input.userId, input.threadId);
    return this.runtime.withClient(input.userId, async (client) => {
      const state = this.stateFor(client);
      if (input.onDelta) state.deltaListeners.set(input.threadId, input.onDelta);
      if (input.onUsage) state.usageListeners.set(input.threadId, input.onUsage);
      const params: TurnStartParams = {
        threadId: input.threadId,
        input: [{ type: 'text', text: input.message, text_elements: [] }, ...(input.imageUrls ?? []).map((url) => ({ type: 'image' as const, url }))],
        effort: input.reasoningEffort ?? state.efforts.get(input.threadId) ?? null,
        ...(input.outputSchema ? { outputSchema: input.outputSchema } : {}),
        environments: [],
        runtimeWorkspaceRoots: [],
        approvalPolicy: 'never',
      };
      let abortTurn: (() => void) | undefined;
      try {
        input.signal?.throwIfAborted();
        const response = await client.request<TurnStartResponse>('turn/start', params, 30_000);
        const key = this.turnKey(input.threadId, response.turn.id);
        state.activeTurns.set(input.threadId, response.turn.id);
        const completion = this.waitForCompletion(
          state,
          client,
          key,
          input.threadId,
          response.turn.id,
          input.firstActivityTimeoutMs ?? DEFAULT_FIRST_ACTIVITY_TIMEOUT_MS,
          input.timeoutMs === undefined ? DEFAULT_TURN_TIMEOUT_MS : input.timeoutMs,
        );
        if (input.signal) {
          abortTurn = () => { void client.request('turn/interrupt', { threadId: input.threadId, turnId: response.turn.id }).catch(() => undefined); };
          input.signal.addEventListener('abort', abortTurn, { once: true });
          // stop may arrive while turn/start is in flight and no active turn ID
          // is available to the ordinary interrupt path yet.
          if (input.signal.aborted) abortTurn();
        }
        const completed = await completion;
        const rootThreadId = state.threadRoots.get(input.threadId) ?? input.threadId;
        await state.eventQueues.get(rootThreadId);
        const text = state.deltas.get(key) ?? '';
        const collaborationViolation = state.collaborationViolations.get(input.threadId) ?? null;
        state.collaborationViolations.delete(input.threadId);
        return {
          turnId: completed.turn.id,
          status: completed.turn.status,
          text,
          error: collaborationViolation ?? (completed.turn.error ? JSON.stringify(completed.turn.error) : null),
        };
      } finally {
        if (abortTurn) input.signal?.removeEventListener('abort', abortTurn);
        state.activeTurns.delete(input.threadId);
        state.deltaListeners.delete(input.threadId);
        state.usageListeners.delete(input.threadId);
      }
    }, profile);
  }

  retainThread(userId: string, threadId: string): Promise<() => void> {
    return this.runtime.retain(userId, this.profileFor(userId, threadId));
  }

  async steer(userId: string, threadId: string, message: string): Promise<boolean> {
    const profile = this.profileFor(userId, threadId);
    return this.runtime.withClient(userId, async (client) => {
      const state = this.stateFor(client);
      const turnId = state.activeTurns.get(threadId);
      if (!turnId) return false;
      await client.request('turn/steer', {
        threadId,
        expectedTurnId: turnId,
        input: [{ type: 'text', text: message, text_elements: [] }],
      });
      return true;
    }, profile);
  }

  async interrupt(userId: string, threadId: string): Promise<boolean> {
    const profile = this.profileFor(userId, threadId);
    return this.runtime.withClient(userId, async (client) => {
      const state = this.stateFor(client);
      const rootThreadId = state.threadRoots.get(threadId) ?? threadId;
      const active = [...state.activeTurns.entries()].filter(([candidate]) => (
        candidate === rootThreadId || state.threadRoots.get(candidate) === rootThreadId
      ));
      if (!active.length) return false;
      await Promise.allSettled(active.map(([candidate, turnId]) => (
        client.request('turn/interrupt', { threadId: candidate, turnId })
      )));
      return true;
    }, profile);
  }

  async flushCollaborationEvents(userId: string, threadId: string): Promise<void> {
    const profile = this.profileFor(userId, threadId);
    await this.runtime.withClient(userId, async (client) => {
      const state = this.stateFor(client);
      const rootThreadId = state.threadRoots.get(threadId) ?? threadId;
      await (state.eventQueues.get(rootThreadId) ?? Promise.resolve());
    }, profile);
  }

  async compactThread(userId: string, threadId: string): Promise<void> {
    const profile = this.profileFor(userId, threadId);
    await this.runtime.withClient(userId, async (client) => {
      const state = this.stateFor(client);
      if (state.activeTurns.has(threadId)) throw new Error('Cannot compact a thread while a turn is active');
      if (state.compactionWaiters.has(threadId)) throw new Error('Context compaction is already running');
      let resolveCompaction!: () => void;
      let rejectCompaction!: (error: Error) => void;
      const completed = new Promise<void>((resolve, reject) => {
        resolveCompaction = resolve;
        rejectCompaction = reject;
      });
      void completed.catch(() => undefined); // The RPC can fail before we begin awaiting completion.
      const timer = setTimeout(() => {
        const waiter = state.compactionWaiters.get(threadId);
        if (!waiter) return;
        state.compactionWaiters.delete(threadId);
        waiter.reject(new Error('Codex context compaction timed out'));
      }, 2 * 60_000);
      timer.unref();
      state.compactionWaiters.set(threadId, {
        resolve: resolveCompaction,
        reject: rejectCompaction,
        timer,
        turnId: null,
        itemCompleted: false,
      });
      try {
        await client.request('thread/compact/start', { threadId }, 30_000);
        await completed;
      } catch (error) {
        const waiter = state.compactionWaiters.get(threadId);
        if (waiter) {
          clearTimeout(waiter.timer);
          state.compactionWaiters.delete(threadId);
        }
        throw error;
      }
    }, profile);
  }

  async detachThreadTree(userId: string, threadId: string): Promise<void> {
    const profile = this.profileFor(userId, threadId);
    await this.runtime.withClient(userId, async (client) => {
      const state = this.stateFor(client);
      const rootThreadId = state.threadRoots.get(threadId) ?? threadId;
      await (state.eventQueues.get(rootThreadId) ?? Promise.resolve());
      const threads = [...state.threadRoots.entries()]
        .filter(([, root]) => root === rootThreadId)
        .map(([candidate]) => candidate);
      if (!threads.includes(rootThreadId)) threads.push(rootThreadId);
      const detachOrder = [
        ...threads.filter((candidate) => candidate !== rootThreadId).reverse(),
        rootThreadId,
      ];
      for (const candidate of detachOrder) {
        await client.request('thread/unsubscribe', { threadId: candidate }, 10_000).catch(() => undefined);
      }
      for (const candidate of threads) {
        state.toolHandlers.delete(candidate);
        state.efforts.delete(candidate);
        state.models.delete(candidate);
        state.deltaListeners.delete(candidate);
        state.usageListeners.delete(candidate);
        state.activeTurns.delete(candidate);
        state.threadRoots.delete(candidate);
        state.threadChildren.delete(candidate);
        state.agents.delete(candidate);
        state.threadModes.delete(candidate);
        state.collaborationViolations.delete(candidate);
        if (candidate !== rootThreadId) this.threadProfiles.delete(this.threadKey(userId, candidate));
        const keyPrefix = `${candidate}:`;
        for (const [key, waiter] of state.waiters) {
          if (!key.startsWith(keyPrefix)) continue;
          this.clearWaiter(waiter);
          state.waiters.delete(key);
        }
        for (const key of state.completed.keys()) if (key.startsWith(keyPrefix)) state.completed.delete(key);
        for (const key of state.deltas.keys()) if (key.startsWith(keyPrefix)) state.deltas.delete(key);
        for (const key of state.activityBeforeWaiter) if (key.startsWith(keyPrefix)) state.activityBeforeWaiter.delete(key);
        const compaction = state.compactionWaiters.get(candidate);
        if (compaction) {
          clearTimeout(compaction.timer);
          state.compactionWaiters.delete(candidate);
          compaction.reject(new Error('Thread detached during context compaction'));
        }
      }
      state.observers.delete(rootThreadId);
      state.eventQueues.delete(rootThreadId);
      state.processedCollaborationItems.delete(rootThreadId);
      state.collaborationReconciliations.delete(rootThreadId);
    }, profile);
  }

  async forgetThreadTree(userId: string, threadId: string): Promise<void> {
    const profile = this.profileFor(userId, threadId);
    await this.runtime.withClient(userId, async (client) => {
      const state = this.stateFor(client);
      const rootThreadId = state.threadRoots.get(threadId) ?? threadId;
      await (state.eventQueues.get(rootThreadId) ?? Promise.resolve());
      const threads = [...state.threadRoots.entries()]
        .filter(([, root]) => root === rootThreadId)
        .map(([candidate]) => candidate);
      if (!threads.includes(rootThreadId)) threads.push(rootThreadId);
      const deletionOrder = [
        ...threads.filter((candidate) => candidate !== rootThreadId).reverse(),
        rootThreadId,
      ];
      for (const candidate of deletionOrder) {
        await client.request('thread/delete', { threadId: candidate }, 10_000).catch(() => undefined);
      }
      for (const candidate of threads) {
        state.toolHandlers.delete(candidate);
        state.efforts.delete(candidate);
        state.models.delete(candidate);
        state.deltaListeners.delete(candidate);
        state.usageListeners.delete(candidate);
        state.activeTurns.delete(candidate);
        state.threadRoots.delete(candidate);
        state.threadChildren.delete(candidate);
        state.agents.delete(candidate);
        state.threadModes.delete(candidate);
        state.collaborationViolations.delete(candidate);
        this.threadProfiles.delete(this.threadKey(userId, candidate));
      }
      for (const [agentId, trace] of state.agents) {
        if (trace.rootThreadId === rootThreadId) state.agents.delete(agentId);
      }
      state.observers.delete(rootThreadId);
      state.eventQueues.delete(rootThreadId);
      state.processedCollaborationItems.delete(rootThreadId);
      state.collaborationReconciliations.delete(rootThreadId);
    }, profile);
  }

  forgetThread(userId: string, threadId: string): Promise<void> {
    return this.forgetThreadTree(userId, threadId);
  }

  private bindRootThread(
    state: ClientState,
    input: StartCodexAgentThread,
    threadId: string,
    profile: CodexRuntimeProfile,
  ): void {
    this.threadProfiles.set(this.threadKey(input.userId, threadId), profile);
    state.threadRoots.set(threadId, threadId);
    state.threadModes.set(threadId, input.threadMode ?? 'director');
    state.efforts.set(threadId, input.reasoningEffort);
    state.models.set(threadId, input.modelId);
    if (input.toolHandler) state.toolHandlers.set(threadId, input.toolHandler);
    if (input.onCollaborationEvent) state.observers.set(threadId, input.onCollaborationEvent);
  }

  private profileFor(userId: string, threadId: string): CodexRuntimeProfile {
    return this.threadProfiles.get(this.threadKey(userId, threadId)) ?? { type: 'chatgpt' };
  }

  private threadKey(userId: string, threadId: string): string {
    return `${userId}:${threadId}`;
  }

  private stateFor(client: CodexAppServerClient): ClientState {
    const existing = this.clients.get(client);
    if (existing) return existing;
    const state: ClientState = {
      activeTurns: new Map(),
      completed: new Map(),
      deltas: new Map(),
      deltaListeners: new Map(),
      usageListeners: new Map(),
      efforts: new Map(),
      models: new Map(),
      toolHandlers: new Map(),
      waiters: new Map(),
      activityBeforeWaiter: new Set(),
      threadRoots: new Map(),
      threadChildren: new Map(),
      observers: new Map(),
      eventQueues: new Map(),
      agents: new Map(),
      threadModes: new Map(),
      collaborationViolations: new Map(),
      processedCollaborationItems: new Map(),
      collaborationReconciliations: new Map(),
      compactionWaiters: new Map(),
    };
    this.clients.set(client, state);
    client.onNotification((method, params) => this.receiveNotification(state, client, method, params));
    client.setRequestHandler((method, params) => this.handleServerRequest(state, client, method, params));
    return state;
  }

  private receiveNotification(state: ClientState, client: CodexAppServerClient, method: string, params: unknown): void {
    if (method === 'thread/status/changed') {
      const n = params as { threadId: string; status: { type: string } };
      const waiter = state.compactionWaiters.get(n.threadId);
      // An authoritative completed item plus idle is sufficient when a server
      // omits the redundant turn/completed notification. Idle alone is not.
      if (waiter?.itemCompleted && n.status.type === 'idle') {
        state.activeTurns.delete(n.threadId);
        this.completeCompaction(state, n.threadId);
      } else if (waiter && n.status.type === 'systemError') {
        this.failCompaction(state, n.threadId, new Error('Codex context compaction entered systemError'));
      }
      return;
    }
    if (method === 'error') {
      const n = params as { threadId?: string; willRetry?: boolean; error?: { message?: string } };
      if (n.threadId && !n.willRetry && state.compactionWaiters.has(n.threadId)) this.failCompaction(state, n.threadId, new Error(n.error?.message ?? 'Codex context compaction failed'));
      return;
    }
    if (method === 'thread/compacted') {
      const notification = params as ContextCompactedNotification;
      const waiter = state.compactionWaiters.get(notification.threadId);
      if (waiter) waiter.turnId = notification.turnId;
      return;
    }
    if (method === 'thread/started') {
      this.receiveThreadStarted(state, params as ThreadStartedNotification);
      return;
    }
    if (method === 'turn/started') {
      const notification = params as TurnStartedNotification;
      state.activeTurns.set(notification.threadId, notification.turn.id);
      const compaction = state.compactionWaiters.get(notification.threadId);
      if (compaction) compaction.turnId = notification.turn.id;
      const trace = state.agents.get(notification.threadId);
      if (trace) {
        this.emitCollaboration(state, trace.rootThreadId, {
          type: 'agent.progress',
          payload: this.agentPayload(notification.threadId, trace, { message: `${trace.name} 已开始处理委派任务` }),
        });
      }
      return;
    }
    if (method === 'item/agentMessage/delta') {
      const delta = params as { threadId?: unknown; turnId?: unknown; delta?: unknown };
      if (typeof delta.threadId !== 'string' || typeof delta.turnId !== 'string' || typeof delta.delta !== 'string') return;
      const key = this.turnKey(delta.threadId, delta.turnId);
      this.markActivity(state, key);
      state.deltas.set(key, `${state.deltas.get(key) ?? ''}${delta.delta}`);
      this.emitDelta(state, delta.threadId, delta.turnId, delta.delta, 'message');
      const trace = state.agents.get(delta.threadId);
      if (trace) {
        trace.output += delta.delta;
        this.emitCollaboration(state, trace.rootThreadId, {
          type: 'agent.text.delta',
          payload: this.agentPayload(delta.threadId, trace, { turnId: delta.turnId, delta: delta.delta, channel: 'message' }),
        });
      }
      return;
    }
    if (method === 'item/plan/delta' || method === 'item/reasoning/summaryTextDelta') {
      const delta = params as { threadId?: unknown; turnId?: unknown; delta?: unknown };
      if (typeof delta.threadId !== 'string' || typeof delta.turnId !== 'string' || typeof delta.delta !== 'string') return;
      const channel: CodexVisibleDeltaChannel = method === 'item/plan/delta' ? 'plan' : 'reasoning';
      this.markActivity(state, this.turnKey(delta.threadId, delta.turnId));
      this.emitDelta(state, delta.threadId, delta.turnId, delta.delta, channel);
      const trace = state.agents.get(delta.threadId);
      if (trace) {
        this.emitCollaboration(state, trace.rootThreadId, {
          type: 'agent.text.delta',
          payload: this.agentPayload(delta.threadId, trace, { turnId: delta.turnId, delta: delta.delta, channel }),
        });
      }
      return;
    }
    if (method === 'item/started') {
      const notification = params as ItemStartedNotification;
      if (this.isModelActivityItem(notification.item)) {
        this.markActivity(state, this.turnKey(notification.threadId, notification.turnId));
      }
      this.receiveThreadItem(state, client, notification.item, 'started');
      return;
    }
    if (method === 'item/completed') {
      const notification = params as ItemCompletedNotification;
      const key = this.turnKey(notification.threadId, notification.turnId);
      if (this.isModelActivityItem(notification.item)) this.markActivity(state, key);
      if (notification.item.type === 'contextCompaction') {
        const rootThreadId = state.threadRoots.get(notification.threadId) ?? notification.threadId;
        const waiter = state.compactionWaiters.get(notification.threadId);
        if (waiter) { waiter.turnId = notification.turnId; waiter.itemCompleted = true; }
        if (!waiter) this.emitCollaboration(state, rootThreadId, {
          type: 'agent.progress',
          payload: { role: 'director', state: 'context_compacted', message: '上下文已压缩，继续执行' },
        });
      }
      if (notification.item.type === 'agentMessage') {
        const received = state.deltas.get(key) ?? '';
        const completedText = notification.item.text;
        const missing = !received ? completedText : completedText.startsWith(received) ? completedText.slice(received.length) : '';
        if (missing) {
          state.deltas.set(key, `${received}${missing}`);
          this.emitDelta(state, notification.threadId, notification.turnId, missing, 'message');
          const trace = state.agents.get(notification.threadId);
          if (trace) {
            trace.output += missing;
            this.emitCollaboration(state, trace.rootThreadId, {
              type: 'agent.text.delta',
              payload: this.agentPayload(notification.threadId, trace, { turnId: notification.turnId, delta: missing, channel: 'message' }),
            });
          }
        }
      }
      this.receiveThreadItem(state, client, notification.item, 'completed');
      return;
    }
    if (method === 'thread/tokenUsage/updated') {
      const notification = params as ThreadTokenUsageUpdatedNotification;
      const usage = this.turnTokenUsage(notification);
      this.markActivity(state, this.turnKey(notification.threadId, notification.turnId));
      const rootThreadId = state.threadRoots.get(notification.threadId) ?? notification.threadId;
      const listener = state.usageListeners.get(notification.threadId);
      if (listener) this.enqueueCallback(state, rootThreadId, () => listener(usage));
      const trace = state.agents.get(notification.threadId);
      if (trace) {
        this.emitCollaboration(state, trace.rootThreadId, {
          type: 'agent.usage',
          payload: this.agentPayload(notification.threadId, trace, { ...usage }),
        });
      }
      return;
    }
    if (method !== 'turn/completed') return;
    const notification = params as TurnCompletedNotification;
    const key = this.turnKey(notification.threadId, notification.turn.id);
    this.markActivity(state, key);
    state.activeTurns.delete(notification.threadId);
    const compaction = state.compactionWaiters.get(notification.threadId);
    if (compaction && (!compaction.turnId || compaction.turnId === notification.turn.id)) {
      if (notification.turn.status === 'completed') this.completeCompaction(state, notification.threadId);
      else this.failCompaction(state, notification.threadId, new Error('Codex context compaction failed'));
    }
    const trace = state.agents.get(notification.threadId);
    if (trace && typeof notification.turn.durationMs === 'number') trace.durationMs = notification.turn.durationMs;
    if (trace && notification.turn.status === 'failed') {
      this.completeAgent(state, notification.threadId, trace, 'failed', notification.turn.error
        ? JSON.stringify(notification.turn.error)
        : '子 Agent 运行失败');
    }
    const waiter = state.waiters.get(key);
    if (!waiter) {
      state.completed.set(key, notification);
      return;
    }
    state.waiters.delete(key);
    this.clearWaiter(waiter);
    waiter.resolve(notification);
  }

  private receiveThreadStarted(state: ClientState, notification: ThreadStartedNotification): void {
    const thread = notification.thread;
    if (!thread.parentThreadId) return;
    const rootThreadId = state.threadRoots.get(thread.parentThreadId) ?? thread.parentThreadId;
    state.threadRoots.set(thread.id, rootThreadId);
    const children = state.threadChildren.get(thread.parentThreadId) ?? new Set<string>();
    children.add(thread.id);
    state.threadChildren.set(thread.parentThreadId, children);
    this.ensureAgent(state, thread.id, {
      rootThreadId,
      parentThreadId: thread.parentThreadId,
      name: thread.agentNickname ?? thread.agentRole ?? '子 Agent',
      taskPrompt: thread.preview ?? '',
      modelId: state.models.get(rootThreadId) ?? null,
      reasoningEffort: 'low',
    });
  }

  private receiveThreadItem(
    state: ClientState,
    client: CodexAppServerClient,
    item: ThreadItem,
    lifecycle: 'started' | 'completed',
  ): void {
    if (item.type === 'collabAgentToolCall') {
      const rootThreadId = state.threadRoots.get(item.senderThreadId) ?? item.senderThreadId;
      const processedItems = state.processedCollaborationItems.get(rootThreadId) ?? new Set<string>();
      const productionTrace = state.agents.get(item.senderThreadId);
      const senderMode = state.threadModes.get(item.senderThreadId);
      const isProductionLeaf = senderMode === 'production-leaf'
        || productionTrace?.taskPrompt.startsWith('[UVB_ASSIGNMENT:') === true;
      const isProductionDirector = senderMode === 'production-director';
      const productionGuardKey = `production-collaboration:${item.id}`;
      if (processedItems.has(productionGuardKey)) return;
      if (isProductionLeaf || isProductionDirector) {
        const toolName = this.collaborationToolName(item.tool);
        const code = isProductionDirector
          ? 'PRODUCTION_DIRECTOR_NATIVE_COLLABORATION_FORBIDDEN'
          : 'PRODUCTION_LEAF_COLLABORATION_FORBIDDEN';
        const error = isProductionDirector
          ? `${code}: Production Plan 的 Root Director 必须通过 production.prepareAssignment 调度专家，不得调用 ${toolName}`
          : `${code}: 制片专家不得调用 ${toolName}，必须直接返回签发 Schema 对应的单一 JSON 对象`;
        state.collaborationViolations.set(item.senderThreadId, error);
        this.emitCollaboration(state, rootThreadId, {
          type: 'tool.failed',
          payload: {
            role: 'subagent',
            agentId: item.senderThreadId,
            agentName: productionTrace?.name ?? '制片专家',
            callId: item.id,
            name: toolName,
            tool: toolName,
            status: 'failed',
            receiverAgentIds: item.receiverThreadIds,
            input: {},
            modelId: item.model,
            reasoningEffort: item.reasoningEffort,
            code,
            message: error,
          },
        });
        if (productionTrace) this.completeAgent(state, item.senderThreadId, productionTrace, 'failed', error);
        this.interruptForbiddenProductionCollaboration(state, client, item);
        processedItems.add(productionGuardKey);
        state.processedCollaborationItems.set(rootThreadId, processedItems);
        return;
      }
      const processedKey = `${lifecycle}:${item.id}`;
      if (processedItems.has(processedKey)) return;
      const failedAgentIds: string[] = [];
      if (item.tool === 'spawnAgent') {
        const receiverThreadIds = item.receiverThreadIds.length
          ? item.receiverThreadIds
          : item.status === 'failed' || item.status === 'interrupted' ? [`spawn:${item.id}`] : [];
        for (const receiverThreadId of receiverThreadIds) {
          const synthetic = receiverThreadId.startsWith('spawn:');
          if (!synthetic) state.threadRoots.set(receiverThreadId, rootThreadId);
          const trace = this.ensureAgent(state, receiverThreadId, {
            rootThreadId,
            parentThreadId: item.senderThreadId,
            name: `子 Agent ${Math.max(0, receiverThreadIds.indexOf(receiverThreadId)) + 1}`,
            taskPrompt: item.prompt ?? '',
            modelId: item.model ?? state.models.get(rootThreadId) ?? null,
            reasoningEffort: item.reasoningEffort,
          });
          if (item.prompt) trace.taskPrompt = item.prompt;
          if (item.model) trace.modelId = item.model;
          if (item.reasoningEffort) trace.reasoningEffort = item.reasoningEffort;
          if (item.status === 'failed' || item.status === 'interrupted') failedAgentIds.push(receiverThreadId);
        }
      }
      const eventType = lifecycle === 'started' || item.status === 'inProgress'
        ? 'tool.started'
        : item.status === 'completed'
          ? 'tool.completed'
          : 'tool.failed';
      const toolName = this.collaborationToolName(item.tool);
      const failureMessage = eventType === 'tool.failed' ? this.collaborationFailureMessage(item, toolName) : undefined;
      this.emitCollaboration(state, rootThreadId, {
        type: eventType,
        payload: {
          role: item.senderThreadId === rootThreadId ? 'director' : 'subagent',
          agentId: item.senderThreadId,
          agentName: state.agents.get(item.senderThreadId)?.name ?? (item.senderThreadId === rootThreadId ? 'Director' : '子 Agent'),
          callId: item.id,
          name: toolName,
          tool: toolName,
          status: item.status,
          receiverAgentIds: item.receiverThreadIds,
          input: item.prompt ? { taskPrompt: item.prompt } : {},
          modelId: item.model,
          reasoningEffort: item.reasoningEffort,
          ...(failureMessage ? { message: failureMessage } : {}),
        },
      });
      for (const agentId of failedAgentIds) {
        const trace = state.agents.get(agentId);
        if (trace) this.completeAgent(state, agentId, trace, 'failed', failureMessage);
      }
      processedItems.add(processedKey);
      state.processedCollaborationItems.set(rootThreadId, processedItems);
      return;
    }
    if (item.type !== 'subAgentActivity' || lifecycle !== 'completed') return;
    const rootThreadId = state.threadRoots.get(item.agentThreadId);
    if (!rootThreadId) return;
    const processedItems = state.processedCollaborationItems.get(rootThreadId) ?? new Set<string>();
    const processedKey = `${lifecycle}:${item.id}`;
    if (processedItems.has(processedKey)) return;
    const trace = state.agents.get(item.agentThreadId);
    if (!trace) return;
    if (item.kind === 'completed') {
      this.completeAgent(state, item.agentThreadId, trace, 'completed');
    } else if (item.kind === 'interrupted') {
      this.completeAgent(state, item.agentThreadId, trace, 'failed', '子 Agent 已被中断');
    } else {
      this.emitCollaboration(state, rootThreadId, {
        type: 'agent.progress',
        payload: this.agentPayload(item.agentThreadId, trace, { message: `${trace.name} ${item.kind}` }),
      });
    }
    processedItems.add(processedKey);
    state.processedCollaborationItems.set(rootThreadId, processedItems);
  }

  private ensureAgent(
    state: ClientState,
    agentId: string,
    seed: Omit<AgentTrace, 'output' | 'status'>,
  ): AgentTrace {
    const existing = state.agents.get(agentId);
    if (existing) {
      if (!existing.taskPrompt && seed.taskPrompt) existing.taskPrompt = seed.taskPrompt;
      if (existing.name.startsWith('子 Agent ') && seed.name) existing.name = seed.name;
      if (seed.modelId) existing.modelId = seed.modelId;
      if (seed.reasoningEffort) existing.reasoningEffort = seed.reasoningEffort;
      return existing;
    }
    const trace: AgentTrace = { ...seed, output: '', status: 'running' };
    state.agents.set(agentId, trace);
    this.emitCollaboration(state, trace.rootThreadId, {
      type: 'agent.started',
      payload: this.agentPayload(agentId, trace),
    });
    return trace;
  }

  private completeAgent(
    state: ClientState,
    agentId: string,
    trace: AgentTrace,
    status: 'completed' | 'failed',
    error?: string,
  ): void {
    if (trace.status !== 'running') return;
    trace.status = status;
    this.emitCollaboration(state, trace.rootThreadId, {
      type: status === 'completed' ? 'agent.completed' : 'agent.failed',
      payload: this.agentPayload(agentId, trace, {
        output: trace.output,
        ...(typeof trace.durationMs === 'number' ? { durationMs: trace.durationMs } : {}),
        ...(error ? { error } : {}),
      }),
    });
  }

  private agentPayload(agentId: string, trace: AgentTrace, extra: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      role: 'subagent',
      agentId,
      threadId: agentId,
      parentThreadId: trace.parentThreadId,
      parentRole: 'director',
      name: trace.name,
      task: trace.taskPrompt,
      modelId: trace.modelId,
      reasoningEffort: trace.reasoningEffort,
      input: { taskPrompt: trace.taskPrompt },
      ...extra,
    };
  }

  private collaborationToolName(tool: string): string {
    const names: Record<string, string> = {
      spawnAgent: 'agent.spawn',
      sendInput: 'agent.send_input',
      resumeAgent: 'agent.resume',
      wait: 'agent.wait',
      closeAgent: 'agent.close',
      sendMessage: 'agent.send_message',
      followupTask: 'agent.followup',
      interruptAgent: 'agent.interrupt',
      listAgents: 'agent.list',
    };
    return names[tool] ?? `agent.${tool}`;
  }

  private collaborationFailureMessage(
    item: Extract<ThreadItem, { type: 'collabAgentToolCall' }>,
    toolName: string,
  ): string {
    const messages = [...new Set(Object.values(item.agentsStates)
      .flatMap((state) => state?.message?.trim() ? [state.message.trim()] : []))];
    if (messages.length) return messages.join('；');
    if (item.tool === 'spawnAgent') {
      return item.status === 'interrupted' ? '子 Agent 启动已被中断' : '子 Agent 启动失败，未创建可运行的子任务';
    }
    return item.status === 'interrupted' ? `${toolName} 调用已被中断` : `${toolName} 调用失败`;
  }

  private emitCollaboration(state: ClientState, rootThreadId: string, event: CodexCollaborationEvent): void {
    const observer = state.observers.get(rootThreadId);
    if (!observer) return;
    this.enqueueCallback(state, rootThreadId, () => observer(event));
  }

  private emitDelta(state: ClientState, threadId: string, turnId: string, delta: string, channel: CodexVisibleDeltaChannel): void {
    const listener = state.deltaListeners.get(threadId);
    if (!listener) return;
    const rootThreadId = state.threadRoots.get(threadId) ?? threadId;
    this.enqueueCallback(state, rootThreadId, () => listener(delta, channel, { turnId }));
  }

  private turnTokenUsage(notification: ThreadTokenUsageUpdatedNotification): CodexTurnTokenUsage {
    const last = notification.tokenUsage.last;
    return {
      turnId: notification.turnId,
      totalTokens: last.totalTokens,
      inputTokens: last.inputTokens,
      cachedInputTokens: last.cachedInputTokens,
      outputTokens: last.outputTokens,
      reasoningOutputTokens: last.reasoningOutputTokens,
      cumulativeTotalTokens: notification.tokenUsage.total.totalTokens,
      modelContextWindow: notification.tokenUsage.modelContextWindow ?? 0,
    };
  }

  private enqueueCallback(state: ClientState, rootThreadId: string, callback: () => unknown | Promise<unknown>): void {
    const previous = state.eventQueues.get(rootThreadId) ?? Promise.resolve();
    const next = previous.then(callback).then(() => undefined, () => undefined);
    state.eventQueues.set(rootThreadId, next);
  }

  private async handleServerRequest(
    state: ClientState,
    client: CodexAppServerClient,
    method: string,
    params: unknown,
  ): Promise<DynamicToolCallResponse> {
    if (method !== 'item/tool/call') throw new CodexAppServerRpcError(-32601, `Unsupported app-server request: ${method}`);
    const call = params as DynamicToolCallParams;
    this.markActivity(state, this.turnKey(call.threadId, call.turnId));
    const rootThreadId = state.threadRoots.get(call.threadId) ?? call.threadId;
    await (state.eventQueues.get(rootThreadId) ?? Promise.resolve());
    const handler = state.toolHandlers.get(call.threadId);
    if (!handler) throw new CodexAppServerRpcError(-32601, 'Dynamic tools are registered only for the root Director thread');
    const qualifiedName = call.namespace ? `${call.namespace}.${call.tool}` : call.tool;
    if (this.requiresCollaborationEvidence(qualifiedName, call.arguments)) {
      await this.reconcileCollaborationItems(state, client, rootThreadId);
      await (state.eventQueues.get(rootThreadId) ?? Promise.resolve());
    }
    let output: unknown;
    try {
      output = await handler(qualifiedName, call.arguments, {
        threadId: call.threadId,
        turnId: call.turnId,
        callId: call.callId,
      });
    } catch (error) {
      const candidate = error && typeof error === 'object' ? error as { code?: unknown; message?: unknown } : null;
      const code = typeof candidate?.code === 'string' ? candidate.code : 'DYNAMIC_TOOL_FAILED';
      const message = typeof candidate?.message === 'string' ? candidate.message.slice(0, 2_000) : '工具调用失败';
      return {
        contentItems: [{ type: 'inputText', text: JSON.stringify({ error: { code, message } }) }],
        success: false,
      };
    }
    if (this.isDynamicToolContent(output)) return { contentItems: output.contentItems, success: true };
    return { contentItems: [{ type: 'inputText', text: JSON.stringify(output) }], success: true };
  }

  private isStoryApprovalCall(name: string, input: JsonValue): boolean {
    return (name === 'user.ask' || name === 'user_ask')
      && Boolean(input && typeof input === 'object' && !Array.isArray(input) && input.purpose === 'story-approval');
  }

  private requiresCollaborationEvidence(name: string, input: JsonValue): boolean {
    return this.isStoryApprovalCall(name, input)
      || ['canvas.create', 'canvas_create', 'canvas.group', 'canvas_group', 'canvas.finish', 'canvas_finish'].includes(name);
  }

  private async reconcileCollaborationItems(
    state: ClientState,
    client: CodexAppServerClient,
    rootThreadId: string,
  ): Promise<void> {
    const existing = state.collaborationReconciliations.get(rootThreadId);
    if (existing) return existing;
    const reconciliation = (async () => {
      let cursor: string | null = null;
      do {
        const page: ThreadItemsListResponse = await client.request<ThreadItemsListResponse>('thread/items/list', {
          threadId: rootThreadId,
          cursor,
          limit: 100,
          sortDirection: 'asc',
        }, 10_000);
        for (const entry of page.data) {
          if (entry.item.type === 'collabAgentToolCall') {
            this.receiveThreadItem(state, client, entry.item, entry.item.status === 'inProgress' ? 'started' : 'completed');
          } else if (entry.item.type === 'subAgentActivity') {
            const childRootThreadId = state.threadRoots.get(entry.item.agentThreadId) ?? rootThreadId;
            state.threadRoots.set(entry.item.agentThreadId, childRootThreadId);
            const trace = this.ensureAgent(state, entry.item.agentThreadId, {
              rootThreadId: childRootThreadId,
              parentThreadId: rootThreadId,
              name: entry.item.agentPath.split('/').filter(Boolean).at(-1) ?? '子 Agent',
              taskPrompt: entry.item.agentPath,
              modelId: state.models.get(rootThreadId) ?? null,
              reasoningEffort: 'low',
            });
            if (entry.item.kind === 'completed') {
              await this.restoreCompletedAgentResult(client, entry.item.agentThreadId, trace);
            }
            this.receiveThreadItem(state, client, entry.item, 'completed');
          }
        }
        cursor = page.nextCursor;
      } while (cursor);
    })();
    state.collaborationReconciliations.set(rootThreadId, reconciliation);
    try {
      await reconciliation;
    } finally {
      state.collaborationReconciliations.delete(rootThreadId);
    }
  }

  private async restoreCompletedAgentResult(
    client: CodexAppServerClient,
    threadId: string,
    trace: AgentTrace,
  ): Promise<void> {
    try {
      const page = await client.request<ThreadTurnsListResponse>('thread/turns/list', {
        threadId,
        cursor: null,
        limit: 1,
        sortDirection: 'desc',
        itemsView: 'full',
      }, 10_000);
      const turn = page.data[0];
      if (!turn) return;
      const answer = [...turn.items].reverse().find((item) => item.type === 'agentMessage' && item.text.trim());
      if (answer?.type === 'agentMessage') trace.output = answer.text;
      if (typeof turn.durationMs === 'number') trace.durationMs = turn.durationMs;
    } catch {
      // Lifecycle recovery must remain available when an old child rollout cannot be read.
    }
  }

  private interruptForbiddenProductionCollaboration(
    state: ClientState,
    client: CodexAppServerClient,
    item: Extract<ThreadItem, { type: 'collabAgentToolCall' }>,
  ): void {
    const threadIds = new Set([item.senderThreadId, ...item.receiverThreadIds]);
    for (const threadId of threadIds) {
      const turnId = state.activeTurns.get(threadId);
      if (!turnId) continue;
      void client.request('turn/interrupt', { threadId, turnId }).catch(() => undefined);
    }
  }

  private isDynamicToolContent(value: unknown): value is CodexDynamicToolContent {
    return Boolean(value && typeof value === 'object' && !Array.isArray(value)
      && (value as Partial<CodexDynamicToolContent>).__codexDynamicToolContent === true
      && Array.isArray((value as Partial<CodexDynamicToolContent>).contentItems));
  }

  private waitForCompletion(
    state: ClientState,
    client: CodexAppServerClient,
    key: string,
    threadId: string,
    turnId: string,
    firstActivityTimeoutMs: number,
    timeoutMs: number | null,
  ): Promise<TurnCompletedNotification> {
    const completed = state.completed.get(key);
    if (completed) {
      state.completed.delete(key);
      state.activityBeforeWaiter.delete(key);
      return Promise.resolve(completed);
    }
    return new Promise((resolve, reject) => {
      const rejectForTimeout = (kind: 'firstActivity' | 'total') => {
        const waiter = state.waiters.get(key);
        if (!waiter) return;
        state.waiters.delete(key);
        this.clearWaiter(waiter);
        void client.request('turn/interrupt', { threadId, turnId }).catch(() => undefined);
        reject(new CodexTurnTimeoutError(kind));
      };
      const hadActivity = state.activityBeforeWaiter.delete(key);
      const firstActivityTimer = hadActivity ? null : setTimeout(
        () => rejectForTimeout('firstActivity'),
        Math.max(1, firstActivityTimeoutMs),
      );
      const totalTimer = timeoutMs === null
        ? null
        : setTimeout(() => rejectForTimeout('total'), Math.max(1, timeoutMs));
      firstActivityTimer?.unref();
      totalTimer?.unref();
      state.waiters.set(key, { resolve, reject, firstActivityTimer, totalTimer, threadId, turnId });
    });
  }

  private markActivity(state: ClientState, key: string): void {
    const waiter = state.waiters.get(key);
    if (!waiter) {
      state.activityBeforeWaiter.add(key);
      return;
    }
    if (!waiter.firstActivityTimer) return;
    clearTimeout(waiter.firstActivityTimer);
    waiter.firstActivityTimer = null;
  }

  private clearWaiter(waiter: CompletionWaiter): void {
    if (waiter.firstActivityTimer) clearTimeout(waiter.firstActivityTimer);
    if (waiter.totalTimer) clearTimeout(waiter.totalTimer);
  }

  private completeCompaction(state: ClientState, threadId: string): void {
    const waiter = state.compactionWaiters.get(threadId);
    if (!waiter) return;
    clearTimeout(waiter.timer);
    state.compactionWaiters.delete(threadId);
    this.emitCollaboration(state, state.threadRoots.get(threadId) ?? threadId, { type: 'agent.progress', payload: { role: 'director', state: 'context_compacted', message: '上下文已压缩，继续执行' } });
    waiter.resolve();
  }

  private failCompaction(state: ClientState, threadId: string, error: Error): void {
    const waiter = state.compactionWaiters.get(threadId);
    if (!waiter) return;
    clearTimeout(waiter.timer);
    state.compactionWaiters.delete(threadId);
    waiter.reject(error);
  }

  private isModelActivityItem(item: ThreadItem): boolean {
    return item.type === 'agentMessage'
      || item.type === 'plan'
      || item.type === 'reasoning'
      || item.type === 'dynamicToolCall'
      || item.type === 'collabAgentToolCall'
      || item.type === 'subAgentActivity';
  }

  private turnKey(threadId: string, turnId: string): string {
    return `${threadId}:${turnId}`;
  }
}
