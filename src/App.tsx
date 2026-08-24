import { Boxes, FolderKanban, Images, ListChecks, Play, Sparkles, Upload } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { useEffect, useState, type ChangeEvent } from 'react';
import { mediaSeed, navItems } from './data';
import type { MediaAsset, ScreenId } from './types';
import MediaPreview from './components/MediaPreview';
import SkillInstaller from './components/SkillInstaller';
import WorkflowCanvas from './components/WorkflowCanvas';

const icons: Record<ScreenId, LucideIcon> = { overview: FolderKanban, workflow: Boxes, runs: ListChecks, skills: Sparkles, media: Images };

function Overview({ onOpen }: { onOpen: () => void }) {
  return <div className="page"><header className="page-heading"><div><h1>项目总览</h1><p>当前为工程版示例数据，用于验证完整产品工作流。</p></div><button className="button secondary" onClick={onOpen}>打开工作流</button></header><div className="metrics"><div><strong>01</strong><span>当前工作流</span></div><div><strong>07</strong><span>已配置节点</span></div><div><strong>03</strong><span>队列中的任务</span></div></div><div className="card-grid"><article className="card"><span className="badge">主工作流</span><h2>广告短片生成流</h2><p>文案扩写 → 分镜生成 → 参考素材 → 视频生成 → 成片导出</p></article><article className="card"><span className="badge">最新结果</span><h2>夜雨街角 · 竖屏成片</h2><p>节点输出、文件名与引用关系将在运行后写入项目记录。</p></article></div></div>;
}

function Runs() {
  const rows = [['城市夜行 · 方案 A', '完整运行', '运行中', '64%'], ['城市夜行 · 方案 B', '批量 2/4', '排队中', '0%'], ['角色测试片', '完整运行', '失败', '42%']];
  return <div className="page"><header className="page-heading"><div><h1>运行队列</h1><p>完整运行、批量生成、失败重试与输出追踪。</p></div><button className="button secondary">暂停队列</button></header><div className="data-table"><div className="table-row head"><span>任务</span><span>模式</span><span>状态</span><span>进度</span></div>{rows.map(row => <div className="table-row" key={row[0]}>{row.map((cell, i) => <span key={i} className={i === 3 ? 'mono' : ''}>{cell}</span>)}</div>)}</div></div>;
}

function Skills({ onInstall }: { onInstall: () => void }) {
  const skills = [['镜头拆分', '把结构化脚本拆分为可执行镜头。'], ['一致性校验', '检查角色、服装、道具和场景一致性。'], ['提示词封装', '组装项目约束、镜头信息与模型参数。']];
  return <div className="page"><header className="page-heading"><div><h1>Skills</h1><p>以 ZIP、Git 或本地目录安装，并声明节点输入、输出与权限。</p></div><button className="button primary" onClick={onInstall}><Upload size={15} />安装 Skill</button></header><div className="skill-grid">{skills.map(([name, copy]) => <article className="card skill-card" key={name}><span className="skill-mark">SKL</span><span className="badge">已安装</span><h2>{name}</h2><p>{copy}</p><button className="button secondary">加入工作流</button></article>)}</div></div>;
}

function MediaLibrary({ assets, onImport }: { assets: MediaAsset[]; onImport: (items: MediaAsset[]) => void }) {
  const importFiles = (event: ChangeEvent<HTMLInputElement>) => onImport(Array.from(event.target.files ?? []).map((file, index): MediaAsset => ({ id: `library-${Date.now()}-${index}`, kind: file.type.startsWith('audio/') ? 'sound' : 'image', name: file.name, meta: file.type || '本地文件' })));
  return <div className="page"><header className="page-heading"><div><h1>素材库</h1><p>管理图片、声音和节点产物；引用时始终保留原始文件名。</p></div><label className="button secondary"><Upload size={15} />导入素材<input type="file" accept="image/*,audio/*" multiple hidden onChange={importFiles} /></label></header><div className="media-grid">{assets.map(asset => <article className="media-card" key={asset.id}><MediaPreview asset={asset} /><div><strong>{asset.name}</strong><span>{asset.meta}</span></div></article>)}</div></div>;
}

export default function App() {
  const [screen, setScreen] = useState<ScreenId>('workflow');
  const [assets, setAssets] = useState<MediaAsset[]>(mediaSeed);
  const [skillOpen, setSkillOpen] = useState(false);
  const [toast, setToast] = useState('');
  const notify = (message: string) => setToast(message);
  useEffect(() => { if (!toast) return undefined; const timer = window.setTimeout(() => setToast(''), 2600); return () => window.clearTimeout(timer); }, [toast]);
  return <div className="app-shell">
    <aside className="app-sidebar"><div className="brand"><span>MV</span><strong>全能视频工作台</strong></div><button className="project-switch"><strong>城市夜行</strong><small>React 工程 · 自动保存</small></button><nav>{navItems.map(([id, label]) => { const Icon = icons[id]; return <button key={id} className={screen === id ? 'active' : ''} onClick={() => setScreen(id)}><Icon size={17} />{label}</button>; })}</nav><div className="sidebar-foot"><div><span>工程状态</span><strong>Vite + React Flow</strong></div></div></aside>
    <main className="app-main"><header className="app-topbar"><div><span>城市夜行</span><i>/</i><strong>{navItems.find(item => item[0] === screen)?.[1]}</strong></div>{screen === 'workflow' && <button className="button primary" onClick={() => notify('已提交完整工作流运行')}><Play size={14} />运行工作流</button>}</header>
      <div className="screen-host">{screen === 'workflow' && <WorkflowCanvas assets={assets} onAssetsChange={setAssets} onToast={notify} />}{screen === 'overview' && <Overview onOpen={() => setScreen('workflow')} />}{screen === 'runs' && <Runs />}{screen === 'skills' && <Skills onInstall={() => setSkillOpen(true)} />}{screen === 'media' && <MediaLibrary assets={assets} onImport={items => setAssets(current => [...current, ...items])} />}</div>
    </main>
    <SkillInstaller open={skillOpen} onClose={() => setSkillOpen(false)} onInstall={source => { setSkillOpen(false); notify(`已验证并安装 ${source}`); }} />
    {toast && <div className="toast" role="status">{toast}</div>}
  </div>;
}
