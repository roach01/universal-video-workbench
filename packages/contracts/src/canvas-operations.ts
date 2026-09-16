import { z } from 'zod';
import {
  AUTO_DL_DEFAULT_MODEL, canvasGraphSchema, canvasNodeSchema, generatedMediaNodeDimensions,
  type CanvasGraph, type CanvasNode, type GenerationDefaults,
} from './index.js';
import { layoutRectangles } from './canvas-layout.js';

const id = z.string().min(1).max(128);
const position = z.object({ x: z.number().finite(), y: z.number().finite() }).strict();
export const editableNodeTypes = ['input.text', 'asset.reference', 'generate.text', 'generate.image', 'generate.video', 'skill.prompt', 'output'] as const;
export const canvasContentSchema = z.array(z.discriminatedUnion('type', [
  z.object({ type: z.literal('text'), text: z.string().max(20_000) }).strict(),
  z.object({ type: z.literal('reference'), nodeId: id }).strict().describe('正文当前位置的行内 @ 节点引用；不是附件或引用清单。文本来源在运行时会在此处展开。'),
])).max(200).meta({
  description: '按数组顺序拼成正文，text/reference 必须在语义使用处交替排列；服务端不会替你移动引用。不要把整篇正文放进一个 text 后再集中追加 reference。仅建立依赖使用 edge.connect，不塞进正文。',
  examples: [[
    { type: 'text', text: '人物：' }, { type: 'reference', nodeId: 'person' },
    { type: 'text', text: '。场景：' }, { type: 'reference', nodeId: 'scene' },
    { type: 'text', text: '。镜头缓慢推进。' },
  ]],
});
export type CanvasContent = z.infer<typeof canvasContentSchema>;
const parameters = z.record(z.string(), z.unknown());
export const canvasOperationSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('node.create'), ref: id, nodeType: z.enum(editableNodeTypes), name: z.string().min(1).max(120).optional(), content: canvasContentSchema.optional(), parameters: parameters.optional(), position: position.optional(), groupId: id.optional() }).strict(),
  z.object({ type: z.literal('node.update'), nodeId: id, name: z.string().min(1).max(120).optional(), content: canvasContentSchema.optional(), parameters: parameters.optional(), unsetParameters: z.array(id).optional(), position: position.optional(), disabled: z.boolean().optional() }).strict(),
  z.object({ type: z.literal('node.duplicate'), nodeIds: z.array(id).min(1), refs: z.array(id).min(1) }).strict(),
  z.object({ type: z.literal('node.delete'), nodeIds: z.array(id).min(1) }).strict(),
  z.object({ type: z.literal('edge.connect'), source: id, target: id, referenceRole: z.enum(['context', 'subject', 'first-frame', 'last-frame', 'keyframe', 'style', 'scene', 'motion', 'audio', 'reference']).optional() }).strict(),
  z.object({ type: z.literal('edge.disconnect'), source: id, target: id }).strict(),
  z.object({ type: z.literal('group.create'), ref: id, name: z.string().min(1).max(120), nodeIds: z.array(id).min(1) }).strict(),
  z.object({ type: z.literal('group.update'), groupId: id, name: z.string().min(1).max(120).optional(), nodeIds: z.array(id).optional() }).strict(),
  z.object({ type: z.literal('group.ungroup'), groupId: id }).strict(),
  z.object({ type: z.literal('canvas.layout'), nodeIds: z.array(id).min(1).optional() }).strict(),
]);
export type CanvasOperation = z.infer<typeof canvasOperationSchema>;
export const canvasApplyInputSchema = z.object({
  baseRevision: z.number().int().nonnegative(),
  operations: z.array(canvasOperationSchema).min(1).max(2_000),
}).strict();
export const canvasChangeSchema = z.object({
  entity: z.enum(['node', 'edge', 'group', 'viewport']),
  id,
  path: z.array(z.string().min(1).refine(value => !['__proto__', 'prototype', 'constructor'].includes(value))).max(20),
  before: z.unknown().optional(),
  after: z.unknown().optional(),
}).strict();
export type CanvasChange = z.infer<typeof canvasChangeSchema>;
export const canvasCommitInputSchema = z.object({
  requestId: id,
  baseRevision: z.number().int().nonnegative(),
  changes: z.array(canvasChangeSchema).max(10_000),
}).strict();
export type CanvasCommitInput = z.infer<typeof canvasCommitInputSchema>;
export interface CanvasChangeSet {
  requestId: string;
  baseRevision: number;
  revision: number;
  changes: CanvasChange[];
  idMap: Record<string, string>;
  diagnostics: string[];
}

