import { useQueries, useQuery, useQueryClient, type Query } from '@tanstack/react-query';
import { ReactFlowProvider } from '@xyflow/react';
import { autoDlConfigSchema, canvasGraphSchema, h3PreflightWarningsSchema, type AssetFolderDto, type CanvasDto, type CanvasGraph, type CanvasSummaryDto, type ComfyUiConfigDto, type GenerationDefaults, type H3PreflightWarning, type ImageProviderConfigDto, type NodeRuntimeDto, type OptimizeVideoPromptInput, type OptimizeVideoPromptResult, type ProjectDto, type RunDetailDto, type RunDto, type SkillDto, type TextProviderConfigDto } from '@uvb/contracts';
import dayjs from 'dayjs';
import debounce from 'lodash-es/debounce';
import isEqual from 'lodash-es/isEqual';
import { ArrowLeft, Check, ChevronDown, CircleAlert, Download, LoaderCircle, Play, RotateCcw, Save, Square } from 'lucide-react';
import { motion } from 'motion/react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, Navigate, useNavigate, useParams } from 'react-router-dom';
import WorkflowCanvas from '../components/WorkflowCanvas';
import CanvasAgentPanel from '../components/CanvasAgentPanel';
import AppModal from '../components/ui/AppModal';
import { applyCanvasChanges, CanvasEditConflict, diffCanvasGraphs, type CanvasChangeSet, type CanvasChange } from '@uvb/contracts';
import SceneSelector from '../components/SceneSelector';
import InlineEdit from '../components/ui/InlineEdit';
import { ApiClientError, apiJson, apiVoid } from '../lib/api';
import { fetchMediaAssets, requestCanvasArtifactArchive, uploadMediaFiles, type MediaUploadProgressHandler } from '../lib/assets';
import { useSessionStore } from '../store/session';
import type { MediaAsset } from '../types';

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
  const [authoritativeRevision, setAuthoritativeRevision] = useState<number>();
  const [agentOpen, setAgentOpen] = useState(false);
  const [agentSelection, setAgentSelection] = useState<string[]>([]);
  const [canvasConflict, setCanvasConflict] = useState<{ remote: CanvasDto; changes: CanvasChange[]; conflicts: CanvasChange[] } | null>(null);
  const [conflictOpen, setConflictOpen] = useState(false);
  const [pendingRunWarnings, setPendingRunWarnings] = useState<{ mode: 'NODE' | 'THROUGH' | 'ALL' | 'GROUP'; targetId?: string | undefined; warnings: H3PreflightWarning[] } | null>(null);
  const conflictRef = useRef(canvasConflict);
  conflictRef.current = canvasConflict;
  const saveQueue = useRef<Promise<boolean>>(Promise.resolve(true));
  const inFlightDrafts = useRef(new Map<string, { graph: CanvasGraph; baseRevision: number; changes: CanvasChange[] }>());
  const syncingRef = useRef(false);
  const canvasRef = useRef<CanvasDto | null>(null);
  const latestGraphRef = useRef<{ canvasId: string; graph: CanvasGraph } | null>(null);
  const graphSnapshotRef = useRef<(() => CanvasGraph) | null>(null);
  const capturedSnapshotRef = useRef<(() => CanvasGraph) | null>(null);
  const syncedArtifactRunsRef = useRef(new Set<string>());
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

  useEffect(() => {
    if (canvas.data && canvasRef.current?.id !== canvas.data.id) {
      const graph = canvasGraphSchema.parse(canvas.data.graph);
      canvasRef.current = { ...canvas.data, graph };
      latestGraphRef.current = { canvasId: canvas.data.id, graph };
      inFlightDrafts.current.clear();
      conflictRef.current = null;
      setCanvasConflict(null);
      setAgentSelection([]);
    } else if (canvas.data && canvasRef.current && canvas.data.revision > canvasRef.current.revision && isEqual(canvas.data.graph, canvasRef.current.graph)) {
      canvasRef.current = canvas.data;
    }
  }, [canvas.data]);
  useEffect(() => {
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

  const captureEditorDraft = useCallback(() => {
    const snapshot = graphSnapshotRef.current;
    if (!snapshot || snapshot === capturedSnapshotRef.current || !canvasRef.current) return;
    // Read each committed editor state once. Multiple remote revisions can arrive
    // before React renders their merged result, so never reread the older state.
    capturedSnapshotRef.current = snapshot;
    latestGraphRef.current = { canvasId: canvasRef.current.id, graph: snapshot() };
  }, []);

  const receiveCanvas = useCallback((saved: CanvasDto, requestId?: string) => {
    if (canvasRef.current?.id === saved.id) captureEditorDraft();
    const current = canvasRef.current, latest = latestGraphRef.current;
    if (!current || !latest || current.id !== saved.id || saved.revision < current.revision) return;
    if (conflictRef.current) {
      const next = { ...conflictRef.current, remote: saved };
      conflictRef.current = next; setCanvasConflict(next);
      return;
    }
    const acknowledged = requestId ? inFlightDrafts.current.get(requestId)?.graph : undefined;
    const changes = diffCanvasGraphs(acknowledged ?? current.graph, latest.graph);
    if (requestId) inFlightDrafts.current.delete(requestId);
    try {
      const graph = applyCanvasChanges(saved.graph, changes);
      const changed = !isEqual(latest.graph, graph);
      canvasRef.current = saved;
      latestGraphRef.current = { canvasId: saved.id, graph };
      queryClient.setQueryData(['canvas', saved.projectId, saved.id], saved);
      if (changed) setAuthoritativeRevision(value => (value ?? 0) + 1);
      setSaveStatus(changes.length && !isEqual(graph, saved.graph) ? 'saving' : 'saved');
    } catch (error) {
      if (error instanceof CanvasEditConflict) {
        const next = { remote: saved, changes, conflicts: error.conflicts };
        conflictRef.current = next; setCanvasConflict(next); setConflictOpen(true); setSaveStatus('error');
      } else notify(error instanceof Error ? error.message : '画布同步失败');
    }
  }, [captureEditorDraft, notify, queryClient]);

  const syncCanvas = useCallback(async () => {
    const current = conflictRef.current?.remote ?? canvasRef.current;
    if (!current || syncingRef.current) return;
    syncingRef.current = true;
    try {
      const updates = await apiJson<CanvasChangeSet[]>('projects/' + current.projectId + '/canvases/' + current.id + '/changes?after=' + current.revision);
      if (updates.some(update => update.changes.some(change => change.entity === 'node' && (change.path.includes('assetIds')
        || (!change.path.length && (change.after as { config?: { assetIds?: string[] } } | undefined)?.config?.assetIds?.length))))) {
        void queryClient.invalidateQueries({ queryKey: ['assets', 'project', current.projectId] });
      }
      let base = current;
      for (const update of updates) {
        if (canvasRef.current?.id !== current.id) return;
        if (update.revision <= base.revision) continue;
        if (update.baseRevision !== base.revision || !update.changes.length) {
          receiveCanvas(await apiJson<CanvasDto>('projects/' + current.projectId + '/canvases/' + current.id), updates.find(item => inFlightDrafts.current.has(item.requestId))?.requestId);
          return;
        }
        base = { ...base, revision: update.revision, graph: applyCanvasChanges(base.graph, update.changes, false) };
        receiveCanvas(base, update.requestId);
      }
    } catch (error) {
      // Auto-save reports connection failures; background synchronization retries on its next tick.
      if (error instanceof ApiClientError && error.status === 404) notify('当前画布已删除');
    } finally { syncingRef.current = false; }
  }, [notify, queryClient, receiveCanvas]);
  useEffect(() => {
    if (!canvasId) return;
    const timer = window.setInterval(() => { void syncCanvas(); }, 1_000);
    return () => clearInterval(timer);
  }, [canvasId, syncCanvas]);

  const persistCanvas = useCallback(async (_graph: CanvasGraph) => {
    const target = canvasRef.current?.id;
    const save = async () => {
      while (true) {
        const current = canvasRef.current, latest = latestGraphRef.current;
        if (!current || !latest || current.id !== target || latest.canvasId !== current.id || conflictRef.current) return false;
        const changes = diffCanvasGraphs(current.graph, latest.graph);
        const pending = inFlightDrafts.current.entries().next().value;
        if (!changes.length && !pending) { setSaveStatus('saved'); return true; }
        setSaveStatus('saving');
        const [requestId, draft] = pending ?? [crypto.randomUUID(), { graph: latest.graph, baseRevision: current.revision, changes }];
        inFlightDrafts.current.set(requestId, draft);
        let acknowledged = false;
        try {
          await apiJson<CanvasChangeSet>('projects/' + current.projectId + '/canvases/' + current.id + '/operations', {
            method: 'post', json: { requestId, baseRevision: draft.baseRevision, changes: draft.changes },
          });
          acknowledged = true;
          const saved = await apiJson<CanvasDto>('projects/' + current.projectId + '/canvases/' + current.id);
          receiveCanvas(saved, requestId);
          if (conflictRef.current) return false;
          // Changes made while this request was in flight still need saving.
        } catch (error) {
          setSaveStatus('error');
          notify(error instanceof Error ? error.message : '画布保存失败');
          // An uncertain response can mean the transaction committed. Retry its
          // original ID and payload, retaining the newer local draft until ACK.
          if (!acknowledged && error instanceof ApiClientError && error.status >= 400 && error.status < 500) inFlightDrafts.current.delete(requestId);
          if (error instanceof ApiClientError && error.status === 409) {
            try { receiveCanvas(await apiJson<CanvasDto>('projects/' + current.projectId + '/canvases/' + current.id)); } catch { /* Keep the local draft until reconnect. */ }
          }
          return false;
        }
      }
    };
    const pending = saveQueue.current.then(save, save);
    saveQueue.current = pending;
    return pending;
  }, [notify, receiveCanvas]);
  const saveCanvas = useMemo(() => debounce(persistCanvas, 700), [persistCanvas]);
  useEffect(() => () => saveCanvas.cancel(), [saveCanvas]);
  const onGraphChange = useCallback((graph: CanvasGraph) => {
    if (canvasId) latestGraphRef.current = { canvasId, graph };
    if (conflictRef.current && canvasRef.current) {
      const next = { ...conflictRef.current, changes: diffCanvasGraphs(canvasRef.current.graph, graph) };
      conflictRef.current = next;
      setCanvasConflict(next);
      return;
    }
    saveCanvas(graph);
  }, [canvasId, saveCanvas]);
  const saveNow = useCallback(async () => {
    captureEditorDraft();
    const latest = latestGraphRef.current;
    if (!canvasId || latest?.canvasId !== canvasId) return;
    saveCanvas.cancel();
    if (await persistCanvas(latest.graph)) notify('画布已手动保存');
  }, [canvasId, captureEditorDraft, notify, persistCanvas, saveCanvas]);

  const saveCurrentDraft = useCallback(async () => {
    saveCanvas.cancel();
    captureEditorDraft();
    const latest = latestGraphRef.current;
    return latest && latest.canvasId === canvasId ? persistCanvas(latest.graph) : false;
  }, [canvasId, captureEditorDraft, persistCanvas, saveCanvas]);

  const resolveCanvasConflict = useCallback(async (keepLocal: boolean) => {
    const conflict = conflictRef.current;
    if (!conflict) return;
    try {
      const remote = await apiJson<CanvasDto>('projects/' + conflict.remote.projectId + '/canvases/' + conflict.remote.id);
      const graph = keepLocal ? applyCanvasChanges(remote.graph, conflict.changes, false) : remote.graph;
      canvasRef.current = remote;
      latestGraphRef.current = { canvasId: remote.id, graph };
      conflictRef.current = null; setCanvasConflict(null);
      queryClient.setQueryData(['canvas', remote.projectId, remote.id], remote);
      setAuthoritativeRevision(value => (value ?? 0) + 1);
      if (keepLocal) await persistCanvas(graph);
      else setSaveStatus('saved');
    } catch (error) { notify(error instanceof Error ? error.message : '冲突处理失败'); }
  }, [notify, persistCanvas, queryClient]);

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

  const createRun = useCallback(async (mode: 'NODE' | 'THROUGH' | 'ALL' | 'GROUP', targetId?: string, acknowledgeWarnings = false) => {
    if (!projectId || !canvasId) return;
    const creationKey = `${canvasId}:${mode}:${targetId ?? 'canvas'}`;
    if (creatingRunKeysRef.current.has(creationKey)) {
      notify('相同任务正在提交，请勿重复点击');
      return;
    }
    creatingRunKeysRef.current.add(creationKey);
    try {
      if (!(await saveCurrentDraft())) {
        notify('画布保存失败，未创建运行');
        return;
      }
      await apiJson<RunDto>('runs', { method: 'post', json: { projectId, canvasId, mode, ...(targetId ? mode === 'GROUP' ? { targetGroupId: targetId } : { targetNodeId: targetId } : {}), ...(acknowledgeWarnings ? { acknowledgeH3Warnings: true } : {}) } });
      await Promise.all([runs.refetch(), nodeRuntimes.refetch()]);
      notify(mode === 'ALL' ? '整张画布已进入运行队列' : mode === 'GROUP' ? '分组已进入运行队列' : '节点已进入运行队列');
    } catch (error) {
      // Prompt and binding hints are confirmable warnings: ask once, then submit.
      const warnings = !acknowledgeWarnings && error instanceof ApiClientError && error.error.code === 'H3_PREFLIGHT_WARNING_CONFIRMATION_REQUIRED'
        ? h3PreflightWarningsSchema.safeParse((error.error.details as { warnings?: unknown } | undefined)?.warnings)
        : null;
      if (warnings?.success && warnings.data.length) {
        setPendingRunWarnings({ mode, targetId, warnings: warnings.data });
        return;
      }
      notify(error instanceof Error ? error.message : '运行创建失败');
    } finally {
      creatingRunKeysRef.current.delete(creationKey);
    }
  }, [canvasId, nodeRuntimes, notify, projectId, runs, saveCurrentDraft]);

  const optimizeVideoPrompt = useCallback(async (input: Omit<OptimizeVideoPromptInput, 'projectId' | 'canvasRevision'>) => {
    if (!(await saveCurrentDraft())) throw new Error('画布保存失败，未执行提示词优化');
    const current = canvasRef.current;
    if (!current) throw new Error('画布尚未准备完成');
    return apiJson<OptimizeVideoPromptResult>('prompt-optimizations/video', {
      method: 'post',
      json: { ...input, projectId: current.projectId, canvasId: current.id, canvasRevision: current.revision },
    });
  }, [saveCurrentDraft]);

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
    if (!projectId || !project) return;
    try {
      await apiJson<ProjectDto>(`projects/${projectId}`, { method: 'patch', json: { settingsRevision: project.settingsRevision, name } });
      await queryClient.invalidateQueries({ queryKey: ['projects'] });
      notify('项目名称已更新');
    } catch (error) { notify(error instanceof Error ? error.message : '项目名称更新失败'); }
  }, [notify, project, projectId, queryClient]);

  const updateSceneSettings = useCallback(async (patch: { name?: string }) => {
    if (!projectId || !canvasId) return false;
    if (!(await saveCurrentDraft())) return false;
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
  }, [canvasId, notify, projectId, queryClient, saveCurrentDraft]);

  const renameScene = useCallback(async (name: string) => {
    if (await updateSceneSettings({ name })) notify('场景名称已更新');
  }, [notify, updateSceneSettings]);

  const switchScene = useCallback(async (nextCanvasId: string) => {
    if (!projectId || !canvasId || nextCanvasId === canvasId) return;
    if (!(await saveCurrentDraft())) { notify('当前画布保存失败，未切换场景'); return; }
    navigate(`/projects/${projectId}/canvases/${nextCanvasId}`);
  }, [canvasId, navigate, notify, projectId, saveCurrentDraft]);

  const createScene = useCallback(async () => {
    if (!projectId) return;
    if (!(await saveCurrentDraft())) return;
    try {
      const created = await apiJson<CanvasDto>(`projects/${projectId}/canvases`, { method: 'post', json: { name: '新场景' } });
      await queryClient.invalidateQueries({ queryKey: ['canvases', projectId] });
      navigate(`/projects/${projectId}/canvases/${created.id}`);
      notify('已新建场景');
    } catch (error) { notify(error instanceof Error ? error.message : '新建场景失败'); }
  }, [navigate, notify, projectId, queryClient, saveCurrentDraft]);

  const duplicateScene = useCallback(async () => {
    if (!projectId || !canvasId) return;
    if (!(await saveCurrentDraft())) return;
    try {
      const duplicated = await apiJson<CanvasDto>(`projects/${projectId}/canvases/${canvasId}/duplicate`, { method: 'post', json: {} });
      await queryClient.invalidateQueries({ queryKey: ['canvases', projectId] });
      navigate(`/projects/${projectId}/canvases/${duplicated.id}`);
      notify('场景已复制，节点与引用 ID 已重新映射');
    } catch (error) { notify(error instanceof Error ? error.message : '复制场景失败'); }
  }, [canvasId, navigate, notify, projectId, queryClient, saveCurrentDraft]);

  const deleteScene = useCallback(async () => {
    if (!projectId || !canvasId) return;
    if (!(await saveCurrentDraft())) return;
    const next = scenes.data?.find((scene) => scene.id !== canvasId);
    if (!next) { notify('项目至少需要保留一个场景'); return; }
    try {
      await apiVoid(`projects/${projectId}/canvases/${canvasId}`, { method: 'delete' });
      await queryClient.invalidateQueries({ queryKey: ['canvases', projectId] });
      navigate(`/projects/${projectId}/canvases/${next.id}`);
      notify('场景已删除');
    } catch (error) { notify(error instanceof Error ? error.message : '删除场景失败'); }
  }, [canvasId, navigate, notify, projectId, queryClient, saveCurrentDraft, scenes.data]);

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
  const groupNames = new Map(canvas.data.graph.groups?.map((group) => [group.id, group.name]));
  const runTargetLabel = (run: RunDto) => run.targetGroupId ? groupNames.get(run.targetGroupId) ?? '已删除分组' : run.targetNodeId ? nodeNames.get(run.targetNodeId) ?? '已删除节点' : run.mode === 'ALL' ? '整张画布' : '批量运行';
  const headlineLabel = runningCount > 0
    ? `运行中 ${runningCount}${queuedCount > 0 ? ` · 等待 ${queuedCount}` : ''}`
    : queuedCount > 0 ? `等待运行 ${queuedCount}` : headlineRun ? runLabels[headlineRun.status] ?? headlineRun.status : '暂无运行';

  return (
    <main className="canvas-shell">
      <header className="canvas-header">
        <div className="canvas-project">
          <Link className="icon-button quiet" to="/projects" aria-label="返回项目列表"><ArrowLeft size={18} /></Link>
          <Link className="canvas-mark" to="/projects">F</Link>
          <span className="header-divider" />
          <div><InlineEdit value={project.name} label="项目名称" onCommit={(name) => void renameProject(name)} /><small>节点画布</small></div>
        </div>
        <div className="canvas-header-actions">
          {canvasConflict && <button type="button" className="button secondary" onClick={() => setConflictOpen(true)}>处理保存冲突</button>}
          <span className={`save-state ${saveStatus}`}>{saveIcon}{saveStatus === 'saving' ? '保存中' : saveStatus === 'error' ? '保存失败' : '已自动保存'}</span>
          <button type="button" className="save-now-button" disabled={saveStatus === 'saving'} onClick={() => void saveNow()}><Save size={13} />立即保存</button>
          <div className="run-history-wrap">
            <button className={`latest-run ${headlineRun?.status.toLowerCase() ?? ''}`} onClick={() => setRunsOpen((value) => !value)}>
              <span />{headlineLabel}<ChevronDown size={14} />
            </button>
            {runsOpen && <div className="run-popover">
              <header><strong>最近运行</strong><button className="icon-button quiet" onClick={() => { void runs.refetch(); void queryClient.invalidateQueries({ queryKey: ['run'] }); }} title="刷新"><RotateCcw size={14} /></button></header>
              <div className="run-popover-list">{visibleRuns.map((run) => <button type="button" className={`run-popover-row ${focusedRun?.id === run.id ? 'selected' : ''}`} key={run.id} aria-label={`${runTargetLabel(run)} · ${runLabels[run.status] ?? run.status}`} onClick={() => setSelectedRunId(run.id)}><span className={`run-dot ${run.status.toLowerCase()}`} /><span><strong>{runTargetLabel(run)}</strong><small>{runLabels[run.status] ?? run.status} · {dayjs(run.createdAt).format('MM.DD HH:mm:ss')} · 第 {run.attempt} 次</small></span><code>{run.progress}%</code></button>)}</div>
              {!runs.data?.length && <p>运行后会在这里显示状态。</p>}
              {focusedRun && ['QUEUED', 'RUNNING', 'PAUSED'].includes(focusedRun.status) && <footer className="run-queue-control"><span>{focusedRun.stopScheduling && focusedRun.status === 'RUNNING' ? '已停后续提交 · 回收在途结果' : runTargetLabel(focusedRun)}</span><button type="button" className="button secondary" disabled={runControlBusy || (focusedRun.status === 'RUNNING' && focusedRun.stopScheduling)} onClick={() => void controlQueuedRun(focusedRun.id, focusedRun.status === 'PAUSED' ? 'resume' : focusedRun.status === 'RUNNING' ? 'stop-scheduling' : 'pause')}>{focusedRun.status === 'PAUSED' ? '恢复排队' : focusedRun.status === 'RUNNING' ? '停止后续提交' : '暂停排队'}</button></footer>}
              {focusedDiagnostic && <div className="run-diagnostic" role="alert"><strong>{focusedDiagnostic.reason}</strong><p>{focusedDiagnostic.suggestion}</p><small>{focusedSubmissionReviewRequired ? '请在对应镜头或节点详情的“核实提交”中处理；先保存核实结论，再单独确认是否继续未完成项，避免重复计费。' : focusedDiagnostic.retryable ? '“继续未完成项”沿用原任务参数，保留已完成候选，只补失败或缺失部分。' : '请先按建议修正并发起新运行；原运行不会吸收当前画布修改。'}</small><footer><code>{focusedErrorCategory}</code>{focusedDiagnostic.retryable && focusedRun && !focusedSubmissionReviewRequired && <button type="button" onClick={() => void retryRun(focusedRun.id)}>继续未完成项</button>}</footer></div>}
            </div>}
          </div>
          <button type="button" className="button secondary canvas-artifact-download" aria-label="下载画布全部产物" title="将画布上的全部产物打包为 ZIP" disabled={downloadingArtifacts} onClick={() => void downloadCanvasArtifacts()}>
            {downloadingArtifacts ? <LoaderCircle className="spin" size={15} /> : <Download size={15} />}{downloadingArtifacts ? '打包中' : '下载产物'}
          </button>
          <button className="button primary run-all" title="按依赖顺序运行整张画布，复用已有结果" onClick={() => void createRun('ALL')}><Play size={15} fill="currentColor" />运行画布</button>
        </div>
      </header>
      <div className="canvas-workbench">
        <ReactFlowProvider>
          <WorkflowCanvas
            key={canvas.data.id}
            initialGraph={latestGraphRef.current?.canvasId === canvas.data.id ? latestGraphRef.current.graph : canvasGraphSchema.parse(canvas.data.graph)}
            sidePanelOpen={agentOpen}
            onSidePanelChange={setAgentOpen}
            sidePanel={nodes => <CanvasAgentPanel key={canvas.data.id} projectId={projectId!} canvasId={canvas.data.id} open={agentOpen} nodes={nodes} selectedNodeIds={agentSelection} beforeSend={saveCurrentDraft} onCanvasChange={() => { void syncCanvas(); }} />}
            onSelectionChange={setAgentSelection}
            graphSnapshotRef={graphSnapshotRef}
            paletteHeader={<SceneSelector
              scenes={scenes.data ?? []}
              current={currentScene}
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
            runs={runtimeRuns}
            {...(nodeRuntimes.data ? { nodeRuntimes: nodeRuntimes.data } : {})}
            readOnly={false}
            {...(authoritativeRevision === undefined ? {} : { authoritativeGraphRevision: authoritativeRevision })}
          />
        </ReactFlowProvider>
      </div>
      {canvasConflict && conflictOpen && <AppModal title="画布修改发生冲突" description="本地草稿已保留。可先复制需要的内容，再选择保留本地修改或采用最新画布。" onClose={() => setConflictOpen(false)} footer={<><button type="button" className="button secondary" onClick={() => setConflictOpen(false)}>稍后处理</button><button type="button" className="button secondary" onClick={() => void resolveCanvasConflict(false)}>采用最新画布</button><button type="button" className="button primary" onClick={() => void resolveCanvasConflict(true)}>保留本地修改</button></>}>
        <ul>{canvasConflict.conflicts.map((conflict, index) => <li key={index}>{nodeNames.get(conflict.id) ?? conflict.id} · {conflict.path.join('.') || '节点'}<pre className="canvas-conflict-value">{typeof conflict.after === 'string' ? conflict.after : JSON.stringify(conflict.after, null, 2) ?? '删除'}</pre></li>)}</ul>
      </AppModal>}
      {pendingRunWarnings && <AppModal title="提示词存在提示项" description="这些问题只影响成片质量，不会阻止生成。确认后按当前提示词与参考绑定提交并计费。" className="confirm-dialog" onClose={() => setPendingRunWarnings(null)} footer={<><button type="button" className="button secondary" onClick={() => setPendingRunWarnings(null)}>取消</button><button type="button" className="button primary" onClick={() => { const request = pendingRunWarnings; setPendingRunWarnings(null); void createRun(request.mode, request.targetId, true); }}>仍然生成</button></>}>
        <ul className="run-warning-list">{pendingRunWarnings.warnings.map((warning, index) => <li key={index}><strong>{warning.nodeName}</strong>{warning.message}</li>)}</ul>
      </AppModal>}
      {toast && <motion.div className="toast" role="status" initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }}>{toast}</motion.div>}
    </main>
  );
}
