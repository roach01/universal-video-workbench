import { canvasGraphSchema, canvasNodeSchema, type CanvasGraph, type ProductionArtifactV1, type ProductionPlanV1 } from '@uvb/contracts';
import { DomainError } from '../common/domain-error.js';
import { hashProductionValue } from './production-hash.js';
import { productionNodeStableKey } from './production-reference.js';

type EditArtifact = Extract<ProductionArtifactV1, { kind: 'EDIT_PLAN' }>;
type ShotArtifact = Extract<ProductionArtifactV1, { kind: 'SHOT_PLAN' }>;

export function assertMvEditSlotDurations(edit: EditArtifact): void {
  for (const slot of edit.content.shots) {
    if (slot.range.endMs - slot.range.startMs < 5_000) {
      throw new DomainError('PRODUCTION_MV_SHOT_TOO_SHORT', `镜头 ${slot.shotId} 的独立视频槽位不足5秒，请合并或重新分配整片剪辑时间`, 422);
    }
  }
}

/** Project authored edit slots only. This never authors a production prompt or
 * enables generation, and never replaces a compiled/paid node with a draft. */
export function projectProductionVideoSlots(input: {
  graph: CanvasGraph;
  plan: Pick<ProductionPlanV1, 'id' | 'sessionId' | 'planHash'>;
  edit: EditArtifact;
  shots?: ShotArtifact[];
}): CanvasGraph {
  assertMvEditSlotDurations(input.edit);
  const graph = canvasGraphSchema.parse(input.graph);
  const nodes = [...graph.nodes];
  const usedIds = new Set([...nodes.map(node => node.id), ...graph.edges.map(edge => edge.id), ...(graph.groups ?? []).map(group => group.id)]);
  for (const [index, slot] of input.edit.content.shots.entries()) {
    const stableKey = productionNodeStableKey('shot-video', slot.shotId);
    const existingIndex = nodes.findIndex(node => node.stableKey === stableKey);
    const existing = nodes[existingIndex];
    if (existing && (existing.type !== 'generate.video' || existing.selectedOutputAssetId || existing.resultSnapshot
      || !existing.config.productionReadiness || !['PLANNED', 'AWAITING_PROMPT'].includes(existing.config.productionReadiness.status))) continue;
    const shot = input.shots?.find(artifact => artifact.content.shotId === slot.shotId);
    if (shot && (shot.content.editDurationMs < 5_000 || shot.content.generationDurationMs < 5_000)) {
      throw new DomainError('PRODUCTION_MV_SHOT_TOO_SHORT', `镜头 ${slot.shotId} 的独立剪辑槽位和生成母片均须至少5秒`, 422);
    }
    let id = existing?.id;
    if (!id) for (let salt = 0; salt < 100; salt += 1) {
      const candidate = `prod_n_${hashProductionValue({ stableKey, salt }).slice(0, 24)}`;
      if (!usedIds.has(candidate)) { id = candidate; usedIds.add(id); break; }
    }
    if (!id) throw new DomainError('PRODUCTION_ID_ALLOCATION_FAILED', `无法为 ${slot.shotId} 分配稳定视频节点`, 422);
    const durationMs = slot.range.endMs - slot.range.startMs;
    const mode = slot.mv?.mode ?? shot?.content.mv?.mode;
    const storyTime = slot.mv?.storyTime ?? shot?.content.mv?.storyTime;
    const next = canvasNodeSchema.parse({
      ...existing, id, stableKey, name: existing?.name ?? `镜头 ${String(index + 1).padStart(2, '0')} · 视频`, nameMode: existing?.nameMode ?? 'manual',
      type: 'generate.video', position: existing?.position ?? { x: 1360, y: 80 + index * 420 }, disabled: true,
      config: {
        prompt: '', provider: 'autodl', autoDlModel: 'minimax_h3_lightx2v_v5', resolution: '768p', aspectRatio: '16:9',
        durationSeconds: Math.min(15, Math.ceil((shot?.content.generationDurationMs ?? durationMs) / 1000)), generationCount: 1,
        productionRole: 'shot.video',
        productionPlanning: { shotId: slot.shotId, ...(mode ? { mode } : {}), ...(storyTime ? { storyTime } : {}) },
        productionReadiness: { status: shot ? 'AWAITING_PROMPT' : 'PLANNED', missing: shot ? ['视频提示词待编译'] : ['摄影方案', '视频提示词'] },
        editMapping: { timelineStartMs: slot.range.startMs, timelineEndMs: slot.range.endMs,
          sourceStartMs: shot?.content.sourceRange.startMs ?? 0, sourceEndMs: shot?.content.sourceRange.endMs ?? durationMs },
        ...(shot?.content.mv ? { mv: shot.content.mv } : {}),
      },
      productionContext: { purpose: shot?.content.narrativePurpose ?? slot.entryReason, characterIds: shot?.content.characterIds ?? [] },
      productionSource: { planId: input.plan.id, planHash: input.plan.planHash, compilerVersion: 'production-video-projection.v2',
        artifactRefs: [{ artifactId: input.edit.id, contentHash: input.edit.contentHash }, ...(shot ? [{ artifactId: shot.id, contentHash: shot.contentHash }] : [])] },
    });
    if (existingIndex >= 0) nodes[existingIndex] = next;
    else nodes.push(next);
  }
  return canvasGraphSchema.parse({ ...graph, nodes });
}
