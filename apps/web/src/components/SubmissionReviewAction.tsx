import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { NodeRuntimeDto, RunDetailDto } from '@uvb/contracts';
import dayjs from 'dayjs';
import { Ban, ClipboardCheck, ExternalLink, LoaderCircle } from 'lucide-react';
import { useRef, useState } from 'react';
import { apiJson } from '../lib/api';
import './submission-review.css';

type ReviewRuntime = NodeRuntimeDto;
export function submissionRunBlockedReason(runtime: ReviewRuntime | undefined): string {
  return runtime?.status === 'NEEDS_REVIEW' && runtime.errorCategory === 'AMBIGUOUS_SUBMISSION'
    ? '提交结果待确认，请在节点上放弃本次提交，或核实提交后再运行' : '';
}

export function AbandonSubmissionAction({ runtime }: { runtime: ReviewRuntime | undefined }) {
  if (!runtime?.runId || runtime.providerTaskId != null || !submissionRunBlockedReason(runtime)) return null;
  return <AbandonSubmissionButton key={`${runtime.id}:${runtime.attempt}`} runtime={runtime} runId={runtime.runId} />;
}

function AbandonSubmissionButton({ runtime, runId }: { runtime: ReviewRuntime; runId: string }) {
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState('');
  const busyRef = useRef(false);
  async function abandon() {
    if (busyRef.current || done) return;
    busyRef.current = true; setBusy(true); setError('');
    try {
      const updated = await apiJson<RunDetailDto>(`runs/${encodeURIComponent(runId)}/nodes/${encodeURIComponent(runtime.id)}/abandon-submission`, {
        method: 'post', retry: 0, json: { attempt: runtime.attempt },
      });
      setDone(true);
      queryClient.setQueryData(['run', runId], updated);
      const node = updated.nodeRuns.find(item => item.id === runtime.id && item.attempt === runtime.attempt);
      if (node) queryClient.setQueriesData<ReviewRuntime[]>({ queryKey: ['node-runtimes'] }, current => current?.map(item => item.id === node.id
        ? { ...item, status: node.status, errorCategory: node.errorCategory, errorMessage: node.errorMessage, diagnostic: node.diagnostic } : item));
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['runs'] }),
        queryClient.invalidateQueries({ queryKey: ['run', runId], exact: true }),
        queryClient.invalidateQueries({ queryKey: ['node-runtimes'] }),
      ]);
    } catch (reason) { setError(reason instanceof Error ? reason.message : '放弃提交失败，请重试。'); }
    finally { busyRef.current = false; setBusy(false); }
  }
  return <div className="submission-abandon nodrag nopan" onPointerDown={event => event.stopPropagation()} onClick={event => event.stopPropagation()}>
    <button type="button" className="button secondary" disabled={busy || done} onClick={() => void abandon()}
      title="结束本次本地记录，随后可修改并重新运行；服务商端任务可能仍在执行。">
      {busy ? <LoaderCircle className="spin" size={13} /> : <Ban size={13} />}{done ? '已放弃' : busy ? '正在放弃…' : '放弃本次提交'}
    </button>
    {error && <span className="form-error" role="alert">{error}</span>}
  </div>;
}

interface SubmissionReviewActionProps { runtime: ReviewRuntime | undefined; readOnly?: boolean }
export default function SubmissionReviewAction({ runtime, readOnly = false }: SubmissionReviewActionProps) {
  if (!runtime?.runId || runtime.providerTaskId != null) return null;
  const confirmed = runtime.status === 'FAILED' && runtime.errorCategory === 'PROVIDER_SUBMISSION_NOT_CREATED';
  if (!submissionRunBlockedReason(runtime) && !confirmed) return null;
  return <SubmissionReviewForm key={`${runtime.runId}:${runtime.id}:${runtime.attempt}`} runtime={runtime} runId={runtime.runId} readOnly={readOnly} />;
}

