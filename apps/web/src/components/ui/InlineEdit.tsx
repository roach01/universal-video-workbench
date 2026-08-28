import { Check, Pencil } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

interface InlineEditProps {
  value: string;
  label: string;
  onCommit: (value: string) => void;
  maxLength?: number;
  className?: string;
  disabled?: boolean;
}

export default function InlineEdit({ value, label, onCommit, maxLength = 120, className = '', disabled = false }: InlineEditProps) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => { if (!editing) setDraft(value); }, [editing, value]);
  useEffect(() => { if (editing) inputRef.current?.select(); }, [editing]);

  const cancel = () => {
    setDraft(value);
    setEditing(false);
  };
  const commit = () => {
    const next = draft.trim();
    if (!next) { cancel(); return; }
    if (next !== value) onCommit(next);
    setEditing(false);
  };

  return (
    <div className={`inline-edit nodrag nowheel ${editing ? 'is-editing' : ''} ${className}`.trim()} data-state={editing ? 'editing' : 'view'}>
      {disabled ? <div className="inline-edit-view is-locked"><span className="inline-edit-value">{value}</span></div> : editing ? (
        <form
          className="inline-edit-form"
          onSubmit={(event) => { event.preventDefault(); commit(); }}
          onBlur={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget as Node | null)) commit();
          }}
          onPointerDown={(event) => event.stopPropagation()}
        >
          <input
            ref={inputRef}
            className="inline-edit-input"
            aria-label={`修改${label}`}
            value={draft}
            maxLength={maxLength}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                commit();
                return;
              }
              if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                cancel();
              }
            }}
          />
          <button className="inline-edit-confirm" type="submit" aria-label={`保存${label}`} title="保存"><Check size={12} /></button>
        </form>
      ) : (
        <div className="inline-edit-view" onPointerDown={(event) => event.stopPropagation()}>
          <button className="inline-edit-value" type="button" title={`点击修改${label}`} onClick={(event) => { event.stopPropagation(); setEditing(true); }}>{value}</button>
          <button className="inline-edit-trigger" type="button" aria-label={`修改${label}`} title={`修改${label}`} onClick={(event) => { event.stopPropagation(); setEditing(true); }}><Pencil size={11} /></button>
        </div>
      )}
    </div>
  );
}
