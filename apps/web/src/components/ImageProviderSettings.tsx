import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  createImageProviderConfigInputSchema,
  type CreateImageProviderConfigInput,
  type ImageProviderConfigDto,
  type ImageProviderProtocol,
} from '@uvb/contracts';
import { CircleAlert, Cloud, Pencil, Plus, RefreshCw, Trash2, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { apiJson, apiVoid } from '../lib/api';
import AppSelect from './ui/AppSelect';

const formSchema = z.object({
  name: z.string().trim().min(1, '请输入配置名称').max(120),
  protocol: z.enum(['apimart-async', 'openai-images']),
  baseUrl: z.string().trim().url('请输入完整的 HTTP(S) 地址'),
  apiKey: z.string(),
  models: z.string().trim().min(1, '至少填写一个模型'),
  enabled: z.boolean(),
});
type ProviderForm = z.infer<typeof formSchema>;

const defaults: ProviderForm = {
  name: '',
  protocol: 'apimart-async',
  baseUrl: 'https://api.apimart.ai/v1',
  apiKey: '',
  models: 'gpt-image-2.5',
  enabled: true,
};

const protocolLabels: Record<ImageProviderProtocol, string> = {
  'apimart-async': 'APIMart 异步任务',
  'openai-images': 'OpenAI Images 兼容',
};

function modelsFrom(value: string): string[] {
  return [...new Set(value.split(/[\n,]/).map((item) => item.trim()).filter(Boolean))];
}

export default function ImageProviderSettings({ notify, isAdmin }: { notify: (message: string) => void; isAdmin: boolean }) {
  const queryClient = useQueryClient();
  const configs = useQuery({ queryKey: ['image-provider-configs'], queryFn: () => apiJson<ImageProviderConfigDto[]>('image-provider-configs') });
  const [editing, setEditing] = useState<ImageProviderConfigDto | null | undefined>(undefined);
  const [deleting, setDeleting] = useState<ImageProviderConfigDto | null>(null);
  const [testMessage, setTestMessage] = useState('');
  const form = useForm<ProviderForm>({ resolver: zodResolver(formSchema), defaultValues: defaults });
  const providerConfigs = Array.isArray(configs.data) ? configs.data : [];

  useEffect(() => {
    if (editing === undefined) return;
    setTestMessage('');
    form.reset(editing ? {
      name: editing.name,
      protocol: editing.protocol,
      baseUrl: editing.baseUrl,
      apiKey: '',
      models: editing.models.join('\n'),
      enabled: editing.enabled,
    } : defaults);
  }, [editing, form]);

  const save = useMutation({
    mutationFn: async (values: ProviderForm) => {
      const base = { name: values.name, baseUrl: values.baseUrl, models: modelsFrom(values.models), enabled: values.enabled };
      if (!editing) {
        return apiJson<ImageProviderConfigDto>('image-provider-configs', { method: 'post', json: createImageProviderConfigInputSchema.parse({ ...base, protocol: values.protocol, apiKey: values.apiKey }) });
      }
      return apiJson<ImageProviderConfigDto>(`image-provider-configs/${editing.id}`, { method: 'patch', json: { ...base, ...(values.apiKey.trim() ? { apiKey: values.apiKey.trim() } : {}) } });
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['image-provider-configs'] });
      await queryClient.invalidateQueries({ queryKey: ['generation-defaults'] });
      notify(editing ? '生图配置已更新' : '生图配置已创建');
      setEditing(undefined);
    },
  });
  const test = useMutation({
    mutationFn: async (values: ProviderForm) => {
      if (!values.apiKey.trim()) throw new Error('连接测试需要重新输入 API Key');
      return apiJson<{ ok: true; message: string }>('image-provider-configs/test', { method: 'post', json: { protocol: values.protocol, baseUrl: values.baseUrl, apiKey: values.apiKey } });
    },
    onSuccess: (result) => setTestMessage(result.message),
  });
  const remove = useMutation({
    mutationFn: (configId: string) => apiVoid(`image-provider-configs/${configId}`, { method: 'delete' }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['image-provider-configs'] });
      await queryClient.invalidateQueries({ queryKey: ['generation-defaults'] });
      setDeleting(null);
      notify('生图配置已删除');
    },
  });

  return <>
    <div className="settings-section-heading settings-section-heading-action"><div><span className="eyebrow">IMAGE PROVIDER</span><h2>生图服务</h2></div><p>APIMart 使用异步任务协议；其他服务只有兼容 OpenAI Images 接口时才能仅替换 URL、Key 和模型。</p>{isAdmin && <button className="button primary" onClick={() => setEditing(null)}><Plus size={16} />新增生图服务</button>}</div>
    <div className="comfy-config-list text-provider-list">
      {providerConfigs.map((config) => <article className="comfy-config-card text-provider-card image-provider-card" key={config.id}>
        <span className="comfy-server-icon"><Cloud size={19} /></span>
        <div><h3>{config.name}</h3><code title={config.baseUrl}>{config.baseUrl}</code><small>{protocolLabels[config.protocol]} / {config.models.join(', ')} / {config.apiKeyHint}</small></div>
        <span className={`provider-enabled-state ${config.enabled ? '' : 'muted'}`}>{config.enabled ? '已启用' : '已停用'}</span>
        {isAdmin && <button className="icon-button quiet" aria-label={`编辑 ${config.name}`} onClick={() => setEditing(config)}><Pencil size={15} /></button>}
        {isAdmin && <button className="icon-button quiet danger" aria-label={`删除 ${config.name}`} onClick={() => setDeleting(config)}><Trash2 size={15} /></button>}
      </article>)}
      {!configs.isLoading && !providerConfigs.length && <div className="portal-empty settings-empty"><Cloud size={30} /><strong>尚未配置生图服务</strong><p>{isAdmin ? '添加 APIMart 或 OpenAI Images 兼容服务。' : '请联系管理员添加生图服务。'}</p></div>}
    </div>

    {editing !== undefined && <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="image-provider-title"><form className="modal text-provider-modal" onSubmit={form.handleSubmit((values) => save.mutate(values))}>
      <header><div><h2 id="image-provider-title">{editing ? '编辑生图服务' : '新增生图服务'}</h2><p>协议决定请求与任务查询方式，保存后不可切换。</p></div><button type="button" className="icon-button" onClick={() => setEditing(undefined)} aria-label="关闭"><X size={16} /></button></header>
      <label className="field"><span>名称</span><input autoFocus {...form.register('name')} />{form.formState.errors.name && <small>{form.formState.errors.name.message}</small>}</label>
      <label className="field"><span>接口协议</span><AppSelect ariaLabel="生图接口协议" disabled={Boolean(editing)} value={form.watch('protocol')} onValueChange={(value) => {
        const protocol = value as ImageProviderProtocol;
        form.setValue('protocol', protocol);
        if (protocol === 'apimart-async' && !editing) { form.setValue('baseUrl', defaults.baseUrl); form.setValue('models', defaults.models); }
      }} options={[{ value: 'apimart-async', label: 'APIMart 异步任务', description: '提交后轮询 task_id' }, { value: 'openai-images', label: 'OpenAI Images 兼容', description: '同步返回 URL 或 Base64' }]} /></label>
      <label className="field"><span>Base URL</span><input spellCheck={false} placeholder="https://provider.example/v1" {...form.register('baseUrl')} />{form.formState.errors.baseUrl && <small>{form.formState.errors.baseUrl.message}</small>}</label>
      <label className="field"><span>API Key{editing && <small> 留空保持原值</small>}</span><input type="password" autoComplete="new-password" {...form.register('apiKey')} /></label>
      <label className="field"><span>模型列表</span><textarea rows={4} spellCheck={false} placeholder="每行一个模型" {...form.register('models')} />{form.formState.errors.models && <small>{form.formState.errors.models.message}</small>}</label>
      {form.watch('protocol') === 'apimart-async' && <div className="image-provider-model-presets"><span>GPT Image 2.5 默认 high（高质量）。</span><button type="button" onClick={() => form.setValue('models', modelsFrom(`gpt-image-2.5\n${form.getValues('models')}\ngpt-image-2.5-flare\ngpt-image-2.5-sunburst`).join('\n'), { shouldDirty: true })}>添加 2.5 模型</button></div>}
      <label className="provider-enabled-toggle"><input type="checkbox" {...form.register('enabled')} /><span>启用此服务</span></label>
      {testMessage && <div className="setup-test-result"><RefreshCw size={13} /><span>{testMessage}</span></div>}
      {(save.error || test.error) && <div className="form-error"><CircleAlert size={14} />{(save.error || test.error)?.message}</div>}
      <footer><button type="button" className="button secondary" disabled={test.isPending} onClick={() => void form.handleSubmit((values) => test.mutate(values))()}>{test.isPending ? '测试中' : '测试连接'}</button><button className="button primary" disabled={save.isPending}>{save.isPending ? '保存中' : '保存配置'}</button></footer>
    </form></div>}

    {deleting && <div className="modal-backdrop" role="dialog" aria-modal="true"><div className="modal confirm-dialog"><span className="danger-mark"><Trash2 size={18} /></span><h2>删除生图配置？</h2><p>使用该配置的画布节点会保留原引用，但再次运行前必须选择其他服务。</p><footer><button className="button secondary" onClick={() => setDeleting(null)}>取消</button><button className="button danger-button" disabled={remove.isPending} onClick={() => remove.mutate(deleting.id)}>{remove.isPending ? '删除中' : '删除配置'}</button></footer></div></div>}
  </>;
}
