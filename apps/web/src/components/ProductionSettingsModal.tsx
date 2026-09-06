import {
  normalizeSceneProductionContext,
  projectProductionContextSchema,
  sceneLocationContextSchema,
  sceneProductionContextSchema,
  type ProductionCharacterProfile,
  type ProjectProductionContext,
  type SceneLocationContext,
  type SceneProductionContext,
} from '@uvb/contracts';
import { MapPin, Plus, Trash2, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import InlineEdit from './ui/InlineEdit';

const projectFields = [
  ['visualStyle', '视觉风格', '色彩、质感、画面世界观'],
  ['cameraLanguage', '镜头语言', '全项目共用的构图、焦段和运动原则'],
  ['audioBaseline', '声音基线', '对白、环境、音乐的统一基线'],
  ['qualityRules', '质量规则', '必须满足的清晰度、连续性与交付要求'],
  ['negativePrompt', '禁用项', '全项目明确禁止出现的内容'],
] as const;
const locationFields = [
  ['location', '地点描述', '这个地点是什么，以及当前段落发生在其中哪一部分'],
  ['geo', 'GEO', '空间结构、出入口和相对位置'],
  ['lighting', '灯光', '时间、光源、色温和明暗关系'],
  ['axis', '轴线', '人物关系、运动方向和越轴约束'],
  ['ambience', '环境声', '这个地点持续存在的声音'],
] as const;

interface ProductionSettingsModalProps {
  open: boolean;
  projectContext: ProjectProductionContext;
  sceneContext: SceneProductionContext;
  readOnly?: boolean;
  onClose: () => void;
  onSaveProject: (context: ProjectProductionContext) => Promise<void>;
  onSaveScene: (context: SceneProductionContext) => Promise<void>;
}

function sceneWithLocations(
  current: SceneProductionContext,
  locations: SceneLocationContext[],
  requestedDefaultId: string | null,
): SceneProductionContext {
  if (!locations.length) return {
    ...current,
    location: '',
    geo: '',
    lighting: '',
    axis: '',
    ambience: '',
    characterIds: [],
    locations: [],
    defaultLocationId: null,
  };
  const defaultLocation = locations.find((location) => location.id === requestedDefaultId) ?? locations[0]!;
  return {
    ...current,
    location: defaultLocation.location,
    geo: defaultLocation.geo,
    lighting: defaultLocation.lighting,
    axis: defaultLocation.axis,
    ambience: defaultLocation.ambience,
    characterIds: defaultLocation.characterIds,
    locations,
    defaultLocationId: defaultLocation.id,
  };
}

export default function ProductionSettingsModal({ open, projectContext, sceneContext, readOnly = false, onClose, onSaveProject, onSaveScene }: ProductionSettingsModalProps) {
  const initialScene = normalizeSceneProductionContext(sceneProductionContextSchema.parse(sceneContext));
  const [tab, setTab] = useState<'project' | 'scene'>('project');
  const [projectDraft, setProjectDraft] = useState(projectProductionContextSchema.parse(projectContext));
  const [sceneDraft, setSceneDraft] = useState(initialScene);
  const [selectedLocationId, setSelectedLocationId] = useState<string | null>(initialScene.defaultLocationId);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return;
    const nextScene = normalizeSceneProductionContext(sceneProductionContextSchema.parse(sceneContext));
    setProjectDraft(projectProductionContextSchema.parse(projectContext));
    setSceneDraft(nextScene);
    setSelectedLocationId(nextScene.defaultLocationId ?? nextScene.locations[0]?.id ?? null);
    setError('');
  }, [open, projectContext, sceneContext]);
  if (!open) return null;

  const selectedLocation = sceneDraft.locations.find((location) => location.id === selectedLocationId) ?? null;
  const addCharacter = () => setProjectDraft((current) => ({ ...current, characters: [...current.characters, {
    id: `character-${crypto.randomUUID()}`,
    name: `人物 ${current.characters.length + 1}`,
    visualDescription: '', behaviorProfile: '', voiceProfile: '',
  }] }));
  const updateCharacter = (id: string, patch: Partial<ProductionCharacterProfile>) => setProjectDraft((current) => ({
    ...current,
    characters: current.characters.map((character) => character.id === id ? { ...character, ...patch } : character),
  }));
  const removeCharacter = (id: string) => {
    setProjectDraft((current) => ({ ...current, characters: current.characters.filter((character) => character.id !== id) }));
    setSceneDraft((current) => sceneWithLocations(current, current.locations.map((location) => ({
      ...location,
      characterIds: location.characterIds.filter((characterId) => characterId !== id),
    })), current.defaultLocationId));
  };
  const addLocation = () => {
    const location = sceneLocationContextSchema.parse({
      id: `location-${crypto.randomUUID()}`,
      name: `地点 ${sceneDraft.locations.length + 1}`,
    });
    const locations = [...sceneDraft.locations, location];
    setSceneDraft((current) => sceneWithLocations(current, locations, current.defaultLocationId ?? location.id));
    setSelectedLocationId(location.id);
  };
  const updateLocation = (id: string, patch: Partial<SceneLocationContext>) => {
    setSceneDraft((current) => sceneWithLocations(
      current,
      current.locations.map((location) => location.id === id ? { ...location, ...patch } : location),
      current.defaultLocationId,
    ));
  };
  const removeLocation = (id: string) => {
    const index = sceneDraft.locations.findIndex((location) => location.id === id);
    const remaining = sceneDraft.locations.filter((location) => location.id !== id);
    const nextSelected = remaining[Math.min(Math.max(index, 0), Math.max(remaining.length - 1, 0))]?.id ?? null;
    const nextDefault = sceneDraft.defaultLocationId === id ? remaining[0]?.id ?? null : sceneDraft.defaultLocationId;
    setSceneDraft((current) => sceneWithLocations(current, remaining, nextDefault));
    setSelectedLocationId(nextSelected);
  };
  const save = async () => {
    setSaving(true);
    setError('');
    try {
      if (tab === 'project') await onSaveProject(projectProductionContextSchema.parse(projectDraft));
      else await onSaveScene(sceneProductionContextSchema.parse(sceneWithLocations(sceneDraft, sceneDraft.locations, sceneDraft.defaultLocationId)));
      onClose();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '制作设置保存失败');
    } finally { setSaving(false); }
  };

  return <div className="modal-backdrop production-settings-backdrop" role="presentation">
    <div className="modal wide production-settings-modal" role="dialog" aria-modal="true" aria-labelledby="production-settings-title" aria-readonly={readOnly}>
      <header><div><div className="production-settings-title"><h2 id="production-settings-title">制作设置</h2>{readOnly && <span>只读</span>}</div><p>项目保存全局常量；画布按地点组织空间、灯光、声音和人物。</p></div><button type="button" className="icon-button" aria-label="关闭制作设置" disabled={saving} onClick={onClose}><X size={17} /></button></header>
      <nav className="production-settings-tabs" aria-label="设置范围"><button type="button" className={tab === 'project' ? 'active' : ''} onClick={() => setTab('project')}>项目设置</button><button type="button" className={tab === 'scene' ? 'active' : ''} onClick={() => setTab('scene')}>画布设置</button></nav>
      {readOnly && <p className="production-settings-readonly-note" role="status">Agent 正在修改制作设置，当前为只读模式。</p>}
      {tab === 'project' ? <div className="production-settings-content">
        <section className="production-setting-grid">{projectFields.map(([key, label, placeholder]) => <label className="production-context-field" key={key}><span>{label}</span><textarea rows={3} readOnly={readOnly || saving} value={projectDraft[key]} placeholder={placeholder} onChange={(event) => setProjectDraft((current) => ({ ...current, [key]: event.target.value }))} /></label>)}</section>
        <details className="inspector-section"><summary>MV 制作与生成</summary><label className="field"><span>质量把关</span><select aria-label="质量把关" disabled={readOnly || saving} value={projectDraft.mvReviewMode ?? 'manual'} onChange={(event) => setProjectDraft(current => ({ ...current, mvReviewMode: event.target.value as 'manual' | 'agent' }))}><option value="manual">用户初审（先规划，后台生成）</option><option value="agent">智能体逐项审查</option></select><small>用户初审时不自动审图、审片或反复修图；时长、引用、参数与额度仍会检查。</small></label><label><input type="checkbox" disabled={readOnly || saving} checked={projectDraft.mvExecution?.enabled ?? false} onChange={(event) => setProjectDraft((current) => ({ ...current, mvExecution: { enabled: event.target.checked, maxVideoSeconds: current.mvExecution?.maxVideoSeconds ?? 0, maxImageCount: current.mvExecution?.maxImageCount ?? 0 } }))} />允许 MV 导演在以下累计额度内生成</label><div className="mv-range-fields"><label>视频总秒数（768p）<input type="number" min="0" max="7200" value={projectDraft.mvExecution?.maxVideoSeconds ?? 0} disabled={readOnly || saving} onChange={(event) => setProjectDraft((current) => ({ ...current, mvExecution: { enabled: current.mvExecution?.enabled ?? false, maxImageCount: current.mvExecution?.maxImageCount ?? 0, maxVideoSeconds: Number(event.target.value) } }))} /></label><label>图片总张数<input type="number" min="0" max="500" value={projectDraft.mvExecution?.maxImageCount ?? 0} disabled={readOnly || saving} onChange={(event) => setProjectDraft((current) => ({ ...current, mvExecution: { enabled: current.mvExecution?.enabled ?? false, maxVideoSeconds: current.mvExecution?.maxVideoSeconds ?? 0, maxImageCount: Number(event.target.value) } }))} /></label></div><small>包含本项目已有生成请求及重试。按服务商当前单价核算，建议另留 30% 返工余额；不会自动充值。</small></details>
        <section className="character-settings"><header><div><strong>人物固定档案</strong><small>生成时始终从项目逐字读取，不复制进节点局部指令。</small></div><button type="button" className="button secondary" disabled={readOnly || saving} onClick={addCharacter}><Plus size={14} />添加人物</button></header>
          {projectDraft.characters.map((character) => <article key={character.id}><div className="character-settings-title"><input aria-label="人物名称" readOnly={readOnly || saving} value={character.name} onChange={(event) => updateCharacter(character.id, { name: event.target.value })} /><button type="button" className="icon-button danger" aria-label={`删除人物 ${character.name}`} disabled={readOnly || saving} onClick={() => removeCharacter(character.id)}><Trash2 size={14} /></button></div><label><span>固定外观</span><textarea rows={3} readOnly={readOnly || saving} value={character.visualDescription} onChange={(event) => updateCharacter(character.id, { visualDescription: event.target.value })} /></label><label><span>行为档案</span><textarea rows={3} readOnly={readOnly || saving} value={character.behaviorProfile} onChange={(event) => updateCharacter(character.id, { behaviorProfile: event.target.value })} /></label><label><span>声音档案</span><textarea rows={3} readOnly={readOnly || saving} value={character.voiceProfile} onChange={(event) => updateCharacter(character.id, { voiceProfile: event.target.value })} /></label></article>)}
          {!projectDraft.characters.length && <p className="settings-empty">尚未添加固定人物。只有跨场景复用的人物才需要放在项目设置中。</p>}
        </section>
      </div> : <div className="production-settings-content scene-location-workspace">
        <aside className="scene-location-tree-panel">
          <header><div><strong>地点条目</strong><small>{sceneDraft.locations.length}</small></div><button type="button" className="icon-button" aria-label="添加地点" title="添加地点" disabled={readOnly || saving} onClick={addLocation}><Plus size={15} /></button></header>
          <div className="scene-location-tree" role="tree" aria-label="地点条目">
            {sceneDraft.locations.map((location) => <div key={location.id} className={`scene-location-tree-item ${location.id === selectedLocationId ? 'active' : ''}`} role="treeitem" aria-selected={location.id === selectedLocationId}>
              <MapPin size={14} />
              {location.id === selectedLocationId ? <InlineEdit value={location.name} label="地点名称" disabled={readOnly || saving} onCommit={(name) => updateLocation(location.id, { name })} /> : <button type="button" className="scene-location-select" onClick={() => setSelectedLocationId(location.id)}>{location.name}</button>}
              {location.id === sceneDraft.defaultLocationId && <small>默认</small>}
            </div>)}
            {!sceneDraft.locations.length && <div className="scene-location-empty"><MapPin size={18} /><span>还没有地点</span><small>添加后，把空间约束收拢在一个条目里。</small></div>}
          </div>
        </aside>
        <section className="scene-location-editor">
          {selectedLocation ? <>
            <header><div><strong>地点详情</strong><small>节点或组选择这个地点时，会一起继承以下约束。</small></div><div>{selectedLocation.id === sceneDraft.defaultLocationId ? <span className="scene-location-default-state">当前默认地点</span> : <button type="button" className="button secondary" aria-label="设为默认地点" disabled={readOnly || saving} onClick={() => setSceneDraft((current) => sceneWithLocations(current, current.locations, selectedLocation.id))}>设为默认</button>}<button type="button" className="icon-button danger" aria-label={`删除地点 ${selectedLocation.name}`} title="删除地点" disabled={readOnly || saving} onClick={() => removeLocation(selectedLocation.id)}><Trash2 size={14} /></button></div></header>
            <section className="production-setting-grid scene-location-fields">{locationFields.map(([key, label, placeholder]) => <label className="production-context-field" key={key}><span>{label}</span><textarea rows={3} readOnly={readOnly || saving} value={selectedLocation[key]} placeholder={placeholder} onChange={(event) => updateLocation(selectedLocation.id, { [key]: event.target.value })} /></label>)}</section>
            <section className="scene-character-settings"><strong>地点人物</strong><small>节点和组未指定人物时，从当前所选地点继承。</small><div>{projectDraft.characters.map((character) => <label key={character.id}><input type="checkbox" disabled={readOnly || saving} checked={selectedLocation.characterIds.includes(character.id)} onChange={(event) => updateLocation(selectedLocation.id, { characterIds: event.target.checked ? [...selectedLocation.characterIds, character.id] : selectedLocation.characterIds.filter((id) => id !== character.id) })} /><span>{character.name}</span></label>)}</div>{!projectDraft.characters.length && <p className="settings-empty">先在项目设置中添加人物档案。</p>}</section>
          </> : <div className="scene-location-editor-empty"><MapPin size={24} /><strong>添加第一个地点</strong><p>每个地点独立保存 GEO、灯光、轴线、环境声和人物，避免不同空间互相污染。</p><button type="button" className="button primary" disabled={readOnly || saving} onClick={addLocation}><Plus size={14} />添加地点</button></div>}
        </section>
      </div>}
      <footer>{error && <span className="inline-error" role="alert">{error}</span>}<button type="button" className="button secondary" disabled={saving} onClick={onClose}>{readOnly ? '关闭' : '取消'}</button>{!readOnly && <button type="button" className="button primary" disabled={saving} onClick={() => void save()}>{saving ? '保存中…' : `保存${tab === 'project' ? '项目' : '画布'}设置`}</button>}</footer>
    </div>
  </div>;
}
