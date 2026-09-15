import { zodResolver } from '@hookform/resolvers/zod';
import { comfyUiWorkflowSchema, compileComfyUiWorkflowTemplate, createComfyUiConfigInputSchema, type ComfyUiConfigDto, type ComfyUiWorkflowTemplate } from '@uvb/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CircleAlert, Pencil, Plus, Server, Trash2, X } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { apiJson, apiVoid } from '../lib/api';
import ImageProviderSettings from './ImageProviderSettings';
import GenerationDefaultsSettings from './GenerationDefaultsSettings';
import TextProviderSettings from './TextProviderSettings';
import NetworkPolicySettings from './NetworkPolicySettings';
import CodexAgentSettings from './CodexAgentSettings';
import AutoDlSettings from './AutoDlSettings';
import VideoIntegrationSettings from './VideoIntegrationSettings';

const formSchema = z.object({
  name: z.string().trim().min(1, '请输入配置名称').max(120),
  serverUrl: z.string().trim().url('请输入完整的 HTTP(S) 地址'),
  workflowJson: z.string().trim().min(2, '请粘贴 API Format workflow JSON').superRefine((value, context) => {
    try {
      const parsed = comfyUiWorkflowSchema.safeParse(JSON.parse(value));
      if (!parsed.success) context.addIssue({ code: 'custom', message: parsed.error.issues[0]?.message ?? '工作流 JSON 不合法' });
    } catch {
      context.addIssue({ code: 'custom', message: '工作流必须是有效 JSON' });
    }
  }),
});

type SettingsForm = z.infer<typeof formSchema>;

const emptyForm: SettingsForm = { name: '', serverUrl: 'http://127.0.0.1:8188', workflowJson: '{\n  \n}' };

const mediaLabels = { image: '图片', video: '视频', audio: '音频' } as const;

function TemplateSummary({ template, compact = false }: { template: ComfyUiWorkflowTemplate; compact?: boolean }) {
  const parts = [
    ...(template.prompt ? ['提示词'] : []),
    ...(template.video?.resolution ? ['分辨率'] : []),
    ...(template.video?.duration ? ['时长'] : []),
    ...template.media.map((group) => `${mediaLabels[group.kind]} ≤${group.capacity}${compact ? '' : `（已识别 ${group.slots.length} 个原型）`}`),
  ];
  if (compact) return <small>{parts.length ? `动态输入：${parts.join(' · ')}` : '未识别动态输入'}</small>;
  return <div className="workflow-template-preview" role="status">
    <div><strong>动态模板已解析</strong><span>运行时写入视频参数，并按画布引用数量自动增删分支，不修改这份原始 JSON。</span></div>
    <div className="workflow-template-capacities">{parts.length ? parts.map((part) => <span key={part}>{part}</span>) : <span className="muted">未识别提示词或媒体输入原型</span>}</div>
  </div>;
}

