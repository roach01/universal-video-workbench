import { productionArtifactV1Schema, type AssetDto, type CanvasNode, type ProductionArtifactV1, type ProductionReferenceAssignment } from '@uvb/contracts';
import { X } from 'lucide-react';
import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { apiJson } from '../lib/api';
import { createReferenceTextFormatter, productionCanvasReferences, productionReferenceNames } from '../lib/production-reference-labels';
import AssetReferenceList, { collectReferencedAssetIds, useAssetReferences } from './AssetReferenceList';

const emptyArtifacts: ProductionArtifactV1[] = [];
const emptyNodes: CanvasNode[] = [];
const emptyNames: Record<string, string> = {};
const ReferenceContext = createContext<{ names: Record<string, string>; assets: AssetDto[]; sourceAssetIds: Record<string, string[]>; loading: boolean; readable: (value: string) => string }>({ names: {}, assets: [], sourceAssetIds: {}, loading: false, readable: value => value });
const referenceRoles: Record<string, string> = { style: '风格参考', subject: '人物 / 主体', scene: '场景参考', keyframe: '关键帧', motion: '动作参考', audio: '音频参考' };
const promptSectionLabels: Record<string, string> = { subject_definitions: '人物与参考定义', summary: '镜头概述', retention_analysis: '参考保留要求', detailed_description: '完整动作与画面描述', overall_soundscape: '环境与现场声音', non_diegetic_music: '配乐' };

const isAssetSource = (kind: string) => kind === 'USER_ASSET' || kind === 'PROJECT_ASSET';
const seconds = (ms: number) => `${Number((ms / 1_000).toFixed(3))}s`;
const range = (value: { startMs: number; endMs: number }) => `${seconds(value.startMs)}–${seconds(value.endMs)}`;
export function productionArtifactStatusLabel(artifact?: ProductionArtifactV1, verdict?: string) {
  if (!artifact) return '待编写';
  if (artifact.status === 'INVALIDATED') return '待复核 · 原稿保留';
  const state = artifact.status === 'ACCEPTED' ? '已采纳' : '草稿';
  const review = verdict === 'PASS' ? '文本评审通过'
    : verdict === 'PASS_WITH_WARNINGS' ? '文本评审通过 · 有提醒'
      : verdict === 'CHANGES_REQUIRED' ? '文本评审要求修订' : '';
  return review ? `${state} · ${review}` : state;
}
function Section({ title, children }: { title: string; children: ReactNode }) {
  return <section><h3>{title}</h3>{children}</section>;
}
function Text({ title, value }: { title: string; value: string }) {
  const { readable } = useContext(ReferenceContext);
  return value ? <Section title={readable(title)}><p>{readable(value)}</p></Section> : null;
}

function Reference({ reference }: { reference: ProductionReferenceAssignment }) {
  const { names, assets, sourceAssetIds, loading, readable } = useContext(ReferenceContext);
  const description = readable(reference.description || (reference.continuityKey ? names[reference.continuityKey] || '' : ''));
  const assetIds = reference.sourceKind === 'ASSET' ? [reference.sourceId] : sourceAssetIds[reference.sourceId] || [];
  return <div><span className="production-reference-role">{referenceRoles[reference.role] || '参考素材'}{reference.frameAnchor && ` · ${reference.frameAnchor === 'first' ? '首帧' : '尾帧'}`}{reference.appearanceScope && ` · ${reference.appearanceScope === 'identity-only' ? '仅身份' : '本场造型'}`}</span>
    {assetIds.length > 0 ? <><AssetReferenceList assetIds={assetIds} assets={assets} loading={loading} labels={description ? { [reference.sourceId]: description } : {}} />{reference.sourceKind !== 'ASSET' && names[reference.sourceId] && <small className="production-artifact-reference-note">来源：{names[reference.sourceId]}</small>}</>
      : <><strong>{names[reference.sourceId] || description || (reference.sourceKind === 'ARTIFACT' ? '关联制片产物' : '关联画布节点')}</strong><details className="asset-reference-technical"><summary>引用来源</summary><code>{reference.sourceId}</code></details></>}
    {description && names[reference.sourceId] !== description && <p className="production-reference-description">{description}</p>}
  </div>;
}

