import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation } from '@tanstack/react-query';
import { authResponseSchema, emailSchema, loginInputSchema, registerInputSchema, type AuthResponse } from '@uvb/contracts';
import { ArrowUpRight, Boxes, Clapperboard, Layers3 } from 'lucide-react';
import { motion, useReducedMotion } from 'motion/react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { apiJson } from '../lib/api';
import { useSessionStore } from '../store/session';

const formSchema = z.object({
  mode: z.enum(['login', 'register']),
  email: emailSchema,
  displayName: z.string(),
  password: z.string().min(1),
}).superRefine((value, context) => {
  if (value.mode === 'register' && !value.displayName.trim()) {
    context.addIssue({ code: 'custom', path: ['displayName'], message: '请输入显示名称' });
  }
  if (value.mode === 'register' && value.password.length < 8) {
    context.addIssue({ code: 'custom', path: ['password'], message: '密码至少需要 8 个字符' });
  }
});

type FormValues = z.infer<typeof formSchema>;

const capabilities = [
  { icon: Boxes, title: '节点式创作', description: '把文字、素材和生成能力连接成可执行画布' },
  { icon: Layers3, title: '项目与资产分离', description: '素材归属账户，在多个项目之间复用' },
  { icon: Clapperboard, title: '真实媒体预览', description: '图片、声音和视频都在工作台内直接查看' },
];

export default function AuthScreen({ mode = 'login' }: { mode?: 'login' | 'register' }) {
  const setAccessToken = useSessionStore((state) => state.setAccessToken);
  const navigate = useNavigate();
  const location = useLocation();
  const reduceMotion = useReducedMotion();
  const form = useForm<FormValues>({
    resolver: zodResolver(formSchema),
    defaultValues: { mode, email: '', displayName: '', password: '' },
  });
  const mutation = useMutation({
    mutationFn: async (values: FormValues) => {
      const payload = mode === 'register' ? registerInputSchema.parse(values) : loginInputSchema.parse(values);
      return authResponseSchema.parse(await apiJson<AuthResponse>(`auth/${mode}`, { method: 'post', json: payload }, false));
    },
    onSuccess: (result) => {
      setAccessToken(result.accessToken);
      const from = (location.state as { from?: string } | null)?.from;
      navigate(from?.startsWith('/projects/') ? from : '/projects', { replace: true });
    },
  });

  return (
    <main className="auth-shell">
      <section className="auth-story">
        <Link className="wordmark" to="/auth/login" aria-label="Frameflow 首页">
          <span>F</span><strong>FRAMEFLOW</strong>
        </Link>
        <motion.div
          className="auth-statement"
          initial={reduceMotion ? false : { opacity: 0, y: 18 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: reduceMotion ? 0 : 0.52, ease: [0.22, 1, 0.36, 1] }}
        >
          <span className="eyebrow">AI CREATIVE WORKBENCH</span>
          <h1>把想法放进一张<br />可执行画布。</h1>
          <p>为需要反复试验的创作流程，保留上下文、素材与每一次运行。</p>
        </motion.div>
        <div className="auth-capabilities">
          {capabilities.map(({ icon: Icon, title, description }, index) => (
            <motion.div
              key={title}
              initial={reduceMotion ? false : { opacity: 0, x: -12 }}
              animate={{ opacity: 1, x: 0 }}
              transition={{ duration: reduceMotion ? 0 : 0.35, delay: reduceMotion ? 0 : 0.18 + index * 0.06 }}
            >
              <Icon size={18} strokeWidth={1.7} />
              <span><strong>{title}</strong><small>{description}</small></span>
            </motion.div>
          ))}
        </div>
      </section>

      <section className="auth-form-panel">
        <motion.div
          className="auth-form-wrap"
          initial={reduceMotion ? false : { opacity: 0, scale: 0.985 }}
          animate={{ opacity: 1, scale: 1 }}
          transition={{ duration: reduceMotion ? 0 : 0.4, delay: reduceMotion ? 0 : 0.08 }}
        >
          <span className="eyebrow">{mode === 'login' ? 'WELCOME BACK' : 'CREATE ACCOUNT'}</span>
          <h2>{mode === 'login' ? '继续你的创作' : '建立你的工作空间'}</h2>
          <p>{mode === 'login' ? '登录后回到项目和素材。' : '注册后会自动创建默认项目与素材文件夹。'}</p>
          <form onSubmit={form.handleSubmit((values) => mutation.mutate({ ...values, mode }))}>
            {mode === 'register' && (
              <label className="field">
                <span>显示名称</span>
                <input autoComplete="name" placeholder="你的称呼" {...form.register('displayName')} />
                {form.formState.errors.displayName && <small>{form.formState.errors.displayName.message}</small>}
              </label>
            )}
            <label className="field">
              <span>邮箱</span>
              <input type="email" autoComplete="email" placeholder="name@example.com" {...form.register('email')} />
              {form.formState.errors.email && <small>{form.formState.errors.email.message}</small>}
            </label>
            <label className="field">
              <span>密码</span>
              <input type="password" autoComplete={mode === 'login' ? 'current-password' : 'new-password'} placeholder={mode === 'login' ? '输入密码' : '至少 8 个字符'} {...form.register('password')} />
              {form.formState.errors.password && <small>{form.formState.errors.password.message}</small>}
            </label>
            {mutation.error && <div className="form-error" role="alert">{mutation.error.message}</div>}
            <button className="button primary auth-submit" disabled={mutation.isPending}>
              {mutation.isPending ? '正在处理' : mode === 'login' ? '进入工作台' : '创建账号'}
              <ArrowUpRight size={16} />
            </button>
          </form>
          <div className="auth-switch">
            {mode === 'login' ? '还没有账号？' : '已经有账号？'}
            <Link to={mode === 'login' ? '/auth/register' : '/auth/login'}>
              {mode === 'login' ? '免费注册' : '返回登录'}
            </Link>
          </div>
        </motion.div>
      </section>
    </main>
  );
}