export function canvasValueEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false;
  const left = a as Record<string, unknown>, right = b as Record<string, unknown>;
  return Object.keys(left).length === Object.keys(right).length && Object.keys(left).every(key => Object.hasOwn(right, key) && canvasValueEqual(left[key], right[key]));
}

export function diffCanvasGraphs(before: CanvasGraph, after: CanvasGraph): CanvasChange[] {
  const changes: CanvasChange[] = [];
  const visit = (entity: CanvasChange['entity'], entityId: string, path: string[], a: unknown, b: unknown) => {
    if (canvasValueEqual(a, b)) return;
    // Rich text is one editable value; its HTML, template and mentions must move together.
    if (path.length && path.at(-1) !== 'content' && a && b && typeof a === 'object' && typeof b === 'object' && !Array.isArray(a) && !Array.isArray(b)) {
      const left = a as Record<string, unknown>, right = b as Record<string, unknown>;
      for (const key of new Set([...Object.keys(left), ...Object.keys(right)])) visit(entity, entityId, [...path, key], left[key], right[key]);
    } else {
      changes.push({ entity, id: entityId, path, ...(a === undefined ? {} : { before: a }), ...(b === undefined ? {} : { after: b }) });
    }
  };
  for (const [entity, key] of [['node', 'nodes'], ['edge', 'edges'], ['group', 'groups']] as const) {
    const left = new Map((before[key] ?? []).map(value => [value.id, value]));
    const right = new Map((after[key] ?? []).map(value => [value.id, value]));
    for (const entityId of new Set([...left.keys(), ...right.keys()])) {
      const a = left.get(entityId), b = right.get(entityId);
      if (a && b) for (const field of new Set([...Object.keys(a), ...Object.keys(b)])) visit(entity, entityId, [field], (a as unknown as Record<string, unknown>)[field], (b as unknown as Record<string, unknown>)[field]);
      else visit(entity, entityId, [], a, b);
    }
  }
  for (const field of ['x', 'y', 'zoom'] as const) visit('viewport', 'viewport', [field], before.viewport[field], after.viewport[field]);
  return changes;
}

export class CanvasEditConflict extends Error {
  constructor(public readonly conflicts: Array<CanvasChange & { current?: unknown }>) {
    super('画布的部分字段已被修改，请查看冲突后重试');
  }
}

export function applyCanvasChanges(source: CanvasGraph, input: CanvasChange[], checkBefore = true): CanvasGraph {
  const graph = structuredClone(source);
  graph.groups ??= [];
  const conflicts: Array<CanvasChange & { current?: unknown }> = [];
  for (const change of input) {
    canvasChangeSchema.parse(change);
    const list = change.entity === 'node' ? graph.nodes : change.entity === 'edge' ? graph.edges : graph.groups;
    const object = change.entity === 'viewport' ? graph.viewport : list.find(item => item.id === change.id);
    const current = change.path.reduce<unknown>((value, key) => value && typeof value === 'object' ? (value as Record<string, unknown>)[key] : undefined, object);
    if (canvasValueEqual(current, change.after) && (object || !change.path.length)) continue;
    if ((change.path.length && !object) || (checkBefore && !canvasValueEqual(current, change.before))) {
      conflicts.push({ ...change, ...(current === undefined ? {} : { current }) });
      continue;
    }
    if (!change.path.length) {
      if (change.entity === 'viewport') throw new Error('视口必须按字段修改');
      const index = list.findIndex(item => item.id === change.id);
      if (index >= 0) list.splice(index, 1);
      if (change.after !== undefined) {
        if (!change.after || typeof change.after !== 'object' || (change.after as { id?: string }).id !== change.id) throw new Error('节点或连线 ID 不一致');
        (list as unknown[]).push(structuredClone(change.after));
      }
    } else {
      let parent = object as unknown as Record<string, unknown>;
      for (const key of change.path.slice(0, -1)) {
        if (!parent[key] || typeof parent[key] !== 'object') parent[key] = {};
        parent = parent[key] as Record<string, unknown>;
      }
      const key = change.path.at(-1)!;
      if (change.after === undefined) delete parent[key];
      else parent[key] = structuredClone(change.after);
    }
  }
  if (conflicts.length) throw new CanvasEditConflict(conflicts);
  const remainingIds = new Set(graph.nodes.map(node => node.id));
  cleanDeletedNodeReferences(graph, new Map(source.nodes.filter(node => !remainingIds.has(node.id)).map(node => [node.id, node.name])));
  return canvasGraphSchema.parse(graph);
}

