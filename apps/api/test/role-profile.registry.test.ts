import { describe, expect, it } from 'vitest';
import { ProductionRoleProfileRegistry } from '../src/agent-production/roles/role-profile.registry.js';

const registry = new ProductionRoleProfileRegistry();
const story = {
  schemaVersion: 'story-plan.v1' as const,
  title: '夜班车', logline: '末班车司机发现唯一乘客来自未来。', durationMs: 30_000, aspectRatio: '9:16' as const,
  characters: [{ id: 'driver', name: '林', role: '司机', goal: '安全收车', obstacle: '乘客预言事故', stakes: '整车人的命运' }],
  conflict: '遵守路线还是相信预言', stakes: '错误选择会导致事故', reversal: '乘客其实是未来的林',
  beats: [
    { id: 'b1', range: { startMs: 0, endMs: 10_000 }, action: '乘客上车', purpose: '建立谜团', emotionalChange: '平静到警惕' },
    { id: 'b2', range: { startMs: 10_000, endMs: 20_000 }, action: '乘客预警', purpose: '形成选择', emotionalChange: '警惕到恐惧' },
    { id: 'b3', range: { startMs: 20_000, endMs: 30_000 }, action: '司机改道', purpose: '完成反转', emotionalChange: '恐惧到释然' },
  ],
  ending: '空座上留下林未来的工牌', dialogueNotes: '', visualStyleBaseline: '克制写实夜景',
  cameraLanguageBaseline: '稳定中近景，关键时刻缓慢推进', audioBaseline: '发动机与雨刷声', productionNotes: [], assumptions: [],
};

describe('ProductionRoleProfileRegistry', () => {
  it('parses a strict specialist artifact batch', () => {
    const output = registry.parseOutput('STORY_EDITOR', JSON.stringify({ artifacts: [{ artifactKey: 'story:main', content: story }] }));
    expect(output).toMatchObject({ artifacts: [{ artifactKey: 'story:main', content: { title: '夜班车' } }] });
  });

  it('accepts one enclosing json fence but rejects explanatory prose', () => {
    expect(registry.parseOutput('STORY_EDITOR', `\`\`\`json\n${JSON.stringify({ artifacts: [{ artifactKey: 'story:main', content: story }] })}\n\`\`\``))
      .toHaveProperty('artifacts');
    expect(() => registry.parseOutput('STORY_EDITOR', `这是结果：${JSON.stringify({ artifacts: [{ artifactKey: 'story:main', content: story }] })}`))
      .toThrowError(expect.objectContaining({ code: 'PRODUCTION_ROLE_OUTPUT_NOT_JSON' }));
  });

  it('ignores provider trailer text after one complete root object without repairing malformed JSON', () => {
    const valid = JSON.stringify({ artifacts: [{ artifactKey: 'story:main', content: story }] });
    expect(registry.parseOutput('STORY_EDITOR', `${valid}<provider:end>`)).toHaveProperty('artifacts');
    expect(() => registry.parseOutput('STORY_EDITOR', `${valid.slice(0, -2)}<provider:end>`))
      .toThrowError(expect.objectContaining({ code: 'PRODUCTION_ROLE_OUTPUT_NOT_JSON' }));
  });

  it('returns precise schema paths for malformed output', () => {
    expect(() => registry.parseOutput('STORY_EDITOR', JSON.stringify({ artifacts: [{ artifactKey: 'story:main', content: { title: '缺字段' } }] })))
      .toThrowError(expect.objectContaining({ code: 'PRODUCTION_ROLE_OUTPUT_INVALID', message: expect.stringContaining('artifacts.0.content') }));
  });

  it('keeps each role scoped to one output contract', () => {
    expect(registry.get('EDITOR')).toMatchObject({ outputKind: 'EDIT_PLAN', version: 'editor-rhythm.v1', maxAttempts: 2 });
    expect(registry.get('CRITIC')).toMatchObject({ outputKind: null, version: 'independent-critic.v1' });
  });

  it('normalizes nested discriminated unions to provider-compatible anyOf schemas', () => {
    const schema = registry.outputJsonSchema('PROMPT_AUTHOR');
    const assertStrictObjects = (value: unknown): void => {
      if (Array.isArray(value)) {
        value.forEach(assertStrictObjects);
        return;
      }
      if (!value || typeof value !== 'object') return;
      const record = value as Record<string, unknown>;
      if (record.type === 'object' && record.properties && typeof record.properties === 'object') {
        expect(new Set(record.required as string[])).toEqual(new Set(Object.keys(record.properties)));
      }
      Object.values(record).forEach(assertStrictObjects);
    };
    expect(schema).toMatchObject({ type: 'object' });
    expect(JSON.stringify(schema)).not.toContain('"oneOf"');
    expect(JSON.stringify(schema)).toContain('"anyOf"');
    expect(JSON.stringify(schema)).not.toContain('"targetToken"');
    assertStrictObjects(schema);
  });
});
