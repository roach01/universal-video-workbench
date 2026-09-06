import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { AssetFolderDto, AssetKind, CurrentUser, ProjectDto, SkillDto } from '@uvb/contracts';
import dayjs from 'dayjs';
import {
  ArrowLeft, ArrowUpRight, Box, Check, ChevronRight, CircleAlert, Film, Folder,
  FolderOpen, Grid2X2, Image as ImageIcon, LoaderCircle, LogOut, MoreHorizontal,
  LockKeyhole, Music2, Pencil, Plus, Search, Settings as SettingsIcon, Sparkles, Trash2, Upload, X,
} from 'lucide-react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import MediaPreview from '../components/MediaPreview';
import ComfyUiSettings from '../components/ComfyUiSettings';
import SkillInstaller from '../components/SkillInstaller';
import AppSelect from '../components/ui/AppSelect';
import { apiJson, apiVoid } from '../lib/api';
import { assetKindForFile, fetchMediaAssets, formatBytes, uploadMediaFiles, type MediaUploadPhase } from '../lib/assets';
import { useSessionStore } from '../store/session';
import type { MediaAsset } from '../types';

type PortalView = 'projects' | 'assets' | 'skills' | 'settings';
type ConfirmAction = { title: string; message: string; confirmLabel: string; run: () => Promise<void> } | null;
type UploadTaskPhase = 'queued' | MediaUploadPhase | 'error';
type AssetSourceFilter = 'all' | MediaAsset['sourceType'];

interface AssetUploadTask {
  id: string;
  name: string;
  size: number;
  loaded: number;
  percent: number;
  phase: UploadTaskPhase;
  error?: string;
}

const navigation: Array<{ view: PortalView; label: string; href: string; icon: typeof Grid2X2 }> = [
  { view: 'projects', label: '项目', href: '/projects', icon: Grid2X2 },
  { view: 'assets', label: '素材', href: '/assets', icon: Box },
  { view: 'skills', label: 'Skills', href: '/skills', icon: Sparkles },
  { view: 'settings', label: '设置', href: '/settings', icon: SettingsIcon },
];

const assetKinds: Array<{ id: AssetKind; label: string; icon: typeof ImageIcon }> = [
  { id: 'image', label: '图片', icon: ImageIcon },
  { id: 'audio', label: '声音', icon: Music2 },
  { id: 'video', label: '视频', icon: Film },
];

const uploadPhaseLabels: Record<UploadTaskPhase, string> = {
  queued: '等待上传',
  preparing: '正在准备',
  uploading: '正在上传',
  verifying: '正在校验',
  complete: '已完成',
  error: '上传失败',
};

const assetSources: Array<{ id: AssetSourceFilter; label: string }> = [
  { id: 'all', label: '全部来源' },
  { id: 'UPLOAD', label: '用户上传' },
  { id: 'GENERATED', label: '生成产物' },
];

function PortalNav({ view, user, onLogout }: { view: PortalView; user?: CurrentUser; onLogout: () => void }) {
  return (
    <aside className="portal-rail">
      <Link className="wordmark portal-wordmark" to="/projects"><span>F</span><strong>FRAMEFLOW</strong></Link>
      <nav aria-label="主导航">
        {navigation.map(({ view: id, label, href, icon: Icon }) => (
          <Link key={id} className={view === id ? 'active' : ''} to={href}>
            <Icon size={18} strokeWidth={1.7} /><span>{label}</span>
          </Link>
        ))}
      </nav>
      <div className="portal-account">
        <span className="avatar">{(user?.displayName || user?.email || 'U').slice(0, 1).toUpperCase()}</span>
        <span><strong>{user?.displayName || '工作台用户'}</strong><small>{user?.email}</small></span>
        <button className="icon-button quiet" onClick={onLogout} aria-label="退出登录" title="退出登录"><LogOut size={16} /></button>
      </div>
    </aside>
  );
}

