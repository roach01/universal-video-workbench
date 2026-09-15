import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { CircleAlert, Cloud, Pencil, RefreshCw, Terminal, X } from 'lucide-react';
import type { VideoIntegrationStatus } from '@uvb/contracts';
import { apiJson } from '../lib/api';

type Config = { baseUrl: string; enabled: boolean; hasToken: boolean };
export default function VideoIntegrationSettings({ notify }: { notify: (message: string) => void }) {
  const client = useQueryClient();
  const status = useQuery({ queryKey: ['video-integration-status'], queryFn: () => apiJson<VideoIntegrationStatus[]>('video-integrations/status'), retry: false, staleTime: 30000 });
  const config = useQuery({ queryKey: ['scail-config'], queryFn: () => apiJson<Config>('video-integrations/scail/config') });
  const [editing, setEditing] = useState(false), [baseUrl, setBaseUrl] = useState(''), [token, setToken] = useState(''), [enabled, setEnabled] = useState(true);
  const save = useMutation({ mutationFn: () => apiJson<Config>('video-integrations/scail/config', { method: 'put', json: { baseUrl, enabled, ...(token.trim() ? { token: token.trim() } : {}) } }), onSuccess: value => {
    client.setQueryData(['scail-config'], value); void client.invalidateQueries({ queryKey: ['video-integration-status'] }); setToken(''); setEditing(false); notify('Scail Web 配置已保存');
  } });
  const openEditor = () => {
    save.reset();
    setBaseUrl(config.data?.baseUrl || 'http://127.0.0.1:8000');
    setEnabled(config.data?.enabled ?? true);
    setToken('');
    setEditing(true);
  };
  return <section className="autodl-settings-panel">
    <div className="settings-section-heading settings-section-heading-action"><div><h2>视频服务</h2></div><p>Wan CLI、LibTV CLI 使用宿主机登录；Scail Web 使用外部 API Token。</p><button className="button secondary" disabled={status.isFetching} onClick={() => void status.refetch()}><RefreshCw size={14} />{status.isFetching ? '检查中' : '刷新状态'}</button></div>
    {(['wan','libtv','scail'] as const).map(provider => { const item = status.data?.find(s => s.provider === provider); return <article className="comfy-config-card autodl-config-card video-integration-card" key={provider}><span className="comfy-server-icon">{provider === 'scail' ? <Cloud size={18} /> : <Terminal size={18} />}</span><div><h3>{{ wan: 'Wan CLI', libtv: 'LibTV CLI', scail: 'Scail Web' }[provider]} <small className={item?.available ? 'status-ready' : 'muted'}>{item?.available ? '可用' : status.isFetching ? '检查中' : '未就绪'}</small></h3><small>{item?.message || status.error?.message}</small>{item?.credits !== undefined && <p>可用积分：{item.credits}</p>}</div>{provider === 'scail' && <button className="icon-button quiet" aria-label="配置 Scail Web" title="配置 Scail Web" disabled={config.isLoading} onClick={openEditor}><Pencil size={15} /></button>}</article>; })}
    <p className="muted video-integration-help">宿主机启动：<code>pnpm host-cli:start</code>。登录：<code>wan auth login</code> / <code>libtv login web</code>。这些命令在运行 Docker 的电脑上执行。</p>
    {editing && <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="scail-config-title">
      <form className="modal text-provider-modal" onSubmit={event => { event.preventDefault(); save.mutate(); }}>
        <header><div><h2 id="scail-config-title">配置 Scail Web</h2><p>填写服务地址和外部 API Token。</p></div><button type="button" className="icon-button" onClick={() => setEditing(false)} aria-label="关闭"><X size={16} /></button></header>
        <label className="field"><span>Scail Web 地址</span><input autoFocus type="url" required value={baseUrl} onChange={event => setBaseUrl(event.target.value)} /></label>
        <label className="field"><span>外部 API Token{config.data?.hasToken ? '（留空保留）' : ''}</span><input type="password" autoComplete="new-password" placeholder="scail_pat_…" value={token} onChange={event => setToken(event.target.value)} /></label>
        <label className="provider-enabled-toggle"><input type="checkbox" checked={enabled} onChange={event => setEnabled(event.target.checked)} /><span>启用 Scail Web</span></label>
        {save.error && <div className="form-error"><CircleAlert size={14} />{save.error.message}</div>}
        <footer><button className="button secondary" type="button" onClick={() => setEditing(false)}>取消</button><button className="button primary" type="submit" disabled={save.isPending}>{save.isPending ? '保存中…' : '保存配置'}</button></footer>
      </form>
    </div>}
  </section>;
}
