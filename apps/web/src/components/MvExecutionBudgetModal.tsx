import type { UpdateMvExecutionInput } from '@uvb/contracts';
import { X } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import './mv-execution-budget.css';

export type MvExecutionBudget = UpdateMvExecutionInput['mvExecution'];

interface MvExecutionBudgetModalProps {
  value: MvExecutionBudget | undefined;
  onClose: () => void;
  onSaveMvExecution: (budget: MvExecutionBudget) => Promise<void>;
}

export default function MvExecutionBudgetModal({ value, onClose, onSaveMvExecution }: MvExecutionBudgetModalProps) {
  // Mount a fresh editor on open; background project updates must not reset an in-progress authorization.
  const [enabled, setEnabled] = useState(value?.enabled ?? false);
  const [videoSeconds, setVideoSeconds] = useState(String(value?.maxVideoSeconds ?? 0));
  const [imageCount, setImageCount] = useState(String(value?.maxImageCount ?? 0));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  async function save(event: FormEvent) {
    event.preventDefault();
    if (saving) return;
    const maxVideoSeconds = Number(videoSeconds);
    const maxImageCount = Number(imageCount);
    if (!videoSeconds.trim() || !Number.isInteger(maxVideoSeconds) || maxVideoSeconds < 0 || maxVideoSeconds > 7200) {
      setError('视频总秒数请输入 0 到 7200 的整数。');
      return;
    }
    if (!imageCount.trim() || !Number.isInteger(maxImageCount) || maxImageCount < 0 || maxImageCount > 500) {
      setError('图片总张数请输入 0 到 500 的整数。');
      return;
    }
    setSaving(true);
    setError('');
    try {
      await onSaveMvExecution({ enabled, maxVideoSeconds, maxImageCount });
      onClose();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '生成额度保存失败，请重试。');
    } finally { setSaving(false); }
  }

  return <div className="modal-backdrop" role="presentation">
    <form className="modal mv-execution-budget-modal" role="dialog" aria-modal="true" aria-labelledby="mv-execution-budget-title" aria-describedby="mv-execution-budget-description" onSubmit={(event) => void save(event)} noValidate>
      <header>
        <div><h2 id="mv-execution-budget-title">MV 生成额度</h2><p id="mv-execution-budget-description">制作进行中也可调整，保存后用于后续生成请求。</p></div>
        <button type="button" className="icon-button" aria-label="关闭生成额度" disabled={saving} onClick={onClose}><X size={17} /></button>
      </header>
      <label className="mv-execution-budget-permission"><input type="checkbox" checked={enabled} disabled={saving} onChange={(event) => setEnabled(event.target.checked)} />允许 MV 导演在以下累计额度内生成</label>
      <div className="mv-execution-budget-limits">
        <label><span>视频总秒数（768p）</span><input type="number" min="0" max="7200" step="1" value={videoSeconds} disabled={saving} onChange={(event) => setVideoSeconds(event.target.value)} /><small>最多 7200 秒</small></label>
        <label><span>图片总张数</span><input type="number" min="0" max="500" step="1" value={imageCount} disabled={saving} onChange={(event) => setImageCount(event.target.value)} /><small>最多 500 张</small></label>
      </div>
      <p className="mv-execution-budget-help">累计上限包含本项目已有生成请求及重试。按服务商当前单价计费，不会自动充值。关闭许可会阻止后续自动生成，已提交的任务继续执行。</p>
      {error && <p className="inline-error" role="alert">{error}</p>}
      <footer><button type="button" className="button secondary" disabled={saving} onClick={onClose}>取消</button><button type="submit" className="button primary" disabled={saving}>{saving ? '保存中…' : '保存生成额度'}</button></footer>
    </form>
  </div>;
}