export function ProductionArtifactContent({ artifact, relatedArtifacts = emptyArtifacts, referenceNames = emptyNames, canvasNodes = emptyNodes }: { artifact: ProductionArtifactV1; relatedArtifacts?: ProductionArtifactV1[]; referenceNames?: Record<string, string>; canvasNodes?: CanvasNode[] }) {
  const canvasReferences = useMemo(() => productionCanvasReferences(canvasNodes, relatedArtifacts), [canvasNodes, relatedArtifacts]);
  const sourceIds = artifact.kind === 'PROMPT_PACKAGE' ? artifact.content.references.filter(reference => reference.sourceKind !== 'ASSET').map(reference => reference.sourceId)
    : artifact.kind === 'ASSET_BIBLE' ? [...artifact.content.referenceAssignments.filter(reference => reference.sourceKind !== 'ASSET').map(reference => reference.sourceId), ...artifact.content.characters.filter(character => !isAssetSource(character.identitySource.sourceKind)).map(character => character.identitySource.sourceId), ...artifact.content.costumes.filter(costume => !isAssetSource(costume.source.sourceKind)).map(costume => costume.source.sourceId)] : [];
  const ids = [...collectReferencedAssetIds(artifact.content), ...sourceIds.flatMap(id => id ? canvasReferences.assetIds[id] || [] : [])];
  const resolved = useAssetReferences(ids);
  const names = useMemo(() => ({
    ...productionReferenceNames([...relatedArtifacts, artifact]), ...canvasReferences.names, ...referenceNames,
    ...Object.fromEntries(resolved.items.map(asset => [asset.id, asset.originalName])),
  }), [artifact, relatedArtifacts, canvasReferences.names, referenceNames, resolved.items]);
  const readable = useMemo(() => createReferenceTextFormatter(names), [names]);
  return <ReferenceContext.Provider value={{ names, assets: resolved.items, sourceAssetIds: canvasReferences.assetIds, loading: resolved.loading, readable }}>
    {resolved.error && <p className="production-artifact-reference-note" role="alert">{resolved.error} <button type="button" onClick={resolved.retry}>重试</button></p>}
    <ArtifactBody artifact={artifact} />
  </ReferenceContext.Provider>;
}

