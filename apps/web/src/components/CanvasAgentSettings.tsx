import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { CanvasAgentBrain, CanvasAgentSettings as Settings, CodexModel, CodexProviderStatus, TextProviderConfigDto } from '@uvb/contracts';
import { Bot, LoaderCircle, Pencil, RefreshCw } from 'lucide-react';
import { useEffect, useState } from 'react';
import { apiJson, apiVoid } from '../lib/api';
import AppModal from './ui/AppModal';
import AppSelect from './ui/AppSelect';

export default function CanvasAgentSettings({ notify }: { notify: (message: string) => void }) {
  const client = useQueryClient();
  const settings = useQuery({ queryKey: ['canvas-agent-settings'], queryFn: () => apiJson<Settings>('canvas-agent/settings') });
  const codex = useQuery({ queryKey: ['agent-codex'], queryFn: () => apiJson<CodexProviderStatus>('agent-providers/codex'), retry: false, refetchInterval: query => query.state.data?.state === 'CONNECTING' ? 2_000 : false });
  // The native model catalog is available before login. Authentication gates
  // starting work, not browsing and saving the available model choices.
  const models = useQuery({ queryKey: ['agent-codex-models'], queryFn: () => apiJson<CodexModel[]>('agent-providers/codex/models'), retry: false });
  const providers = useQuery({ queryKey: ['text-provider-configs'], queryFn: () => apiJson<TextProviderConfigDto[]>('text-provider-configs') });
  const [open, setOpen] = useState(false);
  const [brain, setBrain] = useState<CanvasAgentBrain>({ provider: 'codex', modelId: '', reasoningEffort: 'high' });
  const [proxy, setProxy] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const deepseekConfigs = (providers.data ?? []).filter(config => config.kind === 'deepseek');
  const deepseek = deepseekConfigs.find(config => config.id === brain.providerConfigId) ?? deepseekConfigs[0];
  const model = models.data?.find(model => model.id === brain.modelId);
  const choices = brain.provider === 'codex' ? (models.data ?? []).map(model => ({ value: model.id, label: model.displayName })) : (deepseek?.models ?? []).map(model => ({ value: model.id, label: model.id }));
  const efforts = brain.provider === 'codex' ? model?.supportedReasoningEfforts.map(item => item.effort) ?? [] : ['low', 'high', 'max'];
  const catalogLoading = brain.provider === 'codex' ? models.isFetching : providers.isFetching;
  const catalogError = brain.provider === 'codex' ? models.error : providers.error;
  useEffect(() => {
    if (!open || brain.modelId) return;
    const preferred = models.data?.find(model => model.id === codex.data?.preferences?.modelId) ?? models.data?.find(model => model.isDefault) ?? models.data?.[0];
    if (brain.provider === 'codex' && preferred) setBrain({ provider: 'codex', modelId: preferred.id, reasoningEffort: preferred.defaultReasoningEffort });
    if (brain.provider === 'deepseek' && deepseek?.models[0]) setBrain({ provider: 'deepseek', providerConfigId: deepseek.id, modelId: deepseek.models[0].id, reasoningEffort: 'high' });
  }, [open, brain, models.data, codex.data?.preferences, deepseek]);
  useEffect(() => { if (location.hash === '#canvas-agent-settings') document.getElementById('canvas-agent-settings')?.scrollIntoView(); }, []);
  const edit = () => { setBrain(settings.data?.brain ?? { provider: 'codex', modelId: '', reasoningEffort: 'high' }); setProxy(codex.data?.proxyUrl ?? ''); setError(''); setOpen(true); };
  const act = async (work: () => Promise<void>) => {
    if (busy) return;
    setBusy(true); setError('');
    try { await work(); } catch (error) { setError(error instanceof Error ? error.message : '操作失败'); } finally { setBusy(false); }
  };
  const saveProxy = async () => {
    const value = proxy.trim() || null;
    if (value !== (codex.data?.proxyUrl ?? null)) {
      await apiJson('agent-providers/codex/proxy', { method: 'put', json: { proxyUrl: value } });
      await codex.refetch();
      await client.invalidateQueries({ queryKey: ['agent-codex-models'] });
    }
  };
  const valid = choices.some(choice => choice.value === brain.modelId) && efforts.includes(brain.reasoningEffort);
  const saved = settings.data?.brain;
  const accountState = codex.data?.state === 'CONNECTED' ? '已登录' : codex.data?.state === 'CONNECTING' ? '等待授权' : codex.data?.state === 'ERROR' ? '连接失败' : codex.isLoading ? '正在检查' : '未登录';
  return <section id="canvas-agent-settings" className="agent-settings-section">
    <div className="settings-section-heading settings-section-heading-action"><div><span className="eyebrow">CANVAS AGENT</span><h2>画布智能体</h2></div><p>配置供应商、模型和推理强度，新会话使用这里的设置。</p><button type="button" className="button primary" onClick={edit}><Pencil size={15} />配置智能体</button></div>
    <div className="comfy-config-list"><article className="comfy-config-card agent-settings-card"><span className="comfy-server-icon"><Bot size={19} /></span><div><h3>{saved ? (saved.provider === 'codex' ? 'Codex' : 'DeepSeek') : '尚未选择模型'}</h3><small>{saved ? saved.modelId + ' · ' + saved.reasoningEffort : '选择用于理解任务和修改画布的模型'}</small><small>Codex · {accountState}</small></div><button type="button" className="icon-button quiet" aria-label="编辑智能体配置" onClick={edit}><Pencil size={15} /></button></article></div>
    {settings.error && <p className="form-error" role="alert">{settings.error.message}<button type="button" className="button secondary" onClick={() => void settings.refetch()}>重试</button></p>}
    {open && <AppModal title="配置画布智能体" description="已有会话保持原模型，新会话使用保存后的配置。" onClose={() => setOpen(false)} closeDisabled={busy} onSubmit={event => { event.preventDefault(); void act(async () => {
      await saveProxy();
      const saved = await apiJson<Settings>('canvas-agent/settings', { method: 'put', json: { brain } });
      client.setQueryData(['canvas-agent-settings'], saved); setOpen(false); notify('智能体配置已保存');
    }); }} footer={<><button type="button" className="button secondary" disabled={busy} onClick={() => setOpen(false)}>取消</button><button type="submit" className="button primary" disabled={busy || !valid}>{busy ? '保存中…' : '保存配置'}</button></>}>
      <div className="agent-settings-fields">
        <label className="field"><span>供应商</span><AppSelect ariaLabel="智能体供应商" value={brain.provider} options={[{ value: 'codex', label: 'Codex' }, { value: 'deepseek', label: 'DeepSeek' }]} onValueChange={provider => setBrain({ provider: provider as CanvasAgentBrain['provider'], modelId: '', reasoningEffort: 'high', ...(provider === 'deepseek' && deepseek ? { providerConfigId: deepseek.id } : {}) })} /></label>
        {brain.provider === 'deepseek' && deepseekConfigs.length > 1 && <label className="field"><span>DeepSeek 服务</span><AppSelect ariaLabel="DeepSeek 服务" value={brain.providerConfigId ?? ''} options={deepseekConfigs.map(config => ({ value: config.id, label: config.name }))} onValueChange={providerConfigId => setBrain({ ...brain, providerConfigId, modelId: '' })} /></label>}
        <label className="field"><span>模型</span><AppSelect ariaLabel="智能体模型" value={brain.modelId} options={choices} placeholder={catalogLoading ? '正在加载模型…' : '选择模型'} disabled={!choices.length} onValueChange={modelId => setBrain({ ...brain, modelId, reasoningEffort: brain.provider === 'codex' ? models.data?.find(model => model.id === modelId)?.defaultReasoningEffort ?? 'high' : 'high' })} /></label>
        <label className="field"><span>推理强度</span><AppSelect ariaLabel="智能体推理强度" value={brain.reasoningEffort} options={efforts.map(effort => ({ value: effort, label: effort }))} disabled={!efforts.length} onValueChange={reasoningEffort => setBrain({ ...brain, reasoningEffort })} /></label>
      </div>
      <div className="agent-settings-catalog"><span>{catalogLoading ? '正在加载模型列表' : catalogError ? '模型列表加载失败：' + catalogError.message : !choices.length ? brain.provider === 'deepseek' ? '请先在文字服务中配置 DeepSeek 并刷新模型。' : '未返回可用模型，请刷新重试。' : '可用模型 ' + choices.length + ' 个'}</span><button type="button" className="button secondary" disabled={catalogLoading} onClick={() => void (brain.provider === 'codex' ? models.refetch() : providers.refetch())}>{catalogLoading ? <LoaderCircle className="spin" size={13} /> : <RefreshCw size={13} />}刷新模型</button></div>
      <div className="canvas-agent-account"><h3>Codex 账号 · {accountState}</h3>{codex.data?.account && <p>{codex.data.account.email ?? '已登录'} · {codex.data.account.plan}</p>}
        {codex.data?.state === 'DISCONNECTED' && <p>可以先选择模型；开始 Codex 任务前需要完成设备码登录。</p>}
        {(codex.error || codex.data?.issue) && <p className="form-error" role="alert">{codex.error?.message ?? codex.data?.issue}</p>}
        <label className="field"><span>Agent 代理（可选）</span><input value={proxy} onChange={event => setProxy(event.target.value)} placeholder="http://host.docker.internal:7890" /><small>Codex 和 DeepSeek 共用，留空使用直连。</small></label>
        {codex.data?.login?.verificationUrl && <div className="canvas-agent-device"><a href={codex.data.login.verificationUrl} target="_blank" rel="noreferrer">打开授权页面</a><code>{codex.data.login.userCode}</code><small>在授权页面输入设备码，完成后会自动更新状态。</small></div>}
        <div className="canvas-agent-account-actions">
          {codex.data?.state !== 'CONNECTED' && codex.data?.state !== 'CONNECTING' && <button type="button" className="button secondary" disabled={busy} onClick={() => void act(async () => { await saveProxy(); await apiJson('agent-providers/codex', { method: 'post' }); await codex.refetch(); })}>设备码登录</button>}
          {codex.data?.login && <button type="button" className="button secondary" disabled={busy} onClick={() => void act(async () => { await apiVoid('agent-providers/codex/connect/' + codex.data!.login!.id + '/cancel', { method: 'post' }); await codex.refetch(); })}>取消授权</button>}
          {codex.data?.state === 'CONNECTED' && <button type="button" className="button secondary" disabled={busy} onClick={() => void act(async () => { await apiVoid('agent-providers/codex', { method: 'delete' }); await codex.refetch(); })}>退出 Codex</button>}
          <button type="button" className="button secondary" disabled={busy || codex.isFetching} onClick={() => void codex.refetch()}>刷新登录状态</button>
        </div>
      </div>
      {error && <p className="form-error" role="alert">{error}</p>}
    </AppModal>}
  </section>;
}
