import { describe, expect, it } from 'vitest';
import { serializeRichTextDocument } from '../components/RichTextEditor';
import { promptPreview } from '../components/WorkbenchNode';

describe('serializeRichTextDocument', () => {
  it('keeps formatting out of provider text while preserving upstream mention ids', () => {
    expect(serializeRichTextDocument({
      type: 'doc',
      content: [{
        type: 'paragraph',
        content: [
          { type: 'text', text: '根据 ' },
          { type: 'mention', attrs: { id: 'node-upstream', label: '上游脚本' } },
          { type: 'text', text: ' 生成图片' },
        ],
      }],
    })).toEqual({ template: '根据 {{node:node-upstream}} 生成图片', mentions: ['node-upstream'], skillVersionIds: [] });
  });

  it('stores slash-selected Skills as execution configuration instead of provider text', () => {
    expect(serializeRichTextDocument({
      type: 'doc',
      content: [{
        type: 'paragraph',
        content: [
          { type: 'skillMention', attrs: { id: 'skill-version-1', label: '分镜润色' } },
          { type: 'text', text: ' 把这段内容改成分镜' },
        ],
      }],
    })).toEqual({ template: '把这段内容改成分镜', mentions: [], skillVersionIds: ['skill-version-1'] });
  });

  it('在节点卡片中用节点名称展示引用', () => {
    expect(promptPreview('根据 {{node:node-upstream}} 生成图片', { 'node-upstream': '姚果2.png' }))
      .toBe('根据 @姚果2.png 生成图片');
    expect(promptPreview('参考 {{node:missing-node}}', {})).toBe('参考 @已删除节点');
  });
});
