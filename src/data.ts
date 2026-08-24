import type { Edge } from '@xyflow/react';
import type { MediaAsset, NavItem, PaletteItem, WorkflowNode } from './types';

export const mediaSeed: MediaAsset[] = [
  { id: 'asset-image-1', kind: 'image', name: '雨夜人物参考.png', meta: 'PNG · 2048 × 3072' },
  { id: 'asset-image-2', kind: 'image', name: '夜雨街角_首帧.webp', meta: 'WEBP · 1080 × 1920' },
  { id: 'asset-sound-1', kind: 'sound', name: '城市环境底噪.wav', meta: 'WAV · 00:18' },
  { id: 'asset-sound-2', kind: 'sound', name: '低频氛围音乐.mp3', meta: 'MP3 · 00:42' },
];

export const initialNodes: WorkflowNode[] = [
  { id: 'n1', type: 'workbench', position: { x: 20, y: 170 }, data: { name: '创意简报', kind: 'INPUT', glyph: 'TXT', summary: '夜雨中的未来城市', output: { port: 'brief', kind: 'text', file: '创意简报.txt' } } },
  { id: 'n2', type: 'workbench', position: { x: 250, y: 80 }, data: { name: '脚本扩写', kind: 'TEXT API', glyph: 'LLM', summary: '输出结构化镜头脚本', output: { port: 'script', kind: 'text', file: '城市夜行_镜头脚本.json' } } },
  { id: 'n3', type: 'workbench', position: { x: 250, y: 270 }, data: { name: '镜头拆分', kind: 'SKILL', glyph: 'SKL', summary: '按时长拆分连续镜头', output: { port: 'shots', kind: 'json', file: '城市夜行_分镜列表.json' } } },
  { id: 'n4', type: 'workbench', position: { x: 485, y: 80 }, data: { name: '首帧生成', kind: 'IMAGE API', glyph: 'T2I', summary: '文生图 · 角色参考', output: { port: 'image', kind: 'image', file: '夜雨街角_首帧.webp' } } },
  { id: 'n7', type: 'workbench', position: { x: 485, y: 285 }, data: { name: '参考素材', kind: 'MEDIA', glyph: 'REF', summary: '图片参考', assets: ['asset-image-1'], output: { port: 'media', kind: 'image', file: '雨夜人物参考.png' } } },
  { id: 'n5', type: 'workbench', position: { x: 725, y: 170 }, selected: true, data: { name: '视频生成', kind: 'VIDEO API', glyph: 'VID', summary: '全能参考 · 首帧 + 文本', output: { port: 'video', kind: 'video', file: '城市夜行_方案A.mp4' } } },
  { id: 'n6', type: 'workbench', position: { x: 960, y: 170 }, data: { name: '成片导出', kind: 'OUTPUT', glyph: 'OUT', summary: 'MP4 · H.264', output: { port: 'file', kind: 'file', file: '城市夜行_成片.mp4' } } },
];

export const initialEdges: Edge[] = [
  ['n1', 'n2'], ['n1', 'n3'], ['n2', 'n4'], ['n3', 'n5'], ['n4', 'n5'], ['n7', 'n5'], ['n5', 'n6'],
].map(([source, target], index) => ({ id: `e${index + 1}`, source, target, animated: false }));

export const paletteItems: PaletteItem[] = [
  { name: '文本输入', kind: 'INPUT', glyph: 'TXT', group: '输入' },
  { name: '参考素材', kind: 'MEDIA', glyph: 'REF', group: '输入' },
  { name: '文字生成', kind: 'TEXT API', glyph: 'LLM', group: '生成 API' },
  { name: '文生图', kind: 'IMAGE API', glyph: 'T2I', group: '生成 API' },
  { name: '图生图', kind: 'IMAGE API', glyph: 'I2I', group: '生成 API' },
  { name: '全能生视频', kind: 'VIDEO API', glyph: 'VID', group: '生成 API' },
  { name: '镜头拆分', kind: 'SKILL', glyph: 'SKL', group: 'Skills' },
  { name: '一致性校验', kind: 'SKILL', glyph: 'SKL', group: 'Skills' },
];

export const navItems: NavItem[] = [
  ['overview', '项目总览'], ['workflow', '工作流'], ['runs', '运行队列'], ['skills', 'Skills'], ['media', '素材库'],
];