function ProjectView({ projects, onRefresh, notify }: { projects: ProjectDto[]; onRefresh: () => Promise<unknown>; notify: (message: string) => void }) {
  const navigate = useNavigate();
  const setCurrentProjectId = useSessionStore((state) => state.setCurrentProjectId);
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState('');
  const [showDeleted, setShowDeleted] = useState(false);
  const [confirmAction, setConfirmAction] = useState<ConfirmAction>(null);
  const reduceMotion = useReducedMotion();
  const visible = projects.filter((project) => showDeleted || !project.deletedAt);

  const createProject = async () => {
    const name = newName.trim();
    if (!name) return;
    const project = await apiJson<ProjectDto>('projects', { method: 'post', json: { name } });
    await onRefresh();
    setNewName('');
    setCreating(false);
    setCurrentProjectId(project.id);
    navigate(`/projects/${project.id}/canvas`);
  };

  const renameProject = async (projectId: string) => {
    const name = editingName.trim();
    if (!name) return;
    const project = projects.find((item) => item.id === projectId);
    if (!project) return;
    await apiJson<ProjectDto>(`projects/${projectId}`, { method: 'patch', json: { settingsRevision: project.settingsRevision, name } });
    await onRefresh();
    setEditingId(null);
    notify('项目名称已更新');
  };

  const openProject = (projectId: string) => {
    setCurrentProjectId(projectId);
    navigate(`/projects/${projectId}/canvas`);
  };

  return (
    <section className="portal-content project-view">
      <header className="portal-heading">
        <h1>项目</h1>
        <button className="button primary" onClick={() => setCreating(true)}><Plus size={16} />新建项目</button>
      </header>
      <div className="project-toolbar">
        <span>{projects.filter((project) => !project.deletedAt).length} 个有效项目</span>
        <button className={showDeleted ? 'active' : ''} onClick={() => setShowDeleted((value) => !value)}>显示回收站</button>
      </div>
      <div className="project-list">
        <AnimatePresence initial={false}>
          {creating && (
            <motion.form
              className="project-create-row"
              initial={reduceMotion ? false : { opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: 'auto' }}
              exit={reduceMotion ? {} : { opacity: 0, height: 0 }}
              onSubmit={(event) => { event.preventDefault(); void createProject(); }}
            >
              <span className="project-index">NEW</span>
              <input autoFocus value={newName} onChange={(event) => setNewName(event.target.value)} placeholder="例如：秋季品牌短片" />
              <button className="button primary" disabled={!newName.trim()}>创建并进入</button>
              <button type="button" className="icon-button quiet" onClick={() => setCreating(false)} aria-label="取消"><X size={16} /></button>
            </motion.form>
          )}
        </AnimatePresence>
        {visible.map((project, index) => (
          <motion.article
            className={`project-row ${project.deletedAt ? 'is-deleted' : ''}`}
            key={project.id}
            initial={reduceMotion ? false : { opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: reduceMotion ? 0 : index * 0.035 }}
          >
            <span className="project-index">{String(index + 1).padStart(2, '0')}</span>
            <div className="project-main">
              {editingId === project.id ? (
                <form onSubmit={(event) => { event.preventDefault(); void renameProject(project.id); }}>
                  <input autoFocus value={editingName} onChange={(event) => setEditingName(event.target.value)} />
                  <button className="button secondary">保存</button>
                  <button type="button" className="button ghost" onClick={() => setEditingId(null)}>取消</button>
                </form>
              ) : (
                <><h2>{project.name}</h2><p>最近更新 {dayjs(project.updatedAt).format('YYYY.MM.DD  HH:mm')}</p></>
              )}
            </div>
            <span className={`project-state ${project.deletedAt ? 'deleted' : ''}`}>{project.deletedAt ? '回收站' : '可编辑'}</span>
            {project.deletedAt ? (
              <button className="button secondary" onClick={async () => { await apiJson(`projects/${project.id}/restore`, { method: 'post' }); await onRefresh(); notify('项目已恢复'); }}>恢复项目</button>
            ) : (
              <div className="project-actions">
                <button className="icon-button quiet" title="重命名" onClick={() => { setEditingId(project.id); setEditingName(project.name); }}><Pencil size={15} /></button>
                <button className="icon-button quiet" title="移入回收站" onClick={() => setConfirmAction({
                  title: '移入回收站？', message: `“${project.name}”可以稍后恢复，画布和运行记录不会立即删除。`, confirmLabel: '移入回收站',
                  run: async () => { await apiVoid(`projects/${project.id}`, { method: 'delete' }); await onRefresh(); notify('项目已移入回收站'); },
                })}><Trash2 size={15} /></button>
                <button className="button enter-project" onClick={() => openProject(project.id)}>进入画布<ArrowUpRight size={16} /></button>
              </div>
            )}
          </motion.article>
        ))}
        {!visible.length && <div className="portal-empty"><FolderOpen size={30} /><strong>还没有项目</strong><p>创建第一个项目，开始搭建画布。</p></div>}
      </div>
      <ConfirmDialog action={confirmAction} onClose={() => setConfirmAction(null)} />
    </section>
  );
}

