import { generationSettingsSchema, type GenerationSettings } from '@uvb/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CircleAlert, ListOrdered, Save } from 'lucide-react';
import { useState } from 'react';
import { apiJson } from '../lib/api';

export default function GenerationConcurrencySettings({ notify, isAdmin }: { notify: (message: string) => void; isAdmin: boolean }) {
  const queryClient = useQueryClient();
  const settings = useQuery({ queryKey: ['generation-settings'], queryFn: () => apiJson<GenerationSettings>('system-settings/generation') });
  const [draft, setDraft] = useState<number | '' | null>(null);
  const value = draft ?? settings.data?.concurrency ?? '';
  const valid = generationSettingsSchema.safeParse({ concurrency: value }).success;
  const save = useMutation({
    mutationFn: () => apiJson<GenerationSettings>('system-settings/generation', { method: 'put', json: generationSettingsSchema.parse({ concurrency: value }) }),
    onSuccess: (saved) => {
      queryClient.setQueryData(['generation-settings'], saved);
      setDraft(null);
      notify('生成任务并发数已保存');
    },
  });
  return <section className="generation-defaults-panel">
    <header>
      <div><span className="eyebrow">GENERATION</span><h2>生成任务并发</h2><p>保存后自动生效；已开始的任务继续执行。</p></div>
      {isAdmin && <button className="button secondary" disabled={!valid || value === settings.data?.concurrency || settings.isLoading || save.isPending} onClick={() => save.mutate()}><Save size={15} />{save.isPending ? '保存中…' : '保存并发设置'}</button>}
    </header>
    <div className="generation-default-row">
      <span className="generation-default-icon"><ListOrdered size={18} /></span>
      <div className="generation-default-copy"><strong>同时生成上限</strong><small>文字、图片和视频节点共用，超出后排队</small></div>
      <label className="generation-concurrency-field"><input aria-label="生成任务并发数" type="number" min={1} max={64} step={1} value={value} disabled={!isAdmin || settings.isLoading || save.isPending} onChange={(event) => setDraft(event.target.value === '' ? '' : Number(event.target.value))} /><span>个（1–64）</span></label>
    </div>
    {!isAdmin && <p className="muted">由管理员统一设置。</p>}
    {draft !== null && !valid && <div className="form-error">请输入 1–64 之间的整数</div>}
    {(settings.error || save.error) && <div className="form-error"><CircleAlert size={14} />{(settings.error || save.error)?.message}</div>}
  </section>;
}
