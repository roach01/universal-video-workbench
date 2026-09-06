import { describe, expect, it } from 'vitest';
import { appendProductionDirectives, assertCreativeProductionContent, splitProductionDirectives, type ProductionDirectiveContext } from '../src/agent-production/production-directives.js';

describe('production directive lanes', () => {
  it('keeps creative clauses while isolating maintenance and paid-task controls', () => {
    const message = '程序更新好了，人物只跟原曲对嘴型，成片保留原曲；第11镜提交超时，远端任务不确定，不要重复提交；女主穿蓝色外套。';
    const split = splitProductionDirectives([message]);
    expect(split.creativeDirectives.join('')).toContain('人物只跟原曲对嘴型');
    expect(split.creativeDirectives.join('')).toContain('女主穿蓝色外套');
    expect(split.creativeDirectives.join('')).not.toMatch(/更新|提交|远端/);
    expect(split.executionControl.instructions.join('')).toContain('提交超时');
  });

  it('reconstructs the same lanes on resume without deleting original event messages', () => {
    const messages = ['沿用已采纳剧本，人物跟原曲对口型。', '程序已修复，暂停提交。', '恢复生成，女主服装为蓝色。'];
    const original = structuredClone(messages);
    const context: ProductionDirectiveContext = {};
    messages.forEach(message => appendProductionDirectives(context, message));
    expect(context.creativeDirectives).toEqual(splitProductionDirectives(messages).creativeDirectives);
    expect(context.executionControl).toEqual(splitProductionDirectives(messages).executionControl);
    expect(messages).toEqual(original);
    expect(context.userFeedback).toEqual(context.creativeDirectives);
  });

  it.each(['Hold the lamp steady while walking.', 'She pauses at the door, then turns.', '他暂停脚步，把灯放到桌上。', '不要生成可读文字。'])('preserves ordinary screen action: %s', text => {
    expect(() => assertCreativeProductionContent({ action: text })).not.toThrow();
  });

  it.each(['PERFORMANCE GENERATION PAUSED', 'Do not generate this clip until approval.', 'After clearance, the actor mouths along.', '演唱生成暂停', '程序已修复，恢复口型。'])('rejects execution controls at the authoring field: %s', text => {
    expect(() => assertCreativeProductionContent({ sections: { summary: text } })).toThrowError(expect.objectContaining({ code: 'PRODUCTION_OPERATIONAL_CONTENT', details: { targetPath: 'content.sections.summary' } }));
  });
});
