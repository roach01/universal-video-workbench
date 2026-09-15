import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { RefreshCw, Terminal, Cloud } from 'lucide-react';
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
  return <section className="autodl-settings-panel">
    <div className="settings-section-heading settings-section-heading-action"><div><h2>视频服务</h2></div><p>Wan CLI、LibTV CLI 使用宿主机登录；Scail Web 使用外部 API Token。</p><button className="button" disabled={status.isFetching} onClick={() => void status.refetch()}><RefreshCw size={14} />{status.isFetching ? '检查中' : '刷新状态'}</button></div>
    {(['wan','libtv','scail'] as const).map(provider => { const item = status.data?.find(s => s.provider === provider); return <article className="comfy-config-card autodl-config-card video-integration-card" key={provider}><span className="comfy-server-icon">{provider === 'scail' ? <Cloud size={18} /> : <Terminal size={18} />}</span><div><h3>{{ wan: 'Wan CLI', libtv: 'LibTV CLI', scail: 'Scail Web' }[provider]} <small className={item?.available ? 'status-ready' : 'muted'}>{item?.available ? '可用' : status.isFetching ? '检查中' : '未就绪'}</small></h3><small>{item?.message || status.error?.message}</small>{item?.credits !== undefined && <p>可用积分：{item.credits}</p>}</div>{provider === 'scail' && <button className="button" onClick={() => { setBaseUrl(config.data?.baseUrl || 'http://127.0.0.1:8000'); setEnabled(config.data?.enabled ?? true); setToken(''); setEditing(!editing); }}>配置</button>}</article>; })}
    <p className="muted video-integration-help">宿主机启动：<code>pnpm host-cli:start</code>。登录：<code>wan auth login</code> / <code>libtv login web</code>。这些命令在运行 Docker 的电脑上执行。</p>
    {editing && <form className="inspector-fields" onSubmit={e => { e.preventDefault(); save.mutate(); }}><label className="field"><span>Scail Web 地址</span><input type="url" required value={baseUrl} onChange={e => setBaseUrl(e.target.value)} /></label><label className="field"><span>外部 API Token{config.data?.hasToken ? '（留空保留）' : ''}</span><input type="password" autoComplete="new-password" placeholder="scail_pat_…" value={token} onChange={e => setToken(e.target.value)} /></label><label><input type="checkbox" checked={enabled} onChange={e => setEnabled(e.target.checked)} />启用 Scail Web</label><div><button className="button" type="submit" disabled={save.isPending}>保存</button><button className="button" type="button" onClick={() => setEditing(false)}>取消</button></div>{save.error && <div className="form-error">{save.error.message}</div>}</form>}
  </section>;
}
