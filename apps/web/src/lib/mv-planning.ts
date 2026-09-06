import type { CanvasNode, NodeRuntimeDto, ProductionScriptSummary } from '@uvb/contracts';

type Shot = Extract<CanvasNode, { type: 'generate.video' }>;
type Planning = { mode?: 'story' | 'performance' | 'insert' | undefined; storyTime?: string | undefined };

export function mvShotPlanning(node: Shot, summary?: ProductionScriptSummary): Planning {
  const shotId = node.config.productionPlanning?.shotId ?? node.config.mv?.takeId;
  const accepted = summary?.acceptedMvPlan?.slots.find(slot => slot.shotId === shotId);
  // Old edit-only placeholders acquired mv defaults during parsing. Those
  // defaults contain no authored information and cannot classify a shot.
  const authored = node.config.productionReadiness?.status === 'PLANNED' ? undefined : node.config.mv;
  return {
    mode: accepted?.mode ?? node.config.productionPlanning?.mode ?? authored?.mode,
    storyTime: accepted?.storyTime ?? node.config.productionPlanning?.storyTime ?? authored?.storyTime,
  };
}

export function mvPlanRatio(shots: Shot[], summary?: ProductionScriptSummary): string {
  const accepted = summary?.acceptedMvPlan;
  const slots = accepted?.slots ?? shots.map(node => ({
    ...mvShotPlanning(node),
    startMs: node.config.editMapping?.timelineStartMs ?? 0,
    endMs: node.config.editMapping?.timelineEndMs ?? 0,
  }));
  const durations = { performance: 0, story: 0, insert: 0, unknown: 0 };
  for (const slot of slots) durations[slot.mode ?? 'unknown'] += Math.max(0, slot.endMs - slot.startMs);
  const total = Object.values(durations).reduce((sum, value) => sum + value, 0);
  if (!total) return '';
  const parts = ([['performance', '对口型'], ['story', '剧情'], ['insert', '空镜'], ['unknown', '待定义']] as const)
    .filter(([mode]) => durations[mode] > 0)
    .map(([mode, label]) => `${label} ${Math.round(durations[mode] / total * 100)}%`);
  return `${accepted ? '已采纳规划' : '镜头分类'}${durations.unknown ? '（部分待定义）' : ''} · ${parts.join(' / ')}`;
}

export function mvShotDescription(node: Shot, summary?: ProductionScriptSummary): string {
  const planning = mvShotPlanning(node, summary);
  const label = planning.mode ? {
    performance: node.config.mv?.performanceMode === 'generated-vocal' ? '演唱' : '对口型', story: '剧情', insert: '空镜',
  }[planning.mode] : '作用待确定';
  return `${label} · ${planning.storyTime ?? '年代待确定'}`;
}

export function mvShotStatus(node: Shot, runtime?: NodeRuntimeDto): string {
  // Live submission/results remain authoritative when reference readiness was
  // captured before this run generated its upstream images.
  if (runtime?.status && runtime.status !== 'SUCCEEDED') return {
    WAITING: '等待执行', SUBMITTING: '提交中', RUNNING: '生成中', FAILED: '生成失败',
    BLOCKED: '上游阻塞', NEEDS_REVIEW: '需核实提交', CANCELLED: '已取消',
  }[runtime.status];
  if (node.mediaReview?.status === 'accepted') return '已采纳';
  if (node.mediaReview?.status === 'rejected') return '待修复';
  if (runtime?.status === 'SUCCEEDED') return '生成完成 · 待初审';
  const readiness = node.config.productionReadiness?.status;
  if (readiness && readiness !== 'READY') return {
    PLANNED: '等待摄影', AWAITING_PROMPT: '等待提示词', AWAITING_REFERENCE: '等待参考', NEEDS_REPAIR: '需要修订',
  }[readiness];
  return node.disabled ? '待编译 / 已停用' : '未生成';
}