export const editableNodeParameters: Record<CanvasNode['type'], readonly string[]> = {
  'input.text': [],
  'asset.reference': ['assetIds', 'videoFrame', 'mediaRole'],
  'generate.text': ['textProviderConfigId', 'textModelId', 'model', 'systemPrompt'],
  'generate.image': ['imageProviderConfigId', 'imageModelId', 'imageAssetIds', 'size', 'resolution', 'quality', 'generationCount'],
  'generate.video': ['provider', 'comfyUiConfigId', 'comfyUiMode', 'replaySourceAssetId', 'autoDlModel', 'libtvModel', 'integration', 'aspectRatio', 'resolution', 'durationSeconds', 'generationCount', 'audioSlice', 'promptOptimization'],
  'skill.prompt': ['skillVersionId', 'textProviderConfigId', 'textModelId', 'model'],
  output: [],
};

export function defaultCanvasNodeConfig(type: CanvasNode['type'], defaults?: GenerationDefaults): Record<string, unknown> {
  const text = defaults?.text ?? {}, image = defaults?.image ?? {};
  const video = defaults?.video?.provider === 'autodl' ? { ...defaults.video, resolution: '768p' } : defaults?.video ?? {};
  return {
    'input.text': { text: '' }, 'asset.reference': { assetIds: [] },
    'generate.text': { prompt: '请填写提示词', ...text },
    'generate.image': { prompt: '请填写图片提示词', size: '1:1', resolution: '2k', generationCount: 1, imageAssetIds: [], ...image },
    'generate.video': { prompt: '', provider: 'comfyui', comfyUiConfigId: 'unconfigured', autoDlModel: AUTO_DL_DEFAULT_MODEL, libtvModel: 'seedance-2.5', aspectRatio: '16:9', resolution: '480p', durationSeconds: 5, generationCount: 1, ...video, promptOptimization: { targetModel: 'minimax-h3', ...text } },
    'skill.prompt': { skillVersionId: 'unconfigured', input: '', ...text }, output: {},
  }[type];
}

