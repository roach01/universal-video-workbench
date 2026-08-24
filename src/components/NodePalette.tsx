import { Plus, Search } from 'lucide-react';
import { useMemo, useState } from 'react';
import { paletteItems } from '../data';
import type { PaletteItem } from '../types';

export default function NodePalette({ onAdd }: { onAdd: (item: PaletteItem) => void }) {
  const [query, setQuery] = useState('');
  const groups = useMemo(() => {
    const result: Record<string, PaletteItem[]> = {};
    paletteItems.filter(item => `${item.name}${item.kind}`.toLowerCase().includes(query.toLowerCase())).forEach(item => (result[item.group ?? '其他'] ||= []).push(item));
    return result;
  }, [query]);
  return (
    <aside className="node-palette" data-od-id="node-library">
      <div className="panel-title"><strong>节点库</strong><button className="icon-button" aria-label="新建自定义节点"><Plus size={15} /></button></div>
      <label className="search-field"><Search size={14} /><input value={query} onChange={event => setQuery(event.target.value)} placeholder="搜索节点或 Skill" /></label>
      <div className="palette-scroll">
        {Object.entries(groups).map(([group, items]) => <section key={group} className="palette-group"><h3>{group}</h3>{items.map(item => (
          <button key={`${group}-${item.name}`} className="palette-item" onClick={() => onAdd(item)}>
            <span className="node-glyph">{item.glyph}</span><span><strong>{item.name}</strong><small>{item.kind}</small></span><Plus size={14} />
          </button>
        ))}</section>)}
      </div>
    </aside>
  );
}
