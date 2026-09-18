import {
  createTextProviderConfigInputSchema,
  updateMediaNamingModelPreferenceInputSchema,
  updateTextProviderConfigInputSchema,
  type MediaNamingModelPreference,
  type TextProviderConfigDto,
  type TextProviderKind,
} from '@uvb/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bot, CircleAlert, Pencil, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { apiJson, apiVoid } from '../lib/api';
import AppSelect from './ui/AppSelect';
import AppModal from './ui/AppModal';

interface TextProviderForm {
  kind: TextProviderKind;
  name: string;
  baseUrl: string;
  apiKey: string;
  manualModels: string;
  visionModelIds: string[];
  audioModelIds: string[];
}

const emptyForm: TextProviderForm = {
  kind: 'deepseek',
  name: '',
  baseUrl: 'https://api.openai.com/v1',
  apiKey: '',
  manualModels: '',
  visionModelIds: [],
  audioModelIds: [],
};

const parseManualModels = (value: string) => [...new Set(value.split(/[\n,]/).map((model) => model.trim()).filter(Boolean))];

export default function TextProviderSettings({ notify }: { notify: (message: string) => void }) {
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState<TextProviderConfigDto | null | undefined>(undefined);
  const [deleting, setDeleting] = useState<TextProviderConfigDto | null>(null);
  const [form, setForm] = useState<TextProviderForm>(emptyForm);
  const [namingProviderId, setNamingProviderId] = useState('automatic');
  const [namingModelId, setNamingModelId] = useState('automatic');
  const configs = useQuery({ queryKey: ['text-provider-configs'], queryFn: () => apiJson<TextProviderConfigDto[]>('text-provider-configs') });
  const namingPreference = useQuery({
    queryKey: ['media-naming-model-preference'],
    queryFn: () => apiJson<MediaNamingModelPreference>('text-provider-configs/media-naming-preference'),
  });
  const configList = Array.isArray(configs.data) ? configs.data : [];
  const hasDeepSeek = configList.some((config) => config.kind === 'deepseek');
  const selectedNamingConfig = configList.find((config) => config.id === namingProviderId);

  useEffect(() => {
    if (editing === undefined) return;
    setForm(editing ? {
      kind: editing.kind,
      name: editing.kind === 'deepseek' ? '' : editing.name,
      baseUrl: editing.baseUrl,
      apiKey: '',
      manualModels: editing.models.filter((model) => model.source === 'manual').map((model) => model.id).join('\n'),
      visionModelIds: editing.models.filter((model) => model.supportsVision).map((model) => model.id),
      audioModelIds: editing.models.filter((model) => model.supportsAudio).map((model) => model.id),
    } : { ...emptyForm, kind: hasDeepSeek ? 'openai-compatible' : 'deepseek' });
  }, [editing, hasDeepSeek]);

  useEffect(() => {
    if (!namingPreference.data) return;
    setNamingProviderId(namingPreference.data.textProviderConfigId ?? 'automatic');
    setNamingModelId(namingPreference.data.textModelId ?? 'automatic');
  }, [namingPreference.data]);

  const save = useMutation({
    mutationFn: async () => {
      const manualModelIds = parseManualModels(form.manualModels);
      if (editing) {
        const input = updateTextProviderConfigInputSchema.parse(form.kind === 'deepseek'
          ? { kind: 'deepseek', visionModelIds: form.visionModelIds, audioModelIds: form.audioModelIds, ...(form.apiKey.trim() ? { apiKey: form.apiKey } : {}) }
          : { kind: 'openai-compatible', name: form.name, baseUrl: form.baseUrl, manualModelIds, visionModelIds: form.visionModelIds, audioModelIds: form.audioModelIds, ...(form.apiKey.trim() ? { apiKey: form.apiKey } : {}) });
        return apiJson<TextProviderConfigDto>(`text-provider-configs/${editing.id}`, { method: 'patch', json: input });
      }
      const input = createTextProviderConfigInputSchema.parse(form.kind === 'deepseek'
        ? { kind: 'deepseek', apiKey: form.apiKey, visionModelIds: [] }
        : { kind: 'openai-compatible', name: form.name, baseUrl: form.baseUrl, apiKey: form.apiKey, manualModelIds, visionModelIds: [] });
      return apiJson<TextProviderConfigDto>('text-provider-configs', { method: 'post', json: input });
    },
    onSuccess: async (saved) => {
      await queryClient.invalidateQueries({ queryKey: ['text-provider-configs'] });
      await queryClient.invalidateQueries({ queryKey: ['media-naming-model-preference'] });
      await queryClient.invalidateQueries({ queryKey: ['generation-defaults'] });
      if (!editing) {
        setEditing(saved);
        notify('模型已获取，请逐个确认图片和音频输入能力');
        return;
      }
      notify('生文配置已更新');
      setEditing(undefined);
    },
  });
  const refresh = useMutation({
    mutationFn: (configId: string) => apiJson<TextProviderConfigDto>(`text-provider-configs/${configId}/refresh-models`, { method: 'post' }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['text-provider-configs'] });
      await queryClient.invalidateQueries({ queryKey: ['media-naming-model-preference'] });
      await queryClient.invalidateQueries({ queryKey: ['generation-defaults'] });
      notify('模型列表已刷新');
    },
  });
  const remove = useMutation({
    mutationFn: (configId: string) => apiVoid(`text-provider-configs/${configId}`, { method: 'delete' }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['text-provider-configs'] });
      await queryClient.invalidateQueries({ queryKey: ['media-naming-model-preference'] });
      await queryClient.invalidateQueries({ queryKey: ['generation-defaults'] });
      notify('生文配置及凭据已删除');
      setDeleting(null);
    },
  });
  const saveNamingPreference = useMutation({
    mutationFn: () => {
      const input = updateMediaNamingModelPreferenceInputSchema.parse(namingProviderId === 'automatic'
        ? { textProviderConfigId: null, textModelId: null }
        : { textProviderConfigId: namingProviderId, textModelId: namingModelId === 'automatic' ? null : namingModelId });
      return apiJson<MediaNamingModelPreference>('text-provider-configs/media-naming-preference', { method: 'put', json: input });
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['media-naming-model-preference'] });
      notify('自动命名模型已保存');
    },
  });
  const savedNamingProviderId = namingPreference.data?.textProviderConfigId ?? 'automatic';
  const savedNamingModelId = namingPreference.data?.textModelId ?? 'automatic';
  const namingSelectionInvalid = namingProviderId !== 'automatic' && (!selectedNamingConfig || namingModelId === 'automatic');
  const namingSelectionChanged = namingProviderId !== savedNamingProviderId || namingModelId !== savedNamingModelId;

  return <>
    <div id="text-provider-settings" className="settings-section-heading settings-section-heading-action"><div><span className="eyebrow">TEXT PROVIDER</span><h2>生文模型</h2></div><p>按用户保存供应商与模型；API Key 加密存储，不会写入画布和运行快照。</p><button className="button primary" onClick={() => setEditing(null)}><Plus size={16} />新增生文模型</button></div>
    <div className="media-naming-preference">
      <div className="media-naming-preference-copy"><span className="comfy-server-icon"><Bot size={19} /></span><div><strong>自动命名小模型</strong><p>图片或视频生成成功后，用最终提示词生成简短名称；默认自动选择并优先 Flash 模型。</p></div></div>
      <div className="media-naming-preference-fields">
        <label className="field"><span>供应商</span><AppSelect ariaLabel="自动命名供应商" value={namingProviderId} disabled={configs.isLoading || namingPreference.isLoading} onValueChange={(value) => {
          setNamingProviderId(value);
          setNamingModelId(value === 'automatic' ? 'automatic' : configList.find((config) => config.id === value)?.models[0]?.id ?? 'automatic');
        }} options={[{ value: 'automatic', label: '自动选择', description: '优先使用 Flash 模型' }, ...configList.map((config) => ({ value: config.id, label: config.name, description: `${config.models.length} 个模型`, disabled: !config.models.length }))]} /></label>
        <label className="field"><span>模型</span><AppSelect ariaLabel="自动命名模型" value={namingModelId} disabled={!selectedNamingConfig} onValueChange={setNamingModelId} options={[{ value: 'automatic', label: selectedNamingConfig ? '请选择模型' : '跟随自动选择' }, ...(selectedNamingConfig?.models.map((model) => ({ value: model.id, label: model.id, description: model.source === 'manual' ? '手动添加' : '已发现' })) ?? [])]} /></label>
        <button className="button secondary" disabled={!namingPreference.data || namingSelectionInvalid || !namingSelectionChanged || saveNamingPreference.isPending} onClick={() => saveNamingPreference.mutate()}>{saveNamingPreference.isPending ? '保存中…' : '保存'}</button>
      </div>
      {(namingPreference.error || saveNamingPreference.error) && <div className="form-error"><CircleAlert size={14} />{(namingPreference.error ?? saveNamingPreference.error)?.message}</div>}
    </div>
    <div className="comfy-config-list text-provider-list">
      {configList.map((config) => <article className="comfy-config-card text-provider-card" key={config.id}>
        <span className="comfy-server-icon"><Bot size={19} /></span>
        <div><h3>{config.name}</h3><code title={config.baseUrl}>{config.baseUrl}</code><small>{config.kind === 'deepseek' ? 'DeepSeek 自动对接' : 'OpenAI 通用'} · {config.models.length} 个模型 · {config.models.filter((model) => model.supportsVision).length} 个支持图片输入 · {config.models.filter((model) => model.supportsAudio).length} 个支持音频输入 · {config.apiKeyHint}</small></div>
        <button className="icon-button quiet" aria-label={`刷新 ${config.name} 模型`} title="刷新模型" disabled={refresh.isPending} onClick={() => refresh.mutate(config.id)}><RefreshCw className={refresh.isPending && refresh.variables === config.id ? 'spin' : ''} size={15} /></button>
        <button className="icon-button quiet" aria-label={`编辑 ${config.name}`} onClick={() => setEditing(config)}><Pencil size={15} /></button>
        <button className="icon-button quiet danger" aria-label={`删除 ${config.name}`} onClick={() => setDeleting(config)}><Trash2 size={15} /></button>
      </article>)}
      {!configs.isLoading && !configList.length && <div className="portal-empty settings-empty"><Bot size={30} /><strong>尚未配置生文模型</strong><p>添加 DeepSeek 或 OpenAI 通用服务后，生文节点即可选择模型。</p></div>}
      {refresh.error && <div className="form-error"><CircleAlert size={14} />{refresh.error.message}</div>}
    </div>

    {editing !== undefined && <AppModal title={editing ? `编辑 ${editing.name}` : '新增生文模型'} description="先连接供应商获取模型，再按模型分别确认图片和音频输入能力。" className="text-provider-modal" onClose={() => setEditing(undefined)} onSubmit={(event) => { event.preventDefault(); save.mutate(); }}
      footer={<><button type="button" className="button secondary" onClick={() => setEditing(undefined)}>取消</button><button className="button primary" disabled={save.isPending}>{save.isPending ? editing ? '保存中…' : '连接并获取模型…' : editing ? '保存模型能力' : '保存并获取模型'}</button></>}>
      {!editing && <div className="provider-kind-picker"><button type="button" className={form.kind === 'deepseek' ? 'active' : ''} disabled={hasDeepSeek} onClick={() => setForm((value) => ({ ...value, kind: 'deepseek' }))}><strong>DeepSeek</strong><small>{hasDeepSeek ? '已添加' : '官方自动对接，仅填写 API Key'}</small></button><button type="button" className={form.kind === 'openai-compatible' ? 'active' : ''} onClick={() => setForm((value) => ({ ...value, kind: 'openai-compatible' }))}><strong>OpenAI 通用</strong><small>自定义名称、Base URL 和 API Key</small></button></div>}
      <div className="settings-form-grid">
        {form.kind === 'openai-compatible' && <><label className="field"><span>配置名称</span><input autoFocus={!editing} value={form.name} maxLength={120} placeholder="例如：公司网关" onChange={(event) => setForm((value) => ({ ...value, name: event.target.value }))} /></label><label className="field"><span>Base URL</span><input value={form.baseUrl} placeholder="https://api.openai.com/v1" onChange={(event) => setForm((value) => ({ ...value, baseUrl: event.target.value }))} /></label></>}
        <label className="field"><span>API Key</span><input autoFocus={form.kind === 'deepseek'} type="password" autoComplete="new-password" value={form.apiKey} placeholder={editing ? `留空则继续使用 ${editing.apiKeyHint}` : '输入 API Key'} onChange={(event) => setForm((value) => ({ ...value, apiKey: event.target.value }))} /></label>
        {form.kind === 'openai-compatible' && <label className="field manual-model-field"><span>手动模型 ID <small>自动获取失败时使用，可填写多行</small></span><textarea rows={4} value={form.manualModels} placeholder={'例如：\ngpt-4.1\nmy-video-prompt-model'} onChange={(event) => setForm((value) => ({ ...value, manualModels: event.target.value }))} /></label>}
        {!editing && <div className="model-capability-pending"><strong>图片和音频输入能力将在获取模型后设置</strong><small>不同模型可以分别勾选，不会套用到整个供应商。</small></div>}
        {editing && <section className="model-capability-panel" aria-label="模型图片输入能力">
          <header><div><strong>图片输入能力</strong><small>仅勾选你已确认能够接收图片的模型。</small></div><span>{form.visionModelIds.length} / {editing.models.length}</span></header>
          <div className="model-capability-list">{editing.models.map((model) => {
            const checked = form.visionModelIds.includes(model.id);
            return <label key={model.id} className={checked ? 'selected' : ''}><input aria-label={`${model.id} 支持图片输入`} type="checkbox" checked={checked} onChange={(event) => setForm((value) => ({
              ...value,
              visionModelIds: event.target.checked
                ? [...new Set([...value.visionModelIds, model.id])]
                : value.visionModelIds.filter((id) => id !== model.id),
            }))} /><span><strong>{model.id}</strong><small>{model.source === 'manual' ? '手动添加' : '供应商返回'}</small></span><em>{checked ? '支持图片' : '未启用图片'}</em></label>;
          })}</div>
          {!editing.models.length && <p>当前供应商没有返回模型，请检查连接或添加手动模型 ID。</p>}
        </section>}
        {editing && <section className="model-capability-panel" aria-label="模型音频输入能力">
          <header><div><strong>音频输入能力</strong><small>供智能体听取对白、音乐和音效。仅勾选支持音频理解的模型；纯文本或仅语音转写模型不适用。优先使用已启用音频的默认生文模型，否则自动选择勾选项。</small></div><span>{form.audioModelIds.length} / {editing.models.length}</span></header>
          <div className="model-capability-list">{editing.models.map((model) => {
            const checked = form.audioModelIds.includes(model.id);
            return <label key={model.id} className={checked ? 'selected' : ''}><input aria-label={`${model.id} 支持音频输入`} type="checkbox" checked={checked} onChange={(event) => setForm((value) => ({
              ...value,
              audioModelIds: event.target.checked
                ? [...new Set([...value.audioModelIds, model.id])]
                : value.audioModelIds.filter((id) => id !== model.id),
            }))} /><span><strong>{model.id}</strong><small>{model.source === 'manual' ? '手动添加' : '供应商返回'}</small></span><em>{checked ? '支持音频' : '未启用音频'}</em></label>;
          })}</div>
          <p>服务需支持 Chat Completions 的 input_audio 输入。首次启用后，可在画布对话中 @ 音频并要求分析实际内容。</p>
        </section>}
      </div>
      {save.error && <div className="form-error"><CircleAlert size={14} />{save.error.message}</div>}
    </AppModal>}

    {deleting && <AppModal title="删除生文配置？" className="confirm-dialog" onClose={() => setDeleting(null)} footer={<><button className="button secondary" onClick={() => setDeleting(null)}>取消</button><button className="button danger-button" disabled={remove.isPending} onClick={() => remove.mutate(deleting.id)}>{remove.isPending ? '删除中…' : '删除配置'}</button></>}><p>密钥会立即删除；画布节点会保留引用，但运行前必须重新选择生文服务。</p>{remove.error && <div className="form-error">{remove.error.message}</div>}</AppModal>}
  </>;
}
