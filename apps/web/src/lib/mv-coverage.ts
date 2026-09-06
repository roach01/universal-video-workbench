import type { CanvasNode } from '@uvb/contracts';

/** Coverage uses the union of reviewed edit ranges, never generated-duration totals. */
export function mvCoverage(nodes: CanvasNode[]) {
  const shots = nodes.filter((node) => node.type === 'generate.video');
  const totalMs = Math.max(0, ...shots.map((node) => node.config.editMapping?.timelineEndMs ?? 0));
  const ranges = shots.flatMap((node) => {
    const edit = node.config.editMapping;
    if (node.disabled || !edit || !node.selectedOutputAssetId || node.mediaReview?.status !== 'accepted' || node.mediaReview.assetId !== node.selectedOutputAssetId) return [];
    if (edit.sourceStartMs < 0 || edit.sourceEndMs > node.config.durationSeconds * 1000 || edit.sourceEndMs - edit.sourceStartMs !== edit.timelineEndMs - edit.timelineStartMs) return [];
    return [{ startMs: edit.timelineStartMs, endMs: edit.timelineEndMs }];
  }).sort((a, b) => a.startMs - b.startMs);
  let endMs = 0;
  let coveredMs = 0;
  const gaps: Array<{ startMs: number; endMs: number }> = [];
  for (const range of ranges) {
    if (range.startMs > endMs) gaps.push({ startMs: endMs, endMs: range.startMs });
    coveredMs += Math.max(0, range.endMs - Math.max(endMs, range.startMs));
    endMs = Math.max(endMs, range.endMs);
  }
  if (endMs < totalMs) gaps.push({ startMs: endMs, endMs: totalMs });
  return { totalMs, coveredMs, gaps };
}
