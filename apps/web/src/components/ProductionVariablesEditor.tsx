import { productionVariablesSchema, type ProductionCharacterProfile, type ProductionContextSource, type ProductionVariables, type SceneLocationContext } from '@uvb/contracts';
import { RotateCcw } from 'lucide-react';
import AppSelect from './ui/AppSelect';

const fields = [
  ['purpose', '制作目的', '这个节点或这组节点要解决什么'],
  ['characterStates', '人物状态', '情绪、服装状态、伤痕、手持物等'],
  ['firstFrameBlocking', '首帧调度', '景别、站位、视线、构图和屏幕方向'],
  ['timing', '时间 / 节拍', '时长、节奏、关键动作发生时间'],
  ['action', '动作', '主体动作与因果顺序'],
  ['camera', '机位', '固定机位或唯一主运镜'],
  ['performance', '表演', '神态、力度和肢体控制'],
  ['dialogue', '对白', '填写台词；需要关闭时写“无对白”'],
  ['audio', '声音', '现场声、音效与音乐要求'],
] as const satisfies ReadonlyArray<readonly [Exclude<keyof ProductionVariables, 'characterIds' | 'locationId'>, string, string]>;

const sourceLabels: Record<ProductionContextSource, string> = { project: '项目', scene: '场景', group: '组', node: '节点' };

interface ProductionVariablesEditorProps {
  value?: ProductionVariables;
  onChange: (value: ProductionVariables) => void;
  characters?: ProductionCharacterProfile[];
  locations?: SceneLocationContext[];
  inheritedLocationId?: string | null;
  inheritedCharacterIds?: string[];
  sources?: Record<string, ProductionContextSource>;
  scope: 'group' | 'node';
  readOnly?: boolean;
}

export default function ProductionVariablesEditor({ value, onChange, characters = [], locations = [], inheritedLocationId = null, inheritedCharacterIds = [], sources = {}, scope, readOnly = false }: ProductionVariablesEditorProps) {
  const current = productionVariablesSchema.parse(value ?? {});
  const update = <Key extends keyof ProductionVariables>(key: Key, next: ProductionVariables[Key]) => onChange({ ...current, [key]: next });
  const inheritedLocation = locations.find((location) => location.id === inheritedLocationId);
  const locationSource = sources['variables.locationId'];
  const selectedCharacters = current.characterIds.length ? current.characterIds : inheritedCharacterIds;
  const characterSource = sources['variables.characterIds'];
  return (
    <div className="production-variable-editor">
      {locations.length > 0 && <section className="production-location-picker">
        <label className="field"><span>地点{locationSource && <small>{sourceLabels[locationSource]}</small>}</span><AppSelect
          ariaLabel="地点选择"
          disabled={readOnly}
          value={current.locationId ?? 'inherit'}
          onValueChange={(next) => update('locationId', next === 'inherit' ? null : next)}
          options={[
            { value: 'inherit', label: `继承 · ${inheritedLocation?.name ?? '画布默认地点'}` },
            ...locations.map((location) => ({ value: location.id, label: location.name, description: location.location || '未填写地点描述' })),
          ]}
        /></label>
        {current.locationId && <button type="button" className="inherit-reset" disabled={readOnly} onClick={() => update('locationId', null)}><RotateCcw size={12} />恢复继承</button>}
      </section>}
      {characters.length > 0 && <section className="production-character-picker">
        <header><span>人物</span>{characterSource && <small>{sourceLabels[characterSource]}</small>}</header>
        {!current.characterIds.length && <p>当前继承：{selectedCharacters.map((id) => characters.find((character) => character.id === id)?.name).filter(Boolean).join('、') || '未指定'}</p>}
        <div>{characters.map((character) => <label key={character.id}>
          <input
            type="checkbox"
            disabled={readOnly}
            checked={selectedCharacters.includes(character.id)}
            onChange={(event) => {
              const base = current.characterIds.length ? current.characterIds : inheritedCharacterIds;
              update('characterIds', event.target.checked ? [...new Set([...base, character.id])] : base.filter((id) => id !== character.id));
            }}
          />
          <span>{character.name}</span>
        </label>)}</div>
        {current.characterIds.length > 0 && <button type="button" className="inherit-reset" disabled={readOnly} onClick={() => update('characterIds', [])}><RotateCcw size={12} />恢复继承</button>}
      </section>}
      {fields.map(([key, label, placeholder]) => {
        const source = sources[`variables.${key}`];
        const inherited = source && source !== scope;
        return <label className="production-context-field" key={key}>
          <span>{label}{source && <small>{sourceLabels[source]}</small>}</span>
          <textarea
            rows={key === 'purpose' ? 2 : 3}
            disabled={readOnly}
            value={current[key]}
            placeholder={inherited ? `留空继承${sourceLabels[source]}值` : placeholder}
            onChange={(event) => update(key, event.target.value)}
          />
          {current[key] && <button type="button" className="inherit-reset" disabled={readOnly} onClick={() => update(key, '')}><RotateCcw size={12} />清除为继承</button>}
        </label>;
      })}
    </div>
  );
}
