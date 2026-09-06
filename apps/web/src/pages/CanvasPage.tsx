import MvWorkbench from '../components/MvWorkbench';
import { useQueries, useQuery, useQueryClient, type Query } from '@tanstack/react-query';
import { ReactFlowProvider } from '@xyflow/react';
import { activeAgentSessionStatuses, agentSessionStatusSchema, applyNormalizedCanvasOperations, autoDlConfigSchema, canvasGraphSchema, canvasOperationSchema, type AgentEventDto, type AgentSessionAnswerInput, type AgentSessionDto, type AgentSessionMessageInput, type AssetFolderDto, type CanvasDto, type CanvasGraph, type CanvasNode, type CanvasSummaryDto, type CodexProviderStatus, type ComfyUiConfigDto, type CreateAgentSessionInput, type GenerationDefaults, type ImageProviderConfigDto, type NodeRuntimeDto, type OptimizeVideoPromptInput, type OptimizeVideoPromptResult, type ProjectDto, type ProjectProductionContext, type RunDetailDto, type RunDto, type SceneProductionContext, type SkillDto, type TextProviderConfigDto } from '@uvb/contracts';
import dayjs from 'dayjs';
import debounce from 'lodash-es/debounce';
import isEqual from 'lodash-es/isEqual';
import { ArrowLeft, Check, ChevronDown, CircleAlert, Download, LoaderCircle, Play, RotateCcw, Save, Settings2, Square, Wallet } from 'lucide-react';
import { motion } from 'motion/react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, Navigate, useNavigate, useParams } from 'react-router-dom';
import WorkflowCanvas from '../components/WorkflowCanvas';
import AgentPanel from '../components/AgentPanel';
import ProductionSettingsModal from '../components/ProductionSettingsModal';
import MvExecutionBudgetModal, { type MvExecutionBudget } from '../components/MvExecutionBudgetModal';
import SceneSelector from '../components/SceneSelector';
import InlineEdit from '../components/ui/InlineEdit';
import { openAgentEventStream, type AgentEventStreamState } from '../lib/agent-events';
import { ApiClientError, apiJson, apiVoid } from '../lib/api';
import { fetchMediaAssets, requestCanvasArtifactArchive, uploadMediaFiles, type MediaUploadProgressHandler } from '../lib/assets';
import { useSessionStore } from '../store/session';
import type { MediaAsset } from '../types';
import type { ProductionScriptSummary } from '@uvb/contracts';

const runLabels: Record<string, string> = {
  QUEUED: '等待运行', RUNNING: '运行中', PAUSED: '已暂停', SUCCEEDED: '运行完成',
  FAILED: '运行失败', CANCELLED: '已取消', NEEDS_REVIEW: '需要复核',
};
const terminalRunStatuses = new Set(['SUCCEEDED', 'FAILED', 'CANCELLED', 'NEEDS_REVIEW']);
const combineRunDetails = (queries: Array<{ data: RunDetailDto | undefined }>) => queries.flatMap((query) => query.data ? [query.data] : []);

