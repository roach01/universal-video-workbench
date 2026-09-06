import { describe, expect, it } from 'vitest';
import { stripEmptyDraftReceipt, ValidatedProductionDrafts } from '../src/agent-sessions/validated-production-drafts.js';

const schema = { type: 'object', properties: { artifacts: { type: 'array', items: { type: 'string' } } }, required: ['artifacts'], additionalProperties: false };

describe('validated production draft receipts', () => {
  it('removes only the empty transport receipt before strict revision validation', () => {
    expect(stripEmptyDraftReceipt('{"artifacts":null,"reuseArtifacts":[{"sourceArtifactId":"a"}],"validatedDraftId":null}')).toBe('{"artifacts":null,"reuseArtifacts":[{"sourceArtifactId":"a"}]}');
    expect(stripEmptyDraftReceipt('{"artifacts":[],"validatedDraftId":"fake"}')).toBe('{"artifacts":[],"validatedDraftId":"fake"}');
    expect(stripEmptyDraftReceipt('{"artifacts":[],"unexpected":null}')).toBe('{"artifacts":[],"unexpected":null}');
  });
  it('resolves the exact validated bytes without a second full model output', () => {
    const drafts = new ValidatedProductionDrafts(schema);
    const raw = '{\n "artifacts": ["跨镜连续性"]\n}';
    const receipt = drafts.recordValidated(raw);
    expect(drafts.resolve(JSON.stringify(receipt.finalResponse))).toBe(raw);
    expect(drafts.recordValidated(raw).draftId).toBe(receipt.draftId);
    expect(drafts.outputSchema).toMatchObject({ type: 'object', required: ['artifacts', 'validatedDraftId'], additionalProperties: false });
    expect(drafts.outputSchema).not.toHaveProperty('anyOf');
    expect(schema.properties).not.toHaveProperty('validatedDraftId');
  });
  it('refuses invented, foreign, expired or mixed receipts', () => {
    const drafts = new ValidatedProductionDrafts(schema);
    const receipt = drafts.recordValidated('{"artifacts":["first"]}');
    const otherWorker = new ValidatedProductionDrafts(schema);
    expect(() => otherWorker.resolve(JSON.stringify(receipt.finalResponse))).toThrow(/不属于/);
    expect(() => drafts.resolve('{"artifacts":null,"validatedDraftId":"fake"}')).toThrow(/不属于/);
    expect(() => drafts.resolve(JSON.stringify({ ...receipt.finalResponse, artifacts: ['new'] }))).toThrow(/不能与新正文/);
    expect(() => drafts.resolve(JSON.stringify({ ...receipt.finalResponse, extra: null }))).toThrow(/不能与新正文/);
    for (let i = 0; i < 8; i++) drafts.recordValidated(JSON.stringify({ artifacts: [String(i)] }));
    expect(() => drafts.resolve(JSON.stringify(receipt.finalResponse))).toThrow(/不属于/);
  });
  it('leaves inline output for the normal final validator, including malformed legacy JSON', () => {
    const drafts = new ValidatedProductionDrafts(schema);
    expect(drafts.resolve('{"artifacts":[],"validatedDraftId":null}')).toBe('{"artifacts":[]}');
    expect(drafts.resolve('{"artifacts":[]}')).toBe('{"artifacts":[]}');
    expect(drafts.resolve('{broken')).toBe('{broken');
  });
});
