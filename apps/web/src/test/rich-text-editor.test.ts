import { describe, expect, it } from 'vitest';
import { Editor } from '@tiptap/react';
import Mention from '@tiptap/extension-mention';
import StarterKit from '@tiptap/starter-kit';
import { applyCanvasOperations, canvasGraphSchema } from '@uvb/contracts';
import { serializeRichTextDocument } from '../components/RichTextEditor';
import { promptPreview } from '../components/WorkbenchNode';

describe('serializeRichTextDocument', () => {
  it('round-trips tool-created inline references through Tiptap without collecting them at the end', () => {
    let sequence = 0;
    const { graph, idMap } = applyCanvasOperations(canvasGraphSchema.parse({ nodes: [], edges: [], viewport: { x: 0, y: 0, zoom: 1 } }), [
      { type: 'node.create', ref: 'person', nodeType: 'input.text', name: '人物' },
      { type: 'node.create', ref: 'scene', nodeType: 'input.text', name: '旧桥' },
      { type: 'node.create', ref: 'video', nodeType: 'generate.video', content: [
        { type: 'text', text: 'subject_definitions:\n人物：' }, { type: 'reference', nodeId: 'person' },
        { type: 'text', text: '，场景：' }, { type: 'reference', nodeId: 'scene' },
        { type: 'text', text: '\nnon_diegetic_music:\nN/A' },
      ] },
    ], () => 'node-' + ++sequence);
    const value = graph.nodes.find(node => node.id === idMap.video)!.config.content!;
    const editor = new Editor({ extensions: [StarterKit, Mention], content: value.html });
    try {
      expect(serializeRichTextDocument(editor.getJSON() as Parameters<typeof serializeRichTextDocument>[0])).toMatchObject({ template: value.template, mentions: [idMap.person, idMap.scene] });
      expect(editor.getText()).toBe('subject_definitions:\n人物：@人物，场景：@旧桥\nnon_diegetic_music:\nN/A');
    } finally { editor.destroy(); }
  });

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