export default function CanvasPage() {
  const { projectId, canvasId } = useParams<{ projectId: string; canvasId?: string }>();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const setCurrentProjectId = useSessionStore((state) => state.setCurrentProjectId);
  const [toast, setToast] = useState('');
  const [saveStatus, setSaveStatus] = useState<'saved' | 'saving' | 'error'>('saved');
  const [downloadingArtifacts, setDownloadingArtifacts] = useState(false);
  const [runsOpen, setRunsOpen] = useState(false);
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [runControlBusy, setRunControlBusy] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [mvExecutionOpen, setMvExecutionOpen] = useState(false);
  const [agentSession, setAgentSession] = useState<AgentSessionDto | null>(null);
  const [agentStartingNew, setAgentStartingNew] = useState(false);
  const [agentEvents, setAgentEvents] = useState<AgentEventDto[]>([]);
  const [agentStreamState, setAgentStreamState] = useState<AgentEventStreamState>('idle');
  const [agentStreamEpoch, setAgentStreamEpoch] = useState(0);
  const [agentBusy, setAgentBusy] = useState<'start' | 'stop' | 'message' | 'answer' | 'undo' | null>(null);
  const [agentAuthoritativeRevision, setAgentAuthoritativeRevision] = useState<number>();
  const [agentMentionNodes, setAgentMentionNodes] = useState<CanvasNode[]>([]);
  const [mvView, setMvView] = useState(() => localStorage.getItem(`uvb-view:${projectId}`) ?? 'canvas');
  useEffect(() => { setMvView(localStorage.getItem(`uvb-view:${projectId}`) ?? 'canvas'); }, [projectId]);
  const switchMvView = async (view: string) => { const latest = latestGraphRef.current; if (latest && await persistCanvas(latest.graph) === false) return; localStorage.setItem(`uvb-view:${projectId}`, view); setMvView(view); };
  const canvasRef = useRef<CanvasDto | null>(null);
  const latestGraphRef = useRef<{ canvasId: string; graph: CanvasGraph } | null>(null);
  const syncedArtifactRunsRef = useRef(new Set<string>());
  const agentSequenceRef = useRef(0);
  const agentStreamSessionRef = useRef<string | null>(null);
  const agentGapRef = useRef(false);
  const creatingRunKeysRef = useRef(new Set<string>());
  const notify = useCallback((message: string) => setToast(message), []);

  useEffect(() => { if (projectId) setCurrentProjectId(projectId); }, [projectId, setCurrentProjectId]);
  useEffect(() => { if (!toast) return undefined; const timer = window.setTimeout(() => setToast(''), 3000); return () => window.clearTimeout(timer); }, [toast]);

  const projects = useQuery({ queryKey: ['projects'], queryFn: () => apiJson<ProjectDto[]>('projects?includeDeleted=true') });
  const project = projects.data?.find((item) => item.id === projectId && !item.deletedAt);
  const scenes = useQuery({
    queryKey: ['canvases', projectId],
    queryFn: () => apiJson<CanvasSummaryDto[]>(`projects/${projectId}/canvases`),
    enabled: Boolean(projectId),
    refetchOnWindowFocus: false,
  });
  const canvas = useQuery({
    queryKey: ['canvas', projectId, canvasId],
    queryFn: () => apiJson<CanvasDto>(`projects/${projectId}/canvases/${canvasId}`),
    enabled: Boolean(projectId && canvasId),
    refetchOnWindowFocus: false,
  });
  const activeAgent = useQuery({
    queryKey: ['agent-session', 'active', projectId, canvasId],
    queryFn: () => apiJson<AgentSessionDto | null>(`projects/${projectId}/canvases/${canvasId}/agent-sessions/active`),
    enabled: Boolean(projectId && canvasId),
    refetchInterval: 3_000,
    retry: false,
  });
  const agentSessions = useQuery({
    queryKey: ['agent-sessions', projectId, canvasId],
    queryFn: () => apiJson<AgentSessionDto[]>(`projects/${projectId}/canvases/${canvasId}/agent-sessions`),
    enabled: Boolean(projectId && canvasId),
    refetchOnWindowFocus: false,
  });
  const productionEvidence = useQuery({
    queryKey: ['production-canvas', agentSession?.id],
    queryFn: ({ signal }) => apiJson<ProductionScriptSummary>(`agent-sessions/${agentSession!.id}/script-summary`, { signal }),
    enabled: Boolean(agentSession?.id),
    staleTime: 5_000,
    refetchInterval: agentSession && activeAgentSessionStatuses.includes(agentSession.status as (typeof activeAgentSessionStatuses)[number]) ? 15_000 : false,
  });
  const productionRefreshSequence = agentEvents.reduce((sequence, event) => /^production\.(?:artifact\.|review\.|role\.completed|commit\.completed)/u.test(event.type) ? event.seq : sequence, 0);
  useEffect(() => {
    if (!agentSession?.id || !productionRefreshSequence) return;
    const timer = window.setTimeout(() => { void queryClient.invalidateQueries({ queryKey: ['production-canvas', agentSession.id] }); }, 400);
    return () => window.clearTimeout(timer);
  }, [agentSession?.id, productionRefreshSequence, queryClient]);
  const assets = useQuery({
    queryKey: ['assets', 'project', projectId],
    queryFn: ({ signal }) => fetchMediaAssets({ projectId: projectId! }, signal),
    enabled: Boolean(projectId), staleTime: 30_000, refetchOnWindowFocus: false,
  });
  const assetFolders = useQuery({ queryKey: ['asset-folders'], queryFn: () => apiJson<AssetFolderDto[]>('asset-folders'), staleTime: 30_000, refetchOnWindowFocus: false });
  const skills = useQuery({ queryKey: ['skills'], queryFn: () => apiJson<SkillDto[]>('skills'), staleTime: 30_000 });
  const comfyUiConfigs = useQuery({ queryKey: ['comfyui-configs'], queryFn: () => apiJson<ComfyUiConfigDto[]>('comfyui-configs'), staleTime: 30_000 });
  const autoDlConfig = useQuery({ queryKey: ['autodl-config'], queryFn: async () => {
    const value = await apiJson<unknown>('autodl-config');
    const parsed = autoDlConfigSchema.nullable().safeParse(value);
    return parsed.success ? parsed.data : null;
  }, staleTime: 30_000 });
  const textProviderConfigs = useQuery({ queryKey: ['text-provider-configs'], queryFn: () => apiJson<TextProviderConfigDto[]>('text-provider-configs'), staleTime: 30_000 });
  const imageProviderConfigs = useQuery({ queryKey: ['image-provider-configs'], queryFn: () => apiJson<ImageProviderConfigDto[]>('image-provider-configs'), staleTime: 30_000 });
  const generationDefaults = useQuery({ queryKey: ['generation-defaults'], queryFn: () => apiJson<GenerationDefaults>('generation-defaults'), staleTime: 30_000 });
  const codexStatus = useQuery({ queryKey: ['agent-provider', 'codex'], queryFn: () => apiJson<CodexProviderStatus>('agent-providers/codex'), staleTime: 30_000, retry: false });
  const runs = useQuery({
    queryKey: ['runs', projectId, canvasId],
    queryFn: () => apiJson<RunDto[]>(`runs?projectId=${projectId}&canvasId=${canvasId}`),
    enabled: Boolean(projectId && canvasId),
    refetchInterval: 2_000,
  });
  const nodeRuntimes = useQuery({
    queryKey: ['node-runtimes', canvasId],
    queryFn: () => apiJson<NodeRuntimeDto[]>(`runs/node-runtimes?canvasId=${canvasId}`),
    enabled: Boolean(canvasId),
    refetchInterval: (query) => query.state.data?.some((runtime) => ['WAITING', 'SUBMITTING', 'RUNNING'].includes(runtime.status)) ? 2_000 : false,
  });
  // Agent submissions do not pass through this page's createRun handler.
  // Wake the node cache on both new runs and completion, including fast jobs.
  const runRefreshKey = (runs.data ?? []).map(run => `${run.id}:${run.attempt}:${run.status}:${run.updatedAt}`).join('|');
  useEffect(() => {
    if (runRefreshKey) void queryClient.invalidateQueries({ queryKey: ['node-runtimes', canvasId] });
  }, [canvasId, queryClient, runRefreshKey]);
  const visibleRuns = useMemo(() => {
    const all = runs.data ?? [];
    const active = all.filter((run) => !terminalRunStatuses.has(run.status));
    const terminal = all.filter((run) => terminalRunStatuses.has(run.status));
    return [...active, ...terminal.slice(0, Math.max(0, 8 - active.length))];
  }, [runs.data]);
  const runningCount = (runs.data ?? []).filter((run) => run.status === 'RUNNING').length;
  const queuedCount = (runs.data ?? []).filter((run) => run.status === 'QUEUED').length;
  const headlineRun = (runs.data ?? []).find((run) => run.status === 'RUNNING')
    ?? (runs.data ?? []).find((run) => run.status === 'QUEUED')
    ?? runs.data?.[0];
  const focusedRun = (runs.data ?? []).find((run) => run.id === selectedRunId) ?? headlineRun;
  const runtimeRunIds = useMemo(() => [...new Set([
    ...visibleRuns.map((run) => run.id),
    ...(selectedRunId ? [selectedRunId] : []),
  ])], [selectedRunId, visibleRuns]);
  const runtimeRuns = useQueries({
    queries: runtimeRunIds.map((runId) => ({
      queryKey: ['run', runId],
      queryFn: () => apiJson<RunDetailDto>(`runs/${runId}`),
      refetchInterval: (query: Query<RunDetailDto>) => query.state.data && terminalRunStatuses.has(query.state.data.status) ? false : 2_000,
    })),
    combine: combineRunDetails,
  });
  const focusedRunDetail = runtimeRuns.find((run) => run.id === focusedRun?.id);
  const agentActive = Boolean(agentSession && activeAgentSessionStatuses.includes(agentSession.status as (typeof activeAgentSessionStatuses)[number]));

  useEffect(() => {
    if (canvas.data) {
      const recoveredFromGap = agentGapRef.current;
      const graph = canvasGraphSchema.parse(canvas.data.graph);
      canvasRef.current = { ...canvas.data, graph };
      if (agentActive || recoveredFromGap || latestGraphRef.current?.canvasId !== canvas.data.id) {
        latestGraphRef.current = { canvasId: canvas.data.id, graph };
      }
      setAgentMentionNodes(graph.nodes);
      agentGapRef.current = false;
      if (recoveredFromGap) setAgentAuthoritativeRevision(canvas.data.revision);
    }
  }, [agentActive, canvas.data]);
  useEffect(() => {
    if (!activeAgent.data) return;
    setAgentStartingNew(false);
    setAgentSession(activeAgent.data);
  }, [activeAgent.data]);
  useEffect(() => {
    if (activeAgent.data || agentStartingNew || agentSession || !agentSessions.data?.length) return;
    setAgentSession(agentSessions.data[0] ?? null);
  }, [activeAgent.data, agentSession, agentSessions.data, agentStartingNew]);
  useEffect(() => {
    setAgentSession(null);
    setAgentStartingNew(false);
    setAgentEvents([]);
    setAgentStreamState('idle');
    agentSequenceRef.current = 0;
    agentStreamSessionRef.current = null;
    setAgentAuthoritativeRevision(undefined);
    setSettingsOpen(false);
    setSelectedRunId(null);
  }, [canvasId, projectId]);
  useEffect(() => {
    // Completion must not depend on the limited set of visible run details:
    // eight active runs leave no slots for a run that has just completed.
    const completed = (runs.data ?? []).filter((run) => run.status === 'SUCCEEDED' && !syncedArtifactRunsRef.current.has(`${run.id}:${run.attempt}`));
    if (!completed.length) return;
    for (const run of completed) syncedArtifactRunsRef.current.add(`${run.id}:${run.attempt}`);
    void queryClient.invalidateQueries({ queryKey: ['assets'] });
  }, [queryClient, runs.data]);

  useEffect(() => {
    const currentSession = agentSession;
    if (!currentSession) return undefined;
    const streamWasActive = activeAgentSessionStatuses.includes(currentSession.status as (typeof activeAgentSessionStatuses)[number]);
    if (agentStreamSessionRef.current !== currentSession.id) {
      agentStreamSessionRef.current = currentSession.id;
      agentSequenceRef.current = 0;
      agentGapRef.current = false;
      setAgentEvents([]);
    }
    const controller = new AbortController();
    let terminal = !streamWasActive;
    let firstRead = true;
    let openedOnce = false;
    let reportedConnectionError = false;
    const onEvent = (event: AgentEventDto) => {
      if (event.seq <= agentSequenceRef.current) return;
      agentSequenceRef.current = event.seq;
      setAgentEvents((existing) => [...existing, event]);
      if (event.type === 'session.title') {
        const payload = event.payload && typeof event.payload === 'object' && !Array.isArray(event.payload) ? event.payload as Record<string, unknown> : {};
        if (typeof payload.title === 'string') {
          setAgentSession((existing) => existing?.id === currentSession.id ? { ...existing, title: payload.title as string } : existing);
          queryClient.setQueryData<AgentSessionDto[]>(['agent-sessions', projectId, canvasId], (existing) => existing?.map((item) => item.id === currentSession.id ? { ...item, title: payload.title as string } : item));
        }
      }
      if (event.type === 'tool.completed') {
        const payload = event.payload && typeof event.payload === 'object' && !Array.isArray(event.payload) ? event.payload as Record<string, unknown> : {};
        const result = payload.result && typeof payload.result === 'object' && !Array.isArray(payload.result) ? payload.result as Record<string, unknown> : {};
        if (payload.name === 'canvas.image' && result.action === 'save' && result.storage === 'asset') {
          void queryClient.invalidateQueries({ queryKey: ['assets'] });
        }
      }
      if (streamWasActive && event.type === 'canvas.operations') {
        const payload = event.payload && typeof event.payload === 'object' && !Array.isArray(event.payload) ? event.payload as Record<string, unknown> : {};
        const revision = payload.revision;
        const operations = canvasOperationSchema.array().safeParse(payload.operations);
        const currentCanvas = queryClient.getQueryData<CanvasDto>(['canvas', projectId, canvasId]);
        if (typeof revision !== 'number' || !operations.success || !currentCanvas || agentGapRef.current || revision !== currentCanvas.revision + 1) {
          agentGapRef.current = true;
          void queryClient.invalidateQueries({ queryKey: ['canvas', projectId, canvasId] });
        } else {
          const next: CanvasDto = {
            ...currentCanvas,
            revision,
            graph: applyNormalizedCanvasOperations(canvasGraphSchema.parse(currentCanvas.graph), operations.data),
            updatedAt: event.createdAt,
          };
          canvasRef.current = next;
          latestGraphRef.current = { canvasId: next.id, graph: next.graph };
          setAgentMentionNodes(next.graph.nodes);
          queryClient.setQueryData(['canvas', projectId, canvasId], next);
        }
      }
      if (streamWasActive && event.type === 'production.updated') {
        void Promise.all([
          queryClient.invalidateQueries({ queryKey: ['projects'] }),
          queryClient.invalidateQueries({ queryKey: ['canvases', projectId] }),
          queryClient.invalidateQueries({ queryKey: ['canvas', projectId, canvasId] }),
        ]);
      }
      if (event.type === 'session.status') {
        const payload = event.payload && typeof event.payload === 'object' && !Array.isArray(event.payload) ? event.payload as Record<string, unknown> : {};
        const status = agentSessionStatusSchema.safeParse(payload.status);
        if (status.success) {
          setAgentSession((existing) => existing?.id === currentSession.id ? {
            ...existing,
            status: status.data,
            ...(typeof payload.finalRevision === 'number' ? { finalRevision: payload.finalRevision } : {}),
            ...(typeof payload.finalSettingsRevision === 'number' ? { finalSettingsRevision: payload.finalSettingsRevision } : {}),
            ...(Array.isArray(payload.warnings) ? { warnings: payload.warnings.filter((item): item is string => typeof item === 'string') } : {}),
          } : existing);
          terminal = !activeAgentSessionStatuses.includes(status.data as (typeof activeAgentSessionStatuses)[number]);
        }
      }
    };
    const run = async () => {
      while (!controller.signal.aborted && (firstRead || !terminal)) {
        firstRead = false;
        setAgentStreamState(openedOnce ? 'reconnecting' : 'connecting');
        try {
          await openAgentEventStream(currentSession.id, agentSequenceRef.current, controller.signal, {
            onOpen: () => {
              openedOnce = true;
              setAgentStreamState('connected');
            },
            onEvent,
            onGap: () => {
              agentGapRef.current = true;
              void queryClient.invalidateQueries({ queryKey: ['canvas', projectId, canvasId] });
            },
          });
          reportedConnectionError = false;
        } catch (error) {
          if (controller.signal.aborted || (error instanceof DOMException && error.name === 'AbortError')) break;
          setAgentStreamState(streamWasActive ? 'reconnecting' : 'closed');
          if (streamWasActive && !reportedConnectionError) {
            notify('Agent 事件连接已中断，正在重连');
            reportedConnectionError = true;
          }
        }
        if (controller.signal.aborted) break;
        try {
          const detail = await apiJson<AgentSessionDto>(`agent-sessions/${currentSession.id}`);
          setAgentSession(detail);
          terminal = !activeAgentSessionStatuses.includes(detail.status as (typeof activeAgentSessionStatuses)[number]);
        } catch { /* reconnect loop handles transient API failures */ }
        if (!terminal) await new Promise((resolve) => window.setTimeout(resolve, 1_000));
      }
      if (!controller.signal.aborted) {
        setAgentStreamState('closed');
        const invalidations = [
          queryClient.invalidateQueries({ queryKey: ['agent-session', 'active', projectId, canvasId] }),
          queryClient.invalidateQueries({ queryKey: ['agent-sessions', projectId, canvasId] }),
          ...(streamWasActive ? [
            queryClient.invalidateQueries({ queryKey: ['canvas', projectId, canvasId] }),
            queryClient.invalidateQueries({ queryKey: ['canvases', projectId] }),
            queryClient.invalidateQueries({ queryKey: ['projects'] }),
          ] : []),
        ];
        await Promise.all(invalidations);
        if (streamWasActive) {
          const refreshed = queryClient.getQueryData<CanvasDto>(['canvas', projectId, canvasId]);
          if (refreshed) setAgentAuthoritativeRevision(refreshed.revision);
        }
      }
    };
    void run();
    return () => controller.abort();
  }, [agentSession?.id, agentStreamEpoch, canvasId, notify, projectId, queryClient]);

  const persistCanvas = useCallback(async (graph: CanvasGraph) => {
    const current = canvasRef.current;
    if (!current || isEqual(current.graph, graph)) {
      setSaveStatus('saved');
      return true;
    }
    setSaveStatus('saving');
    try {
      const saved = await apiJson<CanvasDto>(`projects/${current.projectId}/canvases/${current.id}`, {
        method: 'put', json: { revision: current.revision, graph },
      });
      canvasRef.current = saved;
      if (latestGraphRef.current?.graph === graph) latestGraphRef.current = { ...latestGraphRef.current, graph: saved.graph };
      queryClient.setQueryData(['canvas', current.projectId, current.id], saved);
      setSaveStatus('saved');
      return true;
    } catch (error) {
      setSaveStatus('error');
      notify(error instanceof Error ? error.message : '画布保存失败');
      if (error instanceof ApiClientError && error.status === 409) {
        await queryClient.invalidateQueries({ queryKey: ['canvas', current.projectId, current.id] });
      }
      return false;
    }
  }, [notify, queryClient]);
  const saveCanvas = useMemo(() => debounce(persistCanvas, 700), [persistCanvas]);
  useEffect(() => () => saveCanvas.cancel(), [saveCanvas]);
  const onGraphChange = useCallback((graph: CanvasGraph) => {
    if (agentActive) return;
    if (canvasId) latestGraphRef.current = { canvasId, graph };
    setAgentMentionNodes(graph.nodes);
    saveCanvas(graph);
  }, [agentActive, canvasId, saveCanvas]);
  const saveNow = useCallback(async () => {
    const latest = latestGraphRef.current;
    if (!canvasId || latest?.canvasId !== canvasId) return;
    saveCanvas.cancel();
    if (await persistCanvas(latest.graph)) notify('画布已手动保存');
  }, [canvasId, notify, persistCanvas, saveCanvas]);

  const startAgent = useCallback(async (input: CreateAgentSessionInput) => {
    if (!projectId || !canvasId) return;
    setAgentBusy('start');
    try {
      if (await saveCanvas.flush() === false) throw new Error('画布保存失败，未启动 Agent');
      const session = await apiJson<AgentSessionDto>(`projects/${projectId}/canvases/${canvasId}/agent-sessions`, { method: 'post', json: input });
      setAgentStartingNew(false);
      agentStreamSessionRef.current = null;
      setAgentEvents([]);
      setAgentStreamState('connecting');
      setAgentSession(session);
      queryClient.setQueryData(['agent-session', 'active', projectId, canvasId], session);
      await queryClient.invalidateQueries({ queryKey: ['agent-sessions', projectId, canvasId] });
      notify('Agent 已开始规划画布');
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Agent 启动失败');
    } finally {
      setAgentBusy(null);
    }
  }, [canvasId, notify, projectId, queryClient, saveCanvas]);

  const stopAgent = useCallback(async () => {
    if (!agentSession) return;
    setAgentBusy('stop');
    try {
      const stopped = await apiJson<AgentSessionDto>(`agent-sessions/${agentSession.id}/stop`, { method: 'post' });
      setAgentSession(stopped);
      queryClient.setQueryData(['agent-session', 'active', projectId, canvasId], null);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['canvas', projectId, canvasId] }),
        queryClient.invalidateQueries({ queryKey: ['agent-sessions', projectId, canvasId] }),
        queryClient.invalidateQueries({ queryKey: ['projects'] }),
        queryClient.invalidateQueries({ queryKey: ['canvases', projectId] }),
      ]);
      const refreshed = queryClient.getQueryData<CanvasDto>(['canvas', projectId, canvasId]);
      if (refreshed) setAgentAuthoritativeRevision(refreshed.revision);
      notify('Agent 已停止，已提交的画布修改已保留');
    } catch (error) {
      notify(error instanceof Error ? error.message : '停止 Agent 失败');
    } finally {
      setAgentBusy(null);
    }
  }, [agentSession, canvasId, notify, projectId, queryClient]);

  const messageAgent = useCallback(async (input: AgentSessionMessageInput) => {
    if (!agentSession) return;
    const wasTerminal = !activeAgentSessionStatuses.includes(agentSession.status as (typeof activeAgentSessionStatuses)[number]);
    setAgentBusy('message');
    try {
      if (wasTerminal && await saveCanvas.flush() === false) throw new Error('画布保存失败，未继续 Agent');
      const updated = await apiJson<AgentSessionDto>(`agent-sessions/${agentSession.id}/messages`, { method: 'post', json: input });
      setAgentSession(updated);
      if (activeAgentSessionStatuses.includes(updated.status as (typeof activeAgentSessionStatuses)[number])) {
        setAgentStreamState('connecting');
        setAgentStreamEpoch((epoch) => epoch + 1);
        queryClient.setQueryData(['agent-session', 'active', projectId, canvasId], updated);
        await queryClient.invalidateQueries({ queryKey: ['agent-sessions', projectId, canvasId] });
        if (wasTerminal) notify('Agent 已继续这段对话');
      }
    } catch (error) {
      notify(error instanceof Error ? error.message : '消息发送失败');
    } finally {
      setAgentBusy(null);
    }
  }, [agentSession, canvasId, notify, projectId, queryClient, saveCanvas]);

  const answerAgent = useCallback(async (input: AgentSessionAnswerInput) => {
    if (!agentSession) return;
    setAgentBusy('answer');
    try {
      await apiVoid(`agent-sessions/${agentSession.id}/answers`, { method: 'post', json: input });
      notify('已回答，Director 正在继续');
    } catch (error) {
      notify(error instanceof Error ? error.message : '回答提交失败');
      throw error;
    } finally {
      setAgentBusy(null);
    }
  }, [agentSession, notify]);

  const undoAgent = useCallback(async () => {
    if (!agentSession || !projectId || !canvasId) return;
    saveCanvas.cancel();
    setAgentBusy('undo');
    try {
      const result = await apiJson<{
        session: AgentSessionDto;
        project: { settingsRevision: number; name: string; productionContext: ProjectProductionContext };
        canvas: { revision: number; name: string; productionContext: SceneProductionContext; graph: CanvasGraph };
      }>(`agent-sessions/${agentSession.id}/undo`, { method: 'post' });
      // Both views read this local edit buffer first. Restoring only the query
      // cache leaves the old graph visible and can autosave it over the undo.
      latestGraphRef.current = { canvasId, graph: result.canvas.graph };
      setAgentSession(result.session);
      setAgentMentionNodes(result.canvas.graph.nodes);
      const current = queryClient.getQueryData<CanvasDto>(['canvas', projectId, canvasId]);
      if (current) {
        const restored = { ...current, revision: result.canvas.revision, name: result.canvas.name, productionContext: result.canvas.productionContext, graph: result.canvas.graph, updatedAt: new Date().toISOString() };
        canvasRef.current = restored;
        queryClient.setQueryData(['canvas', projectId, canvasId], restored);
        setAgentAuthoritativeRevision(result.canvas.revision);
      }
      notify('已撤销本次 Agent 修改');
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['projects'] }),
        queryClient.invalidateQueries({ queryKey: ['canvases', projectId] }),
        queryClient.invalidateQueries({ queryKey: ['canvas', projectId, canvasId] }),
        queryClient.invalidateQueries({ queryKey: ['agent-sessions', projectId, canvasId] }),
      ]);
    } catch (error) {
      notify(error instanceof Error ? error.message : '撤销 Agent 修改失败');
    } finally {
      setAgentBusy(null);
    }
  }, [agentSession, canvasId, notify, projectId, queryClient, saveCanvas]);

  const selectAgentConversation = useCallback((sessionId: string) => {
    if (agentActive) return;
    const selected = agentSessions.data?.find((session) => session.id === sessionId);
    if (!selected) return;
    setAgentStartingNew(false);
    setAgentSession(selected);
    setAgentEvents([]);
    setAgentStreamState('closed');
    agentSequenceRef.current = 0;
    agentStreamSessionRef.current = null;
  }, [agentActive, agentSessions.data]);

  const newAgentConversation = useCallback(() => {
    if (agentActive) { notify('请先停止当前 Agent，再新建对话'); return; }
    setAgentStartingNew(true);
    setAgentSession(null);
    setAgentEvents([]);
    setAgentStreamState('idle');
    agentSequenceRef.current = 0;
    agentStreamSessionRef.current = null;
  }, [agentActive, notify]);

  const uploadAssets = useCallback(async (files: File[], onProgress?: MediaUploadProgressHandler, folderId?: string): Promise<MediaAsset[]> => {
    const uploaded = await uploadMediaFiles(files, { ...(projectId ? { projectId } : {}), ...(folderId ? { folderId } : {}) }, onProgress);
    await queryClient.invalidateQueries({ queryKey: ['assets'] });
    notify(`已导入 ${uploaded.length} 个素材`);
    return uploaded;
  }, [notify, projectId, queryClient]);

  const renameAsset = useCallback(async (assetId: string, name: string) => {
    await apiJson(`assets/${assetId}`, { method: 'patch', json: { name } });
    await queryClient.invalidateQueries({ queryKey: ['assets'] });
    notify('素材名称已更新');
  }, [notify, queryClient]);

  const clearAssetImageAnalysis = useCallback(async (assetId: string) => {
    try {
      await apiJson(`assets/${assetId}`, { method: 'patch', json: { imageAnalysis: null } });
      await queryClient.invalidateQueries({ queryKey: ['assets'] });
      notify('识图结果已删除');
    } catch (error) {
      notify(error instanceof Error ? error.message : '删除识图结果失败');
      throw error;
    }
  }, [notify, queryClient]);

  const createRun = useCallback(async (mode: 'NODE' | 'THROUGH' | 'ALL', targetNodeId?: string) => {
    if (!projectId || !canvasId) return;
    if (agentActive) {
      const targetNode = targetNodeId ? canvasRef.current?.graph.nodes.find((node) => node.id === targetNodeId) : undefined;
      if (!targetNode || !['NODE', 'THROUGH'].includes(mode) || (targetNode.type !== 'generate.image' && targetNode.type !== 'generate.video')) {
        notify('Agent 编排期间只能运行已有的图片或视频节点');
        return;
      }
    }
    const creationKey = `${canvasId}:${mode}:${targetNodeId ?? 'canvas'}`;
    if (creatingRunKeysRef.current.has(creationKey)) {
      notify('相同任务正在提交，请勿重复点击');
      return;
    }
    creatingRunKeysRef.current.add(creationKey);
    try {
      if (await saveCanvas.flush() === false) {
        notify('画布保存失败，未创建运行');
        return;
      }
      await apiJson<RunDto>('runs', { method: 'post', json: { projectId, canvasId, mode, ...(targetNodeId ? { targetNodeId } : {}) } });
      await Promise.all([runs.refetch(), nodeRuntimes.refetch()]);
      notify(mode === 'ALL' ? '整张画布已进入运行队列' : '节点已进入运行队列');
    } catch (error) {
      notify(error instanceof Error ? error.message : '运行创建失败');
    } finally {
      creatingRunKeysRef.current.delete(creationKey);
    }
  }, [agentActive, canvasId, nodeRuntimes, notify, projectId, runs, saveCanvas]);

  const optimizeVideoPrompt = useCallback(async (input: Omit<OptimizeVideoPromptInput, 'projectId' | 'canvasRevision'>) => {
    if (await saveCanvas.flush() === false) throw new Error('画布保存失败，未执行提示词优化');
    const current = canvasRef.current;
    if (!current) throw new Error('画布尚未准备完成');
    return apiJson<OptimizeVideoPromptResult>('prompt-optimizations/video', {
      method: 'post',
      json: { ...input, projectId: current.projectId, canvasId: current.id, canvasRevision: current.revision },
    });
  }, [saveCanvas]);

  const retryRun = useCallback(async (runId: string) => {
    try {
      const retried = await apiJson<RunDetailDto>(`runs/${runId}/retry`, { method: 'post' });
      queryClient.setQueryData(['run', runId], retried);
      await Promise.all([runs.refetch(), nodeRuntimes.refetch()]);
      notify('已继续未完成项；已完成结果会保留');
    } catch (error) {
      notify(error instanceof Error ? error.message : '重试运行失败');
    }
  }, [nodeRuntimes, notify, queryClient, runs]);

  const controlQueuedRun = async (runId: string, action: 'pause' | 'resume' | 'stop-scheduling') => {
    if (runControlBusy) return;
    setRunControlBusy(true);
    try {
      const updated = await apiJson<RunDetailDto>(`runs/${runId}/${action}`, { method: 'post' });
      queryClient.setQueryData(['run', runId], updated);
      await Promise.all([runs.refetch(), nodeRuntimes.refetch()]);
      notify(action === 'stop-scheduling' ? '已停止后续提交，已提交任务继续回收结果' : action === 'pause' ? '此运行已暂停，其他运行继续' : '此运行已恢复排队');
    } catch (error) { notify(error instanceof Error ? error.message : '更新运行状态失败'); }
    finally { setRunControlBusy(false); }
  };

  const renameProject = useCallback(async (name: string) => {
    if (!projectId || !project || agentActive) return;
    try {
      await apiJson<ProjectDto>(`projects/${projectId}`, { method: 'patch', json: { settingsRevision: project.settingsRevision, name } });
      await queryClient.invalidateQueries({ queryKey: ['projects'] });
      notify('项目名称已更新');
    } catch (error) { notify(error instanceof Error ? error.message : '项目名称更新失败'); }
  }, [agentActive, notify, project, projectId, queryClient]);

  const updateSceneSettings = useCallback(async (patch: { name?: string; productionContext?: SceneProductionContext }) => {
    if (!projectId || !canvasId || agentActive) return false;
    if (await saveCanvas.flush() === false) return false;
    const current = canvasRef.current;
    if (!current || current.id !== canvasId) return false;
    try {
      const updated = await apiJson<CanvasDto>(`projects/${projectId}/canvases/${canvasId}/settings`, { method: 'patch', json: { revision: current.revision, ...patch } });
      canvasRef.current = updated;
      latestGraphRef.current = { canvasId: updated.id, graph: updated.graph };
      queryClient.setQueryData(['canvas', projectId, canvasId], updated);
      await queryClient.invalidateQueries({ queryKey: ['canvases', projectId] });
      return true;
    } catch (error) {
      notify(error instanceof Error ? error.message : '场景设置保存失败');
      if (error instanceof ApiClientError && error.status === 409) await queryClient.invalidateQueries({ queryKey: ['canvas', projectId, canvasId] });
      return false;
    }
  }, [agentActive, canvasId, notify, projectId, queryClient, saveCanvas]);

  const renameScene = useCallback(async (name: string) => {
    if (await updateSceneSettings({ name })) notify('场景名称已更新');
  }, [notify, updateSceneSettings]);

  const switchScene = useCallback(async (nextCanvasId: string) => {
    if (!projectId || !canvasId || nextCanvasId === canvasId || agentActive) return;
    if (await saveCanvas.flush() === false) { notify('当前画布保存失败，未切换场景'); return; }
    navigate(`/projects/${projectId}/canvases/${nextCanvasId}`);
  }, [agentActive, canvasId, navigate, notify, projectId, saveCanvas]);

  const createScene = useCallback(async () => {
    if (!projectId || agentActive) return;
    if (await saveCanvas.flush() === false) return;
    try {
      const created = await apiJson<CanvasDto>(`projects/${projectId}/canvases`, { method: 'post', json: { name: '新场景' } });
      await queryClient.invalidateQueries({ queryKey: ['canvases', projectId] });
      navigate(`/projects/${projectId}/canvases/${created.id}`);
      notify('已新建场景');
    } catch (error) { notify(error instanceof Error ? error.message : '新建场景失败'); }
  }, [agentActive, navigate, notify, projectId, queryClient, saveCanvas]);

  const duplicateScene = useCallback(async () => {
    if (!projectId || !canvasId || agentActive) return;
    if (await saveCanvas.flush() === false) return;
    try {
      const duplicated = await apiJson<CanvasDto>(`projects/${projectId}/canvases/${canvasId}/duplicate`, { method: 'post', json: {} });
      await queryClient.invalidateQueries({ queryKey: ['canvases', projectId] });
      navigate(`/projects/${projectId}/canvases/${duplicated.id}`);
      notify('场景已复制，节点与引用 ID 已重新映射');
    } catch (error) { notify(error instanceof Error ? error.message : '复制场景失败'); }
  }, [agentActive, canvasId, navigate, notify, projectId, queryClient, saveCanvas]);

  const deleteScene = useCallback(async () => {
    if (!projectId || !canvasId || agentActive) return;
    if (await saveCanvas.flush() === false) return;
    const next = scenes.data?.find((scene) => scene.id !== canvasId);
    if (!next) { notify('项目至少需要保留一个场景'); return; }
    try {
      await apiVoid(`projects/${projectId}/canvases/${canvasId}`, { method: 'delete' });
      await queryClient.invalidateQueries({ queryKey: ['canvases', projectId] });
      navigate(`/projects/${projectId}/canvases/${next.id}`);
      notify('场景已删除');
    } catch (error) { notify(error instanceof Error ? error.message : '删除场景失败'); }
  }, [agentActive, canvasId, navigate, notify, projectId, queryClient, saveCanvas, scenes.data]);

  const saveProjectContext = useCallback(async (productionContext: ProjectProductionContext) => {
    if (!projectId || !project || agentActive) return;
    const updated = await apiJson<ProjectDto>(`projects/${projectId}`, { method: 'patch', json: { settingsRevision: project.settingsRevision, productionContext } });
    queryClient.setQueryData<ProjectDto[]>(['projects'], (current) => current?.map((item) => item.id === updated.id ? updated : item));
    notify('项目制作设置已保存');
  }, [agentActive, notify, project, projectId, queryClient]);

  const saveSceneContext = useCallback(async (productionContext: SceneProductionContext) => {
    if (!await updateSceneSettings({ productionContext })) throw new Error('场景制作设置保存失败');
    notify('画布制作设置已保存');
  }, [notify, updateSceneSettings]);

  const saveMvExecution = useCallback(async (mvExecution: MvExecutionBudget) => {
    const current = queryClient.getQueryData<ProjectDto[]>(['projects'])?.find((item) => item.id === projectId) ?? project;
    if (!projectId || !current) throw new Error('项目尚未加载，请稍后重试。');
    let updated: ProjectDto;
    try {
      updated = await apiJson<ProjectDto>(`projects/${projectId}/mv-execution`, {
        method: 'patch', retry: 0, json: { settingsRevision: current.settingsRevision, mvExecution },
      });
    } catch (error) {
      if (error instanceof ApiClientError && error.status === 409) {
        try {
          await queryClient.refetchQueries({ queryKey: ['projects'], exact: true }, { throwOnError: true });
        } catch {
          throw new Error('项目设置已更新，但重新同步失败。你填写的额度已保留，请恢复连接后重试。');
        }
        throw new Error('项目设置刚刚更新，已重新同步。你填写的额度已保留，请再次保存。');
      }
      throw error;
    }
    queryClient.setQueryData<ProjectDto[]>(['projects'], (items) => items?.map((item) => item.id === updated.id && item.settingsRevision <= updated.settingsRevision ? updated : item));
    notify('MV 生成额度已保存，后续生成请求将使用新额度');
  }, [notify, project, projectId, queryClient]);

  const downloadCanvasArtifacts = useCallback(async () => {
    if (!canvasId || !canvas.data || downloadingArtifacts) return;
    setDownloadingArtifacts(true);
    try {
      await requestCanvasArtifactArchive(canvasId, canvas.data.name);
      notify('产物压缩包已开始下载');
    } catch (error) {
      notify(error instanceof Error ? error.message : '产物打包下载失败');
    } finally {
      setDownloadingArtifacts(false);
    }
  }, [canvas.data, canvasId, downloadingArtifacts, notify]);

  if (projects.isLoading || scenes.isLoading || (canvasId && canvas.isLoading)) return <div className="loading-screen"><span className="loading-mark">F</span><p>正在打开项目画布</p></div>;
  if (projects.data && !project) return <Navigate to="/projects" replace />;
  if (!canvasId && projectId && scenes.data?.[0]) return <Navigate to={`/projects/${projectId}/canvases/${scenes.data[0].id}`} replace />;
  if (canvasId && projectId && scenes.data?.length && !scenes.data.some((scene) => scene.id === canvasId)) return <Navigate to={`/projects/${projectId}/canvases/${scenes.data[0]!.id}`} replace />;
  if (!canvas.data || !project) return <div className="loading-screen error"><CircleAlert size={24} /><p>画布读取失败，请返回项目列表重试。</p><Link className="button secondary" to="/projects">返回项目</Link></div>;

  const focusedFailedNode = focusedRunDetail?.nodeRuns.find((nodeRun) => nodeRun.attempt === focusedRunDetail.attempt && ['FAILED', 'BLOCKED', 'NEEDS_REVIEW'].includes(nodeRun.status));
  const focusedDiagnostic = focusedFailedNode?.diagnostic ?? focusedRunDetail?.diagnostic;
  const focusedErrorCategory = focusedFailedNode?.errorCategory ?? focusedRunDetail?.errorCategory;
  const focusedSubmissionReviewRequired = focusedErrorCategory === 'AMBIGUOUS_SUBMISSION' || focusedErrorCategory === 'PROVIDER_SUBMISSION_NOT_CREATED'
    || focusedRunDetail?.nodeRuns.some(node => node.attempt === focusedRunDetail.attempt && node.status === 'NEEDS_REVIEW' && node.errorCategory === 'AMBIGUOUS_SUBMISSION');
  const saveIcon = saveStatus === 'saving' ? <LoaderCircle className="spin" size={14} /> : saveStatus === 'error' ? <CircleAlert size={14} /> : <Check size={14} />;
  const currentScene = scenes.data?.find((scene) => scene.id === canvas.data.id) ?? canvas.data;
  const nodeNames = new Map(canvasGraphSchema.parse(canvas.data.graph).nodes.map((node) => [node.id, node.name]));
  const runTargetLabel = (run: RunDto) => run.targetNodeId ? nodeNames.get(run.targetNodeId) ?? '已删除节点' : run.mode === 'ALL' ? '整张画布' : '批量运行';
  const headlineLabel = runningCount > 0
    ? `运行中 ${runningCount}${queuedCount > 0 ? ` · 等待 ${queuedCount}` : ''}`
    : queuedCount > 0 ? `等待运行 ${queuedCount}` : headlineRun ? runLabels[headlineRun.status] ?? headlineRun.status : '暂无运行';

  async function reviewCandidate(nodeId: string, assetId: string, status: 'selected' | 'accepted' | 'rejected', note: string) {
    if (!agentActive && latestGraphRef.current && !await persistCanvas(latestGraphRef.current.graph)) throw new Error('请先保存当前修改');
    const current = canvasRef.current!;
    try {
      const updated = await apiJson<CanvasDto>(`projects/${projectId}/canvases/${current.id}/review`, { method: 'post', json: { revision: current.revision, nodeId, assetId, status, note }, retry: 0 });
      canvasRef.current = updated;
      latestGraphRef.current = { canvasId: updated.id, graph: canvasGraphSchema.parse(updated.graph) };
      queryClient.setQueryData(['canvas', projectId, current.id], updated);
      setAgentAuthoritativeRevision(updated.revision);
    } catch (error) { await canvas.refetch(); throw error; }
  }

  return (
    <main className="canvas-shell">
      <header className="canvas-header">
        <div className="canvas-project">
          <Link className="icon-button quiet" to="/projects" aria-label="返回项目列表"><ArrowLeft size={18} /></Link>
          <Link className="canvas-mark" to="/projects">F</Link>
          <span className="header-divider" />
          <div><InlineEdit value={project.name} label="项目名称" disabled={agentActive} onCommit={(name) => void renameProject(name)} /><small>{mvView === 'mv' ? 'MV 工作台' : '节点画布'}</small></div>
        </div>
        <div className="canvas-header-actions">
          <div className="mv-view-switch" role="group" aria-label="项目视图"><button aria-pressed={mvView === 'mv'} onClick={() => void switchMvView('mv')}>MV 工作台</button><button aria-pressed={mvView === 'canvas'} onClick={() => void switchMvView('canvas')}>节点画布</button></div>
          <span className={`save-state ${saveStatus}`}>{saveIcon}{saveStatus === 'saving' ? '保存中' : saveStatus === 'error' ? '保存失败' : '已自动保存'}</span>
          <button type="button" className="save-now-button" disabled={agentActive || saveStatus === 'saving'} onClick={() => void saveNow()}><Save size={13} />立即保存</button>
          <div className="run-history-wrap">
            <button className={`latest-run ${headlineRun?.status.toLowerCase() ?? ''}`} onClick={() => setRunsOpen((value) => !value)}>
              <span />{headlineLabel}<ChevronDown size={14} />
            </button>
            {runsOpen && <div className="run-popover">
              <header><strong>最近运行</strong><button className="icon-button quiet" onClick={() => { void runs.refetch(); void queryClient.invalidateQueries({ queryKey: ['run'] }); }} title="刷新"><RotateCcw size={14} /></button></header>
              <div className="run-popover-list">{visibleRuns.map((run) => <button type="button" className={`run-popover-row ${focusedRun?.id === run.id ? 'selected' : ''}`} key={run.id} aria-label={`${runTargetLabel(run)} · ${runLabels[run.status] ?? run.status}`} onClick={() => setSelectedRunId(run.id)}><span className={`run-dot ${run.status.toLowerCase()}`} /><span><strong>{runTargetLabel(run)}</strong><small>{runLabels[run.status] ?? run.status} · {dayjs(run.createdAt).format('MM.DD HH:mm:ss')} · 第 {run.attempt} 次</small></span><code>{run.progress}%</code></button>)}</div>
              {!runs.data?.length && <p>运行后会在这里显示状态。</p>}
              {focusedRun && ['QUEUED', 'RUNNING', 'PAUSED'].includes(focusedRun.status) && <footer className="run-queue-control"><span>{focusedRun.stopScheduling && focusedRun.status === 'RUNNING' ? '已停后续提交 · 回收在途结果' : runTargetLabel(focusedRun)}</span><button type="button" className="button secondary" disabled={runControlBusy || (focusedRun.status === 'RUNNING' && focusedRun.stopScheduling)} onClick={() => void controlQueuedRun(focusedRun.id, focusedRun.status === 'PAUSED' ? 'resume' : focusedRun.status === 'RUNNING' ? 'stop-scheduling' : 'pause')}>{focusedRun.status === 'PAUSED' ? '恢复排队' : focusedRun.status === 'RUNNING' ? '停止后续提交' : '暂停排队'}</button></footer>}
              {focusedDiagnostic && <div className="run-diagnostic" role="alert"><strong>{focusedDiagnostic.reason}</strong><p>{focusedDiagnostic.suggestion}</p><small>{focusedSubmissionReviewRequired ? '请在对应镜头或节点详情的“核实提交”中处理；先保存核实结论，再单独确认是否继续未完成项，避免重复计费。' : focusedDiagnostic.retryable ? '“继续未完成项”沿用原任务参数，保留已完成候选，只补失败或缺失部分。' : '请先按建议修正并发起新运行；原运行不会吸收当前画布修改。'}</small><footer><code>{focusedErrorCategory}</code>{focusedDiagnostic.retryable && focusedRun && !focusedSubmissionReviewRequired && <button type="button" disabled={agentActive} onClick={() => void retryRun(focusedRun.id)}>继续未完成项</button>}</footer></div>}
            </div>}
          </div>
          {agentActive && <button className="button danger-button agent-header-stop" aria-label="停止 Agent" disabled={agentBusy === 'stop' || agentSession?.status === 'STOPPING'} onClick={() => void stopAgent()}><Square size={12} fill="currentColor" />{agentSession?.status === 'STOPPING' ? '停止中' : '停止 Agent'}</button>}
          <button type="button" className="button secondary canvas-artifact-download" aria-label="下载画布全部产物" title="将画布上的全部产物打包为 ZIP" disabled={downloadingArtifacts} onClick={() => void downloadCanvasArtifacts()}>
            {downloadingArtifacts ? <LoaderCircle className="spin" size={15} /> : <Download size={15} />}{downloadingArtifacts ? '打包中' : '下载产物'}
          </button>
          <button className="button secondary production-settings-button" onClick={() => setSettingsOpen(true)}><Settings2 size={15} />制作设置</button>
          <button type="button" className="button secondary production-settings-button" aria-label="MV 生成额度" title="制作进行中也可调整 MV 生成许可和累计上限" onClick={() => setMvExecutionOpen(true)}><Wallet size={15} />生成额度</button>
          <button className="button primary run-all" disabled={agentActive} onClick={() => void createRun('ALL')}><Play size={15} fill="currentColor" />运行画布</button>
        </div>
      </header>
      <div className="canvas-workbench">
        {mvView === 'mv' ? <MvWorkbench key={canvas.data.id} initialGraph={latestGraphRef.current?.graph ?? canvasGraphSchema.parse(canvas.data.graph)} assets={assets.data ?? []} runtimes={nodeRuntimes.data ?? []} canvasId={canvas.data.id} projectId={project.id} onAssetsChanged={() => void assets.refetch()} onReview={reviewCandidate} {...(productionEvidence.data ? { productionSummary: productionEvidence.data } : {})} readOnly={agentActive} onChange={onGraphChange} onRun={(id) => void createRun('NODE', id)} onSave={async () => { const latest = latestGraphRef.current; if (latest && await persistCanvas(latest.graph) === false) throw new Error('画布保存失败'); }} onUpload={uploadAssets} onToast={notify} directorPanel={<AgentPanel
              session={agentSession}
              sessions={agentSessions.data ?? []}
              events={agentEvents}
              streamState={agentStreamState}
              busy={agentBusy}
              textProviderConfigs={textProviderConfigs.data ?? []}
              codexStatus={codexStatus.data ?? null}
              {...(generationDefaults.data ? { generationDefaults: generationDefaults.data } : {})}
              canvasNodes={agentMentionNodes}
              onStart={(input) => void startAgent({ ...input, prompt: `MV 制作任务：\n${input.prompt}` })}
              onStop={() => void stopAgent()}
              onMessage={(input) => void messageAgent(input)}
              onAnswer={answerAgent}
              onUndo={() => void undoAgent()}
              onSelectSession={selectAgentConversation}
              onNewConversation={newAgentConversation}
            />} /> : <ReactFlowProvider>
          <WorkflowCanvas
            key={canvas.data.id}
            {...(agentSession ? { productionSessionId: agentSession.id } : {})}
            {...(productionEvidence.data ? { productionSummary: productionEvidence.data } : {})}
            productionActivity={productionEvidence.isError ? '进度同步失败，正在重试' : agentActive ? '智能体制作中' : '制作进度'}
            initialGraph={latestGraphRef.current?.graph ?? canvasGraphSchema.parse(canvas.data.graph)}
            projectProductionContext={project.productionContext}
            sceneProductionContext={canvas.data.productionContext}
            paletteHeader={<SceneSelector
              scenes={scenes.data ?? []}
              current={currentScene}
              disabled={agentActive}
              onRename={renameScene}
              onSelect={switchScene}
              onCreate={createScene}
              onDuplicate={duplicateScene}
              onDelete={deleteScene}
            />}
            assets={assets.data ?? []}
            assetFolders={assetFolders.data ?? []}
            skills={skills.data ?? []}
            comfyUiConfigs={comfyUiConfigs.data ?? []}
            autoDlConfig={autoDlConfig.data ?? null}
            textProviderConfigs={textProviderConfigs.data ?? []}
            imageProviderConfigs={imageProviderConfigs.data ?? []}
            {...(generationDefaults.data ? { generationDefaults: generationDefaults.data } : {})}
            onOptimizeVideoPrompt={optimizeVideoPrompt}
            onGraphChange={onGraphChange}
            onUpload={uploadAssets}
            onRenameAsset={renameAsset}
            onClearAssetImageAnalysis={clearAssetImageAnalysis}
            onRun={(mode, targetNodeId) => void createRun(mode, targetNodeId)}
            onToast={notify}
            onReview={reviewCandidate}
            runs={runtimeRuns}
            {...(nodeRuntimes.data ? { nodeRuntimes: nodeRuntimes.data } : {})}
            readOnly={agentActive}
            {...(agentAuthoritativeRevision === undefined ? {} : { authoritativeGraphRevision: agentAuthoritativeRevision })}
            agentPanel={<AgentPanel
              session={agentSession}
              sessions={agentSessions.data ?? []}
              events={agentEvents}
              streamState={agentStreamState}
              busy={agentBusy}
              textProviderConfigs={textProviderConfigs.data ?? []}
              codexStatus={codexStatus.data ?? null}
              {...(generationDefaults.data ? { generationDefaults: generationDefaults.data } : {})}
              canvasNodes={agentMentionNodes}
              onStart={(input) => void startAgent(input)}
              onStop={() => void stopAgent()}
              onMessage={(input) => void messageAgent(input)}
              onAnswer={answerAgent}
              onUndo={() => void undoAgent()}
              onSelectSession={selectAgentConversation}
              onNewConversation={newAgentConversation}
            />}
          />
        </ReactFlowProvider>}
      </div>
      <ProductionSettingsModal
        open={settingsOpen}
        projectContext={project.productionContext}
        sceneContext={canvas.data.productionContext}
        readOnly={agentActive}
        onClose={() => setSettingsOpen(false)}
        onSaveProject={saveProjectContext}
        onSaveScene={saveSceneContext}
        onOpenMvExecution={() => { setSettingsOpen(false); setMvExecutionOpen(true); }}
      />
      {mvExecutionOpen && <MvExecutionBudgetModal key={project.id} value={project.productionContext.mvExecution} onClose={() => setMvExecutionOpen(false)} onSaveMvExecution={saveMvExecution} />}
      {toast && <motion.div className="toast" role="status" initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }}>{toast}</motion.div>}
    </main>
  );
}
