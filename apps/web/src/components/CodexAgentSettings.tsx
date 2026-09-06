import { useMutation, useQuery, useQueryClient, type Query } from '@tanstack/react-query';
import type { AgentProxyInput, CodexModel, CodexProviderPreferencesInput, CodexProviderStatus } from '@uvb/contracts';
import { Bot, CircleAlert, ExternalLink, Link2, LogOut, RefreshCw, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { apiJson, apiVoid } from '../lib/api';
import AppSelect from './ui/AppSelect';

export default function CodexAgentSettings({ notify }: { notify: (message: string) => void }) {
  const queryClient = useQueryClient();
  const [modelId, setModelId] = useState('');
  const [reasoningEffort, setReasoningEffort] = useState('');
  const [proxyUrl, setProxyUrl] = useState('');
  const [proxyDirty, setProxyDirty] = useState(false);
  const status = useQuery({
    queryKey: ['agent-provider', 'codex'],
    queryFn: () => apiJson<CodexProviderStatus>('agent-providers/codex'),
    refetchInterval: (query: Query<CodexProviderStatus>) => query.state.data?.state === 'CONNECTING' ? 2_000 : false,
    retry: false,
  });
  const models = useQuery({
    queryKey: ['agent-provider', 'codex', 'models'],
    queryFn: () => apiJson<CodexModel[]>('agent-providers/codex/models'),
    enabled: status.data?.state === 'CONNECTED',
    retry: false,
  });

  useEffect(() => {
    const selected = status.data?.preferences;
    const fallback = models.data?.find((model) => model.isDefault) ?? models.data?.[0];
    const nextModel = models.data?.find((model) => model.id === selected?.modelId) ?? fallback;
    if (!nextModel) return;
    setModelId(nextModel.id);
    setReasoningEffort(selected?.modelId === nextModel.id ? selected.reasoningEffort : nextModel.defaultReasoningEffort);
  }, [models.data, status.data?.preferences]);
  useEffect(() => { if (!proxyDirty) setProxyUrl(status.data?.proxyUrl ?? ''); }, [proxyDirty, status.data?.proxyUrl]);

  const connect = useMutation({
    mutationFn: async () => {
      if (proxyDirty) {
        await apiJson<AgentProxyInput>('agent-providers/codex/proxy', { method: 'put', json: { proxyUrl: proxyUrl.trim() || null } });
      }
      return apiJson<CodexProviderStatus>('agent-providers/codex', { method: 'post' });
    },
    onSuccess: (next) => {
      setProxyDirty(false);
      setProxyUrl(next.proxyUrl ?? '');
      queryClient.setQueryData(['agent-provider', 'codex'], next);
      if (next.login?.method === 'browser' && next.login.authUrl) window.open(next.login.authUrl, '_blank', 'noopener,noreferrer');
      notify(next.login?.method === 'browser' ? '已打开 ChatGPT 授权页' : '请使用设备码完成 ChatGPT 授权');
    },
  });
  const cancel = useMutation({
    mutationFn: (loginId: string) => apiVoid(`agent-providers/codex/connect/${loginId}/cancel`, { method: 'post' }),
    onSuccess: async () => { await status.refetch(); notify('已取消 Codex 授权'); },
  });
  const disconnect = useMutation({
    mutationFn: () => apiVoid('agent-providers/codex', { method: 'delete' }),
    onSuccess: async () => {
      queryClient.removeQueries({ queryKey: ['agent-provider', 'codex', 'models'] });
      await status.refetch();
      notify('Codex 已断开');
    },
  });
  const save = useMutation({
    mutationFn: (input: CodexProviderPreferencesInput) => apiJson<CodexProviderPreferencesInput>('agent-providers/codex/preferences', { method: 'put', json: input }),
    onSuccess: async () => { await status.refetch(); notify('Codex 模型偏好已保存'); },
  });
  const saveProxy = useMutation({
    mutationFn: (input: AgentProxyInput) => apiJson<AgentProxyInput>('agent-providers/codex/proxy', { method: 'put', json: input }),
    onSuccess: async (next) => {
      setProxyDirty(false);
      setProxyUrl(next.proxyUrl ?? '');
      queryClient.setQueryData<CodexProviderStatus | undefined>(['agent-provider', 'codex'], (current) => current ? { ...current, proxyUrl: next.proxyUrl } : current);
      notify(next.proxyUrl ? 'Agent 代理已保存' : '已切换为直连');
    },
  });

  const selectedModel = models.data?.find((model) => model.id === modelId);
  const login = status.data?.login;
  const issue = connect.error?.message ?? cancel.error?.message ?? disconnect.error?.message ?? save.error?.message ?? saveProxy.error?.message ?? status.data?.issue ?? status.error?.message ?? models.error?.message;
  const hasProxyInput = Boolean(proxyUrl.trim());
  const connectLabel = proxyDirty
    ? hasProxyInput ? '保存代理并连接 Codex' : '切换直连并连接 Codex'
    : '连接 Codex';

  return <section className="codex-agent-settings">
    <div className="settings-section-heading">
      <div><span className="eyebrow">CANVAS AGENT</span><h2>Codex 编排 Agent</h2></div>
      <p>ChatGPT：Agent 代理可选；留空即直连。连接 Codex 完成设备码授权。DeepSeek：无需 Codex 授权，直接在下方<a href="#text-provider-settings">生文模型</a>添加 API Key。</p>
    </div>
    <article className={`codex-agent-card state-${status.data?.state?.toLowerCase() ?? 'loading'}`}>
      <span className="comfy-server-icon"><Bot size={20} /></span>
      <div className="codex-agent-copy">
        <h3>{status.data?.state === 'CONNECTED' ? status.data.account?.email ?? 'ChatGPT 已连接' : status.data?.state === 'CONNECTING' ? '等待 ChatGPT 授权' : 'Codex app-server'}</h3>
        <small>{status.data?.state === 'CONNECTED' ? `套餐：${status.data.account?.plan ?? '未知'}` : '只向 Director 暴露受限画布工具；不会运行节点。'}</small>
      </div>
      <div className="codex-agent-actions">
        {(status.data?.state === 'DISCONNECTED' || status.data?.state === 'ERROR') && <button className="button primary" aria-label={connectLabel} disabled={connect.isPending} onClick={() => connect.mutate()}><Link2 size={14} />{connect.isPending ? '连接中…' : connectLabel}</button>}
        {status.data?.state === 'CONNECTED' && <button className="button secondary" disabled={disconnect.isPending} onClick={() => disconnect.mutate()}><LogOut size={14} />断开</button>}
        {status.data?.state === 'CONNECTING' && login && <button className="icon-button quiet" aria-label="取消 Codex 授权" disabled={cancel.isPending} onClick={() => cancel.mutate(login.id)}><X size={15} /></button>}
      </div>
      {login && <div className="codex-login-flow">
        {login.method === 'device-code' ? <>
          <span>设备码</span><strong>{login.userCode}</strong>
          {login.verificationUrl && <a className="button secondary" href={login.verificationUrl} target="_blank" rel="noreferrer"><ExternalLink size={13} />打开授权页</a>}
        </> : login.authUrl ? <a className="button secondary" href={login.authUrl} target="_blank" rel="noreferrer"><ExternalLink size={13} />继续浏览器授权</a> : null}
      </div>}
      <div className="codex-proxy-settings">
        <label className="field"><span>Agent 代理地址</span><input aria-label="Agent 代理地址" value={proxyUrl} onChange={(event) => { setProxyDirty(true); setProxyUrl(event.target.value); }} placeholder="http://127.0.0.1:7890" /></label>
        <p>留空即直连。仅在网络需要时填写代理；Docker 会把 localhost 或 127.0.0.1 映射为 <code>host.docker.internal</code>，宿主机代理必须开启“允许局域网”或监听非回环地址。</p>
        <button className="button secondary" disabled={saveProxy.isPending} onClick={() => saveProxy.mutate({ proxyUrl: proxyUrl.trim() || null })}>{saveProxy.isPending ? '保存中…' : hasProxyInput ? '保存代理' : '使用直连'}</button>
      </div>
      {status.data?.state === 'CONNECTED' && <button className="button secondary" disabled={models.isFetching} onClick={() => void models.refetch()}><RefreshCw size={13} />{models.isFetching ? '正在刷新模型…' : '刷新模型列表'}</button>}
      {status.data?.state === 'CONNECTED' && selectedModel && <div className="codex-preferences">
        <label className="field"><span>模型</span><AppSelect ariaLabel="Codex 模型" value={modelId} onValueChange={(value) => {
          setModelId(value);
          const model = models.data?.find((item) => item.id === value);
          if (model) setReasoningEffort(model.defaultReasoningEffort);
        }} options={(models.data ?? []).map((model) => ({ value: model.id, label: model.displayName, description: model.isDefault ? '默认' : model.description }))} /></label>
        <label className="field"><span>推理强度</span><AppSelect ariaLabel="Codex 推理强度" value={reasoningEffort} onValueChange={setReasoningEffort} options={selectedModel.supportedReasoningEfforts.map((effort) => ({ value: effort.effort, label: effort.effort, description: effort.description }))} /></label>
        <button className="button primary" disabled={!modelId || !reasoningEffort || save.isPending} onClick={() => save.mutate({ modelId, reasoningEffort })}>{save.isPending ? '保存中…' : '保存偏好'}</button>
      </div>}
      {issue && <div className="form-error codex-agent-error"><CircleAlert size={14} />{issue}</div>}
    </article>
  </section>;
}