function ArtifactBody({ artifact }: { artifact: ProductionArtifactV1 }) {
  const { names, readable } = useContext(ReferenceContext);
  if (artifact.kind === 'SHOT_PLAN') {
    const shot = artifact.content;
    return <>
      <div className="production-artifact-facts"><span>成片位置 {range(shot.editRange)}</span><span>母片 {seconds(shot.generationDurationMs)}</span><span>取用 {range(shot.sourceRange)}</span></div>
      {shot.sceneInstanceId && <Text title="场次" value={names[shot.sceneInstanceId] || "场次待关联"} />}
      {Boolean(shot.characterLooks?.length) && <Section title="本镜人物造型"><dl>{shot.characterLooks!.map(look => <div key={look.characterId}><dt>{names[look.characterId] || "人物"}</dt><dd>{names[look.costumeId] || "造型待关联"}</dd></div>)}</dl></Section>}
      <Text title="叙事目的" value={shot.narrativePurpose} /><Text title="起始调度" value={shot.firstFrameBlocking} />
      <Section title="母片动作时序"><ol className="production-artifact-timing">{shot.generationTiming.map((entry, index) => <li key={index}><time>{range(entry.range)}</time><p>{readable(entry.action)}</p></li>)}</ol></Section>
      <Text title="动作要求" value={shot.action} /><Text title="运镜与构图" value={[shot.camera.primaryMove, shot.camera.framing, shot.camera.axisRule].join('\n')} />
      <Text title="表演" value={shot.performance} /><Text title="对白" value={shot.dialogue} /><Text title="声音" value={shot.audio} />
      <div className="production-artifact-states">{[['起始状态', shot.startState], ['取用终态', shot.endState]].map(([title, value]) => {
        const state = value as typeof shot.startState;
        return <Section key={String(title)} title={String(title)}><dl>{[...state.characterStates.map(item => [names[item.characterId] || '人物', item.state]), ...state.propStates.map(item => [names[item.continuityKey] || '道具', item.state])].map(([key, text], index) => <div key={index}><dt>{key}</dt><dd>{readable(text!)}</dd></div>)}</dl><p>{readable(state.screenDirection)}</p></Section>;
      })}</div>
    </>;
  }
  if (artifact.kind === 'PROMPT_PACKAGE') {
    const prompt = artifact.content;
    return <>
      <div className="production-artifact-facts"><span>{prompt.modelId}</span><span>{prompt.resolution}</span><span>{prompt.mediaType === 'VIDEO' ? seconds(prompt.generationDurationMs) : prompt.size}</span></div>
      <p className="production-artifact-note">这是编译前的提示词方案。参考编号在编译时绑定，实际提交文字以视频节点的最终提示词为准。</p>
      <Section title="参考素材及职责"><dl>{prompt.references.map((reference, index) => <Reference key={index} reference={reference} />)}</dl></Section>
      {prompt.mediaType === 'VIDEO' ? Object.entries(prompt.sections).map(([title, value]) => <Text key={title} title={promptSectionLabels[title] || title} value={value} />) : <Text title="图片提示词" value={prompt.authoredPrompt} />}
    </>;
  }
  if (artifact.kind === 'STORY') {
    const story = artifact.content;
    return <><Text title={story.title} value={story.logline} /><Text title="冲突与代价" value={`${story.conflict}\n${story.stakes}`} /><Text title="转折" value={story.reversal} />
      <Section title="故事段落"><ol className="production-artifact-timing">{story.beats.map(beat => <li key={beat.id}><time>{range(beat.range)}</time><div><p>{readable(beat.action)}</p><small>{readable(beat.purpose)} · {readable(beat.emotionalChange)}</small></div></li>)}</ol></Section>
      <Text title="结局" value={story.ending} /><Text title="视觉与声音" value={[story.visualStyleBaseline, story.cameraLanguageBaseline, story.audioBaseline].join('\n')} /><Text title="制作说明" value={story.productionNotes.join('\n')} /></>;
  }
  if (artifact.kind === 'EDIT_PLAN') {
    const edit = artifact.content;
    return <><div className="production-artifact-facts"><span>{edit.shots.length} 镜</span><span>全片 {seconds(edit.totalDurationMs)}</span></div><Text title="节奏说明" value={edit.rhythmNotes} /><Text title="能量变化" value={edit.energyCurveNotes} />
      <Section title="剪辑槽位"><ol className="production-artifact-timing">{edit.shots.map(shot => <li key={shot.shotId}><time>{names[shot.shotId] || '分镜'}<br />{range(shot.range)}</time><div><p>{readable(shot.entryReason)}</p><p>{readable(shot.exitReason)}</p><small>{readable(shot.durationReason)}{shot.transitionIntent && ` · ${readable(shot.transitionIntent)}`}</small></div></li>)}</ol></Section></>;
  }
  const bible = artifact.content;
  return <>
    <Section title="人物">{bible.characters.map(item => <section key={item.id}><Text title={item.name} value={[item.visualDescription, item.behaviorProfile, item.voiceProfile].filter(Boolean).join('\n')} />{item.identitySource.sourceId && <Reference reference={{ sourceKind: isAssetSource(item.identitySource.sourceKind) ? 'ASSET' : 'CANVAS_NODE', sourceId: item.identitySource.sourceId, role: 'subject', continuityKey: item.continuityKey, description: `${item.name}的身份参考` }} />}</section>)}</Section>
    <Section title="服装">{bible.costumes.map(item => <section key={item.id}><Text title={names[item.id] || '人物服装'} value={[item.description, item.designMode === 'scene-designed' ? '按场次设计' : item.designMode === 'preserve-source' ? '按用户要求保留原造型' : '', item.sceneInstanceIds?.length ? `适用场次：${item.sceneInstanceIds.map(id => names[id] || '场次待关联').join('、')}` : '', item.retentionReason].filter(Boolean).join('\n')} />{item.source.sourceId && <Reference reference={{ sourceKind: isAssetSource(item.source.sourceKind) ? 'ASSET' : 'CANVAS_NODE', sourceId: item.source.sourceId, role: 'subject', continuityKey: item.continuityKey, description: `${names[item.id] || '服装'}参考` }} />}</section>)}</Section>
    <Section title="地点">{bible.locations.map(item => <Text key={item.id} title={item.name} value={[item.location, item.geo, item.lighting, item.axis].join('\n')} />)}</Section>
    <Section title="道具及状态变化">{bible.props.map(item => <Text key={item.id} title={item.name} value={[item.fixedStructure, item.scale, item.state0 && `起始：${item.state0}`, item.triggerAction && `触发：${item.triggerAction}`, item.state1 && `结果：${item.state1}`].filter(Boolean).join('\n')} />)}</Section>
    {bible.referenceAssignments.length > 0 && <Section title="参考素材及职责"><dl>{bible.referenceAssignments.map((reference, index) => <Reference key={index} reference={reference} />)}</dl></Section>}
  </>;
}

