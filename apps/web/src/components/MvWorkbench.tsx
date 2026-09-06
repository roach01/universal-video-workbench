import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Check, Download, Play, Search, Upload, X } from 'lucide-react';
import { canvasNodeSchema, mvShotSchema, parseH3Sections, type CanvasGraph, type CanvasNode, type NodeRuntimeDto, type CandidateProvenanceDto } from '@uvb/contracts';
import type { MediaAsset } from '../types';
import { apiJson } from '../lib/api';
import AudioRangeEditor from './AudioRangeEditor';
import MvCandidatePlayer from './MvCandidatePlayer';
import { mvCoverage } from '../lib/mv-coverage';
import { mvDeliveryProgress } from '../lib/mv-delivery-progress';
import './mv-delivery.css';
import { productionRunDisabledReason } from '../lib/production-run-readiness';

type Shot = Extract<CanvasNode, { type: 'generate.video' }>;
export default function MvWorkbench({ initialGraph, assets, runtimes, canvasId, projectId, onAssetsChanged, readOnly, onChange, onRun, onSave, onUpload, onToast, directorPanel, onReview }: {
  initialGraph: CanvasGraph; assets: MediaAsset[]; runtimes: NodeRuntimeDto[]; canvasId: string; projectId: string; onAssetsChanged: () => void; readOnly: boolean;
  onChange: (graph: CanvasGraph) => void; onRun: (id: string) => void; onSave: () => Promise<unknown>;
  onUpload: (files: File[]) => Promise<MediaAsset[]>; onToast: (message: string) => void; directorPanel: ReactNode;
  onReview?: (nodeId: string, assetId: string, status: 'selected' | 'accepted' | 'rejected', note: string) => Promise<void>;
}) {
  const [graph, setGraph] = useState(initialGraph);
  const [selectedId, setSelectedId] = useState('');
  const [musicQuery, setMusicQuery] = useState('');
  const [musicResults, setMusicResults] = useState<Array<{ id: string; title: string; artist: string; durationMs: number }>>([]);
  const [musicBusy, setMusicBusy] = useState(false);
  const [showMusic, setShowMusic] = useState(false);
  const [showDirector, setShowDirector] = useState(false);
  const [busy, setBusy] = useState(false);
  const [exportUrl, setExportUrl] = useState('');
  const [exporting, setExporting] = useState(false);
  const [reviewNote, setReviewNote] = useState('');
  const [previewChoice, setPreviewChoice] = useState<{ nodeId: string; assetId: string } | null>(null);
  const [provenance, setProvenance] = useState<CandidateProvenanceDto | null>(null);
  const [provenanceError, setProvenanceError] = useState('');
  const player = useRef<HTMLVideoElement>(null);
  const masterPlayer = useRef<HTMLAudioElement>(null);
  const [timelinePlaying, setTimelinePlaying] = useState(false);
  useEffect(() => { setGraph(initialGraph); }, [initialGraph]);
  const shots = graph.nodes.filter((node): node is Shot => node.type === 'generate.video' && node.config.productionRole !== 'camera.preview').sort((a, b) => (a.config.editMapping?.timelineStartMs ?? 0) - (b.config.editMapping?.timelineStartMs ?? 0));
  const selected = shots.find((node) => node.id === selectedId) ?? shots[0];
  const productionBlockedReason = selected ? productionRunDisabledReason(selected.type, selected.config) : '';
  useEffect(() => { setReviewNote(selected?.mediaReview?.note ?? ''); }, [selected?.id, selected?.mediaReview?.note]);
  const referenceIds = new Set(graph.edges.filter((edge) => edge.target === selected?.id).map((edge) => edge.source));
  const references = graph.nodes.filter((node) => referenceIds.has(node.id) && (node.type === 'generate.image' || node.type === 'asset.reference'));
  const runtime = runtimes.find((item) => item.nodeId === selected?.id);
  const latestSnapshot = runtime?.input as { providerPrompt?: string; prompt?: string; generationInputSnapshot?: { providerPrompt: string; inputHash: string; promptAudit: { passed: boolean; errors: string[]; warnings: string[] }; audioSlice?: unknown; mediaAssetIds?: unknown } } | null;
  const runtimeCandidates = runtime?.artifacts.filter((artifact) => artifact.kind === 'VIDEO' && artifact.assetId) ?? [];
  const candidates = [...runtimeCandidates, ...(selected?.resultSnapshot?.artifacts ?? []).filter((artifact) => artifact.kind === 'VIDEO' && artifact.assetId)];
  const output = runtime?.output as { assetIds?: string[] } | null;
  const savedOutput = selected?.resultSnapshot?.output as { assetIds?: string[] } | null;
  const candidateIds = [...new Set([...(runtime?.candidateAssetIds ?? []), ...candidates.map((item) => item.assetId!), ...(output?.assetIds ?? []), ...(savedOutput?.assetIds ?? []), ...(selected?.selectedOutputAssetId ? [selected.selectedOutputAssetId] : [])])];
  const previewId = (previewChoice && previewChoice.nodeId === selected?.id && candidateIds.includes(previewChoice.assetId) ? previewChoice.assetId : undefined) ?? selected?.selectedOutputAssetId ?? candidateIds[0];
  const previewUrl = assets.find((asset) => asset.id === previewId)?.url ?? runtimeCandidates.find((item) => item.assetId === previewId)?.url;
  const candidateProvenance = provenance?.assetId === previewId ? provenance : null;
  const snapshot = previewId ? { generationInputSnapshot: candidateProvenance?.generationInputSnapshot } : latestSnapshot;
  useEffect(() => {
    let cancelled = false;
    setProvenance(null); setProvenanceError('');
    if (previewId) void apiJson<CandidateProvenanceDto>(`runs/candidates/${encodeURIComponent(previewId)}/provenance`)
      .then((result) => { if (!cancelled) setProvenance(result); })
      .catch(() => { if (!cancelled) setProvenanceError('候选提交记录暂时不可用，无法核对原曲切片'); });
    return () => { cancelled = true; };
  }, [previewId]);
  function stopTimeline() { masterPlayer.current?.pause(); player.current?.pause(); setTimelinePlaying(false); }
  function selectShot(id: string) { stopTimeline(); setSelectedId(id); }
  const master = graph.nodes.find((node) => node.id === 'mv-master-audio' || (node.type === 'asset.reference' && node.config.mediaRole === 'master-audio'));
  const masterId = master?.type === 'asset.reference' ? master.config.assetIds[0] : shots.find((node) => node.config.audioSlice)?.config.audioSlice?.assetId;
  const masterAsset = assets.find((asset) => asset.id === masterId);
  const totalMs = Math.max(1, ...shots.map((node) => node.config.editMapping?.timelineEndMs ?? 0));
  const coverage = mvCoverage(shots);
  const delivery = mvDeliveryProgress(graph, runtimes, Boolean(masterId));
  const plannedDuration = shots.reduce((sum, shot) => sum + (shot.config.editMapping ? shot.config.editMapping.timelineEndMs - shot.config.editMapping.timelineStartMs : 0), 0);
  const performanceDuration = shots.filter(shot => shot.config.mv?.mode === 'performance').reduce((sum, shot) => sum + (shot.config.editMapping ? shot.config.editMapping.timelineEndMs - shot.config.editMapping.timelineStartMs : 0), 0);
  const performancePercent = plannedDuration ? Math.round(performanceDuration / plannedDuration * 100) : 0;
  useEffect(() => {
    if (!timelinePlaying) return;
    let frame = 0;
    const tick = () => {
      const audio = masterPlayer.current;
      if (!audio || audio.paused) { setTimelinePlaying(false); player.current?.pause(); return; }
      const timeMs = audio.currentTime * 1000;
      const shot = shots.find((item) => item.config.editMapping && timeMs >= item.config.editMapping.timelineStartMs && timeMs < item.config.editMapping.timelineEndMs);
      if (shot) {
        if (shot.id !== selected?.id) setSelectedId(shot.id);
        else if (player.current && player.current.readyState >= 1) {
          const expected = (shot.config.editMapping!.sourceStartMs + timeMs - shot.config.editMapping!.timelineStartMs) / 1000;
          player.current.muted = true;
          player.current.playbackRate = audio.playbackRate;
          if (Math.abs(player.current.currentTime - expected) > 0.1) player.current.currentTime = expected;
          if (player.current.paused) void player.current.play().catch(() => { audio.pause(); });
        }
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [timelinePlaying, shots, selected?.id]);
  async function toggleTimeline() {
    if (!masterPlayer.current) { onToast(masterId ? '原曲已关联，预览暂不可用' : '请先导入原曲'); return; }
    if (timelinePlaying) { stopTimeline(); return; }
    if (shots.some((shot) => !shot.selectedOutputAssetId || !shot.config.editMapping)) { onToast('预览剪辑前，请为每个镜头选择候选并设置时间范围'); return; }
    try { await masterPlayer.current.play(); setTimelinePlaying(true); } catch { onToast('原曲播放失败'); }
  }
  function commit(next: CanvasGraph) { setGraph(next); onChange(next); }
  function chooseReference(node: CanvasNode, assetId: string) {
    if (readOnly) return;
    commit({ ...graph, nodes: graph.nodes.map((item) => item.id === node.id ? { ...item, selectedOutputAssetId: assetId || undefined, mediaReview: undefined } : item.id === selected?.id ? { ...item, mediaReview: undefined } : item) });
  }
  function update(patch: Partial<Shot>, invalidate = true) {
    if (!selected || readOnly) return;
    const parsed = canvasNodeSchema.safeParse({ ...selected, ...patch, ...(invalidate ? { mediaReview: undefined } : {}) });
    if (!parsed.success) { onToast(parsed.error.issues[0]?.message ?? '分镜配置无效'); return; }
    const next = parsed.data;
    commit({ ...graph, nodes: graph.nodes.map((node) => node.id === selected.id ? next : node) });
  }
  async function review(assetId: string, status: 'selected' | 'accepted' | 'rejected') {
    if (!selected || !assetId) return;
    if (!onReview) { update({ selectedOutputAssetId: assetId, ...(status === 'selected' ? {} : { mediaReview: { assetId, status, findings: [], note: reviewNote, reviewedAt: new Date().toISOString() } }) }, status === 'selected'); return; }
    setBusy(true);
    try { await onReview(selected.id, assetId, status, reviewNote); onToast(status === 'selected' ? '已选择候选' : '已保存初审'); }
    catch (error) { onToast(error instanceof Error ? error.message : '初审保存失败'); }
    finally { setBusy(false); }
  }
  async function upload(files: File[]) {
    try { const uploaded = await onUpload(files); const audio = uploaded.find((asset) => asset.kind === 'audio'); if (!audio) return;
      const node = canvasNodeSchema.parse({ id: 'mv-master-audio', type: 'asset.reference', name: `原曲 · ${audio.name}`, position: { x: 0, y: -240 }, config: { assetIds: [audio.id] } });
      commit({ ...graph, nodes: [...graph.nodes.filter((item) => item.id !== node.id), node] });
    } catch (error) { onToast(error instanceof Error ? error.message : '上传失败'); }
  }
  async function searchMusic() {
    if (!musicQuery.trim()) return;
    setMusicBusy(true);
    try { setMusicResults(await apiJson(`media/music/search?q=${encodeURIComponent(musicQuery)}`)); }
    catch (error) { onToast(error instanceof Error ? error.message : '检索失败'); } finally { setMusicBusy(false); }
  }
  async function importMusic(song: { id: string; title: string; durationMs: number }) {
    setMusicBusy(true);
    try {
      const result = await apiJson<{ assetId: string }>('media/music/import', { method: 'post', json: { projectId, songId: song.id, title: song.title, durationMs: song.durationMs }, timeout: 120000, retry: 0 });
      const node = canvasNodeSchema.parse({ id: 'mv-master-audio', type: 'asset.reference', name: `原曲 · ${song.title}`, position: { x: 0, y: -240 }, config: { assetIds: [result.assetId] } });
      commit({ ...graph, nodes: [...graph.nodes.filter((item) => item.id !== node.id), node] });
      onAssetsChanged(); setShowMusic(false); onToast('已下载并测量原曲，请试听核对版本');
    } catch (error) { onToast(error instanceof Error ? error.message : '导入失败'); } finally { setMusicBusy(false); }
  }
  async function exportMv() {
    if (!masterId) { onToast('请先导入完整原曲'); return; }
    if (!delivery.readyToExport) { onToast(delivery.next.message); return; }
    setExporting(true);
    try { await onSave(); const result = await apiJson<{ url: string }>(`media/canvases/${canvasId}/export`, { method: 'post', json: { audioAssetId: masterId }, timeout: 900_000, retry: 0 }); setExportUrl(result.url); onAssetsChanged(); }
    catch (error) { onToast(error instanceof Error ? error.message : '导出失败'); } finally { setExporting(false); }
  }
  return <section className="mv-workbench">
    <header className="mv-toolbar"><strong>MV 工作台</strong><span title={coverage.gaps.length ? `尚缺 ${coverage.gaps.map((gap) => `${(gap.startMs / 1000).toFixed(1)}–${(gap.endMs / 1000).toFixed(1)} 秒`).join("、")}` : "完整导出时仍会核对素材、审片版本及原曲"}>{shots.length} 个镜头 · 规划 {(coverage.totalMs / 1000).toFixed(1)} 秒 · 已审片 {(coverage.coveredMs / 1000).toFixed(1)} 秒{plannedDuration > 0 && ` · 对口型 ${performancePercent}% / 剧情 ${100 - performancePercent}%`}</span><button className="button secondary" onClick={() => setShowDirector((value) => !value)}>MV 导演</button><button className="button secondary" onClick={() => setShowMusic((value) => !value)}><Search size={13} />找原曲</button><label className="button secondary"><Upload size={13} />导入原曲<input hidden type="file" accept="audio/*" disabled={readOnly} onChange={(event) => void upload(Array.from(event.target.files ?? []))} /></label><button className="button secondary" title={delivery.readyToExport ? undefined : delivery.next.message} disabled={busy || exporting || readOnly || !delivery.readyToExport} onClick={() => void exportMv()}><Download size={13} />{exporting ? '正在合成…' : '导出完整 MV'}</button>{exportUrl && <a className="button secondary" href={exportUrl} download>下载成片</a>}</header>
    <div className="mv-delivery-progress" aria-label="成片进度">
      <ol><li>分镜 <b>{delivery.total}</b></li><li>已有候选 <b>{delivery.generated}/{delivery.total}</b></li><li>初审通过 <b>{delivery.reviewed}/{delivery.total}</b></li><li>{exporting ? '合成中' : exportUrl ? '本次已导出' : '待合成'}</li></ol>
      <span role="status">{exportUrl ? '本次导出已完成，可下载成片' : delivery.next.message}</span>
      {!exportUrl && !delivery.readyToExport && <button className="button ghost" onClick={() => { if (delivery.next.nodeId) selectShot(delivery.next.nodeId); else if (!masterId) setShowMusic(true); else setShowDirector(true); }}>{delivery.next.action}</button>}
    </div>
    {showMusic && <section className="mv-music-search"><form onSubmit={(event) => { event.preventDefault(); void searchMusic(); }}><input aria-label="曲名和歌手" placeholder="曲名 + 歌手" value={musicQuery} onChange={(event) => setMusicQuery(event.target.value)} /><button className="button secondary" disabled={musicBusy}>检索</button></form>{musicResults.map((song) => <div key={song.id}><span>{song.title} · {song.artist} · {(song.durationMs / 1000).toFixed(1)} 秒</span><button className="button secondary" disabled={musicBusy || readOnly} onClick={() => void importMusic(song)}>获取原曲</button></div>)}<small>获取时检查真实文件和时长；不可下载的版本请使用本地原曲。</small></section>}
    {showDirector && <div className="mv-director-panel">{directorPanel}</div>}
    <div className="mv-main"><div className="mv-shot-list"><table><thead><tr><th>镜头</th><th>歌曲区间</th><th>剧情与信息</th><th>状态</th></tr></thead><tbody>{shots.map((node, i) => <tr key={node.id} className={node.id === selected?.id ? 'selected' : ''} onClick={() => { selectShot(node.id); setReviewNote(node.mediaReview?.note ?? ''); }}><td><button>{String(i + 1).padStart(2, '0')} {node.name}</button><small>{node.config.mv?.mode === 'performance' ? (node.config.mv.performanceMode === 'generated-vocal' ? '演唱' : '对口型') : '剧情'} · {node.config.mv?.storyTime ?? '待规划'}</small></td><td>{node.config.editMapping ? `${(node.config.editMapping.timelineStartMs / 1000).toFixed(2)}–${(node.config.editMapping.timelineEndMs / 1000).toFixed(2)}` : '未设置'}</td><td>{node.config.mv?.event || node.productionContext?.purpose || '待补充'}<small>{node.config.mv?.audienceInformation}</small></td><td>{node.config.productionReadiness && node.config.productionReadiness.status !== 'READY' ? ({ PLANNED: '等待摄影', AWAITING_PROMPT: '等待提示词', AWAITING_REFERENCE: '等待参考', NEEDS_REPAIR: '需要修订' }[node.config.productionReadiness.status]) : node.disabled ? '待编译 / 已停用' : node.mediaReview?.status === 'accepted' ? '已采纳' : node.mediaReview?.status === 'rejected' ? '待修复' : runtimes.find((item) => item.nodeId === node.id)?.status ?? '未生成'}</td></tr>)}</tbody></table>{!shots.length && <div className="mv-empty">导入原曲后，由 MV 导演规划剧情、人物与分镜。<button className="button secondary" onClick={() => setShowDirector((value) => !value)}>打开 MV 导演</button></div>}</div>
    <aside className="mv-preview">{selected ? <>
      <header><strong>{selected.name}</strong><button className="button secondary" title={readOnly ? '导演正在制作，请先停止当前任务' : productionBlockedReason || undefined} disabled={busy || readOnly || selected.disabled || Boolean(productionBlockedReason)} onClick={() => { if (!readOnly && !productionBlockedReason) onRun(selected.id); }}><Play size={13} />生成此镜头</button></header>
      {previewUrl ? <MvCandidatePlayer key={previewId} url={previewUrl} playerRef={player} requiresOriginalAudio={selected.config.mv?.mode === 'performance'} audioPreview={candidateProvenance?.audioPreview ?? null} timelinePlaying={timelinePlaying} onManualPlay={() => { masterPlayer.current?.pause(); setTimelinePlaying(false); }} /> : <div className="mv-empty">{previewId ? '已保存候选，预览暂不可用' : '生成后在这里审片'}</div>}
      {previewId && <small>{candidateProvenance?.audioPreview ? `原曲同步预览 · ${(candidateProvenance.audioPreview.sourceStartMs / 1000).toFixed(2)}–${(candidateProvenance.audioPreview.sourceEndMs / 1000).toFixed(2)} 秒 · 使用此候选提交时的切片` : provenanceError || candidateProvenance?.audioUnavailableReason || '正在读取候选提交记录…'}</small>}
      {candidateIds.length > 1 && <label className="field"><span>查看候选</span><select value={previewId ?? ''} onChange={(event) => { stopTimeline(); setPreviewChoice({ nodeId: selected.id, assetId: event.target.value }); }}>{candidateIds.map((id, i) => <option key={id} value={id}>候选 {i + 1}</option>)}</select></label>}
      {candidateProvenance && <small>格式{(candidateProvenance.generationInputSnapshot?.promptAudit as { passed?: boolean } | undefined)?.passed ? '通过' : '未确认'} · 已生成 · {selected.mediaReview?.assetId === previewId && selected.mediaReview?.status === 'accepted' ? '用户初审通过' : '待用户初审'}</small>}
      {references.length > 0 && <details><summary>本镜参考</summary><div className="mv-reference-list">{references.map((node) => {
        const sourceRun = runtimes.find((item) => item.nodeId === node.id);
        const artifacts = [...(sourceRun?.artifacts ?? []), ...(node.resultSnapshot?.artifacts ?? [])].filter(item => item.kind === 'IMAGE' && item.assetId);
        const ids = [...new Set([...(sourceRun?.candidateAssetIds ?? []), ...(node.type === 'asset.reference' ? node.config.assetIds : []), ...artifacts.map(item => item.assetId!), ...((sourceRun?.output as { assetIds?: string[] } | null)?.assetIds ?? []), ...(node.selectedOutputAssetId ? [node.selectedOutputAssetId] : [])])].filter(id => !assets.some(asset => asset.id === id && asset.kind !== 'image'));
        const chosenId = node.selectedOutputAssetId ?? ids[0];
        const chosen = assets.find(asset => asset.id === chosenId);
        const runtimeImage = sourceRun?.artifacts.find(item => item.assetId === chosenId && item.kind === 'IMAGE');
        const url = chosen?.url ?? runtimeImage?.url;
        const frame = node.type === 'asset.reference' ? node.config.videoFrame : undefined;
        const sourceName = frame ? graph.nodes.find(item => item.id === frame.sourceNodeId)?.name ?? '来源视频' : undefined;
        return <div className="mv-reference" key={node.id}>{url && <img src={url} alt={node.name} />}<span>{node.name}
          {frame && <small>{sourceName} · {frame.selection.position === 'last' ? '尾帧' : frame.selection.position === 'first' ? '首帧' : '指定帧'}</small>}
          {ids.length > 0 ? <select aria-label={`${node.name}参考候选`} disabled={readOnly || ids.length < 2} value={chosenId ?? ''} onChange={event => chooseReference(node, event.target.value)}>{ids.map((id, i) => <option key={id} value={id}>{assets.find(asset => asset.id === id)?.name ?? `候选 ${i + 1}`}</option>)}</select>
            : <small>{sourceRun?.errorMessage || (frame ? '等待来源视频就绪，生成时自动提取' : '等待参考图生成')}</small>}
          {chosenId && !url && <small>参考已保留，预览暂不可用</small>}
        </span></div>;

      })}</div></details>}
      {candidateIds.length > 0 && <label className="field"><span>采纳候选</span><select value={selected.selectedOutputAssetId ?? ''} disabled={busy || (readOnly && !onReview)} onChange={(event) => void review(event.target.value, 'selected')}><option value="">尚未采纳</option>{candidateIds.map((id, i) => <option key={id} value={id}>候选 {i + 1}</option>)}</select></label>}
      {runtime?.errorMessage && <p role="alert" className="form-error">{runtime.errorMessage}</p>}
      <details open><summary>剧情与时间</summary><label className="field"><span>镜头作用</span><select disabled={readOnly} value={selected.config.mv?.mode ?? 'story'} onChange={(event) => update({ config: { ...selected.config, mv: mvShotSchema.parse({ ...selected.config.mv, takeId: selected.config.mv?.takeId ?? selected.id, mode: event.target.value }) } })}><option value="story">剧情</option><option value="performance">对口型表演</option><option value="insert">空镜 / 插入镜头</option></select></label>
      {(['event', 'audienceInformation', 'startState', 'endState'] as const).map((field) => <label className="field" key={field}><span>{{ event: '发生的事件', audienceInformation: '观众获得的信息', startState: '开始状态', endState: '结束状态' }[field]}</span><textarea disabled={readOnly} value={selected.config.mv?.[field] ?? ''} onChange={(event) => update({ config: { ...selected.config, mv: mvShotSchema.parse({ ...selected.config.mv, takeId: selected.config.mv?.takeId ?? selected.id, [field]: event.target.value }) } })} /></label>)}
      <div className="mv-range-fields">{(['timelineStartMs', 'timelineEndMs', 'sourceStartMs', 'sourceEndMs'] as const).map((field) => <label key={field}>{{ timelineStartMs: '成片开始秒', timelineEndMs: '成片结束秒', sourceStartMs: '素材开始秒', sourceEndMs: '素材结束秒' }[field]}<input type="number" step="0.001" min="0" disabled={readOnly} value={(selected.config.editMapping?.[field] ?? 0) / 1000} onChange={(event) => update({ config: { ...selected.config, editMapping: { timelineStartMs: 0, timelineEndMs: selected.config.durationSeconds * 1000, sourceStartMs: 0, sourceEndMs: selected.config.durationSeconds * 1000, ...selected.config.editMapping, [field]: Math.round(Number(event.target.value) * 1000) } } })} /></label>)}</div></details>
      <AudioRangeEditor assets={assets} value={selected.config.audioSlice} durationSeconds={selected.config.durationSeconds} disabled={readOnly} onChange={(audioSlice) => update({ config: { ...selected.config, audioSlice, ...(audioSlice ? { autoDlModel: 'minimax_h3_image_audio_to_video_v2_15s' as const } : {}) } })} />
      <details><summary>提示词与生成设置</summary><label className="field"><span>H3 创作提示词</span><textarea disabled={readOnly} value={selected.config.content?.template ?? selected.config.prompt} onChange={(event) => update({ config: { ...selected.config, prompt: event.target.value, productionCompilation: undefined, ...(selected.config.content ? { content: { ...selected.config.content, template: event.target.value, html: '' } } : {}) } })} /></label><div className="mv-range-fields"><label>生成母片秒数<input type="number" min="5" max="15" step="1" disabled={readOnly} value={selected.config.durationSeconds} onChange={(event) => update({ config: { ...selected.config, durationSeconds: Number(event.target.value) } })} /></label><label>分辨率<select disabled={readOnly} value={selected.config.resolution} onChange={(event) => update({ config: { ...selected.config, resolution: event.target.value as '768p' } })}><option value="768p">768p</option></select></label></div><label className="mv-enable"><input type="checkbox" checked={!selected.disabled} disabled={readOnly} onChange={(event) => {
        if (event.target.checked && !parseH3Sections(selected.config.content?.template ?? selected.config.prompt)) { onToast('先填写完整六段 H3 提示词，再启用生成'); return; }
        update({ disabled: !event.target.checked });
      }} />启用本镜生成</label><small>实际提交前还会校验引用、音频与最终提示词。</small></details>
      <details><summary>最终提交输入</summary>{snapshot?.generationInputSnapshot ? <><small>{String(snapshot.generationInputSnapshot.inputHash ?? '')}</small><pre>{String(snapshot.generationInputSnapshot.providerPrompt ?? '')}</pre><pre>{JSON.stringify({ audioSlice: snapshot.generationInputSnapshot.audioSlice, references: snapshot.generationInputSnapshot.mediaAssetIds, audit: snapshot.generationInputSnapshot.promptAudit }, null, 2)}</pre></> : <p>尚无冻结提交。节点中的创作提示词仍可编辑。</p>}</details>
      <label className="field"><span>审片记录（含问题时间码）</span><textarea value={reviewNote} onChange={(event) => setReviewNote(event.target.value)} /></label><div className="mv-review-actions"><button className="button secondary" disabled={busy || (readOnly && !onReview) || !previewId || (selected.config.mv?.mode === 'performance' && !candidateProvenance?.audioPreview)} onClick={() => void review(previewId!, 'accepted')}><Check size={13} />审片通过</button><button className="button secondary" disabled={busy || (readOnly && !onReview) || !previewId} onClick={() => void review(previewId!, 'rejected')}><X size={13} />需修复</button></div>
    </> : null}</aside></div>
    <footer className="mv-timeline"><span>{masterId ? masterAsset?.name ?? master?.name ?? '已关联原曲' : '尚未导入原曲'}{masterId && !masterAsset?.url && <small> · 预览暂不可用</small>}</span>{masterAsset?.url && <audio ref={masterPlayer} controls src={masterAsset.url} />}<button className="button secondary" disabled={!masterAsset?.url || !shots.length} onClick={() => void toggleTimeline()}>{timelinePlaying ? '暂停剪辑预览' : '预览剪辑'}</button><div className="mv-timeline-shots">{shots.map((node) => <button key={node.id} title={node.name} className={node.config.mv?.mode === 'performance' ? 'performance' : ''} style={{ width: `${((node.config.editMapping ? node.config.editMapping.timelineEndMs - node.config.editMapping.timelineStartMs : node.config.durationSeconds * 1000) / totalMs) * 100}%` }} onClick={() => selectShot(node.id)}>{node.config.mv?.takeId ?? node.name}</button>)}</div></footer>
  </section>;
}