export function AssetView({ assets, folders, projects, onRefreshAssets, onRefreshFolders, notify }: {
  assets: MediaAsset[];
  folders: AssetFolderDto[];
  projects: ProjectDto[];
  onRefreshAssets: () => Promise<unknown>;
  onRefreshFolders: () => Promise<unknown>;
  notify: (message: string) => void;
}) {
  const [kind, setKind] = useState<AssetKind>('image');
  const [folderId, setFolderId] = useState<string>('all');
  const [source, setSource] = useState<AssetSourceFilter>('all');
  const [query, setQuery] = useState('');
  const [newFolder, setNewFolder] = useState('');
  const [addingFolder, setAddingFolder] = useState(false);
  const [editingFolderId, setEditingFolderId] = useState<string | null>(null);
  const [editingFolderName, setEditingFolderName] = useState('');
  const [editingAssetId, setEditingAssetId] = useState<string | null>(null);
  const [editingAssetName, setEditingAssetName] = useState('');
  const [savingAssetId, setSavingAssetId] = useState<string | null>(null);
  const [movingAssetId, setMovingAssetId] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [uploadQueue, setUploadQueue] = useState<AssetUploadTask[]>([]);
  const [confirmAction, setConfirmAction] = useState<ConfirmAction>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const currentFolders = folders.filter((folder) => folder.kind === kind);
  const filteredAssets = useMemo(() => assets.filter((asset) => {
    if (asset.kind !== kind || !asset.name.toLowerCase().includes(query.trim().toLowerCase())) return false;
    if (query.trim() && asset.sourceType !== 'UPLOAD') return false;
    if (source !== 'all' && asset.sourceType !== source) return false;
    if (folderId === 'all') return true;
    if (folderId === 'unfiled') return asset.folderId === null;
    return asset.folderId === folderId;
  }), [assets, folderId, kind, query, source]);
  const sourceCounts = useMemo(() => {
    const visibleKind = assets.filter((asset) => asset.kind === kind);
    return {
      all: visibleKind.length,
      UPLOAD: visibleKind.filter((asset) => asset.sourceType === 'UPLOAD').length,
      GENERATED: visibleKind.filter((asset) => asset.sourceType === 'GENERATED').length,
    };
  }, [assets, kind]);
  const currentKind = assetKinds.find((item) => item.id === kind)!;
  const uploadFolderId = !['all', 'unfiled'].includes(folderId) ? folderId : currentFolders[0]?.id;
  const uploading = uploadQueue.some((task) => !['complete', 'error'].includes(task.phase));
  const completedUploads = uploadQueue.filter((task) => task.phase === 'complete').length;
  const failedUploads = uploadQueue.filter((task) => task.phase === 'error').length;
  const overallUploadPercent = uploadQueue.length
    ? Math.round(uploadQueue.reduce((total, task) => total + task.percent, 0) / uploadQueue.length)
    : 0;

  useEffect(() => setFolderId('all'), [kind]);

  const importFiles = async (files: File[]) => {
    if (uploading) throw new Error('请等待当前素材上传完成');
    const supported = files.filter((file) => assetKindForFile(file));
    const skipped = files.length - supported.length;
    if (!supported.length) throw new Error('请拖入图片、声音或视频文件');
    const batchId = Date.now();
    const tasks = supported.map((file, index): AssetUploadTask => ({
      id: `${batchId}-${index}`,
      name: file.name,
      size: file.size,
      loaded: 0,
      percent: 0,
      phase: 'queued',
    }));
    setUploadQueue(tasks);
    const projectId = projects.find((project) => !project.deletedAt)?.id;
    let succeeded = 0;
    let failed = 0;
    for (const [index, file] of supported.entries()) {
      const task = tasks[index]!;
      const fileKind = assetKindForFile(file)!;
      const targetFolderId = fileKind === kind ? uploadFolderId : folders.find((folder) => folder.kind === fileKind)?.id;
      try {
        await uploadMediaFiles([file], {
          ...(projectId ? { projectId } : {}),
          ...(targetFolderId ? { folderId: targetFolderId } : {}),
        }, (progress) => {
          setUploadQueue((current) => current.map((item) => item.id === task.id ? {
            ...item,
            phase: progress.phase,
            loaded: progress.loaded,
            percent: progress.percent,
          } : item));
        });
        succeeded += 1;
      } catch (error) {
        failed += 1;
        const message = error instanceof Error ? error.message : '素材上传失败';
        setUploadQueue((current) => current.map((item) => item.id === task.id ? { ...item, phase: 'error', error: message } : item));
      }
    }
    if (succeeded) {
      await onRefreshAssets();
      const firstKind = assetKindForFile(supported[0]!);
      if (firstKind && firstKind !== kind) setKind(firstKind);
    }
    const skippedText = skipped ? `，跳过 ${skipped} 个不支持的文件` : '';
    notify(failed
      ? `已导入 ${succeeded} 个素材，${failed} 个失败${skippedText}`
      : `已导入 ${succeeded} 个素材${skippedText}`);
  };

  const createFolder = async () => {
    if (!newFolder.trim()) return;
    const folder = await apiJson<AssetFolderDto>('asset-folders', { method: 'post', json: { kind, name: newFolder.trim() } });
    await onRefreshFolders();
    setFolderId(folder.id);
    setNewFolder('');
    setAddingFolder(false);
  };

  const renameFolder = async (id: string) => {
    if (!editingFolderName.trim()) return;
    await apiJson(`asset-folders/${id}`, { method: 'patch', json: { name: editingFolderName.trim() } });
    await onRefreshFolders();
    setEditingFolderId(null);
    notify('文件夹已重命名');
  };

  const renameAsset = async (asset: MediaAsset) => {
    const nextName = editingAssetName.trim();
    if (!nextName || nextName === asset.name) { setEditingAssetId(null); return; }
    setSavingAssetId(asset.id);
    try {
      await apiJson(`assets/${asset.id}`, { method: 'patch', json: { name: nextName } });
      await onRefreshAssets();
      setEditingAssetId(null);
      notify('素材名称已更新');
    } finally {
      setSavingAssetId(null);
    }
  };

  return (
    <section className="portal-content asset-view">
      <header className="portal-heading compact">
        <h1>素材</h1>
        <button className="button primary" disabled={uploading} onClick={() => inputRef.current?.click()}><Upload size={16} />{uploading ? '正在上传' : '导入素材'}</button>
        <input ref={inputRef} type="file" accept="image/*,audio/*,video/*" multiple hidden onChange={(event: ChangeEvent<HTMLInputElement>) => { const files = Array.from(event.target.files ?? []); if (files.length) void importFiles(files).catch((error: Error) => notify(error.message)); event.target.value = ''; }} />
      </header>
      {uploadQueue.length > 0 && (
        <section className={`upload-queue ${failedUploads ? 'has-error' : ''}`} role="status" aria-live="polite">
          <header>
            <div>
              <span className="upload-queue-icon">{uploading ? <LoaderCircle className="spin" size={16} /> : failedUploads ? <CircleAlert size={16} /> : <Check size={16} />}</span>
              <span><strong>{uploading ? '正在导入素材' : failedUploads ? '部分素材未完成' : '素材已导入'}</strong><small>{completedUploads} / {uploadQueue.length} 个完成</small></span>
            </div>
            <strong>{overallUploadPercent}%</strong>
            {!uploading && <button className="icon-button quiet" onClick={() => setUploadQueue([])} aria-label="关闭上传进度"><X size={15} /></button>}
          </header>
          <div className="upload-queue-list">
            {uploadQueue.map((task) => (
              <div className={`upload-task ${task.phase}`} key={task.id}>
                <div className="upload-task-main"><strong title={task.name}>{task.name}</strong><span>{uploadPhaseLabels[task.phase]}{task.error ? `：${task.error}` : ''}</span></div>
                <span className="upload-task-bytes">{formatBytes(task.loaded)} / {formatBytes(task.size)}</span>
                <span className="upload-task-percent">{task.percent}%</span>
                <progress max="100" value={task.percent} aria-label={`${task.name} 上传进度`} />
              </div>
            ))}
          </div>
        </section>
      )}
      <div className="asset-kind-tabs" role="tablist">
        {assetKinds.map(({ id, label, icon: Icon }) => <button role="tab" aria-selected={kind === id} className={kind === id ? 'active' : ''} key={id} onClick={() => setKind(id)}><Icon size={17} />{label}<span>{assets.filter((asset) => asset.kind === id).length}</span></button>)}
      </div>
      <div className="asset-workspace">
        <aside className="folder-panel">
          <div className="folder-heading"><span>文件夹</span><button className="icon-button quiet" onClick={() => setAddingFolder(true)} aria-label="新建文件夹"><Plus size={15} /></button></div>
          <button className={`folder-row ${folderId === 'all' ? 'active' : ''}`} onClick={() => setFolderId('all')}><FolderOpen size={16} /><span>全部{currentKind.label}</span><small>{assets.filter((asset) => asset.kind === kind).length}</small></button>
          {currentFolders.map((folder) => editingFolderId === folder.id ? (
            <form className="folder-edit" key={folder.id} onSubmit={(event) => { event.preventDefault(); void renameFolder(folder.id); }}>
              <input autoFocus value={editingFolderName} onChange={(event) => setEditingFolderName(event.target.value)} />
              <button aria-label="保存">↵</button>
            </form>
          ) : (
            <div className={`folder-row-wrap ${folderId === folder.id ? 'active' : ''}`} key={folder.id}>
              <button className="folder-row" onClick={() => setFolderId(folder.id)}><Folder size={16} /><span>{folder.name}</span><small>{assets.filter((asset) => asset.folderId === folder.id).length}</small></button>
              <div className="folder-actions">
                <button title="重命名" onClick={() => { setEditingFolderId(folder.id); setEditingFolderName(folder.name); }}><Pencil size={13} /></button>
                <button title="删除文件夹" onClick={() => setConfirmAction({
                  title: '删除文件夹？', message: `“${folder.name}”中的素材会保留，并移动到未归档。`, confirmLabel: '删除文件夹',
                  run: async () => { await apiVoid(`asset-folders/${folder.id}`, { method: 'delete' }); if (folderId === folder.id) setFolderId('all'); await Promise.all([onRefreshFolders(), onRefreshAssets()]); notify('文件夹已删除，素材已保留'); },
                })}><Trash2 size={13} /></button>
              </div>
            </div>
          ))}
          <button className={`folder-row ${folderId === 'unfiled' ? 'active' : ''}`} onClick={() => setFolderId('unfiled')}><MoreHorizontal size={16} /><span>未归档</span><small>{assets.filter((asset) => asset.kind === kind && asset.folderId === null).length}</small></button>
          <AnimatePresence initial={false}>
            {addingFolder && <motion.form className="new-folder-form" initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: 'auto' }} exit={{ opacity: 0, height: 0 }} onSubmit={(event) => { event.preventDefault(); void createFolder().catch((error: Error) => notify(error.message)); }}><input autoFocus value={newFolder} onChange={(event) => setNewFolder(event.target.value)} placeholder="文件夹名称" /><button className="button primary">创建</button><button type="button" className="icon-button quiet" onClick={() => setAddingFolder(false)}><X size={14} /></button></motion.form>}
          </AnimatePresence>
        </aside>
        <div className="asset-main">
          <div className="asset-list-toolbar">
            <div className="asset-source-filters" role="group" aria-label="素材来源">
              {assetSources.map((item) => <button type="button" className={source === item.id ? 'active' : ''} aria-pressed={source === item.id} key={item.id} onClick={() => { setSource(item.id); if (item.id === 'GENERATED') setQuery(''); }}>{item.label}<span>{sourceCounts[item.id]}</span></button>)}
            </div>
            <label className="search-field"><Search size={16} /><input value={query} disabled={source === 'GENERATED'} onChange={(event) => { setQuery(event.target.value); if (event.target.value.trim()) setSource('UPLOAD'); }} placeholder={source === 'GENERATED' ? '生成产物按文件夹浏览' : `搜索用户上传的${currentKind.label}`} /></label>
            <span>{filteredAssets.length} 个结果</span>
          </div>
          <div
            className={`asset-drop-area ${dragging ? 'dragging' : ''}`}
            onDragEnter={(event) => { if (event.dataTransfer.types.includes('Files')) { event.preventDefault(); setDragging(true); } }}
            onDragOver={(event) => { if (event.dataTransfer.types.includes('Files')) event.preventDefault(); }}
            onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false); }}
            onDrop={(event) => { event.preventDefault(); setDragging(false); void importFiles(Array.from(event.dataTransfer.files)).catch((error: Error) => notify(error.message)); }}
          >
            {dragging && <div className="asset-drop-message"><Upload size={15} /><strong>松开导入素材</strong></div>}
            <div className="asset-grid">
              {filteredAssets.map((asset) => (
                <article className="asset-card" key={asset.id} draggable onDragStart={(event) => { event.dataTransfer.setData('application/x-uvb-asset', JSON.stringify(asset)); event.dataTransfer.effectAllowed = 'copy'; }}>
                  <div className="asset-card-preview">
                    <MediaPreview asset={asset} compact />
                    <span className={`asset-source-badge ${asset.sourceType.toLowerCase()}`}>{asset.sourceType === 'UPLOAD' ? <Upload size={11} /> : <Sparkles size={11} />}{asset.sourceType === 'UPLOAD' ? '用户上传' : '生成产物'}</span>
                    <span className="drag-badge">拖到画布</span>
                  </div>
                  <div className="asset-card-body">
                    {editingAssetId === asset.id ? (
                      <form className="asset-rename" onSubmit={(event) => { event.preventDefault(); void renameAsset(asset); }} onKeyDown={(event) => { if (event.key === 'Escape') setEditingAssetId(null); }}>
                        <input aria-label={`重命名 ${asset.name}`} autoFocus value={editingAssetName} onChange={(event) => setEditingAssetName(event.target.value)} />
                        <div className="asset-edit-actions">
                          <button className="asset-edit-action cancel" type="button" aria-label="取消重命名" onClick={() => setEditingAssetId(null)}><X size={12} />取消</button>
                          <button className="asset-edit-action confirm" aria-label="保存名称" disabled={savingAssetId === asset.id || !editingAssetName.trim()}>{savingAssetId === asset.id ? <LoaderCircle className="spin" size={12} /> : <Check size={12} />}保存</button>
                        </div>
                      </form>
                    ) : <button className="asset-name" title="重命名" onClick={() => { setEditingAssetId(asset.id); setEditingAssetName(asset.name); }}><strong>{asset.name}</strong><Pencil size={12} /></button>}
                    <span>{asset.meta}</span>
                    <div className="asset-card-actions">
                      <AppSelect
                        className="asset-folder-select"
                        ariaLabel={`移动 ${asset.name} 到文件夹`}
                        value={asset.folderId ?? 'unfiled'}
                        disabled={movingAssetId === asset.id}
                        options={[{ value: 'unfiled', label: '未归档' }, ...currentFolders.map((folder) => ({ value: folder.id, label: folder.name }))]}
                        onValueChange={async (next) => {
                          setMovingAssetId(asset.id);
                          try {
                            await apiJson(`assets/${asset.id}`, { method: 'patch', json: { folderId: next === 'unfiled' ? null : next } });
                            await onRefreshAssets();
                            notify('素材已移动');
                          } finally {
                            setMovingAssetId(null);
                          }
                        }}
                      />
                      <button className="icon-button quiet danger" title="永久删除" onClick={() => setConfirmAction({
                        title: '永久删除素材？', message: `将检查所有项目对“${asset.name}”的引用。被引用的素材不会被误删。`, confirmLabel: '永久删除',
                        run: async () => { await apiVoid(`assets/${asset.id}`, { method: 'delete' }); await onRefreshAssets(); notify('素材已永久删除'); },
                      })}><Trash2 size={14} /></button>
                    </div>
                  </div>
                </article>
              ))}
            </div>
            {!filteredAssets.length && !dragging && <div className="portal-empty asset-empty"><currentKind.icon size={30} /><strong>{source === 'UPLOAD' ? `没有用户上传的${currentKind.label}` : source === 'GENERATED' ? `还没有生成的${currentKind.label}` : `这里还没有${currentKind.label}`}</strong><p>{source === 'GENERATED' ? '在画布运行生成节点后，产物会自动收录到这里。' : '把文件拖到这里，或点击右上角导入。'}</p></div>}
          </div>
        </div>
      </div>
      <ConfirmDialog action={confirmAction} onClose={() => setConfirmAction(null)} />
    </section>
  );
}

