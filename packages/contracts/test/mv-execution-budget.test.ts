import { describe, expect, it } from 'vitest';
import { updateMvExecutionInputSchema } from '../src/index.js';

const input = { settingsRevision: 2, mvExecution: { enabled: true, maxVideoSeconds: 400, maxImageCount: 12 } };

describe('user generation budget update', () => {
  it('accepts a finite budget without filling or replacing creative settings', () => {
    expect(updateMvExecutionInputSchema.parse(input)).toEqual(input);
  });
  it.each([
    { ...input, productionContext: { characters: [] } },
    { ...input, name: 'replace project' },
    { ...input, mvExecution: { ...input.mvExecution, mvReviewMode: 'agent' } },
    { ...input, mvExecution: { ...input.mvExecution, maxVideoSeconds: -1 } },
    { ...input, mvExecution: { ...input.mvExecution, maxImageCount: 501 } },
    { ...input, mvExecution: { ...input.mvExecution, maxVideoSeconds: 7201 } },
    { ...input, mvExecution: { ...input.mvExecution, maxImageCount: 1.5 } },
    { ...input, settingsRevision: -1 },
  ])('rejects invalid limits and unrelated edits', (value) => {
    expect(updateMvExecutionInputSchema.safeParse(value).success).toBe(false);
  });
});
