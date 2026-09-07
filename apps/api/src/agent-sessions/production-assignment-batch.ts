import { z } from 'zod';
import { PRODUCTION_SHOT_BATCH_SIZE } from '../agent-production/assignment-scope.js';

// VIDEO authors own only canonical per-shot video keys. Shared image authoring
// remains an explicit separate task; ordinary prompt-author scopes cannot race.
export const productionAssignmentBatchSchema = z.object({
  assignments: z.array(z.discriminatedUnion('role', [
    z.object({ role: z.literal('CINEMATOGRAPHER'), shotIds: z.array(z.string().min(1).max(128)).min(1).max(PRODUCTION_SHOT_BATCH_SIZE) }).strict(),
    z.object({ role: z.literal('PROMPT_AUTHOR'), promptTask: z.literal('VIDEO'),
      shotIds: z.array(z.string().min(1).max(128)).min(1).max(PRODUCTION_SHOT_BATCH_SIZE),
      revisionArtifactIds: z.array(z.string().min(1).max(128)).min(1).max(6).optional(),
    }).strict(),
    z.object({ role: z.literal('CRITIC'), reviewArtifactIds: z.array(z.string().min(1).max(128)).min(1).max(6) }).strict(),
  ])).min(2).max(3),
}).strict().superRefine((input, context) => {
  const targets = new Set<string>();
  input.assignments.forEach((assignment, index) => {
    const ids = assignment.role === 'CRITIC' ? assignment.reviewArtifactIds : assignment.shotIds;
    for (const id of ids) {
      // A shot cannot be photographed and authored in the same wave: the
      // author would read the old photography while its replacement is written.
      const key = `${assignment.role === 'CRITIC' ? 'review' : 'shot'}:${id}`;
      if (targets.has(key)) context.addIssue({ code: 'custom', path: ['assignments', index], message: '同批专业任务的镜头或评审范围不能重叠' });
      targets.add(key);
    }
    if (assignment.role === 'PROMPT_AUTHOR') for (const id of assignment.revisionArtifactIds ?? []) {
      const key = `revision:${id}`;
      if (targets.has(key)) context.addIssue({ code: 'custom', path: ['assignments', index], message: '同批不能重复修订同一视频原稿' });
      targets.add(key);
    }
  });
});

export const productionAssignmentBatchDescription = '并行运行2–3份相互独立的摄影、VIDEO提示词作者或评审任务，共享一次输入快照。摄影与作者显式指定互不重叠shotIds；作者必须promptTask=VIDEO，仅写自己的视频稿，可指定对应视频revisionArtifactIds，共享IMAGE只读，缺图先单独REFERENCE_IMAGES。Critic显式指定不重叠reviewArtifactIds；前置稿件与参考图规划必须已采纳。需要同批其他任务新结果时保持串行，不把依赖任务放同批。返回每份任务的独立结果，失败不重跑已完成项。';
