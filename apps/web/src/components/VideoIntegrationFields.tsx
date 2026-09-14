import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import type { VideoIntegrationOptions, VideoModelDetail, VideoQuote, VideoIntegrationStatus } from '@uvb/contracts';
import { apiJson } from '../lib/api';
import AppSelect from './ui/AppSelect';

const modeNames: Record<string, string> = { text2video: '文生视频', frame2video: '首尾帧', frames2video: '首尾帧', singleImage2video: '单图生视频', image2video: '多图参考', reference2video: '主体参考', omni2video: '全能参考', mixed2video: '混合参考', audio2video: '音频驱动', videoedit: '视频编辑', videoEdit2video: '视频编辑', motion_transfer: '动作迁移', character_replacement: '人物替换' };
export const integrationModel = (provider: string, options?: Partial<VideoIntegrationOptions>, legacy?: string) => options?.model || (provider === 'wan' ? 'wan3.0' : provider === 'scail' ? 'scail' : legacy === 'wan-3.0' ? 'wanx3.0' : legacy && legacy !== 'seedance-2.5' ? legacy : 'star-video2.5');

export default function VideoIntegrationFields({ provider, value, legacyModel, references = [], onChange }: {
  provider: string; value?: VideoIntegrationOptions | undefined; legacyModel?: string;
  references?: Array<{ id: string; name: string }>;
  onChange: (value: VideoIntegrationOptions) => void;
}) {
  const model = integrationModel(provider, value, legacyModel);
  const options = value ?? { model, parameters: {}, references: {} };
  const catalog = useQuery({ queryKey: ['video-models', provider], queryFn: () => apiJson<Array<{ id: string; name: string }>>(`video-integrations/${provider}/models`), staleTime: 60000, retry: false });
  const detail = useQuery({ queryKey: ['video-model', provider, model], queryFn: () => apiJson<VideoModelDetail>(`video-integrations/${provider}/model?id=${encodeURIComponent(model)}`), staleTime: 60000, retry: false });
  const status = useQuery({ queryKey: ['video-integration-status'], queryFn: () => apiJson<VideoIntegrationStatus[]>('video-integrations/status'), staleTime: 30000, retry: false });
  const defaultMode = provider === 'scail' ? 'motion_transfer' : references.length ? provider === 'wan' ? 'omni2video' : 'image2video' : 'text2video';
  const mode = options.mode || (detail.data?.modes.includes(defaultMode) ? defaultMode : detail.data?.modes[0]) || defaultMode;
  const fields = detail.data?.fields[mode] || [];
  const effective = Object.fromEntries(fields.map(f => [f.key, options.parameters[f.key] ?? f.default]).filter(([,v]) => v !== undefined));
  const [quoteKey, setQuoteKey] = useState('');
  const parametersKey = JSON.stringify({ model, mode, parameters: effective });
  useEffect(() => { const timer = window.setTimeout(() => setQuoteKey(parametersKey), 350); return () => window.clearTimeout(timer); }, [parametersKey]);
  const quote = useQuery({ queryKey: ['video-quote', provider, quoteKey], queryFn: () => apiJson<VideoQuote>(`video-integrations/${provider}/quote`, { method: 'post', json: JSON.parse(quoteKey) }), enabled: Boolean(quoteKey && detail.data), staleTime: 60000, retry: false });
  function changeParameter(key: string, next: string | number | boolean | undefined) {
    const parameters = { ...effective, [key]: next };
    onChange({ ...options, model, mode, parameters: Object.fromEntries(Object.entries(parameters).filter(([,v]) => v !== undefined)) as VideoIntegrationOptions['parameters'] });
  }
  const currentStatus = status.data?.find(s => s.provider === provider);
  return <div className="video-integration-fields">
    <div className="field"><span>模型</span><AppSelect ariaLabel="视频服务模型" value={model} onValueChange={next => onChange({ model: next, parameters: {}, references: options.references })} options={catalog.data?.map(m => ({ value: m.id, label: m.name })) || [{ value: model, label: model }]} /></div>
    <div className="field"><span>生成模式</span><AppSelect ariaLabel="视频服务模式" value={mode} onValueChange={next => onChange({ ...options, model, mode: next, parameters: {} })} options={(detail.data?.modes || [mode]).map(m => ({ value: m, label: modeNames[m] || m }))} /></div>
    <div className="video-parameter-grid">{fields.map(field => <label className="field" key={field.key}><span>{field.label}</span>{field.options
      ? <AppSelect ariaLabel={field.label} value={String(effective[field.key] ?? '')} onValueChange={next => changeParameter(field.key, field.options!.find(o => String(o.value) === next)!.value)} options={field.options.map(o => ({ value: String(o.value), label: o.label }))} />
      : field.type === 'boolean' ? <input aria-label={field.label} type="checkbox" checked={Boolean(effective[field.key])} onChange={e => changeParameter(field.key, e.target.checked)} />
        : <input aria-label={field.label} type={field.type === 'number' ? 'number' : 'text'} min={field.min} max={field.max} step={field.step} value={String(effective[field.key] ?? '')} onChange={e => changeParameter(field.key, e.target.value === '' ? undefined : field.type === 'number' ? Number(e.target.value) : e.target.value)} />}{field.description && <small className="muted">{field.description}</small>}</label>)}</div>
    {references.length > 0 && <details><summary>参考素材用途与片段</summary><small className="muted">顺序按实际上游引用；首尾帧可指定用途。Wan 视频/音频超过 15 秒时需填写片段范围。</small>{references.map(ref => {
      const current = options.references[ref.id] || { role: 'reference' as const };
      const update = (patch: Partial<typeof current>) => onChange({ ...options, model, mode, references: { ...options.references, [ref.id]: { ...current, ...patch } } });
      return <div className="field" key={ref.id}><span>{ref.name}</span><AppSelect ariaLabel={`${ref.name}引用用途`} value={current.role} onValueChange={role => update({ role: role as typeof current.role })} options={[{ value: 'reference', label: '参考素材' }, { value: 'first-frame', label: '首帧' }, { value: 'last-frame', label: '尾帧' }, { value: 'source-video', label: '驱动视频' }]} />{provider === 'wan' && <div className="video-parameter-grid"><input aria-label={`${ref.name}起始秒`} type="number" min={0} step={0.1} placeholder="起始秒（默认 0）" value={current.start ?? ''} onChange={e => update({ start: e.target.value === '' ? undefined : Number(e.target.value) })} /><input aria-label={`${ref.name}结束秒`} type="number" min={0} step={0.1} placeholder="结束秒（默认全长）" value={current.end ?? ''} onChange={e => update({ end: e.target.value === '' ? undefined : Number(e.target.value) })} /></div>}</div>;
    })}</details>}
    {provider === 'scail' && <div className="provider-note">连接一张参考图片和一个驱动视频；视频长度与画幅由驱动素材及上述参数决定。</div>}
    <div className="provider-note" aria-live="polite">{quote.isFetching ? '正在读取计价信息…' : quote.data ? <>{quote.data.amount === null ? '积分预估暂不可用。' : `${quote.data.amount} ${quote.data.unit}`} {quote.data.pricingRule} {quote.data.message}</> : quote.error?.message}</div>
    {currentStatus && <div className={`provider-note${currentStatus.available ? '' : ' error'}`}>{currentStatus.message}{currentStatus.credits !== undefined && ` · 可用 ${currentStatus.credits} 积分`}</div>}
    {(catalog.error || detail.error) && <div className="form-error">{(catalog.error || detail.error)?.message}</div>}
  </div>;
}
