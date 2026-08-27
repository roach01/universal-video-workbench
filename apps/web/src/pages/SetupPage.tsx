import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation } from '@tanstack/react-query';
import {
  initializeServerInputSchema,
  serverDatabaseConfigSchema,
  serverConnectionTestResultSchema,
  serverSetupStatusSchema,
  serverStorageConfigSchema,
  type InitializeServerInput,
  type ServerSetupStatus,
} from '@uvb/contracts';
import { Check, CircleAlert, Cloud, Database, FolderOpen, LoaderCircle, RefreshCw, ServerCog } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import AppSelect from '../components/ui/AppSelect';
import { apiJson } from '../lib/api';

const formSchema = z.object({
  databaseKind: z.enum(['sqlite', 'mysql', 'postgresql']),
  databaseUrl: z.string(),
  storageKind: z.enum(['local', 'r2']),
  r2AccountId: z.string(),
  r2Endpoint: z.string(),
  r2AccessKeyId: z.string(),
  r2SecretAccessKey: z.string(),
  r2BucketName: z.string(),
  r2KeyPrefix: z.string(),
}).superRefine((value, context) => {
  if (value.databaseKind !== 'sqlite' && !value.databaseUrl.trim()) {
    context.addIssue({ code: 'custom', path: ['databaseUrl'], message: '请输入数据库连接地址' });
  }
  if (value.storageKind === 'r2') {
    for (const [key, label] of [
      ['r2AccountId', 'Account ID'], ['r2Endpoint', 'Endpoint'], ['r2AccessKeyId', 'Access Key ID'],
      ['r2SecretAccessKey', 'Secret Access Key'], ['r2BucketName', '存储桶名称'],
    ] as const) {
      if (!value[key].trim()) context.addIssue({ code: 'custom', path: [key], message: `请输入 ${label}` });
    }
  }
});

type SetupForm = z.infer<typeof formSchema>;
type TestState = { signature: string; message: string } | null;

const defaultValues: SetupForm = {
  databaseKind: 'sqlite',
  databaseUrl: '',
  storageKind: 'local',
  r2AccountId: '',
  r2Endpoint: '',
  r2AccessKeyId: '',
  r2SecretAccessKey: '',
  r2BucketName: '',
  r2KeyPrefix: 'users',
};

function databaseFrom(values: SetupForm) {
  return serverDatabaseConfigSchema.parse(values.databaseKind === 'sqlite'
    ? { kind: 'sqlite' }
    : { kind: values.databaseKind, url: values.databaseUrl.trim() });
}

function storageFrom(values: SetupForm) {
  return serverStorageConfigSchema.parse(values.storageKind === 'local'
    ? { kind: 'local' }
    : {
        kind: 'r2',
        accountId: values.r2AccountId.trim(),
        endpoint: values.r2Endpoint.trim(),
        region: 'auto',
        accessKeyId: values.r2AccessKeyId.trim(),
        secretAccessKey: values.r2SecretAccessKey.trim(),
        bucketName: values.r2BucketName.trim(),
        keyPrefix: values.r2KeyPrefix.trim() || 'users',
      });
}

function toInput(values: SetupForm): InitializeServerInput {
  return initializeServerInputSchema.parse({ database: databaseFrom(values), storage: storageFrom(values) });
}

function ConnectionResult({ state }: { state: TestState }) {
  if (!state) return null;
  return <div className="setup-test-result"><Check size={14} strokeWidth={2} /><span>{state.message}</span></div>;
}

