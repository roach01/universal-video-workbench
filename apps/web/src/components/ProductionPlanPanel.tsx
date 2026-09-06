import { CircleAlert } from 'lucide-react';
import type { CanvasNode } from '@uvb/contracts';
import { useState } from 'react';
import type { ProductionPanelState } from '../lib/production-plan-events';
import { readableReferenceText } from '../lib/production-reference-labels';
import ProductionArtifactViewer from './ProductionArtifactViewer';
import ProductionShotLibrary from './ProductionShotLibrary';

const roleLabels: Record<string, string> = {
  STORY_EDITOR: '剧本编辑',
  CONTINUITY_DESIGNER: '连续性设计',
  EDITOR: '剪辑与节奏',
  CINEMATOGRAPHER: '摄影与调度',
  PROMPT_AUTHOR: '生成提示词',
  CRITIC: '独立质检',
  MEDIA_QC: '成片质检',
};
const profileLabels: Record<string, string> = {
  DIRECT_EDIT: '直接修改', SINGLE_SHOT: '单镜头', MULTI_SHOT: '多镜头', STORY_TO_PRODUCTION: '故事制片', MEDIA_REVIEW: '媒体复核',
};
const artifactLabels: Record<string, string> = {
  STORY: '剧本', ASSET_BIBLE: '人物与场景设定', EDIT_PLAN: '节奏表', SHOT_PLAN: '镜头方案', PROMPT_PACKAGE: '生成提示词',
};
const gateOwners: Record<string, string> = {
  SCHEMA: '主导演', APPROVAL: '用户 / 主导演', ROLE_COMPLETION: '主导演', TEMPORAL: '剪辑与节奏',
  CONTINUITY: '连续性 / 摄影', PROMPT: '提示词设计', PROVIDER: '提示词 / 主导演', REVIEW: '独立质检',
  COMPILE: '画布编译器', COMMIT_SAFETY: '主导演',
};