const escapeHtml = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
export function setCanvasNodeContent(node: CanvasNode, content: CanvasContent, graph: CanvasGraph): void {
  const mentions: string[] = [];
  const template = content.map(part => {
    if (part.type === 'text') {
      if (/\{\{node:/.test(part.text)) throw new Error('节点引用请使用 reference 内容项');
      return part.text;
    }
    if (!graph.nodes.some(candidate => candidate.id === part.nodeId)) throw new Error('引用节点不存在：' + part.nodeId);
    mentions.push(part.nodeId);
    return '{{node:' + part.nodeId + '}}';
  }).join('');
  const html = '<p>' + content.map(part => part.type === 'text'
    ? escapeHtml(part.text).replace(/\n/g, '<br>')
    : '<span data-type="mention" data-id="' + escapeHtml(part.nodeId) + '" data-label="' + escapeHtml(graph.nodes.find(item => item.id === part.nodeId)!.name) + '">@' + escapeHtml(graph.nodes.find(item => item.id === part.nodeId)!.name) + '</span>').join('') + '</p>';
  const config = node.config as Record<string, unknown>;
  const skillVersionIds = node.config.content?.skillVersionIds;
  config.content = { template, html, mentions: [...new Set(mentions)], ...(skillVersionIds ? { skillVersionIds } : {}) };
  if (node.type !== 'output' && node.type !== 'asset.reference') config[node.type === 'input.text' ? 'text' : node.type === 'skill.prompt' ? 'input' : 'prompt'] = template;
}

export function canvasContentFromNode(node: CanvasNode): CanvasContent {
  const config = node.config as Record<string, unknown>;
  const template = node.config.content?.template ?? String(config.text ?? config.prompt ?? config.input ?? '');
  const parts: CanvasContent = [];
  let start = 0;
  for (const match of template.matchAll(/\{\{node:([^{}]+)\}\}/g)) {
    if (match.index! > start) parts.push({ type: 'text', text: template.slice(start, match.index) });
    parts.push({ type: 'reference', nodeId: match[1]! });
    start = match.index! + match[0].length;
  }
  if (start < template.length || !parts.length) parts.push({ type: 'text', text: template.slice(start) });
  return parts;
}

function cleanDeletedNodeReferences(graph: CanvasGraph, removed: Map<string, string>): void {
  if (!removed.size) return;
  graph.edges = graph.edges.filter(edge => !removed.has(edge.source) && !removed.has(edge.target));
  for (const node of graph.nodes) {
    const content = canvasContentFromNode(node);
    if (content.some(part => part.type === 'reference' && removed.has(part.nodeId))) {
      setCanvasNodeContent(node, content.map(part => part.type === 'reference' && removed.has(part.nodeId) ? { type: 'text', text: removed.get(part.nodeId)! } : part), graph);
    }
  }
}

export function assertCanvasStructure(graph: CanvasGraph): void {
  const ids = new Set<string>();
  for (const item of [...graph.nodes, ...(graph.groups ?? []), ...graph.edges]) {
    if (ids.has(item.id)) throw new Error('画布 ID 重复：' + item.id);
    ids.add(item.id);
  }
  const nodeIds = new Set(graph.nodes.map(node => node.id));
  const incoming = new Map(graph.nodes.map(node => [node.id, [] as string[]]));
  const pairs = new Set<string>();
  for (const edge of graph.edges) {
    if (!nodeIds.has(edge.source) || !nodeIds.has(edge.target)) throw new Error('连线引用的节点不存在：' + edge.id);
    const key = JSON.stringify([edge.source, edge.target]);
    if (pairs.has(key)) throw new Error('不能重复连接同一对节点');
    pairs.add(key);
    incoming.get(edge.target)!.push(edge.source);
  }
  const completed = new Map<string, Set<string>>();
  const visit = (nodeId: string, path = new Set<string>()): Set<string> => {
    if (path.has(nodeId)) throw new Error('画布包含循环引用');
    if (completed.has(nodeId)) return completed.get(nodeId)!;
    const ancestors = new Set<string>(), next = new Set(path).add(nodeId);
    for (const source of incoming.get(nodeId) ?? []) {
      ancestors.add(source);
      for (const parent of visit(source, next)) ancestors.add(parent);
    }
    completed.set(nodeId, ancestors);
    return ancestors;
  };
  for (const node of graph.nodes) {
    const ancestors = visit(node.id);
    for (const mention of node.config.content?.mentions ?? []) if (!ancestors.has(mention)) throw new Error('正文引用缺少上游连线：' + node.name);
  }
}

export function applyCanvasOperations(source: CanvasGraph, operations: CanvasOperation[], makeId: () => string, defaults?: GenerationDefaults): { graph: CanvasGraph; idMap: Record<string, string> } {
  const graph = structuredClone(source);
  graph.groups ??= [];
  const idMap: Record<string, string> = {}, newIds: string[] = [], positioned = new Set<string>();
  const reserve = (ref: string) => {
    if (idMap[ref] || [...graph.nodes, ...graph.edges, ...graph.groups!].some(item => item.id === ref)) throw new Error('临时别名重复或与已有 ID 冲突：' + ref);
    const real = makeId(); idMap[ref] = real; return real;
  };
  const resolve = (ref: string) => idMap[ref] ?? ref;
  const find = (ref: string) => { const node = graph.nodes.find(item => item.id === resolve(ref)); if (!node) throw new Error('节点不存在：' + ref); return node; };
  const group = (ref: string) => { const value = graph.groups!.find(item => item.id === resolve(ref)); if (!value) throw new Error('分组不存在：' + ref); return value; };
  const connect = (sourceId: string, targetId: string, referenceRole?: CanvasGraph['edges'][number]['referenceRole']) => {
    const source = find(sourceId).id, target = find(targetId).id;
    const existing = graph.edges.find(edge => edge.source === source && edge.target === target);
    if (existing) { if (referenceRole) existing.referenceRole = referenceRole; }
    else graph.edges.push({ id: makeId(), source, target, ...(referenceRole ? { referenceRole } : {}) });
  };
  const updateParameters = (node: CanvasNode, values: Record<string, unknown> = {}, unset: string[] = []) => {
    const config = node.config as Record<string, unknown>;
    for (const key of [...Object.keys(values), ...unset]) if (!editableNodeParameters[node.type].includes(key)) throw new Error('参数不可编辑：' + node.type + '.' + key);
    Object.assign(config, structuredClone(values)); for (const key of unset) delete config[key];
    if (node.type === 'asset.reference' && node.config.videoFrame) node.config.videoFrame.sourceNodeId = resolve(node.config.videoFrame.sourceNodeId);
    if ((node.type === 'generate.image' || node.type === 'generate.video')
      && (node.width === undefined || node.height === undefined || 'size' in values || 'aspectRatio' in values || unset.includes('size') || unset.includes('aspectRatio'))) {
      const ratio = node.type === 'generate.image' ? node.config.size : node.config.aspectRatio;
      Object.assign(node, generatedMediaNodeDimensions(ratio === 'auto' ? '1:1' : ratio));
    }
  };
  const updateContent = (node: CanvasNode, content: CanvasContent) => {
    const resolved = content.map(part => part.type === 'reference' ? { ...part, nodeId: resolve(part.nodeId) } : part);
    setCanvasNodeContent(node, resolved, graph);
    for (const ref of node.config.content?.mentions ?? []) connect(ref, node.id);
  };
  const absolutePosition = (node: CanvasNode) => {
    const parent = graph.groups!.find(value => value.id === node.groupId);
    return { x: node.position.x + (parent?.position.x ?? 0), y: node.position.y + (parent?.position.y ?? 0) };
  };
  const assignGroup = (node: CanvasNode, targetId?: string) => {
    const absolute = absolutePosition(node), parent = targetId ? group(targetId) : undefined;
    node.position = { x: absolute.x - (parent?.position.x ?? 0), y: absolute.y - (parent?.position.y ?? 0) };
    if (parent) node.groupId = parent.id; else delete node.groupId;
  };
  const arrange = (ids: string[]) => {
    const selected = new Set(ids.map(resolve));
    const nodes = graph.nodes.filter(node => selected.has(node.id));
    for (const parentId of new Set(nodes.map(node => node.groupId))) {
      const subset = nodes.filter(node => node.groupId === parentId);
      const origin = { x: Math.min(...subset.map(node => node.position.x)), y: Math.min(...subset.map(node => node.position.y)) };
      const positions = layoutRectangles(subset.map(node => ({ id: node.id, width: node.width ?? 248, height: node.height ?? 140 })), graph.edges);
      for (const node of subset) { const point = positions.get(node.id)!; node.position = { x: origin.x + point.x, y: origin.y + point.y }; }
    }
  };
  operations.forEach((raw, index) => {
    try {
      const op = canvasOperationSchema.parse(raw);
      if (op.type === 'node.create') {
        const nodeId = reserve(op.ref);
        const right = Math.max(0, ...graph.nodes.map(node => absolutePosition(node).x + (node.width ?? 248)));
        const node = canvasNodeSchema.parse({ id: nodeId, type: op.nodeType, name: op.name ?? { 'input.text': '文本输入', 'asset.reference': '参考素材', 'generate.text': '文字生成', 'generate.image': '图片生成', 'generate.video': '视频生成', 'skill.prompt': 'Skill', output: '输出' }[op.nodeType], nameMode: op.name ? 'manual' : 'auto', config: defaultCanvasNodeConfig(op.nodeType, defaults), position: op.position ?? { x: right + 92, y: 0 } });
        graph.nodes.push(node); newIds.push(nodeId);
        updateParameters(node, op.parameters);
        canvasNodeSchema.parse(node);
        if (op.position) positioned.add(nodeId);
        if (op.groupId) assignGroup(node, op.groupId);
        if (op.content) updateContent(node, op.content);
      } else if (op.type === 'node.update') {
        const node = find(op.nodeId);
        if (op.name !== undefined) { node.name = op.name; node.nameMode = 'manual'; }
        if (op.disabled !== undefined) node.disabled = op.disabled;
        if (op.position) { const parent = graph.groups!.find(value => value.id === node.groupId); node.position = { x: op.position.x - (parent?.position.x ?? 0), y: op.position.y - (parent?.position.y ?? 0) }; positioned.add(node.id); }
        updateParameters(node, op.parameters, op.unsetParameters);
        canvasNodeSchema.parse(node);
        if (op.content) updateContent(node, op.content);
      } else if (op.type === 'node.duplicate') {
        if (op.nodeIds.length !== op.refs.length || new Set(op.nodeIds).size !== op.nodeIds.length) throw new Error('复制节点与新别名必须一一对应');
        const originals = op.nodeIds.map(find), mapping = new Map(originals.map((node, i) => [node.id, reserve(op.refs[i]!)]));
        const copies = originals.map(node => {
          const copy = { ...structuredClone(node), id: mapping.get(node.id)!, name: node.name + ' 副本', nameMode: 'manual' as const, position: { x: node.position.x + 48, y: node.position.y + 48 } };
          delete copy.stableKey;
          if (copy.type === 'asset.reference' && copy.config.videoFrame) copy.config.videoFrame.sourceNodeId = mapping.get(copy.config.videoFrame.sourceNodeId) ?? copy.config.videoFrame.sourceNodeId;
          return copy;
        });
        graph.nodes.push(...copies); newIds.push(...copies.map(node => node.id));
        for (const edge of [...graph.edges]) if (mapping.has(edge.target)) connect(mapping.get(edge.source) ?? edge.source, mapping.get(edge.target)!, edge.referenceRole);
        for (const node of copies) updateContent(node, canvasContentFromNode(node).map(part => part.type === 'reference' ? { ...part, nodeId: mapping.get(part.nodeId) ?? part.nodeId } : part));
      } else if (op.type === 'node.delete') {
        const removed = new Map(op.nodeIds.map(ref => { const node = find(ref); return [node.id, node.name]; }));
        graph.nodes = graph.nodes.filter(node => !removed.has(node.id));
        cleanDeletedNodeReferences(graph, removed);
      } else if (op.type === 'edge.connect') connect(op.source, op.target, op.referenceRole);
      else if (op.type === 'edge.disconnect') {
        const sourceId = find(op.source).id, target = find(op.target);
        graph.edges = graph.edges.filter(edge => edge.source !== sourceId || edge.target !== target.id);
        if (target.config.content?.mentions.includes(sourceId)) setCanvasNodeContent(target, canvasContentFromNode(target).map(part => part.type === 'reference' && part.nodeId === sourceId ? { type: 'text', text: find(sourceId).name } : part), graph);
      } else if (op.type === 'group.create') {
        const members = op.nodeIds.map(find), points = members.map(absolutePosition);
        const position = { x: Math.min(...points.map(point => point.x)) - 22, y: Math.min(...points.map(point => point.y)) - 48 };
        const value = { id: reserve(op.ref), name: op.name, position, width: 360, height: 220 };
        graph.groups!.push(value); members.forEach(node => assignGroup(node, value.id));
      } else if (op.type === 'group.update') {
        const value = group(op.groupId);
        if (op.name) value.name = op.name;
        if (op.nodeIds) {
          const members = new Set(op.nodeIds.map(ref => find(ref).id));
          for (const node of graph.nodes) {
            if (members.has(node.id)) assignGroup(node, value.id);
            else if (node.groupId === value.id) assignGroup(node);
          }
        }
      } else if (op.type === 'group.ungroup') {
        const value = group(op.groupId);
        graph.nodes.filter(node => node.groupId === value.id).forEach(node => assignGroup(node));
        graph.groups = graph.groups!.filter(item => item.id !== value.id);
      } else if (op.type === 'canvas.layout') {
        const ids = op.nodeIds?.map(ref => find(ref).id) ?? newIds;
        arrange(ids); ids.forEach(value => positioned.add(value));
      }
    } catch (error) { throw new Error('operations[' + index + ']: ' + (error instanceof Error ? error.message : String(error))); }
  });
  arrange(newIds.filter(value => !positioned.has(value)));
  for (const value of graph.groups!) {
    const members = graph.nodes.filter(node => node.groupId === value.id);
    const before = source.groups?.find(group => group.id === value.id);
    const geometry = (nodes: CanvasNode[]) => nodes.map(node => ({ id: node.id, position: node.position, width: node.width, height: node.height }));
    if (before && canvasValueEqual(geometry(source.nodes.filter(node => node.groupId === value.id)), geometry(members))) continue;
    const dx = Math.min(0, ...members.map(node => node.position.x - 22));
    const dy = Math.min(0, ...members.map(node => node.position.y - 48));
    value.position.x += dx; value.position.y += dy;
    for (const node of members) { node.position.x -= dx; node.position.y -= dy; }
    value.width = Math.max(280, ...members.map(node => node.position.x + (node.width ?? 248) + 22));
    value.height = Math.max(160, ...members.map(node => node.position.y + (node.height ?? 140) + 22));
  }
  const parsed = canvasGraphSchema.parse(graph);
  assertCanvasStructure(parsed);
  return { graph: parsed, idMap };
}
