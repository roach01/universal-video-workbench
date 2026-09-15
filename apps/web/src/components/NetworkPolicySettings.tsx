import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  networkPoliciesSchema,
  skillNetworkPolicySchema,
  webAccessPolicySchema,
  type NetworkPolicies,
} from '@uvb/contracts';
import { CircleAlert, Globe2, PackageOpen, Save } from 'lucide-react';
import { useEffect, useState } from 'react';
import { z } from 'zod';
import { apiJson } from '../lib/api';

const splitValues = (value: string) => [...new Set(value.split(/[\n,]/).map((item) => item.trim()).filter(Boolean))];
const joinValues = (values: string[]) => values.join('\n');

function validationError(error: unknown): Error {
  if (error instanceof z.ZodError) return new Error(error.issues[0]?.message ?? '配置格式不正确');
  return error instanceof Error ? error : new Error('配置保存失败');
}

export default function NetworkPolicySettings({ notify }: { notify: (message: string) => void }) {
  const queryClient = useQueryClient();
  const policies = useQuery({
    queryKey: ['network-policies'],
    queryFn: () => apiJson<NetworkPolicies>('system-settings/network-policies'),
  });
  const [corsOrigins, setCorsOrigins] = useState('');
  const [gitHosts, setGitHosts] = useState('');
  const [dirty, setDirty] = useState({ web: false, skills: false });

  useEffect(() => {
    const parsed = networkPoliciesSchema.safeParse(policies.data);
    if (!parsed.success) return;
    if (!dirty.web) setCorsOrigins(joinValues(parsed.data.web.corsOrigins));
    if (!dirty.skills) setGitHosts(joinValues(parsed.data.skills.gitAllowedHosts));
  }, [dirty.skills, dirty.web, policies.data]);

  const updateCached = (value: NetworkPolicies, group: keyof typeof dirty, message: string) => {
    setDirty((current) => ({ ...current, [group]: false }));
    queryClient.setQueryData(['network-policies'], value);
    notify(message);
  };
  const saveWeb = useMutation({
    mutationFn: async () => {
      try {
        const input = webAccessPolicySchema.parse({ corsOrigins: splitValues(corsOrigins) });
        return await apiJson<NetworkPolicies>('system-settings/network-policies/web', { method: 'put', json: input });
      } catch (error) { throw validationError(error); }
    },
    onSuccess: (value) => updateCached(value, 'web', 'Web 访问策略已保存'),
  });
  const saveSkills = useMutation({
    mutationFn: async () => {
      try {
        const input = skillNetworkPolicySchema.parse({ gitAllowedHosts: splitValues(gitHosts) });
        return await apiJson<NetworkPolicies>('system-settings/network-policies/skills', { method: 'put', json: input });
      } catch (error) { throw validationError(error); }
    },
    onSuccess: (value) => updateCached(value, 'skills', 'Skill 来源策略已保存'),
  });

  return <section className="network-policy-settings">
    <div className="settings-section-heading"><div><span className="eyebrow">NETWORK &amp; SECURITY</span><h2>网络与安全</h2></div><p>按用途维护允许列表；每组单独保存，修改后无需重启 API 或 Worker。</p></div>
    <div className="network-policy-groups">
      <article className="network-policy-group">
        <header><span><Globe2 size={17} /></span><div><h3>Web 访问</h3><p>允许携带登录凭据访问 API 的网页 Origin。</p></div></header>
        <label className="field"><span>CORS Origins</span><textarea aria-label="CORS Origins" rows={3} value={corsOrigins} onChange={(event) => { setCorsOrigins(event.target.value); setDirty((current) => ({ ...current, web: true })); }} placeholder={'https://workbench.example.com\nhttp://localhost:55000'} /><small>每行一个完整 Origin，只允许 HTTP(S)，不要填写路径。</small></label>
        {saveWeb.error && <div className="form-error"><CircleAlert size={14} />{saveWeb.error.message}</div>}
        <footer><button className="button secondary" disabled={policies.isLoading || saveWeb.isPending} onClick={() => saveWeb.mutate()}><Save size={14} />{saveWeb.isPending ? '保存中…' : '保存 Web 访问'}</button></footer>
      </article>

      <article className="network-policy-group">
        <header><span><PackageOpen size={17} /></span><div><h3>Skill 来源</h3><p>允许从哪些 HTTPS Git 主机安装 Skill。</p></div></header>
        <label className="field"><span>Git 主机</span><textarea aria-label="Git 主机" rows={3} value={gitHosts} onChange={(event) => { setGitHosts(event.target.value); setDirty((current) => ({ ...current, skills: true })); }} placeholder={'github.com\ngitee.com'} /><small>每行一个主机名；仍会拒绝凭据、查询参数以及解析到私网的地址。</small></label>
        {saveSkills.error && <div className="form-error"><CircleAlert size={14} />{saveSkills.error.message}</div>}
        <footer><button className="button secondary" disabled={policies.isLoading || saveSkills.isPending} onClick={() => saveSkills.mutate()}><Save size={14} />{saveSkills.isPending ? '保存中…' : '保存 Skill 来源'}</button></footer>
      </article>
    </div>
    {policies.error && <div className="form-error"><CircleAlert size={14} />{policies.error.message}</div>}
  </section>;
}