export default function ProductionArtifactViewer({ sessionId, artifactId, title, reviewVerdict, canvasNodes = emptyNodes, onClose }: { sessionId: string; artifactId: string; title: string; reviewVerdict?: string | undefined; canvasNodes?: CanvasNode[]; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [artifact, setArtifact] = useState<ProductionArtifactV1 | null>(null);
  const [relatedArtifacts, setRelatedArtifacts] = useState<ProductionArtifactV1[]>([]);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    setArtifact(null); setError('');
    void apiJson<ProductionArtifactV1[]>(`agent-sessions/${encodeURIComponent(sessionId)}/artifacts`, { signal: controller.signal })
      .then(artifacts => {
        const selected = artifacts.find(item => item.id === artifactId);
        if (!selected) throw new Error('未找到这份产物，请刷新制片进度后重试。');
        if (!controller.signal.aborted) { setRelatedArtifacts(artifacts); setArtifact(productionArtifactV1Schema.parse(selected)); }
      }).catch(reason => { if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : '产物加载失败'); });
    return () => controller.abort();
  }, [sessionId, artifactId, attempt]);
  return createPortal(<dialog ref={dialog} className="production-artifact-dialog" aria-labelledby="production-artifact-title" onCancel={event => { event.preventDefault(); onClose(); }} onClick={event => { if (event.target === event.currentTarget) onClose(); }}>
    <div className="production-artifact-sheet"><header><div><h2 id="production-artifact-title">{title}</h2><small>{artifact ? `v${artifact.artifactVersion} · ${productionArtifactStatusLabel(artifact, reviewVerdict)}` : '正在读取完整正文'}</small></div><button type="button" className="icon-button" aria-label="关闭制片产物" onClick={onClose}><X size={17} /></button></header>
      <div className="production-artifact-body">{error ? <div role="alert"><p>{error}</p><button type="button" className="button secondary" onClick={() => setAttempt(value => value + 1)}>重新加载</button></div> : artifact ? <><ProductionArtifactContent artifact={artifact} relatedArtifacts={relatedArtifacts} canvasNodes={canvasNodes} /><details className="production-artifact-raw"><summary>完整结构化原文</summary><pre>{JSON.stringify(artifact, null, 2)}</pre></details></> : <p role="status">加载中…</p>}</div>
    </div>
  </dialog>, document.body);
}
