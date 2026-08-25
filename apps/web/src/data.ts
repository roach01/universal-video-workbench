import type { PaletteItem } from './types';

export const paletteItems: PaletteItem[] = [
  { name: '文本输入', kind: 'INPUT', glyph: 'TXT', group: '输入', nodeType: 'input.text' },
  { name: '参考素材', kind: 'MEDIA', glyph: 'REF', group: '输入', nodeType: 'asset.reference' },
  { name: '文字生成', kind: 'TEXT API', glyph: 'LLM', group: '生成 API', nodeType: 'generate.text' },
  { name: '文生图', kind: 'IMAGE API', glyph: 'T2I', group: '生成 API', nodeType: 'generate.image' },
  { name: '图生图', kind: 'IMAGE API', glyph: 'I2I', group: '生成 API', nodeType: 'generate.image' },
  { name: '视频生成（未启用）', kind: 'VIDEO API', glyph: 'VID', group: '生成 API', nodeType: 'generate.video' },
  { name: '声明式 Skill', kind: 'SKILL', glyph: 'SKL', group: 'Skills', nodeType: 'skill.prompt' },
  { name: '输出', kind: 'OUTPUT', glyph: 'OUT', group: '输出', nodeType: 'output' },
];
