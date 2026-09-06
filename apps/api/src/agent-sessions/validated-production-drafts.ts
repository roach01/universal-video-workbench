import { randomUUID } from 'node:crypto';
import { DomainError } from '../common/domain-error.js';

/** The transport schema's empty receipt is not a field of a creative artifact. */
export function stripEmptyDraftReceipt(raw: string): string {
  let value: unknown;
  try { value = JSON.parse(raw); } catch { return raw; }
  if (!value || typeof value !== 'object' || Array.isArray(value) || !Object.hasOwn(value, 'validatedDraftId')) return raw;
  const { validatedDraftId, ...body } = value as Record<string, unknown>;
  return validatedDraftId === null ? JSON.stringify(body) : raw;
}

/** Lives for one worker invocation. A receipt never substitutes for final plan validation. */
export class ValidatedProductionDrafts {
  private readonly drafts = new Map<string, string>();
  private readonly fields: string[];
  readonly outputSchema: Record<string, unknown>;

  constructor(schema: Record<string, unknown>) {
    const properties = schema.properties as Record<string, unknown>;
    this.fields = Object.keys(properties);
    this.outputSchema = {
      ...schema,
      properties: {
        ...Object.fromEntries(this.fields.map(key => [key, { anyOf: [properties[key], { type: 'null' }] }])),
        validatedDraftId: { anyOf: [{ type: 'string' }, { type: 'null' }] },
      },
      required: [...this.fields, 'validatedDraftId'],
      additionalProperties: false,
    };
  }

  recordValidated(raw: string) {
    let draftId = [...this.drafts].find(([, body]) => body === raw)?.[0];
    if (!draftId) {
      draftId = `draft_${randomUUID()}`;
      this.drafts.set(draftId, raw);
      if (this.drafts.size > 8) this.drafts.delete(this.drafts.keys().next().value!);
    }
    return {
      valid: true,
      draftId,
      finalResponse: { ...Object.fromEntries(this.fields.map(key => [key, null])), validatedDraftId: draftId },
      instruction: '草稿已通过结构校验并暂存于本任务。最终只返回 finalResponse，不重复正文。应用会读取该原稿，重新检查完整范围与依赖后入库；这不代表已采纳或通过独立审核。',
    };
  }

  resolve(raw: string): string {
    let value: Record<string, unknown>;
    try { value = JSON.parse(raw); } catch { return raw; }
    if (!value || typeof value !== 'object' || Array.isArray(value) || !('validatedDraftId' in value)) return raw;
    const { validatedDraftId, ...inline } = value;
    if (validatedDraftId === null) return JSON.stringify(inline);
    if (typeof validatedDraftId !== 'string' || !this.drafts.has(validatedDraftId)) {
      throw new DomainError('PRODUCTION_VALIDATED_DRAFT_NOT_FOUND', '草稿引用不属于本次已校验任务，请在当前任务重新校验原稿');
    }
    if (Object.keys(inline).length !== this.fields.length || this.fields.some(key => inline[key] !== null)) {
      throw new DomainError('PRODUCTION_VALIDATED_DRAFT_MIXED_OUTPUT', '草稿引用不能与新正文混用；修改内容必须重新校验');
    }
    return this.drafts.get(validatedDraftId)!;
  }
}
