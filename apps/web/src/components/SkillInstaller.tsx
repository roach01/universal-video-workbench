import { FileArchive, Upload, X } from 'lucide-react';
import { useState } from 'react';

const formatBytes = (bytes: number) => bytes < 1048576 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1048576).toFixed(1)} MB`;

interface SkillInstallerProps {
  open: boolean;
  onClose: () => void;
  onInstall: (source: { mode: 'zip'; file: File } | { mode: 'git'; url: string }) => Promise<void>;
}

type InstallMode = 'zip' | 'git';

export default function SkillInstaller({ open, onClose, onInstall }: SkillInstallerProps) {
  const [mode, setMode] = useState<InstallMode>('zip');
  const [file, setFile] = useState<File | null>(null);
  const [source, setSource] = useState('');
  const [dragging, setDragging] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [error, setError] = useState('');
  if (!open) return null;
  const accept = (next?: File) => { if (next?.name.toLowerCase().endsWith('.zip')) setFile(next); };
  const install = async () => {
    setInstalling(true); setError('');
    try {
      if (mode === 'zip' && file) await onInstall({ mode, file });
      else if (mode === 'git' && source.trim()) await onInstall({ mode, url: source.trim() });
    } catch (current) { setError(current instanceof Error ? current.message : '安装失败'); }
    finally { setInstalling(false); }
  };
  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="skill-installer-title">
      <div className="modal wide"><header><div><h2 id="skill-installer-title">安装 Skill</h2><p>上传 ZIP，或浅克隆公开 HTTPS Git 仓库；只执行声明式提示词，不运行系统代码。</p></div><button className="icon-button" onClick={onClose} aria-label="关闭"><X size={16} /></button></header>
        <div className="segmented source-mode"><button className={mode === 'zip' ? 'active' : ''} onClick={() => setMode('zip')}>上传 ZIP</button><button className={mode === 'git' ? 'active' : ''} onClick={() => setMode('git')}>公开 HTTPS Git</button></div>
        {mode === 'zip' ? <><label className={`dropzone ${dragging ? 'dragging' : ''}`} onDragOver={event => { event.preventDefault(); setDragging(true); }} onDragLeave={() => setDragging(false)} onDrop={event => { event.preventDefault(); setDragging(false); accept(event.dataTransfer.files[0]); }}><Upload size={22} /><strong>拖入 Skill 压缩包，或点击选择</strong><span>仅接受 .zip；包内需包含 SKILL.md</span><input type="file" accept=".zip,application/zip" hidden onChange={event => accept(event.target.files?.[0])} /></label>{file && <div className="package-row"><FileArchive size={18} /><span><strong>{file.name}</strong><small>{formatBytes(file.size)} · 等待验证 SKILL.md</small></span><button className="icon-button" onClick={() => setFile(null)}><X size={14} /></button></div>}</> : <label className="field"><span>Git 仓库 URL</span><input value={source} onChange={event => setSource(event.target.value)} placeholder="https://github.com/org/skill.git" /></label>}
        {error && <div className="form-error">{error}</div>}
        <footer><button className="button secondary" onClick={onClose}>取消</button><button className="button primary" disabled={installing || (mode === 'zip' ? !file : !source.trim())} onClick={install}>{installing ? '安装中…' : '验证并安装'}</button></footer>
      </div>
    </div>
  );
}
