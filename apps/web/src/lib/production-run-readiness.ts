/** Pending media inputs can be queued; incomplete authored plans cannot. */
export function productionRunDisabledReason(nodeType: string, config: Record<string, unknown>): string {
  if (nodeType !== 'generate.video') return '';
  const readiness = config.productionReadiness;
  if (!readiness || typeof readiness !== 'object' || !('status' in readiness)) return '';
  switch (readiness.status) {
    case 'PLANNED': return '待摄影方案，完成后才能生成';
    case 'AWAITING_PROMPT': return '待视频提示词，完成后才能生成';
    case 'NEEDS_REPAIR': return '提示词需要修订，修复后才能生成';
    default: return '';
  }
}
