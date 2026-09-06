import { ArrowLeft, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { ProductionArtifactV1, ReviewReport } from '@uvb/contracts';
import { apiJson } from '../lib/api';
import { ProductionArtifactContent } from './ProductionArtifactViewer';

export function productionShotRows(artifacts: ProductionArtifactV1[]) {
  const latest = new Map<string, ProductionArtifactV1>();
  for (const artifact of artifacts) {
    const key = artifact.kind === 'EDIT_PLAN' ? 'edit' : artifact.kind === 'SHOT_PLAN' ? artifact.content.shotId : null;
    if (key && (!latest.has(key) || latest.get(key)!.artifactVersion < artifact.artifactVersion)) latest.set(key, artifact);
  }
  const edit = latest.get('edit');
  const slots = edit?.kind === 'EDIT_PLAN' ? edit.content.shots.map(shot => ({ id: shot.shotId, range: shot.range, purpose: shot.entryReason }))
    : [...latest.values()].flatMap(artifact => artifact.kind === 'SHOT_PLAN' ? [{ id: artifact.content.shotId, range: artifact.content.editRange, purpose: artifact.content.narrativePurpose }] : []).sort((a, b) => a.range.startMs - b.range.startMs);
  return slots.map(slot => ({ ...slot, artifact: latest.get(slot.id) }));
}

const statusLabel = (artifact?: ProductionArtifactV1, verdict?: string) => !artifact ? '待编写'
  : artifact.status === 'INVALIDATED' ? '待复核 · 原稿保留'
    : artifact.status === 'DRAFT' ? '草稿' : verdict === 'PASS' ? '文本评审通过' : '已登记 · 待评审';
const seconds = (ms: number) => `${Number((ms / 1000).toFixed(3))}s`;

export default function ProductionShotLibrary({ sessionId, reviewVerdicts, onClose }: { sessionId: string; reviewVerdicts: Record<string, string | undefined>; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [artifacts, setArtifacts] = useState<ProductionArtifactV1[] | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [loadedVerdicts, setLoadedVerdicts] = useState<Record<string, string>>({});
  useEffect(() => { const element = dialog.current!; element.showModal(); return () => element.close(); }, []);
  useEffect(() => {
    const controller = new AbortController();
    setError('');
    void Promise.all([
      apiJson<ProductionArtifactV1[]>(`agent-sessions/${encodeURIComponent(sessionId)}/artifacts`, { signal: controller.signal }),
      apiJson<ReviewReport[]>(`agent-sessions/${encodeURIComponent(sessionId)}/reviews`, { signal: controller.signal }),
    ])
      .then(([result, reviews]) => {
        if (controller.signal.aborted) return;
        setArtifacts(result);
        setLoadedVerdicts(Object.fromEntries(reviews.filter(review => result.some(artifact => artifact.id === review.targetArtifactId && artifact.contentHash === review.targetContentHash)).sort((a, b) => a.createdAt.localeCompare(b.createdAt)).map(review => [review.targetArtifactId, review.verdict])));
      })
      .catch(reason => { if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : '分镜读取失败'); });
    return () => controller.abort();
  }, [sessionId, attempt]);
  const rows = productionShotRows(artifacts ?? []);
  const written = rows.filter(row => row.artifact).length;
  const stale = rows.filter(row => row.artifact?.status === 'INVALIDATED').length;
  const selected = artifacts?.find(artifact => artifact.id === selectedId);
  const verdicts = { ...reviewVerdicts, ...loadedVerdicts };
  return createPortal(<dialog ref={dialog} className="production-artifact-dialog" aria-labelledby="production-shot-library-title" onCancel={event => { event.preventDefault(); onClose(); }} onClick={event => { if (event.target === event.currentTarget) onClose(); }}>
    <div className="production-artifact-sheet"><header><div>
      {selected && <button className="production-shot-back" type="button" onClick={() => setSelectedId(null)}><ArrowLeft size={14} />剧本总览</button>}
      <h2 id="production-shot-library-title">{selected?.kind === 'SHOT_PLAN' ? `${selected.content.shotId} · 分镜原稿` : selected?.kind === 'STORY' ? '剧本正文' : selected?.kind === 'EDIT_PLAN' ? '节奏与剪辑' : selected?.kind === 'ASSET_BIBLE' ? '连续性与资产设计' : 'MV 剧本详情'}</h2>
      <small>{selected ? `v${selected.artifactVersion} · ${statusLabel(selected, verdicts[selected.id])}` : artifacts ? `${written} / ${rows.length} 镜已有原稿 · ${stale} 镜待复核` : '正在读取分镜'}</small>
    </div><button type="button" className="icon-button" aria-label="关闭全部分镜" onClick={onClose}><X size={17} /></button></header>
    <div className="production-artifact-body">
      {error ? <div role="alert"><p>{error}</p><button className="button secondary" onClick={() => setAttempt(value => value + 1)}>重新加载</button></div> : !artifacts ? <p role="status">加载中…</p> : selected ? <><ProductionArtifactContent artifact={selected} /><details className="production-artifact-raw"><summary>完整结构化原文</summary><pre>{JSON.stringify(selected, null, 2)}</pre></details></> : <>
        <div className="production-script-documents">{(['STORY', 'EDIT_PLAN', 'ASSET_BIBLE'] as const).map(kind => {
          const artifact = [...artifacts].filter(item => item.kind === kind).sort((a, b) => b.artifactVersion - a.artifactVersion)[0];
          return artifact ? <button type="button" key={kind} onClick={() => setSelectedId(artifact.id)}>{kind === 'STORY' ? '剧本正文' : kind === 'EDIT_PLAN' ? '节奏与剪辑' : '连续性与资产设计'} · v{artifact.artifactVersion}</button> : null;
        })}</div>
        <p className="production-artifact-note">每个生成视频母片至少 5 秒。成片可取用其中一段，取用时长与生成时长分别列出；未规划母片仅标注下限。文字评审不等于视频审片。</p>
        <table className="production-shot-table"><thead><tr><th>视频段</th><th>生成母片</th><th>成片区间</th><th>成片取用</th><th>叙事目的</th><th>当前状态</th></tr></thead><tbody>{rows.map(row => <tr key={row.id}>
          <td>{row.artifact ? <button type="button" aria-label={`查看 ${row.id} 分镜`} onClick={() => setSelectedId(row.artifact!.id)}>{row.id}</button> : row.id}</td>
          <td>{row.artifact?.kind === 'SHOT_PLAN' ? seconds(row.artifact.content.generationDurationMs) : '≥5s · 待规划'}</td>
          <td>{seconds(row.range.startMs)}–{seconds(row.range.endMs)}</td>
          <td>{seconds(row.range.endMs - row.range.startMs)}</td>
          <td>{row.artifact?.kind === 'SHOT_PLAN' ? row.artifact.content.narrativePurpose : row.purpose}</td>
          <td>{statusLabel(row.artifact, row.artifact && verdicts[row.artifact.id])}</td>
        </tr>)}</tbody></table>
        {!rows.length && <p>尚无剪辑槽位或分镜原稿。</p>}
      </>}
    </div></div>
  </dialog>, document.body);
}