function SkillsView({ skills, onRefresh, notify }: { skills: SkillDto[]; onRefresh: () => Promise<unknown>; notify: (message: string) => void }) {
  const [installerOpen, setInstallerOpen] = useState(false);
  return (
    <section className="portal-content skill-view">
      <header className="portal-heading"><h1>Skills</h1><button className="button primary" onClick={() => setInstallerOpen(true)}><Plus size={16} />安装 Skill</button></header>
      <div className="skill-list">
        {skills.map((skill, index) => <article className={`skill-row ${skill.readOnly ? 'system-skill' : ''}`} key={skill.id}>
          <span className="skill-index">{String(index + 1).padStart(2, '0')}</span>
          <div>
            <span className="eyebrow">{skill.versions[0]?.sourceType ?? 'SKILL'} / {skill.versions[0]?.version ?? 'UNVERSIONED'}</span>
            <h2>{skill.name}{skill.readOnly && <span className="system-skill-badge"><LockKeyhole size={11} />系统内置</span>}</h2>
            <p>{skill.description || '声明式工作流能力'}</p>
          </div>
          {skill.readOnly
            ? <span className="skill-readonly"><LockKeyhole size={13} />始终启用</span>
            : <button className={`skill-toggle ${skill.enabled ? 'active' : ''}`} aria-pressed={skill.enabled} onClick={async () => { await apiJson(`skills/${skill.id}`, { method: 'patch', json: { enabled: !skill.enabled } }); await onRefresh(); notify(skill.enabled ? 'Skill 已停用' : 'Skill 已启用'); }}><span />{skill.enabled ? '已启用' : '已停用'}</button>}
          <ChevronRight size={18} />
        </article>)}
        {!skills.length && <div className="portal-empty"><Sparkles size={30} /><strong>尚未安装 Skill</strong><p>从 ZIP 或公开 HTTPS Git 仓库安装。</p></div>}
      </div>
      <SkillInstaller open={installerOpen} onClose={() => setInstallerOpen(false)} onInstall={async (source) => { if (source.mode === 'zip') { const body = new FormData(); body.append('file', source.file); await apiJson('skills/zip', { method: 'post', body }); } else { await apiJson('skills/git', { method: 'post', json: { url: source.url } }); } await onRefresh(); setInstallerOpen(false); notify('Skill 已验证并安装'); }} />
    </section>
  );
}

