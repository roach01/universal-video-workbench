import type { CanvasSummaryDto } from '@uvb/contracts';
import { Check, ChevronDown, Copy, Plus, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import InlineEdit from './ui/InlineEdit';

interface SceneSelectorProps {
  scenes: CanvasSummaryDto[];
  current: CanvasSummaryDto;
  disabled?: boolean;
  onRename: (name: string) => void | Promise<void>;
  onSelect: (canvasId: string) => void | Promise<void>;
  onCreate: () => void | Promise<void>;
  onDuplicate: () => void | Promise<void>;
  onDelete: () => void | Promise<void>;
}

export default function SceneSelector({ scenes, current, disabled = false, onRename, onSelect, onCreate, onDuplicate, onDelete }: SceneSelectorProps) {
  const [open, setOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return undefined;
    const close = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    window.addEventListener('pointerdown', close);
    return () => window.removeEventListener('pointerdown', close);
  }, [open]);

  const act = async (action: () => void | Promise<void>) => {
    setBusy(true);
    try { await action(); setOpen(false); } finally { setBusy(false); }
  };

  return <>
    <div className="scene-selector" ref={rootRef}>
      <div className="scene-selector-heading">
        <span className="eyebrow">SCENE</span>
        <button type="button" className="scene-selector-toggle" aria-label="选择场景" aria-expanded={open} disabled={disabled || busy} onClick={() => setOpen((value) => !value)}><ChevronDown size={14} /></button>
      </div>
      <InlineEdit value={current.name} label="场景名称" disabled={disabled || busy} onCommit={(name) => void act(() => onRename(name))} />
      <small>场景 {current.sortOrder + 1} / {scenes.length}</small>
      {open && <div className="scene-selector-menu" role="menu">
        <div className="scene-selector-list">{scenes.map((scene) => <button type="button" role="menuitem" className={scene.id === current.id ? 'active' : ''} key={scene.id} disabled={busy} onClick={() => void act(() => onSelect(scene.id))}><span>{scene.name}</span>{scene.id === current.id && <Check size={13} />}</button>)}</div>
        <div className="scene-selector-actions">
          <button type="button" disabled={busy} onClick={() => void act(onCreate)}><Plus size={13} />新建场景</button>
          <button type="button" disabled={busy} onClick={() => void act(onDuplicate)}><Copy size={13} />复制当前场景</button>
          <button type="button" className="danger" disabled={busy || scenes.length <= 1} onClick={() => { setOpen(false); setConfirmDelete(true); }}><Trash2 size={13} />删除当前场景</button>
        </div>
      </div>}
    </div>
    {confirmDelete && <div className="modal-backdrop" role="presentation"><div className="modal confirm-dialog" role="dialog" aria-modal="true" aria-labelledby="delete-scene-title">
      <h2 id="delete-scene-title">删除“{current.name}”？</h2>
      <p>场景会移入回收状态，不再出现在项目中。项目素材不会被删除。</p>
      <footer><button type="button" className="button secondary" disabled={busy} onClick={() => setConfirmDelete(false)}>取消</button><button type="button" className="button danger-button" disabled={busy} onClick={() => void act(async () => { await onDelete(); setConfirmDelete(false); })}>删除场景</button></footer>
    </div></div>}
  </>;
}