function SubmissionReviewForm({ runtime, runId, readOnly }: { runtime: ReviewRuntime; runId: string; readOnly: boolean }) {
  const queryClient = useQueryClient();
  const [evidence, setEvidence] = useState('');
  const [confirmedNotCreated, setConfirmedNotCreated] = useState(false);
  const [acceptRetryCost, setAcceptRetryCost] = useState(false);
  const [saved, setSaved] = useState(runtime.errorCategory === 'PROVIDER_SUBMISSION_NOT_CREATED');
  const [busy, setBusy] = useState<'save' | 'retry' | null>(null);
  const busyRef = useRef(false);
  const [error, setError] = useState('');
  const [retried, setRetried] = useState(false);
  const confirmedByRuntime = runtime.status === 'FAILED' && runtime.errorCategory === 'PROVIDER_SUBMISSION_NOT_CREATED';
  const run = useQuery({
    queryKey: ['run', runId], queryFn: () => apiJson<RunDetailDto>(`runs/${encodeURIComponent(runId)}`), enabled: saved || confirmedByRuntime, staleTime: 5_000, retry: false,
    refetchInterval: query => query.state.data && ['QUEUED', 'RUNNING', 'PAUSED'].includes(query.state.data.status) ? 2_000 : false,
  });
  const latestNode = run.data?.nodeRuns.find(node => node.id === runtime.id && node.attempt === runtime.attempt);
  const isConfirmed = saved || confirmedByRuntime || latestNode?.errorCategory === 'PROVIDER_SUBMISSION_NOT_CREATED';
  const unresolved = run.data?.nodeRuns.filter(node => node.attempt === run.data!.attempt && node.status === 'NEEDS_REVIEW' && node.errorCategory === 'AMBIGUOUS_SUBMISSION').length ?? 0;
  const needsReview = run.data?.nodeRuns.some(node => node.attempt === run.data!.attempt && node.status === 'NEEDS_REVIEW');
  const retryBlocked = readOnly ? '当前为只读模式，核实记录可以先保存。'
    : run.isError ? '运行状态读取失败，请刷新状态后重试。'
      : !run.data ? '正在读取原运行状态…'
        : run.data.attempt !== runtime.attempt ? '该运行已进入新一轮，请查看最新状态。'
          : unresolved ? `本次运行还有 ${unresolved} 项提交未核实，请先逐项核实。`
            : needsReview || run.data.status === 'NEEDS_REVIEW' ? '本次运行仍有其他待处理节点，请先完成核实或处理。'
              : !['FAILED', 'CANCELLED'].includes(run.data.status) ? '原运行仍在处理，请等待其结束后再继续。' : '';

  async function syncRun(updated: RunDetailDto) {
    queryClient.setQueryData(['run', runId], updated);
    // Both inspectors use the same durable runtime cache; save does not enqueue any work.
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['runs'] }),
      queryClient.invalidateQueries({ queryKey: ['run', runId], exact: true }),
      queryClient.invalidateQueries({ queryKey: ['node-runtimes'] }),
    ]);
  }
  async function confirm() {
    if (busyRef.current || isConfirmed) return;
    if (!confirmedNotCreated || evidence.trim().length < 10 || evidence.trim().length > 2000) {
      setError('请填写至少 10 字的核对说明，并明确确认服务商未创建任务。');
      return;
    }
    busyRef.current = true; setBusy('save'); setError('');
    try {
      const updated = await apiJson<RunDetailDto>(`runs/${encodeURIComponent(runId)}/nodes/${encodeURIComponent(runtime.id)}/confirm-not-created`, {
        method: 'post', retry: 0, json: { attempt: runtime.attempt, confirmedNotCreated: true, evidence: evidence.trim() },
      });
      setSaved(true);
      await syncRun(updated);
    } catch (reason) { setError(reason instanceof Error ? reason.message : '核实记录保存失败，请重试。'); }
    finally { busyRef.current = false; setBusy(null); }
  }
  async function retry() {
    if (busyRef.current || !isConfirmed || retryBlocked || !acceptRetryCost || retried) return;
    busyRef.current = true; setBusy('retry'); setError('');
    try {
      const updated = await apiJson<RunDetailDto>(`runs/${encodeURIComponent(runId)}/retry`, { method: 'post', retry: 0 });
      setRetried(true);
      await syncRun(updated);
    } catch (reason) { setError(reason instanceof Error ? reason.message : '继续未完成项失败，请检查后重试。'); }
    finally { busyRef.current = false; setBusy(null); }
  }
  const time = (value: string | null) => value ? dayjs(value).format('YYYY-MM-DD HH:mm:ss Z') : '未记录';
  return <section className="submission-review" aria-label="核实提交">
    <header><ClipboardCheck size={15} /><strong>核实提交</strong></header>
    <dl><div><dt>服务商</dt><dd>{runtime.provider === 'autodl' ? 'AutoDL' : runtime.provider || '未记录'}</dd></div><div><dt>开始</dt><dd>{time(runtime.startedAt)}</dd></div><div><dt>结束</dt><dd>{time(runtime.finishedAt)}</dd></div></dl>
    {!isConfirmed ? <>
      <AbandonSubmissionAction runtime={runtime} />
      <details className="submission-review-details"><summary>核对服务商记录</summary>
      <p>此次提交未得到明确结果。请核对对应时间段的服务商任务、调用日志或支持记录；没有日志本身不等于任务未创建。</p>
      {runtime.provider === 'autodl' && <a className="submission-review-log" href="https://autodl.art/large-model/call-logs" target="_blank" rel="noopener noreferrer">打开 AutoDL 调用日志<ExternalLink size={12} /></a>}
      <label className="submission-review-evidence"><span>核对说明</span><textarea rows={3} minLength={10} maxLength={2000} value={evidence} disabled={Boolean(busy)} placeholder="填写核对时间、任务或调用记录，以及确认未创建的依据（至少 10 字）" onChange={event => setEvidence(event.target.value)} /></label>
      <label className="submission-review-check"><input type="checkbox" checked={confirmedNotCreated} disabled={Boolean(busy)} onChange={event => setConfirmedNotCreated(event.target.checked)} /><span>我已核实，确认服务商未创建此次任务</span></label>
      <small>保存仅记录核实结论，不会重新提交生成。</small>
      <button type="button" className="button secondary" disabled={Boolean(busy) || !confirmedNotCreated || evidence.trim().length < 10} onClick={() => void confirm()}>{busy === 'save' ? '保存核实中…' : '保存核实结论'}</button>
      </details>
    </> : <>
      <p className="submission-review-saved" role="status">{retried ? '已继续未完成项，原有成功结果保留。' : '已保存“未创建任务”的核实结论，尚未重新提交。'}</p>
      {!retried && <div className="submission-review-retry">
        <p>继续未完成项会沿用原运行的提交参数，只补失败或缺失项，保留成功结果。此操作会再次提交，可能产生费用。</p>
        {retryBlocked && <small>{retryBlocked}</small>}
        {run.isError && <button type="button" className="button secondary" onClick={() => void run.refetch()}>刷新运行状态</button>}
        <label className="submission-review-check"><input type="checkbox" checked={acceptRetryCost} disabled={Boolean(busy) || Boolean(retryBlocked)} onChange={event => setAcceptRetryCost(event.target.checked)} /><span>我同意再次提交未完成项，可能产生费用</span></label>
        <button type="button" className="button secondary" disabled={Boolean(busy) || Boolean(retryBlocked) || !acceptRetryCost} onClick={() => void retry()}>{busy === 'retry' ? '正在继续…' : '继续未完成项'}</button>
      </div>}
    </>}
    {error && <p className="form-error" role="alert">{error}</p>}
  </section>;
}