function ConfirmDialog({ action, onClose }: { action: ConfirmAction; onClose: () => void }) {
  const [pending, setPending] = useState(false);
  if (!action) return null;
  return <div className="modal-backdrop" role="dialog" aria-modal="true"><div className="modal confirm-dialog"><span className="danger-mark"><Trash2 size={18} /></span><h2>{action.title}</h2><p>{action.message}</p><footer><button className="button secondary" onClick={onClose}>取消</button><button className="button danger-button" disabled={pending} onClick={async () => { setPending(true); try { await action.run(); onClose(); } finally { setPending(false); } }}>{pending ? '处理中' : action.confirmLabel}</button></footer></div></div>;
}

export default function PortalPage({ view }: { view: PortalView }) {
  const queryClient = useQueryClient();
  const clearSession = useSessionStore((state) => state.clear);
  const navigate = useNavigate();
  const [toast, setToast] = useState('');
  const notify = (message: string) => setToast(message);
  useEffect(() => { if (!toast) return undefined; const timer = window.setTimeout(() => setToast(''), 3000); return () => window.clearTimeout(timer); }, [toast]);
  const me = useQuery({ queryKey: ['me'], queryFn: () => apiJson<CurrentUser>('auth/me'), retry: false });
  const projects = useQuery({ queryKey: ['projects'], queryFn: () => apiJson<ProjectDto[]>('projects?includeDeleted=true') });
  const assets = useQuery({ queryKey: ['assets'], queryFn: () => fetchMediaAssets(), enabled: view === 'assets', staleTime: 30_000 });
  const folders = useQuery({ queryKey: ['asset-folders'], queryFn: () => apiJson<AssetFolderDto[]>('asset-folders'), enabled: view === 'assets' });
  const skills = useQuery({ queryKey: ['skills'], queryFn: () => apiJson<SkillDto[]>('skills'), enabled: view === 'skills' });

  const logout = async () => {
    try { await apiVoid('auth/logout', { method: 'post' }); } finally { clearSession(); queryClient.clear(); navigate('/auth/login', { replace: true }); }
  };

  if (me.isLoading || projects.isLoading) return <div className="loading-screen"><span className="loading-mark">F</span><p>正在整理你的工作空间</p></div>;

  return (
    <div className="portal-shell">
      <PortalNav view={view} {...(me.data ? { user: me.data } : {})} onLogout={() => void logout()} />
      {view === 'projects' && <ProjectView projects={projects.data ?? []} onRefresh={() => projects.refetch()} notify={notify} />}
      {view === 'assets' && <AssetView assets={assets.data ?? []} folders={folders.data ?? []} projects={projects.data ?? []} onRefreshAssets={() => assets.refetch()} onRefreshFolders={() => folders.refetch()} notify={notify} />}
      {view === 'skills' && <SkillsView skills={skills.data ?? []} onRefresh={() => skills.refetch()} notify={notify} />}
      {view === 'settings' && <ComfyUiSettings notify={notify} isAdmin={me.data?.role === 'ADMIN'} />}
      {toast && <motion.div className="toast" role="status" initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }}>{toast}</motion.div>}
    </div>
  );
}
