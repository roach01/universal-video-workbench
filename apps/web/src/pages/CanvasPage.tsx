import { useQueries, useQuery, useQueryClient, type Query } from '@tanstack/react-query';
import { ReactFlowProvider } from '@xyflow/react';
import { canvasGraphSchema, type CanvasDto, type CanvasGraph, type ComfyUiConfigDto, type GenerationDefaults, type ImageProviderConfigDto, type OptimizeVideoPromptInput, type OptimizeVideoPromptResult, type ProjectDto, type RunDetailDto, type RunDto, type SkillDto, type TextProviderConfigDto } from '@uvb/contracts';
import dayjs from 'dayjs';
import debounce from 'lodash-es/debounce';
import isEqual from 'lodash-es/isEqual';
import { ArrowLeft, Check, ChevronDown, CircleAlert, LoaderCircle, Play, RotateCcw } from 'lucide-react';
import { motion } from 'motion/react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, Navigate, useParams } from 'react-router-dom';
import WorkflowCanvas from '../components/WorkflowCanvas';
import { ApiClientError, apiJson } from '../lib/api';
import { fetchMediaAssets, uploadMediaFiles, type MediaUploadProgressHandler } from '../lib/assets';
import { useSessionStore } from '../store/session';
import type { MediaAsset } from '../types';

const runLabels: Record<string, string> = {
  QUEUED: '等待运行', RUNNING: '运行中', PAUSED: '已暂停', SUCCEEDED: '运行完成',
  FAILED: '运行失败', CANCELLED: '已取消', NEEDS_REVIEW: '需要复核',
};
const terminalRunStatuses = new Set(['SUCCEEDED', 'FAILED', 'CANCELLED', 'NEEDS_REVIEW']);
const combineRunDetails = (queries: Array<{ data: RunDetailDto | undefined }>) => queries.flatMap((query) => query.data ? [query.data] : []);

