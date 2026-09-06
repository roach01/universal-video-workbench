import { z } from 'zod';
import type { ProductionRole } from '@uvb/contracts';

export const assetInspectInputSchema = z.object({
  assetId: z.string().min(1).max(128),
  view: z.enum(['facts', 'image']).default('facts'),
}).strict();

export const specialistToolSchemas = {
  production_progress: z.object({ message: z.string().trim().min(1).max(600) }).strict(),
  production_read_artifact: z.object({ artifactId: z.string().min(1).max(128) }).strict(),
  production_validate_output: z.object({ outputJson: z.string().min(1).max(240_000) }).strict(),
  production_capabilities: z.object({}).strict(),
  production_timeline_check: z.object({
    totalDurationMs: z.number().int().min(5_000),
    segments: z.array(z.object({
      id: z.string().min(1), startMs: z.number().int().nonnegative(), endMs: z.number().int().nonnegative(),
    }).strict()).min(1).max(600),
  }).strict(),
};

export const specialistToolDescriptions: Record<keyof typeof specialistToolSchemas, string> = {
  production_progress: '报告一句用户可见的实际进展或发现，不披露内部推理。开始核查、完成核查及更换阶段时使用。',
  production_read_artifact: '按需读取本次任务授权的单份原稿完整正文；禁止跨任务读其他产物。',
  production_validate_output: '校验完整原始 JSON 草稿的 Schema、模型配置与任务范围；通过后返回暂存引用和 finalResponse，最终直接返回 finalResponse，避免重复长稿。失败时在本线程修复。引用提交后仍执行完整校验，不代替采纳与独立审核。',
  production_capabilities: '读取本任务绑定的真实模型、生成时长、分辨率及参考能力，不能自行猜测。',
  production_timeline_check: '确定性检查从 0 到原曲实测总时长的完整分段：整数毫秒、无重叠或缺口、每段至少 5 秒。返回精确问题位置；剪辑提交前必须通过。',
};

export function specialistToolNames(role: Exclude<ProductionRole, 'DIRECTOR'>, _vision: boolean): string[] {
  return [
    'production_progress', 'production_read_artifact', 'production_validate_output', 'assets_inspect',
    ...(['STORY_EDITOR', 'CONTINUITY_DESIGNER'].includes(role) ? ['assets_search'] : []),
    ...(['STORY_EDITOR', 'EDITOR', 'CRITIC'].includes(role) ? ['mv_audio_inspect', 'production_timeline_check'] : []),
    ...(role === 'EDITOR' ? ['mv_music_analyze'] : []),
    ...(['CINEMATOGRAPHER', 'PROMPT_AUTHOR', 'CRITIC', 'MEDIA_QC'].includes(role) ? ['production_capabilities'] : []),
  ];
}

export function checkProductionTimeline(input: z.infer<typeof specialistToolSchemas.production_timeline_check>) {
  const issues: Array<{ path: string; message: string }> = [];
  const ids = new Set<string>();
  let cursor = 0;
  input.segments.forEach((segment, index) => {
    const path = `segments.${index}`;
    if (ids.has(segment.id)) issues.push({ path: `${path}.id`, message: '分段 ID 重复' });
    ids.add(segment.id);
    if (segment.startMs !== cursor) issues.push({ path: `${path}.startMs`, message: `应为 ${cursor}，当前为 ${segment.startMs}；时间轴有缺口或重叠` });
    if (segment.endMs - segment.startMs < 5_000) issues.push({ path: `${path}.endMs`, message: '每段至少 5000ms，且结束时间必须大于开始时间' });
    cursor = segment.endMs;
  });
  if (cursor !== input.totalDurationMs) issues.push({ path: 'totalDurationMs', message: `末段结束于 ${cursor}，必须覆盖实测总时长 ${input.totalDurationMs}` });
  return { valid: issues.length === 0, totalDurationMs: input.totalDurationMs, segmentCount: input.segments.length, issues };
}