export default function ProductionPlanPanel({ state, sessionId, canvasNodes = [] }: { state: ProductionPanelState; sessionId?: string; canvasNodes?: CanvasNode[] }) {
  const [selected, setSelected] = useState<ProductionPanelState['artifacts'][number] | null>(null);
  const [showAllShots, setShowAllShots] = useState(false);
  const failedRole = state.roles.some((role) => role.status === 'FAILED');
  const interruptedRole = state.roles.some((role) => role.status === 'INTERRUPTED');
  const runningRole = state.roles.some((role) => role.status === 'RUNNING');
  const overall = state.committedRevision !== null ? '已写入画布'
    : state.gate?.valid === false ? '门禁阻塞'
      : state.preview?.requiresApproval ? '等待风险确认'
        : state.preview ? '编译预览就绪'
          : failedRole ? '专业任务需重试'
            : runningRole ? '专业制作中' : interruptedRole ? '专业任务已中断' : state.roles.some(role => role.required && role.status === 'PENDING') ? '等待专业任务' : '专业任务已完成';
  const summary = state.preview?.summary;
  const wholeFilmArtifacts = state.artifacts.filter(artifact => ['STORY', 'ASSET_BIBLE', 'EDIT_PLAN'].includes(artifact.kind));
  const shotArtifacts = state.artifacts.filter(artifact => !wholeFilmArtifacts.includes(artifact));
  const artifactLabel = (artifact: ProductionPanelState['artifacts'][number]) => `${artifact.shotId ? `${artifact.shotId} · ` : ''}${artifactLabels[artifact.kind] ?? artifact.kind}`;
  const artifactNames = Object.fromEntries(state.artifacts.map(artifact => [artifact.id, artifactLabel(artifact)]));
  const artifactBadge = (artifact: ProductionPanelState['artifacts'][number]) => <button type="button" id={`production-artifact-${artifact.id}`} key={artifact.id} title="查看完整制片产物" disabled={!sessionId} onClick={() => setSelected(artifact)}>{artifactLabel(artifact)}<b>v{artifact.version}</b></button>;
  const totalChanges = summary ? summary.createNodes + summary.updateNodes + summary.deleteNodes
    + summary.createGroups + summary.updateGroups + summary.deleteGroups + summary.connectEdges + summary.disconnectEdges : 0;
  return <><details className={`agent-production-plan${state.gate?.valid === false || failedRole ? ' blocked' : state.committedRevision !== null ? ' committed' : ''}`} aria-label="制片计划进度" open>
    <summary>
      <div><small>Production Plan</small><strong>{profileLabels[state.profile] ?? state.profile}</strong></div>
      <span>{overall}</span>
    </summary>
    <div className="agent-production-body">
      <ol className="agent-production-roles">
        {state.roles.map((role) => <li key={role.role} className={`state-${role.status.toLowerCase()}`}>
          <i />
          <span><strong>{roleLabels[role.role] ?? role.role}</strong><small>{role.progress ? `${role.progress.completed}/${role.progress.total} 镜` : role.required ? '必需' : '按需'}</small></span>
          <em>{role.status === 'PENDING' ? '等待' : role.status === 'RUNNING' ? '进行中' : role.status === 'SUCCEEDED' ? role.role === 'CRITIC' ? state.reviewBlocking ? '需修订' : '本批已审' : '完成' : role.status === 'INTERRUPTED' ? '已中断' : '失败'}</em>
        </li>)}
      </ol>
      {(state.artifacts.length > 0 || state.reviewCount > 0) && <div className="agent-production-evidence" aria-label="制片产物与评审">
        {sessionId && <button type="button" onClick={() => setShowAllShots(true)}>查看全部分镜</button>}
        {wholeFilmArtifacts.map(artifactBadge)}
        {state.reviewCount > 0 && <span className={state.reviewBlocking ? 'blocked' : ''}>独立评审<b>{state.reviewCount}</b></span>}
      </div>}
      {shotArtifacts.length > 0 && <details className="agent-production-artifact-details">
        <summary>分镜与生成稿 · {shotArtifacts.length}</summary>
        <div className="agent-production-evidence">{shotArtifacts.map(artifactBadge)}</div>
      </details>}
      {summary && <div className="agent-production-preview" aria-label="编译预览摘要">
        <div><span>{summary.referenceOnly ? '参考图预览' : summary.pilotShotIds ? '本批节点预览' : '全片节点预览'}</span></div>
        {summary.pilotShotIds && <small>{summary.referenceOnly ? '准备参考图' : '本批镜头'} {summary.pilotShotIds.join('、')}，完整 MV 尚未完成</small>}
        {summary.timeline.length > 0 && <div className="agent-production-timeline" aria-label="镜头时长覆盖">
          {summary.timeline.map((shot, index) => <span key={shot.shotId} style={{ flexGrow: shot.editDurationMs }} title={`${shot.shotId} · 成片 ${shot.editDurationMs / 1_000}s · 生成 ${shot.generationDurationMs / 1_000}s · 取用 ${shot.sourceStartMs / 1_000}-${shot.sourceEndMs / 1_000}s`}><b>{index + 1}</b><small>{Number((shot.editDurationMs / 1_000).toFixed(1))}s / 母片 {Number((shot.generationDurationMs / 1_000).toFixed(1))}s</small></span>)}
        </div>}
        <dl>
          <div><dt>镜头</dt><dd>{summary.shotCount}</dd></div>
          <div><dt>{summary.pilotShotIds ? '全曲' : '时长'}</dt><dd>{Number((summary.totalDurationMs / 1_000).toFixed(1))}s</dd></div>
          <div><dt>变更</dt><dd>{totalChanges}</dd></div>
          <div><dt>风险</dt><dd>{state.preview!.requiresApproval ? '需确认' : '纯新增'}</dd></div>
        </dl>
        {state.preview!.warnings.length > 0 && <small>{state.preview!.warnings.length} 条非阻塞提醒</small>}
        {state.committedRevision !== null && <small>已原子写入 revision {state.committedRevision}</small>}
      </div>}
      {state.gate?.valid === false && <details className="agent-production-gates" open>
        <summary><CircleAlert size={13} /><span>{state.gate.issues.length || '未知'} 项门禁需要修正</span></summary>
        <ul>{state.gate.issues.map((issue, index) => <li key={`${issue.code}-${index}`}>
          <div><em>{gateOwners[issue.gate] ?? '主导演'}</em></div>
          <span>{readableReferenceText(issue.message, artifactNames)}</span>
          {issue.artifactId && <a href={`#production-artifact-${issue.artifactId}`} onClick={event => { const artifact = state.artifacts.find(item => item.id === issue.artifactId); if (artifact && sessionId) { event.preventDefault(); setSelected(artifact); } }}>{artifactNames[issue.artifactId] || '相关制片产物'}</a>}
          {issue.suggestedFix && <small>{readableReferenceText(issue.suggestedFix, artifactNames)}</small>}
          <details className="asset-reference-technical"><summary>诊断详情</summary><code>{issue.code}{issue.targetPath ? ` · ${issue.targetPath}` : ''}</code></details>
        </li>)}</ul>
      </details>}
    </div>
  </details>{selected && sessionId && <ProductionArtifactViewer key={`${sessionId}:${selected.id}`} sessionId={sessionId} artifactId={selected.id} title={artifactLabel(selected)} canvasNodes={canvasNodes} reviewVerdict={state.artifacts.find(artifact => artifact.id === selected.id)?.reviewVerdict} onClose={() => setSelected(null)} />}{showAllShots && sessionId && <ProductionShotLibrary sessionId={sessionId} canvasNodes={canvasNodes} reviewVerdicts={Object.fromEntries(state.artifacts.map(artifact => [artifact.id, artifact.reviewVerdict]))} onClose={() => setShowAllShots(false)} />}</>;
}
