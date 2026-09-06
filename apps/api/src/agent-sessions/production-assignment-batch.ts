import { z } from 'zod';
import { PRODUCTION_SHOT_BATCH_SIZE } from '../agent-production/assignment-scope.js';

// Only roles with disjoint output ownership can share a wave. Prompt authors
// still own shared reference-image drafts, so they are deliberately excluded.
export const productionAssignmentBatchSchema = z.object({
  assignments: z.array(z.discriminatedUnion('role', [
    z.object({ role: z.literal('CINEMATOGRAPHER'), shotIds: z.array(z.string().min(1).max(128)).min(1).max(PRODUCTION_SHOT_BATCH_SIZE) }).strict(),
    z.object({ role: z.literal('CRITIC'), reviewArtifactIds: z.array(z.string().min(1).max(128)).min(1).max(6) }).strict(),
  ])).min(2).max(3),
}).strict().superRefine((input, context) => {
  const targets = new Set<string>();
  input.assignments.forEach((assignment, index) => {
    const ids = assignment.role === 'CINEMATOGRAPHER' ? assignment.shotIds : assignment.reviewArtifactIds;
    for (const id of ids) {
      const key = `${assignment.role}:${id}`;
      if (targets.has(key)) context.addIssue({ code: 'custom', path: ['assignments', index], message: '同批专业任务的镜头或评审范围不能重叠' });
      targets.add(key);
    }
  });
});

export const productionAssignmentBatchDescription = '并行运行2–3份相互独立的摄影或评审任务，共享一次输入快照。摄影显式指定不重叠shotIds，Critic显式指定不重叠reviewArtifactIds；上游必须已经采纳。连续动作需要前镜结果时保持串行，不把依赖任务放同批。不支持提示词作者（会共享锚点）。返回每份任务的独立结果，失败不重跑已完成项。';