export default function SetupPage({ status, onStatusChange }: { status: ServerSetupStatus; onStatusChange: (status: ServerSetupStatus) => void }) {
  const form = useForm<SetupForm>({ resolver: zodResolver(formSchema), defaultValues });
  const values = form.watch();
  const [databaseTest, setDatabaseTest] = useState<TestState>(null);
  const [storageTest, setStorageTest] = useState<TestState>(null);
  const signature = useMemo(() => JSON.stringify(values), [values]);

  useEffect(() => {
    if (databaseTest && databaseTest.signature !== signature) setDatabaseTest(null);
    if (storageTest && storageTest.signature !== signature) setStorageTest(null);
  }, [databaseTest, signature, storageTest]);

  const refreshStatus = useMutation({
    mutationFn: () => apiJson<ServerSetupStatus>('setup/status', {}, false),
    onSuccess: (next) => onStatusChange(serverSetupStatusSchema.parse(next)),
  });
  const testDatabase = useMutation({
    mutationFn: async () => serverConnectionTestResultSchema.parse(await apiJson('setup/database/test', { method: 'post', json: { database: databaseFrom(form.getValues()) } }, false)),
    onSuccess: (result) => setDatabaseTest({ signature: JSON.stringify(form.getValues()), message: result.message }),
  });
  const testStorage = useMutation({
    mutationFn: async () => serverConnectionTestResultSchema.parse(await apiJson('setup/storage/test', { method: 'post', json: { storage: storageFrom(form.getValues()) } }, false)),
    onSuccess: (result) => setStorageTest({ signature: JSON.stringify(form.getValues()), message: result.message }),
  });
  const initialize = useMutation({
    mutationFn: (input: InitializeServerInput) => apiJson<ServerSetupStatus>('setup/initialize', { method: 'post', json: input }, false),
    onSuccess: (next) => onStatusChange(serverSetupStatusSchema.parse(next)),
  });

  if (status.state !== 'REQUIRED') {
    const initializing = status.state === 'INITIALIZING';
    return (
      <main className="setup-shell setup-state-shell">
        <div className="setup-state-panel">
          <span className="wordmark"><span>F</span><strong>FRAMEFLOW</strong></span>
          <span className={initializing ? 'setup-state-icon' : 'setup-state-icon danger'}>{initializing ? <LoaderCircle className="spin" size={22} /> : <CircleAlert size={22} />}</span>
          <h1>{initializing ? '正在初始化服务器' : '服务器暂未就绪'}</h1>
          <p>{initializing ? '正在检查连接并执行数据库迁移，请不要关闭当前页面。' : status.issue || '数据库或服务器配置当前不可用。'}</p>
          <button className="button secondary" disabled={refreshStatus.isPending} onClick={() => refreshStatus.mutate()}><RefreshCw size={15} className={refreshStatus.isPending ? 'spin' : ''} />重新检查</button>
          {refreshStatus.error && <div className="form-error" role="alert">{refreshStatus.error.message}</div>}
        </div>
      </main>
    );
  }

  const submit = form.handleSubmit((next) => initialize.mutate(toInput(next)));
  const databaseKind = values.databaseKind;
  const storageKind = values.storageKind;

  return (
    <main className="setup-shell">
      <header className="setup-topbar">
        <span className="wordmark"><span>F</span><strong>FRAMEFLOW</strong></span>
        <span><ServerCog size={15} />服务器初始化</span>
      </header>
      <div className="setup-layout">
        <aside className="setup-summary">
          <h1>开始使用前，连接运行环境</h1>
          <p>数据库与素材存储是必填项。模型服务可以登录后再配置。</p>
          <dl>
            <div><dt>运行方式</dt><dd>{status.runtime === 'docker' ? 'Docker Compose' : '本机命令行'}</dd></div>
            <div><dt>数据库</dt><dd>{databaseKind === 'sqlite' ? 'SQLite' : databaseKind === 'mysql' ? 'MySQL / MariaDB' : 'PostgreSQL'}</dd></div>
            <div><dt>素材存储</dt><dd>{storageKind === 'local' ? '本地文件夹' : 'Cloudflare R2'}</dd></div>
          </dl>
          <div className="setup-security-note"><Check size={14} /><span>初始化完成后，首个注册账号将成为管理员。</span></div>
        </aside>

        <form className="setup-form" onSubmit={submit}>
          <section className="setup-section">
            <header><span><Database size={17} /></span><div><h2>数据库</h2><p>用于用户、项目、画布与运行记录。</p></div></header>
            <label className="field"><span>数据库类型</span><AppSelect ariaLabel="数据库类型" value={databaseKind} onValueChange={(value) => form.setValue('databaseKind', value as SetupForm['databaseKind'], { shouldValidate: true })} options={[
              { value: 'sqlite', label: 'SQLite', description: '零依赖，适合单机部署' },
              { value: 'mysql', label: 'MySQL / MariaDB', description: '使用现有数据库服务' },
              { value: 'postgresql', label: 'PostgreSQL', description: '使用现有数据库服务' },
            ]} /></label>
            {databaseKind === 'sqlite'
              ? <div className="setup-local-choice"><FolderOpen size={16} /><span><strong>数据文件自动管理</strong><small>文件会保存在服务器数据目录，Docker 使用持久化卷。</small></span></div>
              : <label className="field"><span>连接地址</span><input autoComplete="off" spellCheck={false} placeholder={databaseKind === 'mysql' ? 'mysql://user:password@host:3306/database' : 'postgresql://user:password@host:5432/database'} {...form.register('databaseUrl')} />{form.formState.errors.databaseUrl && <small>{form.formState.errors.databaseUrl.message}</small>}</label>}
            <div className="setup-section-action"><ConnectionResult state={databaseTest} /><button className="button secondary" type="button" disabled={testDatabase.isPending} onClick={() => void form.trigger(['databaseKind', 'databaseUrl']).then((valid) => { if (valid) testDatabase.mutate(); })}>{testDatabase.isPending ? <LoaderCircle className="spin" size={14} /> : <Database size={14} />}测试连接</button></div>
            {testDatabase.error && <div className="form-error" role="alert">{testDatabase.error.message}</div>}
          </section>

          <section className="setup-section">
            <header><span>{storageKind === 'local' ? <FolderOpen size={17} /> : <Cloud size={17} />}</span><div><h2>素材存储</h2><p>上传素材与生成产物都由这里统一保存。</p></div></header>
            <label className="field"><span>存储方式</span><AppSelect ariaLabel="存储方式" value={storageKind} onValueChange={(value) => form.setValue('storageKind', value as SetupForm['storageKind'], { shouldValidate: true })} options={[
              { value: 'local', label: '本地文件夹', description: '单机或挂载磁盘' },
              { value: 'r2', label: 'Cloudflare R2', description: 'S3 兼容对象存储' },
            ]} /></label>
            {storageKind === 'local'
              ? <div className="setup-local-choice"><FolderOpen size={16} /><span><strong>素材目录自动管理</strong><small>Docker 中保存在同一持久化卷，重建容器不会丢失。</small></span></div>
              : <div className="setup-r2-grid">
                  <label className="field"><span>Account ID</span><input autoComplete="off" {...form.register('r2AccountId')} />{form.formState.errors.r2AccountId && <small>{form.formState.errors.r2AccountId.message}</small>}</label>
                  <label className="field"><span>存储桶</span><input autoComplete="off" {...form.register('r2BucketName')} />{form.formState.errors.r2BucketName && <small>{form.formState.errors.r2BucketName.message}</small>}</label>
                  <label className="field setup-span-2"><span>S3 Endpoint</span><input autoComplete="off" spellCheck={false} placeholder="https://&lt;account-id&gt;.r2.cloudflarestorage.com" {...form.register('r2Endpoint')} />{form.formState.errors.r2Endpoint && <small>{form.formState.errors.r2Endpoint.message}</small>}</label>
                  <label className="field"><span>Access Key ID</span><input autoComplete="off" {...form.register('r2AccessKeyId')} />{form.formState.errors.r2AccessKeyId && <small>{form.formState.errors.r2AccessKeyId.message}</small>}</label>
                  <label className="field"><span>Secret Access Key</span><input type="password" autoComplete="new-password" {...form.register('r2SecretAccessKey')} />{form.formState.errors.r2SecretAccessKey && <small>{form.formState.errors.r2SecretAccessKey.message}</small>}</label>
                  <label className="field setup-span-2"><span>Key 前缀</span><input autoComplete="off" {...form.register('r2KeyPrefix')} /></label>
                </div>}
            <div className="setup-section-action"><ConnectionResult state={storageTest} /><button className="button secondary" type="button" disabled={testStorage.isPending} onClick={() => void form.trigger(storageKind === 'local' ? ['storageKind'] : ['storageKind', 'r2AccountId', 'r2Endpoint', 'r2AccessKeyId', 'r2SecretAccessKey', 'r2BucketName', 'r2KeyPrefix']).then((valid) => { if (valid) testStorage.mutate(); })}>{testStorage.isPending ? <LoaderCircle className="spin" size={14} /> : storageKind === 'local' ? <FolderOpen size={14} /> : <Cloud size={14} />}测试存储</button></div>
            {testStorage.error && <div className="form-error" role="alert">{testStorage.error.message}</div>}
          </section>

          {initialize.error && <div className="form-error setup-submit-error" role="alert"><CircleAlert size={14} />{initialize.error.message}</div>}
          <footer className="setup-submit"><span>将创建数据库结构并写入服务器配置。</span><button className="button primary" disabled={initialize.isPending}>{initialize.isPending ? <><LoaderCircle className="spin" size={15} />正在初始化</> : <>完成初始化<Check size={15} /></>}</button></footer>
        </form>
      </div>
    </main>
  );
}
