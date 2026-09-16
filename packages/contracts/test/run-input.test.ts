import { describe, expect, it } from 'vitest';
import { createRunInputSchema } from '../src/index.js';

describe('group run input', () => {
  it('requires a group target and keeps existing canvas requests compatible', () => {
    expect(createRunInputSchema.parse({ projectId: 'project' }).mode).toBe('ALL');
    expect(createRunInputSchema.parse({ projectId: 'project', mode: 'GROUP', targetGroupId: 'shots' }).targetGroupId).toBe('shots');
    expect(createRunInputSchema.safeParse({ projectId: 'project', mode: 'GROUP' }).success).toBe(false);
    expect(createRunInputSchema.safeParse({ projectId: 'project', mode: 'GROUP', targetGroupId: 'shots', targetNodeId: 'node' }).success).toBe(false);
    expect(createRunInputSchema.safeParse({ projectId: 'project', mode: 'ALL', targetGroupId: 'shots' }).success).toBe(false);
  });
});
