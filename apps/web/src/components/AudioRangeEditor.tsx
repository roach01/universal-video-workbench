import { useQuery } from '@tanstack/react-query';
import { useRef } from 'react';
import type { AudioSliceSpec } from '@uvb/contracts';
import type { MediaAsset } from '../types';
import { apiJson } from '../lib/api';

export default function AudioRangeEditor({ assets, value, durationSeconds, onChange, disabled = false }: {
  assets: MediaAsset[]; value?: AudioSliceSpec | undefined; durationSeconds: number; onChange: (value: AudioSliceSpec | undefined) => void; disabled?: boolean;
}) {
  const player = useRef<HTMLAudioElement>(null);
  const source = assets.find((asset) => asset.id === value?.assetId);
  const probe = useQuery({ queryKey: ['media-probe', value?.assetId], queryFn: () => apiJson<{ durationMs: number; sourceHash: string; peaks: number[] }>(`media/${value!.assetId}/probe`), enabled: Boolean(value?.assetId), staleTime: Infinity, retry: false });
  function start(valueSeconds: number) { if (!value) return; onChange({ ...value, startMs: Math.round(valueSeconds * 1000), endMs: Math.round((valueSeconds + durationSeconds) * 1000), ...(probe.data ? { sourceHash: probe.data.sourceHash } : {}) }); }
  return <section className="mv-audio-range">
    <label className="field"><span>原曲音频参考</span><select aria-label="原曲音频参考" disabled={disabled} value={value?.assetId ?? ''} onChange={(event) => onChange(event.target.value ? { assetId: event.target.value, startMs: 0, endMs: durationSeconds * 1000 } : undefined)}><option value="">不使用音频参考</option>{assets.filter((asset) => asset.kind === 'audio' && !asset.name.startsWith('audio-slice-')).map((asset) => <option key={asset.id} value={asset.id}>{asset.name}</option>)}</select></label>
    {value && <>
      <div className="mv-range-fields"><label>开始（秒）<input aria-label="音频开始秒" type="number" min="0" step="0.001" disabled={disabled} value={value.startMs / 1000} onChange={(event) => start(Number(event.target.value))} /></label><label>结束（秒）<input aria-label="音频结束秒" type="number" min="0" step="0.001" disabled={disabled} value={value.endMs / 1000} onChange={(event) => onChange({ ...value, endMs: Math.round(Number(event.target.value) * 1000) })} /></label></div>
      {probe.data && <><svg className="mv-waveform" viewBox="0 0 1200 64" preserveAspectRatio="none" aria-label="原曲实际波形"><path d={probe.data.peaks.map((peak, i) => `M${i * 1200 / probe.data!.peaks.length},${32 - peak * 30}v${Math.max(1, peak * 60)}`).join(' ')} /><rect x={value.startMs / probe.data.durationMs * 1200} width={(value.endMs - value.startMs) / probe.data.durationMs * 1200} y="0" height="64" /></svg><input aria-label="音频选区位置" type="range" min="0" max={Math.max(0, (probe.data.durationMs / 1000) - durationSeconds)} step="0.01" value={value.startMs / 1000} disabled={disabled} onChange={(event) => start(Number(event.target.value))} /><small>原曲实测 {(probe.data.durationMs / 1000).toFixed(3)} 秒 · 选区须覆盖 {durationSeconds} 秒生成母片</small></>}
      {source?.url && <audio ref={player} controls src={source.url} onPlay={() => { if (player.current && (player.current.currentTime < value.startMs / 1000 || player.current.currentTime >= value.endMs / 1000)) player.current.currentTime = value.startMs / 1000; }} onTimeUpdate={() => { if (player.current && player.current.currentTime >= value.endMs / 1000) player.current.currentTime = value.startMs / 1000; }} />}
      {probe.error && <p role="alert">{probe.error.message}</p>}
      {(value.endMs - value.startMs !== durationSeconds * 1000 || (probe.data && value.endMs > probe.data.durationMs)) && <p className="form-error">选区长度必须等于生成时长，且不能超过原曲末尾。</p>}
    </>}
  </section>;
}