export default function CanvasPage() {
  const { projectId } = useParams<{ projectId: string }>();
  const queryClient = useQueryClient();
  const setCurrentProjectId = useSessionStore((state) => state.setCurrentProjectId);
  const [toast, setToast] = useState('');
  const [saveStatus, setSaveStatus] = useState<'saved' | 'saving' | 'error'>('saved');
  const [runsOpen, setRunsOpen] = useState(false);
  const canvasRef = useRef<CanvasDto | null>(null);
  const syncedArtifactRunsRef = useRef(new Set<string>());
  const notify = useCallback((message: string) => setToast(message), []);

  useEffect(() => { if (projectId) setCurrentProjectId(projectId); }, [projectId, setCurrentProjectId]);
  useEffect(() => { if (!toast) return undefined; const timer = window.setTimeout(() => setToast(''), 3000); return () => window.clearTimeout(timer); }, [toast]);

  const projects = useQuery({ queryKey: ['projects'], queryFn: () => apiJson<ProjectDto[]>('projects?includeDeleted=true') });
  const project = projects.data?.find((item) => item.id === projectId && !item.deletedAt);
  const canvas = useQuery({
    queryKey: ['canvas', projectId],
    queryFn: () => apiJson<CanvasDto>(`projects/${projectId}/canvas`),
    enabled: Boolean(projectId),
    refetchOnWindowFocus: false,
  });
  const assets = useQuery({ queryKey: ['assets'], queryFn: () => fetchMediaAssets(), staleTime: 30_000, refetchOnWindowFocus: false });
  const skills = useQuery({ queryKey: ['skills'], queryFn: () => apiJson<SkillDto[]>('skills'), staleTime: 30_000 });
  const comfyUiConfigs = useQuery({ queryKey: ['comfyui-configs'], queryFn: () => apiJson<ComfyUiConfigDto[]>('comfyui-configs'), staleTime: 30_000 });
  const textProviderConfigs = useQuery({ queryKey: ['text-provider-configs'], queryFn: () => apiJson<TextProviderConfigDto[]>('text-provider-configs'), staleTime: 30_000 });
  const imageProviderConfigs = useQuery({ queryKey: ['image-provider-configs'], queryFn: () => apiJson<ImageProviderConfigDto[]>('image-provider-configs'), staleTime: 30_000 });
  const generationDefaults = useQuery({ queryKey: ['generation-defaults'], queryFn: () => apiJson<GenerationDefaults>('generation-defaults'), staleTime: 30_000 });
  const runs = useQuery({
    queryKey: ['runs', projectId],
    queryFn: () => apiJson<RunDto[]>(`runs?projectId=${projectId}`),
    enabled: Boolean(projectId),
    refetchInterval: 2_000,
  });
  const latestRun = runs.data?.[0];
  const runtimeRunIds = useMemo(() => (runs.data ?? [])
    .filter((run, index) => {
      if (index < 6 || !terminalRunStatuses.has(run.status)) return true;
      const detail = queryClient.getQueryData<RunDetailDto>(['run', run.id]);
      return Boolean(detail && !terminalRunStatuses.has(detail.status));
    })
    .map((run) => run.id), [queryClient, runs.data]);
  const runtimeRuns = useQueries({
    queries: runtimeRunIds.map((runId) => ({
      queryKey: ['run', runId],
      queryFn: () => apiJson<RunDetailDto>(`runs/${runId}`),
      refetchInterval: (query: Query<RunDetailDto>) => query.state.data && terminalRunStatuses.has(query.state.data.status) ? false : 2_000,
    })),
    combine: combineRunDetails,
  });
  const latestRunDetail = runtimeRuns.find((run) => run.id === latestRun?.id);

  useEffect(() => {
    if (canvas.data) canvasRef.current = { ...canvas.data, graph: canvasGraphSchema.parse(canvas.data.graph) };
  }, [canvas.data]);
  useEffect(() => {
    const completed = runtimeRuns.filter((run) => run.status === 'SUCCEEDED' && !syncedArtifactRunsRef.current.has(run.id));
    if (!completed.length) return;
    for (const run of completed) syncedArtifactRunsRef.current.add(run.id);
    void queryClient.invalidateQueries({ queryKey: ['assets'] });
  }, [queryClient, runtimeRuns]);

  const saveCanvas = useMemo(() => debounce(async (graph: CanvasGraph) => {
    const current = canvasRef.current;
    if (!current || isEqual(current.graph, graph)) return true;
    setSaveStatus('saving');
    try {
      const saved = await apiJson<CanvasDto>(`projects/${current.projectId}/canvas`, {
        method: 'put', json: { revision: current.revision, graph },
      });
      canvasRef.current = { ...saved, graph };
      setSaveStatus('saved');
      return true;
    } catch (error) {
      setSaveStatus('error');
      notify(error instanceof Error ? error.message : '画布保存失败');
      if (error instanceof ApiClientError && error.status === 409) {
        await queryClient.invalidateQueries({ queryKey: ['canvas', current.projectId] });
      }
      return false;
    }
  }, 700), [projectId, notify, queryClient]);
  useEffect(() => () => saveCanvas.cancel(), [saveCanvas]);
  const onGraphChange = useCallback((graph: CanvasGraph) => { saveCanvas(graph); }, [saveCanvas]);

  const uploadAssets = useCallback(async (files: File[], onProgress?: MediaUploadProgressHandler): Promise<MediaAsset[]> => {
    const uploaded = await uploadMediaFiles(files, projectId ? { projectId } : {}, onProgress);
    await queryClient.invalidateQueries({ queryKey: ['assets'] });
    notify(`已导入 ${uploaded.length} 个素材`);
    return uploaded;
  }, [notify, projectId, queryClient]);

  const renameAsset = useCallback(async (assetId: string, name: string) => {
    await apiJson(`assets/${assetId}`, { method: 'patch', json: { name } });
    await queryClient.invalidateQueries({ queryKey: ['assets'] });
    notify('素材名称已更新');
  }, [notify, queryClient]);

  const createRun = useCallback(async (mode: 'NODE' | 'THROUGH' | 'ALL', targetNodeId?: string) => {
    if (!projectId) return;
    if (await saveCanvas.flush() === false) {
      notify('画布保存失败，未创建运行');
      return;
    }
    try {
      await apiJson<RunDto>('runs', { method: 'post', json: { projectId, mode, ...(targetNodeId ? { targetNodeId } : {}) } });
      await runs.refetch();
      notify(mode === 'ALL' ? '整张画布已进入运行队列' : '节点已进入运行队列');
    } catch (error) {
      notify(error instanceof Error ? error.message : '运行创建失败');
    }
  }, [notify, projectId, runs, saveCanvas]);

  const optimizeVideoPrompt = useCallback(async (input: Omit<OptimizeVideoPromptInput, 'projectId' | 'canvasRevision'>) => {
    if (await saveCanvas.flush() === false) throw new Error('画布保存失败，未执行提示词优化');
    const current = canvasRef.current;
    if (!current) throw new Error('画布尚未准备完成');
    return apiJson<OptimizeVideoPromptResult>('prompt-optimizations/video', {
      method: 'post',
      json: { ...input, projectId: current.projectId, canvasRevision: current.revision },
    });
  }, [saveCanvas]);

  const retryRun = useCallback(async (runId: string) => {
    try {
      const retried = await apiJson<RunDetailDto>(`runs/${runId}/retry`, { method: 'post' });
      queryClient.setQueryData(['run', runId], retried);
      await runs.refetch();
      notify('已重新加入运行队列');
    } catch (error) {
      notify(error instanceof Error ? error.message : '重试运行失败');
    }
  }, [notify, queryClient, runs]);

  if (projects.isLoading || canvas.isLoading) return <div className="loading-screen"><span className="loading-mark">F</span><p>正在打开项目画布</p></div>;
  if (projects.data && !project) return <Navigate to="/projects" replace />;
  if (!canvas.data || !project) return <div className="loading-screen error"><CircleAlert size={24} /><p>画布读取失败，请返回项目列表重试。</p><Link className="button secondary" to="/projects">返回项目</Link></div>;

  const latestFailedNode = latestRunDetail?.nodeRuns.find((nodeRun) => nodeRun.attempt === latestRunDetail.attempt && ['FAILED', 'BLOCKED', 'NEEDS_REVIEW'].includes(nodeRun.status));
  const latestDiagnostic = latestFailedNode?.diagnostic ?? latestRunDetail?.diagnostic;
  const latestErrorCategory = latestFailedNode?.errorCategory ?? latestRunDetail?.errorCategory;
  const saveIcon = saveStatus === 'saving' ? <LoaderCircle className="spin" size={14} /> : saveStatus === 'error' ? <CircleAlert size={14} /> : <Check size={14} />;

  return (
    <main className="canvas-shell">
      <header className="canvas-header">
        <div className="canvas-project">
          <Link className="icon-button quiet" to="/projects" aria-label="返回项目列表"><ArrowLeft size={18} /></Link>
          <Link className="canvas-mark" to="/projects">F</Link>
          <span className="header-divider" />
          <div><strong>{project.name}</strong><small>节点画布</small></div>
        </div>
        <div className="canvas-header-actions">
          <span className={`save-state ${saveStatus}`}>{saveIcon}{saveStatus === 'saving' ? '保存中' : saveStatus === 'error' ? '保存失败' : '已自动保存'}</span>
          <div className="run-history-wrap">
            <button className={`latest-run ${latestRun?.status.toLowerCase() ?? ''}`} onClick={() => setRunsOpen((value) => !value)}>
              <span />{latestRun ? runLabels[latestRun.status] ?? latestRun.status : '暂无运行'}<ChevronDown size={14} />
            </button>
            {runsOpen && <div className="run-popover">
              <header><strong>最近运行</strong><button className="icon-button quiet" onClick={() => { void runs.refetch(); void queryClient.invalidateQueries({ queryKey: ['run'] }); }} title="刷新"><RotateCcw size={14} /></button></header>
              {(runs.data ?? []).slice(0, 6).map((run) => <div className="run-popover-row" key={run.id}><span className={`run-dot ${run.status.toLowerCase()}`} /><span><strong>{runLabels[run.status] ?? run.status}</strong><small>{dayjs(run.createdAt).format('MM.DD HH:mm:ss')} / {run.mode}</small></span><code>{run.progress}%</code></div>)}
              {!runs.data?.length && <p>运行后会在这里显示状态。</p>}
              {latestDiagnostic && <div className="run-diagnostic" role="alert"><strong>{latestDiagnostic.reason}</strong><p>{latestDiagnostic.suggestion}</p><footer><code>{latestErrorCategory}</code>{latestDiagnostic.retryable && latestRun && <button type="button" onClick={() => void retryRun(latestRun.id)}>重试运行</button>}</footer></div>}
            </div>}
          </div>
          <button className="button primary run-all" onClick={() => void createRun('ALL')}><Play size={15} fill="currentColor" />运行画布</button>
        </div>
      </header>
      <div className="canvas-workbench">
        <ReactFlowProvider>
          <WorkflowCanvas
            key={projectId}
            initialGraph={canvasGraphSchema.parse(canvas.data.graph)}
            assets={assets.data ?? []}
            skills={skills.data ?? []}
            comfyUiConfigs={comfyUiConfigs.data ?? []}
            textProviderConfigs={textProviderConfigs.data ?? []}
            imageProviderConfigs={imageProviderConfigs.data ?? []}
            {...(generationDefaults.data ? { generationDefaults: generationDefaults.data } : {})}
            onOptimizeVideoPrompt={optimizeVideoPrompt}
            onGraphChange={onGraphChange}
            onUpload={uploadAssets}
            onRenameAsset={renameAsset}
            onRun={(mode, targetNodeId) => void createRun(mode, targetNodeId)}
            onToast={notify}
            runs={runtimeRuns}
          />
        </ReactFlowProvider>
      </div>
      {toast && <motion.div className="toast" role="status" initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }}>{toast}</motion.div>}
    </main>
  );
}
