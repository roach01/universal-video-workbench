import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AUTO_DL_MODEL_CAPABILITIES, autoDlConfigSchema, type AutoDlConfigDto } from '@uvb/contracts';
import { CircleAlert, Cloud, ExternalLink, KeyRound, Pencil, Trash2, X } from 'lucide-react';
import { useState } from 'react';
import { apiJson, apiVoid } from '../lib/api';

export default function AutoDlSettings({ notify }: { notify: (message: string) => void }) {
  const queryClient = useQueryClient();
  const config = useQuery({ queryKey: ['autodl-config'], queryFn: async () => {
    const value = await apiJson<unknown>('autodl-config');
    const parsed = autoDlConfigSchema.nullable().safeParse(value);
    return parsed.success ? parsed.data : null;
  } });
  const [editing, setEditing] = useState(false);
  const [apiToken, setApiToken] = useState('');
  const [enabled, setEnabled] = useState(true);
  const [deleting, setDeleting] = useState(false);

  const openEditor = () => {
    setApiToken('');
    setEnabled(config.data?.enabled ?? true);
    setEditing(true);
  };
  const save = useMutation({
    mutationFn: () => apiJson<AutoDlConfigDto>('autodl-config', {
      method: 'put', json: { ...(apiToken.trim() ? { apiToken: apiToken.trim() } : {}), enabled },
    }),
    onSuccess: (value) => {
      queryClient.setQueryData(['autodl-config'], value);
      setEditing(false);
      notify('AutoDL 配置已保存');
    },
  });
  const test = useMutation({
    mutationFn: () => apiJson<{ ok: true; message: string }>('autodl-config/test', {
      method: 'post', json: apiToken.trim() ? { apiToken: apiToken.trim() } : {},
    }),
    onSuccess: (result) => notify(result.message),
  });
  const remove = useMutation({
    mutationFn: () => apiVoid('autodl-config', { method: 'delete' }),
    onSuccess: () => {
      queryClient.setQueryData(['autodl-config'], null);
      setDeleting(false);
      notify('AutoDL 配置已删除');
    },
  });
  const actionError = save.error || test.error;
  const canUseSavedToken = Boolean(config.data);

  return <section className="autodl-settings-panel">
    <div className="settings-section-heading settings-section-heading-action">
      <div><span className="eyebrow">VIDEO PROVIDER</span><h2>AutoDL</h2></div>
      <p>官方托管的 MiniMax H3 工作流；只开放已核对的三个视频模型。</p>
      <button className="button primary" onClick={openEditor}>{config.data ? <Pencil size={15} /> : <KeyRound size={15} />}{config.data ? '编辑 AutoDL' : '配置 AutoDL'}</button>
    </div>
    {config.data ? <article className="comfy-config-card autodl-config-card">
      <span className="comfy-server-icon"><Cloud size={19} /></span>
      <div>
        <h3>AutoDL <small className={config.data.enabled ? 'status-ready' : 'muted'}>{config.data.enabled ? '已启用' : '已停用'}</small></h3>
        <code>{config.data.apiTokenHint}</code>
        {config.data.tokenCount && config.data.tokenCount > 1 ? (
          <small className="muted" style={{ marginLeft: '8px' }}>
            （共 {config.data.tokenCount} 个 Token，并发负载均衡）
          </small>
        ) : null}
        <div className="workflow-template-capacities">{config.data.models.map((model) => <span key={model}>{AUTO_DL_MODEL_CAPABILITIES[model].label}</span>)}</div>
      </div>
      <button className="icon-button quiet" aria-label="编辑 AutoDL" onClick={openEditor}><Pencil size={15} /></button>
      <button className="icon-button quiet danger" aria-label="删除 AutoDL" onClick={() => setDeleting(true)}><Trash2 size={15} /></button>
    </article> : !config.isLoading && <div className="portal-empty settings-empty"><Cloud size={30} /><strong>尚未配置 AutoDL</strong><p>添加 ComfyUI 分组 Token 后，视频节点即可选择三个 H3 工作流。</p></div>}
    {config.error && <div className="form-error"><CircleAlert size={14} />{config.error.message}</div>}

    {editing && <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="autodl-config-title">
      <div className="modal comfy-config-modal autodl-config-modal">
        <header><div><h2 id="autodl-config-title">{config.data ? '编辑 AutoDL' : '配置 AutoDL'}</h2><p>Token 在 AutoDL 令牌管理中创建，分组必须选择 ComfyUI。支持配置多个 Token 并发负载均衡。</p></div><button type="button" className="icon-button" onClick={() => setEditing(false)} aria-label="关闭"><X size={16} /></button></header>
        <div className="settings-form-grid">
          <label className="field">
            <span>AutoDL Token（支持多个，换行分隔）</span>
            <textarea
              autoFocus
              rows={4}
              aria-label="AutoDL Token"
              value={apiToken}
              onChange={(event) => setApiToken(event.target.value)}
              placeholder={config.data ? `留空则继续使用已保存的 ${config.data.tokenCount ?? 1} 个 Token (${config.data.apiTokenHint})` : '粘贴 ComfyUI 分组 Token，支持一行一个配置多个 Token 实现负载均衡'}
            />
          </label>
          <div className="provider-note" style={{ marginTop: '-4px' }}>
            💡 支持配置多个 Token（一行一个），并发生成任务将自动进行负载均衡调用，大幅提升视频生成速度。
          </div>
          <label className="toggle-field"><input type="checkbox" aria-label="启用 AutoDL" checked={enabled} onChange={(event) => setEnabled(event.target.checked)} /><span>启用 AutoDL 视频生成</span></label>
          <div className="provider-note">支持：{Object.values(AUTO_DL_MODEL_CAPABILITIES).map((model) => model.label).join('、')}。<a href="https://autodl.art/docs/comfyui_api/" target="_blank" rel="noreferrer">查看官方 API 文档 <ExternalLink size={12} /></a></div>
        </div>
        {actionError && <div className="form-error"><CircleAlert size={14} />{actionError.message}</div>}
        <footer>
          <button type="button" className="button secondary" onClick={() => test.mutate()} disabled={test.isPending || (!canUseSavedToken && !apiToken.trim())}>{test.isPending ? '测试中…' : '测试连接'}</button>
          <button type="button" className="button secondary" onClick={() => setEditing(false)}>取消</button>
          <button type="button" className="button primary" onClick={() => save.mutate()} disabled={save.isPending || (!canUseSavedToken && !apiToken.trim())}>{save.isPending ? '保存中…' : '保存配置'}</button>
        </footer>
      </div>
    </div>}

    {deleting && <div className="modal-backdrop" role="dialog" aria-modal="true"><div className="modal confirm-dialog"><span className="danger-mark"><Trash2 size={18} /></span><h2>删除 AutoDL 配置？</h2><p>已有节点会保留模型选择，但再次运行前必须重新配置 Token。</p>{remove.error && <div className="form-error">{remove.error.message}</div>}<footer><button className="button secondary" onClick={() => setDeleting(false)}>取消</button><button className="button danger-button" disabled={remove.isPending} onClick={() => remove.mutate()}>{remove.isPending ? '删除中…' : '删除配置'}</button></footer></div></div>}
  </section>;
}
