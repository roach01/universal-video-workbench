import { FileArchive, Upload, X } from 'lucide-react';
import { useState } from 'react';

const formatBytes = (bytes: number) => bytes < 1048576 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1048576).toFixed(1)} MB`;

interface SkillInstallerProps {
  open: boolean;
  onClose: () => void;
  onInstall: (source: string) => void;
}

type InstallMode = 'zip' | 'path';

export default function SkillInstaller({ open, onClose, onInstall }: SkillInstallerProps) {
  const [mode, setMode] = useState<InstallMode>('zip');
  const [file, setFile] = useState<File | null>(null);
  const [source, setSource] = useState('');
  const [dragging, setDragging] = useState(false);
  if (!open) return null;
  const accept = (next?: File) => { if (next?.name.toLowerCase().endsWith('.zip')) setFile(next); };
  const install = () => { if (mode === 'zip' && file) onInstall(file.name); else if (mode === 'path' && source.trim()) onInstall(source); };
  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="skill-installer-title">
      <div className="modal wide"><header><div><h2 id="skill-installer-title">安装 Skill</h2><p>传入 ZIP 压缩包，或从 Git／本地路径安装。</p></div><button className="icon-button" onClick={onClose} aria-label="关闭"><X size={16} /></button></header>
        <div className="segmented source-mode"><button className={mode === 'zip' ? 'active' : ''} onClick={() => setMode('zip')}>上传 ZIP</button><button className={mode === 'path' ? 'active' : ''} onClick={() => setMode('path')}>Git／本地路径</button></div>
        {mode === 'zip' ? <><label className={`dropzone ${dragging ? 'dragging' : ''}`} onDragOver={event => { event.preventDefault(); setDragging(true); }} onDragLeave={() => setDragging(false)} onDrop={event => { event.preventDefault(); setDragging(false); accept(event.dataTransfer.files[0]); }}><Upload size={22} /><strong>拖入 Skill 压缩包，或点击选择</strong><span>仅接受 .zip；包内需包含 SKILL.md</span><input type="file" accept=".zip,application/zip" hidden onChange={event => accept(event.target.files?.[0])} /></label>{file && <div className="package-row"><FileArchive size={18} /><span><strong>{file.name}</strong><small>{formatBytes(file.size)} · 等待验证 SKILL.md</small></span><button className="icon-button" onClick={() => setFile(null)}><X size={14} /></button></div>}</> : <label className="field"><span>Skill 来源</span><input value={source} onChange={event => setSource(event.target.value)} placeholder="Git 仓库地址或本地目录" /></label>}
        <label className="field"><span>权限策略</span><select defaultValue="confirm"><option value="confirm">每次运行时确认</option><option value="project">仅允许项目文件</option><option value="declared">使用声明的全部权限</option></select></label>
        <footer><button className="button secondary" onClick={onClose}>取消</button><button className="button primary" disabled={mode === 'zip' ? !file : !source.trim()} onClick={install}>验证并安装</button></footer>
      </div>
    </div>
  );
}
