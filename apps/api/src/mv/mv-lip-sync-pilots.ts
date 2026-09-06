import { HttpStatus } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { canvasGraphSchema, projectProductionContextSchema, type CanvasGraph, type CanvasNode } from '@uvb/contracts';
import { DomainError } from '../common/domain-error.js';
import type { PrismaService } from '../prisma/prisma.service.js';
import { isMvReviewHashCurrent } from '../projects/canvas.service.js';

export interface MvLipSyncPilotGate {
  enabled: boolean;
  pilotNodeIds: string[];
  blockedNodeIds: string[];
  reason: 'NOT_REQUIRED' | 'PILOTS_NEED_PLANNING' | 'PILOTS_AWAITING_REVIEW' | 'PILOTS_ACCEPTED';
}

interface PilotGateInput {
  userId: string;
  projectId: string;
  canvasId: string;
  /** Optional caller scope prevents a story-only run from locking the pilots. */
  targetNodeIds?: string[];
}

function isLipSync(node: CanvasNode): node is Extract<CanvasNode, { type: 'generate.video' }> {
  return node.type === 'generate.video' && node.config.mv?.mode === 'performance' && node.config.mv.performanceMode !== 'generated-vocal';
}

/** All approval checks use the live canvas, never a frozen Run snapshot.
 * The first eligible submission locks two IDs with a project CAS. Polling an
 * already submitted provider task must not call this submission-only gate.
 */
export async function resolveMvLipSyncPilotGate(prisma: Pick<PrismaService, 'canvas' | 'project'>, input: PilotGateInput): Promise<MvLipSyncPilotGate> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const canvas = await prisma.canvas.findFirst({ where: { id: input.canvasId, projectId: input.projectId, deletedAt: null, project: { userId: input.userId, deletedAt: null } }, include: { project: true } });
    if (!canvas) throw new DomainError('CANVAS_NOT_FOUND', '口型试片所属画布不存在', HttpStatus.NOT_FOUND);
    const policy = projectProductionContextSchema.parse(canvas.project.productionContext ?? {});
    if (!policy.mvExecution?.enabled || policy.mvReviewMode === 'agent') return { enabled: false, pilotNodeIds: [], blockedNodeIds: [], reason: 'NOT_REQUIRED' };
    const graph = canvasGraphSchema.parse(canvas.graph);
    const lipSync = graph.nodes.filter(isLipSync).sort((a, b) => (a.config.editMapping?.timelineStartMs ?? Number.MAX_SAFE_INTEGER) - (b.config.editMapping?.timelineStartMs ?? Number.MAX_SAFE_INTEGER) || a.id.localeCompare(b.id));
    if (!lipSync.length || input.targetNodeIds && !lipSync.some(node => input.targetNodeIds!.includes(node.id))) {
      return { enabled: true, pilotNodeIds: policy.mvLipSyncPilotNodeIds ?? [], blockedNodeIds: [], reason: 'NOT_REQUIRED' };
    }
    let pilotNodeIds = policy.mvLipSyncPilotNodeIds;
    if (!pilotNodeIds) {
      const timed = lipSync.filter(node => node.config.editMapping);
      if (timed.length < 2) return { enabled: true, pilotNodeIds: [], blockedNodeIds: lipSync.map(node => node.id), reason: 'PILOTS_NEED_PLANNING' };
      pilotNodeIds = timed.slice(0, 2).map(node => node.id);
      const saved = canvas.project.productionContext && typeof canvas.project.productionContext === 'object' && !Array.isArray(canvas.project.productionContext) ? canvas.project.productionContext : {};
      const lock = await prisma.project.updateMany({ where: { id: input.projectId, userId: input.userId, deletedAt: null, updatedAt: canvas.project.updatedAt }, data: {
        productionContext: { ...saved, mvLipSyncPilotNodeIds: pilotNodeIds } as Prisma.InputJsonValue,
        updatedAt: new Date(Math.max(Date.now(), canvas.project.updatedAt.getTime() + 1)),
      } });
      if (lock.count !== 1) continue;
    }
    const accepted = pilotNodeIds.every(id => {
      const node = graph.nodes.find(item => item.id === id);
      return Boolean(node && isLipSync(node) && !node.disabled && node.selectedOutputAssetId
        && node.mediaReview?.status === 'accepted' && node.mediaReview.assetId === node.selectedOutputAssetId
        && isMvReviewHashCurrent(node.mediaReview.graphHash, graph, node.id, canvas.project.productionContext, canvas.productionContext));
    });
    return { enabled: true, pilotNodeIds, blockedNodeIds: accepted ? [] : lipSync.filter(node => !pilotNodeIds!.includes(node.id)).map(node => node.id), reason: accepted ? 'PILOTS_ACCEPTED' : 'PILOTS_AWAITING_REVIEW' };
  }
  throw new DomainError('MV_LIP_SYNC_PILOT_SELECTION_CONFLICT', '项目设置正在变化，口型试片选择尚未锁定，请重新提交', HttpStatus.CONFLICT);
}

/** Exclude blocked branches only. Independent story/image work stays runnable. */
export function mvLipSyncBlockedExecutionIds(graph: CanvasGraph, gate: MvLipSyncPilotGate): Set<string> {
  const blocked = new Set(gate.blockedNodeIds);
  let changed = true;
  while (changed) {
    changed = false;
    for (const edge of graph.edges) if (blocked.has(edge.source) && !blocked.has(edge.target)) { blocked.add(edge.target); changed = true; }
  }
  return blocked;
}

export function mvLipSyncPilotGateError(gate: MvLipSyncPilotGate): DomainError {
  return new DomainError(gate.reason === 'PILOTS_NEED_PLANNING' ? 'MV_LIP_SYNC_PILOT_PLANNING_REQUIRED' : 'MV_LIP_SYNC_PILOT_REVIEW_REQUIRED',
    gate.reason === 'PILOTS_NEED_PLANNING' ? '先完成至少两个对口型镜头的规划，再制作试片；其他剧情可以继续。' : '先初审已锁定的两段对口型试片，采纳当前候选后再生成剩余表演；其他剧情可以继续。',
    HttpStatus.CONFLICT, { pilotNodeIds: gate.pilotNodeIds, blockedNodeIds: gate.blockedNodeIds });
}

export async function assertMvLipSyncPilotAccess(prisma: Pick<PrismaService, 'canvas' | 'project'>, input: PilotGateInput & { nodeId: string }): Promise<void> {
  const gate = await resolveMvLipSyncPilotGate(prisma, { ...input, targetNodeIds: [input.nodeId] });
  if (gate.blockedNodeIds.includes(input.nodeId)) throw mvLipSyncPilotGateError(gate);
}