export default function ComfyUiSettings({ notify, isAdmin = false }: { notify: (message: string) => void; isAdmin?: boolean }) {
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState<ComfyUiConfigDto | null | undefined>(undefined);
  const [deleting, setDeleting] = useState<ComfyUiConfigDto | null>(null);
  const configs = useQuery({ queryKey: ['comfyui-configs'], queryFn: () => apiJson<ComfyUiConfigDto[]>('comfyui-configs') });
  const { register, reset, handleSubmit, watch, formState: { errors } } = useForm<SettingsForm>({ resolver: zodResolver(formSchema), defaultValues: emptyForm });
  const workflowJson = watch('workflowJson');
  const parsedTemplate = useMemo(() => {
    try {
      const workflow = comfyUiWorkflowSchema.safeParse(JSON.parse(workflowJson));
      return workflow.success ? compileComfyUiWorkflowTemplate(workflow.data) : null;
    } catch {
      return null;
    }
  }, [workflowJson]);

  const openEditor = (config: ComfyUiConfigDto | null) => {
    reset(config ? { name: config.name, serverUrl: config.serverUrl, workflowJson: JSON.stringify(config.workflow, null, 2) } : emptyForm);
    setEditing(config);
  };

  const save = useMutation({
    mutationFn: async (values: SettingsForm) => {
      const input = createComfyUiConfigInputSchema.parse({ name: values.name, serverUrl: values.serverUrl, workflow: JSON.parse(values.workflowJson) });
      return editing
        ? apiJson<ComfyUiConfigDto>(`comfyui-configs/${editing.id}`, { method: 'patch', json: input })
        : apiJson<ComfyUiConfigDto>('comfyui-configs', { method: 'post', json: input });
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['comfyui-configs'] });
      await queryClient.invalidateQueries({ queryKey: ['generation-defaults'] });
      notify(editing ? 'ComfyUI 配置已更新' : 'ComfyUI 配置已创建');
      setEditing(undefined);
    },
  });

  const remove = useMutation({
    mutationFn: (configId: string) => apiVoid(`comfyui-configs/${configId}`, { method: 'delete' }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['comfyui-configs'] });
      await queryClient.invalidateQueries({ queryKey: ['generation-defaults'] });
      notify('ComfyUI 配置已删除');
      setDeleting(null);
    },
  });

  return (
    <section className="portal-content settings-view">
      <header className="portal-heading compact"><h1>系统设置</h1></header>
      <CodexAgentSettings notify={notify} />
      <GenerationDefaultsSettings notify={notify} />
      {isAdmin && <NetworkPolicySettings notify={notify} />}
      <TextProviderSettings notify={notify} />
      <ImageProviderSettings notify={notify} isAdmin={isAdmin} />
      <AutoDlSettings notify={notify} />
      <VideoIntegrationSettings notify={notify} />
      <div className="settings-section-heading settings-section-heading-action"><div><span className="eyebrow">VIDEO PROVIDER</span><h2>ComfyUI 配置</h2></div><p>每条配置绑定一个服务地址和一份 API Format workflow；运行创建后会冻结快照。</p><button className="button primary" onClick={() => openEditor(null)}><Plus size={16} />新增 ComfyUI</button></div>
      <div className="comfy-config-list">
        {(configs.data ?? []).map((config) => (
          <article className="comfy-config-card" key={config.id}>
            <span className="comfy-server-icon"><Server size={19} /></span>
            <div><h3>{config.name}</h3><code title={config.serverUrl}>{config.serverUrl}</code><TemplateSummary template={config.template} compact /></div>
            <button className="icon-button quiet" aria-label={`编辑 ${config.name}`} onClick={() => openEditor(config)}><Pencil size={15} /></button>
            <button className="icon-button quiet danger" aria-label={`删除 ${config.name}`} onClick={() => setDeleting(config)}><Trash2 size={15} /></button>
          </article>
        ))}
        {!configs.isLoading && !configs.data?.length && <div className="portal-empty settings-empty"><Server size={30} /><strong>尚未配置 ComfyUI</strong><p>新增一台工作站后，视频节点即可选择并运行它。</p></div>}
      </div>

      {editing !== undefined && (
        <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="comfy-config-title">
          <form className="modal comfy-config-modal" onSubmit={handleSubmit((values) => save.mutate(values))}>
            <header><div><h2 id="comfy-config-title">{editing ? '编辑 ComfyUI' : '新增 ComfyUI'}</h2><p>支持原生 ComfyUI（通常为 8188）和官方 API v2 Proxy（通常为 8189），运行时自动识别。</p></div><button type="button" className="icon-button" onClick={() => setEditing(undefined)} aria-label="关闭"><X size={16} /></button></header>
            <div className="settings-form-grid">
              <label className="field"><span>名称</span><input autoFocus placeholder="例如：4090 工作站" {...register('name')} />{errors.name && <small className="field-error">{errors.name.message}</small>}</label>
              <label className="field"><span>服务器地址</span><input placeholder="http://127.0.0.1:8188" {...register('serverUrl')} />{errors.serverUrl && <small className="field-error">{errors.serverUrl.message}</small>}</label>
              <label className="field workflow-json-field"><span>Workflow JSON</span><textarea spellCheck={false} rows={18} placeholder="粘贴 ComfyUI 的 Save (API Format) JSON" {...register('workflowJson')} />{errors.workflowJson && <small className="field-error">{errors.workflowJson.message}</small>}</label>
              {parsedTemplate && <TemplateSummary template={parsedTemplate} />}
            </div>
            {save.error && <div className="form-error"><CircleAlert size={14} />{save.error.message}</div>}
            <footer><button type="button" className="button secondary" onClick={() => setEditing(undefined)}>取消</button><button className="button primary" disabled={save.isPending}>{save.isPending ? '保存中…' : '保存配置'}</button></footer>
          </form>
        </div>
      )}

      {deleting && <div className="modal-backdrop" role="dialog" aria-modal="true"><div className="modal confirm-dialog"><span className="danger-mark"><Trash2 size={18} /></span><h2>删除 ComfyUI 配置？</h2><p>画布中的节点会保留配置引用，但之后创建运行会提示重新选择。</p>{remove.error && <div className="form-error">{remove.error.message}</div>}<footer><button className="button secondary" onClick={() => setDeleting(null)}>取消</button><button className="button danger-button" disabled={remove.isPending} onClick={() => remove.mutate(deleting.id)}>{remove.isPending ? '删除中…' : '删除配置'}</button></footer></div></div>}
    </section>
  );
}
