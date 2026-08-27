import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent as ReactDragEvent } from 'react';
import { addEdge, Background, MiniMap, ReactFlow, useEdgesState, useNodesState, useReactFlow, useViewport, type Connection, type Edge, type NodeTypes } from '@xyflow/react';
import { Crosshair, Group, Hand, Keyboard, LayoutTemplate, LoaderCircle, Maximize2, Minus, MousePointer2, Plus, RotateCcw, Ungroup } from 'lucide-react';
import isEqual from 'lodash-es/isEqual';
import { canvasGraphSchema, resolveCanvasNodeNameMode, type CanvasGraph, type CanvasGroup, type CanvasNode, type ComfyUiConfigDto, type GenerationDefaults, type ImageProviderConfigDto, type OptimizeVideoPromptInput, type OptimizeVideoPromptResult, type PromptReferenceRole, type RunDetailDto, type TextProviderConfigDto } from '@uvb/contracts';
import { assetKindForFile, type MediaUploadProgress, type MediaUploadProgressHandler } from '../lib/assets';
import { copyCanvasSelection, pasteCanvasSelection, resultSnapshotFromRuntime, type CanvasClipboard } from '../lib/canvas-duplicate';
import { connectReferenceEdge, removeCanvasEdges } from '../lib/canvas-edges';
import { canvasNodeSize, groupDimensions, layoutCanvasNodes, VIDEO_RESULT_NODE_SIZE } from '../lib/canvas-layout';
import { decorateCanvasNodes, runtimeByNodeFromRuns, runtimeFromResultSnapshot, type CanvasRenderCache } from '../lib/canvas-render';
import { isWorkflowGroup, isWorkflowNode, type CanvasContextMenu, type CanvasFlowNode, type ContextAction, type MediaAsset, type NodeRuntime, type OutputKind, type PaletteItem, type ReferencePreview, type SkillOption, type WorkflowGroupNode, type WorkflowNode, type WorkflowNodeData } from '../types';
import AssetPicker from './AssetPicker';
import DetailDrawer from './DetailDrawer';
import NodeInspector from './NodeInspector';
import NodePalette, { ASSET_DRAG_TYPE, NODE_DRAG_TYPE } from './NodePalette';
import WorkbenchNode from './WorkbenchNode';
import WorkflowGroupNodeView from './WorkflowGroupNode';
import { referencePreviewForNode } from './ui/ReferenceTooltip';

const nodeTypes: NodeTypes = { workbench: WorkbenchNode, group: WorkflowGroupNodeView };
const defaultEdgeOptions = { zIndex: 1 };
const emptySkills: SkillOption[] = [];
const emptyComfyUiConfigs: ComfyUiConfigDto[] = [];
const emptyTextProviderConfigs: TextProviderConfigDto[] = [];
const emptyImageProviderConfigs: ImageProviderConfigDto[] = [];
const emptyRuns: RunDetailDto[] = [];
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const generatedNodeTitleFromArtifact = (name: string, multiple: boolean) => {
  const withoutExtension = name.replace(/\.[^.]+$/, '');
  return multiple ? withoutExtension.replace(/-1$/, '') : withoutExtension;
};
const shallowObjectEqual = (left: object, right: object) => {
  const leftKeys = Object.keys(left);
  const rightKeys = Object.keys(right);
  const leftRecord = left as Record<string, unknown>;
  const rightRecord = right as Record<string, unknown>;
  return leftKeys.length === rightKeys.length && leftKeys.every((key) => Object.is(leftRecord[key], rightRecord[key]));
};

function edgePathToTarget(sourceNodeId: string, targetNodeId: string, edges: Edge[]): Edge[] | null {
  const visit = (currentNodeId: string, visited: Set<string>): Edge[] | null => {
    if (currentNodeId === targetNodeId) return [];
    for (const edge of edges.filter((candidate) => candidate.source === currentNodeId)) {
      if (visited.has(edge.target)) continue;
      const remainder = visit(edge.target, new Set(visited).add(edge.target));
      if (remainder) return [edge, ...remainder];
    }
    return null;
  };
  return visit(sourceNodeId, new Set([sourceNodeId]));
}

function useStableNodeList<T extends CanvasFlowNode>(nodes: T[]): T[] {
  const previous = useRef(nodes);
  const unchanged = previous.current.length === nodes.length && nodes.every((node, index) => {
    const current = previous.current[index];
    return current?.id === node.id && current.parentId === node.parentId && current.data === node.data;
  });
  if (!unchanged) previous.current = nodes;
  return previous.current;
}

interface WorkflowCanvasProps {
  assets: MediaAsset[];
  initialGraph: CanvasGraph;
  onGraphChange: (graph: CanvasGraph) => void;
  onUpload: (files: File[], onProgress?: MediaUploadProgressHandler) => Promise<MediaAsset[]>;
  onRenameAsset: (assetId: string, name: string) => Promise<void>;
  onRun: (mode: 'NODE' | 'THROUGH', targetNodeId: string) => void;
  onToast: (message: string) => void;
  runs?: RunDetailDto[];
  skills?: SkillOption[];
  comfyUiConfigs?: ComfyUiConfigDto[];
  textProviderConfigs?: TextProviderConfigDto[];
  imageProviderConfigs?: ImageProviderConfigDto[];
  generationDefaults?: GenerationDefaults;
  onOptimizeVideoPrompt?: (input: Omit<OptimizeVideoPromptInput, 'projectId' | 'canvasRevision'>) => Promise<OptimizeVideoPromptResult>;
}

const visuals: Record<CanvasNode['type'], { kind: string; glyph: string; output: OutputKind }> = {
  'input.text': { kind: 'INPUT', glyph: 'TXT', output: 'text' },
  'asset.reference': { kind: 'MEDIA', glyph: 'REF', output: 'media' },
  'generate.text': { kind: 'TEXT API', glyph: 'LLM', output: 'text' },
  'optimize.prompt': { kind: 'PROMPT', glyph: 'OPT', output: 'text' },
  'generate.image': { kind: 'IMAGE API', glyph: 'T2I', output: 'image' },
  'skill.prompt': { kind: 'SKILL', glyph: 'SKL', output: 'text' },
  output: { kind: 'OUTPUT', glyph: 'OUT', output: 'file' },
  'generate.video': { kind: 'VIDEO API', glyph: 'VID', output: 'video' },
};

const defaultConfig = (type: CanvasNode['type'], generationDefaults?: GenerationDefaults): Record<string, unknown> => {
  const textDefaults = generationDefaults?.text ?? {};
  const imageDefaults = generationDefaults?.image ?? {};
  const videoDefaults = generationDefaults?.video?.provider === 'comfyui'
    ? { provider: 'comfyui', comfyUiConfigId: generationDefaults.video.comfyUiConfigId }
    : generationDefaults?.video?.provider === 'libtv'
      ? { provider: 'libtv', libtvModel: generationDefaults.video.libtvModel }
      : {};
  return ({
  'input.text': { text: '' },
  'asset.reference': { assetIds: [] },
  'generate.text': { prompt: '请填写提示词', ...textDefaults },
  'optimize.prompt': { targetModel: 'minimax-h3', prompt: '描述希望生成的视频', referenceRoles: {}, ...textDefaults },
  'generate.image': { prompt: '请填写图片提示词', size: '1:1', resolution: '1k', imageAssetIds: [], ...imageDefaults },
  'skill.prompt': { skillVersionId: 'unconfigured', input: '', ...textDefaults },
  output: {},
  'generate.video': { prompt: '', provider: 'comfyui', comfyUiConfigId: 'unconfigured', libtvModel: 'seedance-2.5', aspectRatio: '16:9', resolution: '480p', durationSeconds: 5, ...videoDefaults, promptOptimization: { targetModel: 'minimax-h3', ...textDefaults } },
  }[type]);
};

const defaultNodeWidth = (node: CanvasNode, previewAsset?: MediaAsset) => previewAsset || node.type === 'asset.reference'
  ? 232
  : node.type === 'input.text' ? 248 : 216;

const toWorkflowNode = (node: CanvasNode, allAssets: MediaAsset[]): WorkflowNode => {
  const visual = visuals[node.type];
  const configuredAssets = node.type === 'asset.reference' && Array.isArray(node.config.assetIds) ? node.config.assetIds.slice(0, 1) : undefined;
  const legacyTextModelId = (node.type === 'generate.text' || node.type === 'optimize.prompt' || node.type === 'skill.prompt') && !node.config.textModelId ? node.config.model : undefined;
  const config = node.type === 'generate.image' ? { ...node.config, imageAssetIds: [] }
    : node.type === 'asset.reference' ? { ...node.config, assetIds: configuredAssets ?? [] }
      : node.type === 'generate.video' ? { ...node.config, promptOptimization: node.config.promptOptimization ?? { targetModel: 'minimax-h3' } }
        : legacyTextModelId ? { ...node.config, textModelId: legacyTextModelId }
          : node.config;
  const assets = configuredAssets;
  const previewAsset = assets?.length ? allAssets.find((asset) => asset.id === assets[0]) : undefined;
  const hasVideoResult = node.type === 'generate.video' && node.resultSnapshot?.artifacts.some((artifact) => artifact.kind === 'VIDEO');
  const width = node.width ?? defaultNodeWidth(node, previewAsset);
  return {
    id: node.id,
    type: 'workbench',
    position: node.position,
    width: hasVideoResult ? Math.max(width, VIDEO_RESULT_NODE_SIZE.width) : width,
    ...(hasVideoResult ? { height: Math.max(node.height ?? 0, VIDEO_RESULT_NODE_SIZE.height) } : node.height ? { height: node.height } : {}),
    ...(node.groupId ? { parentId: node.groupId, extent: 'parent' as const, expandParent: true } : {}),
    data: {
      name: node.name,
      nameMode: resolveCanvasNodeNameMode(node),
      ...(node.resultSnapshot ? { resultSnapshot: node.resultSnapshot } : {}),
      kind: visual.kind,
      glyph: visual.glyph,
      nodeType: node.type,
      config,
      summary: previewAsset ? previewAsset.meta : node.type,
      ...(node.type === 'asset.reference' && assets ? { assets } : {}),
      ...(previewAsset ? { previewAsset } : {}),
      ...(node.disabled === undefined || node.type === 'generate.video' ? {} : { disabled: node.disabled }),
      output: { port: 'output', kind: previewAsset?.kind ?? visual.output, file: previewAsset?.name ?? `${node.name}.out` },
    },
  };
};

const toGroupNode = (group: CanvasGroup, childCount: number): WorkflowGroupNode => ({
  id: group.id,
  type: 'group',
  position: group.position,
  style: { width: group.width, height: group.height },
  data: { name: group.name, childCount },
});

const toCanvasGraph = (nodes: CanvasFlowNode[], edges: Edge[], viewport: CanvasGraph['viewport']): CanvasGraph => {
  const content = nodes.filter(isWorkflowNode);
  const groups = nodes.filter(isWorkflowGroup);
  return canvasGraphSchema.parse({
    nodes: content.map((node) => {
      const size = canvasNodeSize(node);
      return {
        id: node.id,
        name: node.data.name,
        ...(node.data.nameMode ? { nameMode: node.data.nameMode } : {}),
        ...(node.data.resultSnapshot ? { resultSnapshot: node.data.resultSnapshot } : {}),
        type: node.data.nodeType,
        position: node.position,
        width: size.width,
        ...(node.height ? { height: size.height } : {}),
        ...(node.parentId ? { groupId: node.parentId } : {}),
        disabled: Boolean(node.data.disabled),
        config: node.data.config,
      };
    }),
    edges: edges.map((edge) => {
      const referenceRole = (edge.data as { referenceRole?: PromptReferenceRole } | undefined)?.referenceRole;
      return { id: edge.id, source: edge.source, target: edge.target, ...(referenceRole ? { referenceRole } : {}) };
    }),
    groups: groups.map((group) => {
      const size = canvasNodeSize(group);
      return { id: group.id, name: group.data.name, position: group.position, width: size.width, height: size.height };
    }),
    viewport,
  });
};

export default function WorkflowCanvas({ assets, initialGraph, onGraphChange, onUpload, onRenameAsset, onRun, onToast, runs = emptyRuns, skills, comfyUiConfigs, textProviderConfigs, imageProviderConfigs, generationDefaults, onOptimizeVideoPrompt }: WorkflowCanvasProps) {
  const initialNodes: CanvasFlowNode[] = [
    ...(initialGraph.groups ?? []).map((group) => toGroupNode(group, initialGraph.nodes.filter((node) => node.groupId === group.id).length)),
    ...initialGraph.nodes.map((node) => toWorkflowNode(node, assets)),
  ];
  const [nodes, setNodes, onNodesChange] = useNodesState<CanvasFlowNode>(initialNodes);
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>(initialGraph.edges.map(({ referenceRole, ...edge }) => ({
    ...edge,
    ...(referenceRole ? { data: { referenceRole } } : {}),
  })));
  const [canvasViewport, setCanvasViewport] = useState(initialGraph.viewport);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [panMode, setPanMode] = useState(false);
  const [assetPickerOpen, setAssetPickerOpen] = useState(false);
  const [context, setContext] = useState<CanvasContextMenu | null>(null);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [canvasDropActive, setCanvasDropActive] = useState(false);
  const [dropUploading, setDropUploading] = useState(false);
  const [dropUploadProgress, setDropUploadProgress] = useState<MediaUploadProgress | null>(null);
  const [pendingRun, setPendingRun] = useState<{ mode: 'NODE' | 'THROUGH'; nodeId: string; nodeName: string } | null>(null);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const dragDepthRef = useRef(0);
  const addSequenceRef = useRef(0);
  const groupSequenceRef = useRef((initialGraph.groups ?? []).length + 1);
  const clipboardRef = useRef<CanvasClipboard | null>(null);
  const pasteSequenceRef = useRef(1);
  const mentionNamesRef = useRef<Record<string, string>>({});
  const mentionSourcesRef = useRef<Record<string, ReferencePreview>>({});
  const renderNodeCacheRef = useRef<CanvasRenderCache>(new Map());
  const selectedIdRef = useRef<string | null>(null);
  const { fitView, screenToFlowPosition, zoomTo } = useReactFlow<CanvasFlowNode, Edge>();
  const { zoom } = useViewport();
  const contentNodes = useMemo(() => nodes.filter(isWorkflowNode), [nodes]);
  const groupNodes = useMemo(() => nodes.filter(isWorkflowGroup), [nodes]);
  const assetUrls = useMemo(() => new Map(assets.flatMap((asset) => asset.url ? [[asset.id, asset.url] as const] : [])), [assets]);
  const selectedEdgeIds = useMemo(() => edges.filter((edge) => edge.selected).map((edge) => edge.id), [edges]);
  const runtimeByNode = useMemo(() => runtimeByNodeFromRuns(runs), [runs]);
  const runtimeContentNodes = useMemo(() => contentNodes.map((node): WorkflowNode => {
    const runtime = runtimeByNode.get(node.id) ?? runtimeFromResultSnapshot(node, assetUrls);
    if (!runtime) return node;
    const artifact = runtime.artifacts[0];
    const outputKind = artifact ? ({ TEXT: 'text', JSON: 'json', IMAGE: 'image', AUDIO: 'audio', VIDEO: 'video', FILE: 'file' } as const)[artifact.kind] : undefined;
    return {
      ...node,
      data: {
        ...node.data,
        runtime,
        ...(artifact && outputKind ? { output: { port: 'output', kind: outputKind, file: artifact.name } } : {}),
      },
    };
  }), [assetUrls, contentNodes, runtimeByNode]);

  useEffect(() => {
    if (!runs.length) return;
    setNodes((items) => {
      let changed = false;
      const next = items.map((node): CanvasFlowNode => {
        if (!isWorkflowNode(node)) return node;
        const runtime = runtimeByNode.get(node.id);
        if (!runtime || runtime.status !== 'SUCCEEDED') return node;
        let data = node.data;
        const hasVideoResult = node.data.nodeType === 'generate.video' && runtime.artifacts.some((artifact) => artifact.kind === 'VIDEO');
        const resultSnapshot = resultSnapshotFromRuntime(runtime);
        if (resultSnapshot && !isEqual(resultSnapshot, node.data.resultSnapshot)) {
          data = { ...data, resultSnapshot };
        }
        if ((node.data.nodeType === 'generate.image' || node.data.nodeType === 'generate.video') && node.data.nameMode === 'auto' && runtime.artifacts.length) {
          const name = generatedNodeTitleFromArtifact(runtime.artifacts[0]!.name, runtime.artifacts.length > 1);
          if (name && name !== data.name) data = { ...data, name };
        }
        const width = hasVideoResult ? Math.max(node.width ?? node.measured?.width ?? 0, VIDEO_RESULT_NODE_SIZE.width) : node.width;
        const height = hasVideoResult ? Math.max(node.height ?? node.measured?.height ?? 0, VIDEO_RESULT_NODE_SIZE.height) : node.height;
        if (data === node.data && width === node.width && height === node.height) return node;
        changed = true;
        return { ...node, data, ...(width === undefined ? {} : { width }), ...(height === undefined ? {} : { height }) };
      });
      return changed ? next : items;
    });
  }, [runs, runtimeByNode, setNodes]);
  const mentionNames = useMemo(() => {
    const next = Object.fromEntries(runtimeContentNodes.map((node) => [node.id, node.data.name]));
    if (shallowObjectEqual(mentionNamesRef.current, next)) return mentionNamesRef.current;
    mentionNamesRef.current = next;
    return next;
  }, [runtimeContentNodes]);
  const mentionSources = useMemo(() => {
    const previous = mentionSourcesRef.current;
    const next = Object.fromEntries(runtimeContentNodes.map((node) => {
      const candidate = referencePreviewForNode(node, mentionNames);
      const current = previous[node.id];
      return [node.id, current && shallowObjectEqual(current, candidate) ? current : candidate];
    }));
    if (shallowObjectEqual(previous, next)) return previous;
    mentionSourcesRef.current = next;
    return next;
  }, [mentionNames, runtimeContentNodes]);
  const activeNodeIds = useMemo(() => new Set([...runtimeByNode.entries()]
    .filter(([, runtime]) => ['SUBMITTING', 'RUNNING'].includes(runtime.status))
    .map(([nodeId]) => nodeId)), [runtimeByNode]);
  const renderEdges = useMemo(() => {
    return edges.map((edge) => activeNodeIds.has(edge.source) || activeNodeIds.has(edge.target)
      ? { ...edge, animated: true, className: `${edge.className ?? ''} edge-running`.trim() }
      : { ...edge, animated: false, className: (edge.className ?? '').replace(/\bedge-running\b/g, '').trim() });
  }, [activeNodeIds, edges]);
  const selectedNode = contentNodes.find((node) => node.id === selectedId) ?? null;
  const selectedGroup = groupNodes.find((node) => node.id === selectedId) ?? null;
  const groupableSelected = contentNodes.filter((node) => selectedIds.includes(node.id) && !node.parentId);
  const contentNodesRef = useRef(contentNodes);
  const runtimeByNodeRef = useRef(runtimeByNode);
  const onRunRef = useRef(onRun);
  contentNodesRef.current = contentNodes;
  runtimeByNodeRef.current = runtimeByNode;
  onRunRef.current = onRun;
  selectedIdRef.current = selectedId;

  const renameEntity = useCallback((id: string, name: string) => {
    setNodes((items) => items.map((node): CanvasFlowNode => {
      if (node.id !== id) return node;
      if (isWorkflowGroup(node)) return { ...node, data: { ...node.data, name } };
      return { ...node, data: { ...node.data, name, nameMode: 'manual' } };
    }));
  }, [setNodes]);
  const requestNodeRun = useCallback((mode: 'NODE' | 'THROUGH', nodeId: string) => {
    const runtime = runtimeByNodeRef.current.get(nodeId);
    const node = contentNodesRef.current.find((item) => item.id === nodeId);
    const hasCurrentOutput = (runtime?.status === 'SUCCEEDED' && (runtime.artifacts.length > 0 || runtime.output !== null)) || Boolean(node?.data.resultSnapshot);
    if (hasCurrentOutput) {
      setPendingRun({ mode, nodeId, nodeName: node?.data.name ?? '当前节点' });
      return;
    }
    onRunRef.current(mode, nodeId);
  }, []);
  const runThroughNode = useCallback((id: string) => requestNodeRun('THROUGH', id), [requestNodeRun]);
  const renderNodes = useMemo<CanvasFlowNode[]>(() => {
    const result = decorateCanvasNodes(nodes, renderNodeCacheRef.current, {
      runtimeByNode,
      assetUrls,
      mentionNames,
      mentionSources,
      onRename: renameEntity,
      onRun: runThroughNode,
    });
    renderNodeCacheRef.current = result.cache;
    return result.nodes;
  }, [assetUrls, mentionNames, mentionSources, nodes, renameEntity, runThroughNode, runtimeByNode]);
  const renderedContentNodes = useMemo(() => renderNodes.filter(isWorkflowNode), [renderNodes]);
  const selectedRuntimeNodes = useStableNodeList(renderedContentNodes.filter((node) => node.id === selectedId));
  const selectedRuntimeNode = selectedRuntimeNodes[0] ?? null;
  const outlineNodes = useStableNodeList(contentNodes);
  const outlineGroups = useStableNodeList(groupNodes);

  const resolveAddPosition = useCallback((explicitPosition?: { x: number; y: number }) => {
    if (explicitPosition) return explicitPosition;
    const element = wrapperRef.current;
    if (!element) return null;
    const rect = element.getBoundingClientRect();
    const center = screenToFlowPosition({ x: rect.left + rect.width * 0.5, y: rect.top + rect.height * 0.4 });
    const sequence = addSequenceRef.current++;
    return { x: center.x + ((sequence % 3) - 1) * 245, y: center.y + ((Math.floor(sequence / 3) % 3) - 1) * 145 };
  }, [screenToFlowPosition]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      try { onGraphChange(toCanvasGraph(nodes, edges, canvasViewport)); } catch { /* incomplete edits remain local until valid */ }
    }, 100);
    return () => window.clearTimeout(timer);
  }, [canvasViewport, edges, nodes, onGraphChange]);

  useEffect(() => {
    setNodes((items) => items.map((node) => {
      if (!isWorkflowNode(node)) return node;
      const firstAssetId = node.data.assets?.[0];
      const previewAsset = firstAssetId ? assets.find((asset) => asset.id === firstAssetId) : undefined;
      if (previewAsset?.name === node.data.previewAsset?.name && previewAsset?.url === node.data.previewAsset?.url) return node;
      if (previewAsset) return { ...node, data: { ...node.data, previewAsset, summary: previewAsset.meta, output: { ...(node.data.output ?? { port: 'output' }), kind: previewAsset.kind, file: previewAsset.name } } };
      const { previewAsset: _removedPreview, ...data } = node.data;
      return { ...node, data };
    }));
  }, [assets, setNodes]);

  const upstreamResult = useMemo(() => {
    if (!selectedId) return [];
    const ids = new Set<string>();
    const visit = (target: string) => edges.filter((edge) => edge.target === target).forEach((edge) => { if (!ids.has(edge.source)) { ids.add(edge.source); visit(edge.source); } });
    visit(selectedId);
    return renderedContentNodes.filter((node) => ids.has(node.id));
  }, [edges, renderedContentNodes, selectedId]);
  const upstream = useStableNodeList(upstreamResult);
  const directUpstreamResult = useMemo(() => {
    if (!selectedId) return [];
    const ids = new Set(edges.filter((edge) => edge.target === selectedId).map((edge) => edge.source));
    return renderedContentNodes.filter((node) => ids.has(node.id));
  }, [edges, renderedContentNodes, selectedId]);
  const directUpstream = useStableNodeList(directUpstreamResult);
  const selectedReferenceRoles = useMemo<Record<string, PromptReferenceRole>>(() => {
    if (!selectedId) return {};
    return Object.fromEntries(upstream.flatMap((node) => {
      const roleEdge = edgePathToTarget(node.id, selectedId, edges)?.find((edge) => (edge.data as { referenceRole?: PromptReferenceRole } | undefined)?.referenceRole);
      const role = (roleEdge?.data as { referenceRole?: PromptReferenceRole } | undefined)?.referenceRole;
      return role ? [[node.id, role]] : [];
    }));
  }, [edges, selectedId, upstream]);
  const replacementCandidateResult = useMemo(() => {
    if (!selectedId) return [];
    const blocked = new Set([selectedId]);
    const visit = (sourceId: string) => edges.filter((edge) => edge.source === sourceId).forEach((edge) => {
      if (blocked.has(edge.target)) return;
      blocked.add(edge.target);
      visit(edge.target);
    });
    visit(selectedId);
    return renderedContentNodes.filter((node) => !blocked.has(node.id) && node.data.output);
  }, [edges, renderedContentNodes, selectedId]);
  const replacementCandidates = useStableNodeList(replacementCandidateResult);

  const updateSelected = useCallback((patch: Partial<WorkflowNodeData>) => {
    const id = selectedIdRef.current;
    if (!id) return;
    setNodes((items) => items.map((node) => isWorkflowNode(node) && node.id === id
      ? { ...node, data: { ...node.data, ...patch, ...('name' in patch ? { nameMode: 'manual' as const } : {}) } }
      : node));
  }, [setNodes]);
  const updateSelectedReferenceRole = useCallback((sourceNodeId: string, role: PromptReferenceRole) => {
    const targetNodeId = selectedIdRef.current;
    if (!targetNodeId) return;
    setEdges((items) => {
      const roleEdge = edgePathToTarget(sourceNodeId, targetNodeId, items)?.[0];
      if (!roleEdge) return items;
      return items.map((edge) => edge.id === roleEdge.id ? { ...edge, data: { ...(edge.data ?? {}), referenceRole: role } } : edge);
    });
  }, [setEdges]);
  const replaceReference = useCallback((_previousNodeId: string, nextNodeId: string) => {
    const id = selectedIdRef.current;
    if (!id) return;
    setEdges((items) => connectReferenceEdge(items, nextNodeId, id, `e-ref-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`));
  }, [setEdges]);
  const duplicateNode = useCallback((node: WorkflowNode | null = selectedNode) => {
    if (!node) return;
    const id = `n-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const clipboard = copyCanvasSelection(nodes, edges, [node.id], runtimeByNodeRef.current);
    const duplicate = pasteCanvasSelection(clipboard, () => id, 35);
    setNodes((items) => [...items.map((item) => ({ ...item, selected: false })), ...duplicate.nodes]);
    setEdges((items) => [...items, ...duplicate.edges]);
    setSelectedId(id);
    setSelectedIds([id]);
    onToast('节点已复制');
  }, [edges, nodes, onToast, selectedNode, setEdges, setNodes]);
  const copySelection = useCallback(() => {
    const ids = selectedIds.length ? selectedIds : selectedId ? [selectedId] : [];
    const clipboard = copyCanvasSelection(nodes, edges, ids, runtimeByNode);
    if (!clipboard.nodes.length) return;
    clipboardRef.current = clipboard;
    pasteSequenceRef.current = 1;
    onToast(`已复制 ${clipboard.nodes.length} 个节点`);
  }, [edges, nodes, onToast, runtimeByNode, selectedId, selectedIds]);
  const pasteSelection = useCallback(() => {
    const clipboard = clipboardRef.current;
    if (!clipboard?.nodes.length) return;
    let sequence = 0;
    const pasted = pasteCanvasSelection(
      clipboard,
      () => `p-${Date.now()}-${sequence++}-${Math.random().toString(36).slice(2, 6)}`,
      Math.min(pasteSequenceRef.current++, 8) * 32,
    );
    const pastedIds = pasted.nodes.map((node) => node.id);
    setNodes((items) => [...items.map((item) => ({ ...item, selected: false })), ...pasted.nodes]);
    setEdges((items) => [...items, ...pasted.edges]);
    setSelectedIds(pastedIds);
    setSelectedId(pastedIds.at(-1) ?? null);
    onToast(`已粘贴 ${pasted.nodes.length} 个节点`);
  }, [onToast, setEdges, setNodes]);
  const deleteEdges = useCallback((ids: string[] = selectedEdgeIds) => {
    if (!ids.length) return;
    setEdges((items) => removeCanvasEdges(items, ids));
    onToast(ids.length === 1 ? '连线已删除' : `已删除 ${ids.length} 条连线`);
  }, [onToast, selectedEdgeIds, setEdges]);
  const deleteNode = useCallback((id: string | null = selectedNode?.id ?? null) => {
    if (!id) return;
    setNodes((items) => items.filter((node) => node.id !== id));
    setEdges((items) => items.filter((edge) => edge.source !== id && edge.target !== id));
    setSelectedId(null);
    setSelectedIds([]);
    onToast('节点已删除');
  }, [onToast, selectedNode, setEdges, setNodes]);

  const addNodeFromPalette = useCallback((item: PaletteItem, explicitPosition?: { x: number; y: number }) => {
    const position = resolveAddPosition(explicitPosition);
    if (!position) return;
    const id = `n-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const outputKind: OutputKind = visuals[item.nodeType].output;
    const node: WorkflowNode = {
      id,
      type: 'workbench',
      position,
      width: item.nodeType === 'input.text' ? 248 : item.nodeType === 'asset.reference' ? 232 : 216,
      selected: true,
      data: { ...item, nameMode: item.nodeType === 'generate.image' || item.nodeType === 'generate.video' ? 'auto' : 'manual', config: defaultConfig(item.nodeType, generationDefaults), summary: '等待配置输入与输出', ...(item.nodeType === 'asset.reference' ? { assets: [] } : {}), output: { port: 'output', kind: outputKind, file: `${item.name}_输出.dat` } },
    };
    setNodes((items) => [...items.map((current) => ({ ...current, selected: false })), node]);
    setSelectedId(id);
    setSelectedIds([id]);
    onToast(`已添加“${item.name}”节点`);
  }, [generationDefaults, onToast, resolveAddPosition, setNodes]);

  const addAssetNode = useCallback((asset: MediaAsset, explicitPosition?: { x: number; y: number }) => {
    const position = resolveAddPosition(explicitPosition);
    if (!position) return;
    const id = `n-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const node: WorkflowNode = {
      id,
      type: 'workbench',
      position,
      width: 232,
      selected: true,
      data: { name: asset.name, kind: 'MEDIA', glyph: 'REF', nodeType: 'asset.reference', config: { assetIds: [asset.id] }, assets: [asset.id], previewAsset: asset, summary: asset.meta, output: { port: 'media', kind: asset.kind, file: asset.name } },
    };
    setNodes((items) => [...items.map((current) => ({ ...current, selected: false })), node]);
    setSelectedId(id);
    setSelectedIds([id]);
    onToast(`已把“${asset.name}”放到画布`);
  }, [onToast, resolveAddPosition, setNodes]);

  const handleCanvasDrop = useCallback(async (event: ReactDragEvent<HTMLDivElement>) => {
    event.preventDefault();
    dragDepthRef.current = 0;
    setCanvasDropActive(false);
    const position = screenToFlowPosition({ x: event.clientX, y: event.clientY });
    const files = Array.from(event.dataTransfer.files).filter((file) => assetKindForFile(file));
    if (files.length) {
      setDropUploading(true);
      setDropUploadProgress(null);
      try {
        const uploaded = await onUpload(files, setDropUploadProgress);
        uploaded.forEach((asset, index) => addAssetNode(asset, { x: position.x + index * 28, y: position.y + index * 28 }));
      } catch (error) {
        onToast(error instanceof Error ? error.message : '素材导入失败');
      } finally {
        setDropUploading(false);
        setDropUploadProgress(null);
      }
      return;
    }
    const nodePayload = event.dataTransfer.getData(NODE_DRAG_TYPE);
    if (nodePayload) {
      try { addNodeFromPalette(JSON.parse(nodePayload) as PaletteItem, position); } catch { onToast('无法读取拖入的节点'); }
      return;
    }
    const assetPayload = event.dataTransfer.getData(ASSET_DRAG_TYPE);
    if (assetPayload) {
      try { addAssetNode(JSON.parse(assetPayload) as MediaAsset, position); } catch { onToast('无法读取拖入的素材'); }
    }
  }, [addAssetNode, addNodeFromPalette, onToast, onUpload, screenToFlowPosition]);

  const highlightReference = useCallback((id: string) => {
    setNodes((items) => items.map((node) => isWorkflowNode(node) ? { ...node, data: { ...node.data, highlighted: node.id === id } } : node));
    window.setTimeout(() => setNodes((items) => items.map((node) => isWorkflowNode(node) ? { ...node, data: { ...node.data, highlighted: false } } : node)), 1400);
  }, [setNodes]);
  const runSelected = useCallback((through = false) => { if (selectedNode) requestNodeRun(through ? 'THROUGH' : 'NODE', selectedNode.id); }, [requestNodeRun, selectedNode]);

  const groupSelected = useCallback(() => {
    if (groupableSelected.length < 2) { onToast('请先选择至少两个未分组节点'); return; }
    const bounds = groupDimensions(groupableSelected);
    const id = `g-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const name = `分组 ${groupSequenceRef.current++}`;
    const group: WorkflowGroupNode = { id, type: 'group', position: bounds.position, style: { width: bounds.width, height: bounds.height }, selected: true, data: { name, childCount: groupableSelected.length } };
    const groupedIds = new Set(groupableSelected.map((node) => node.id));
    setNodes((items) => {
      const existingGroups = items.filter(isWorkflowGroup).map((node) => ({ ...node, selected: false }));
      const content = items.filter(isWorkflowNode).map((node) => groupedIds.has(node.id) ? {
        ...node,
        parentId: id,
        extent: 'parent' as const,
        expandParent: true,
        selected: false,
        position: { x: node.position.x - bounds.position.x, y: node.position.y - bounds.position.y },
      } : { ...node, selected: false });
      return [...existingGroups, group, ...content];
    });
    setSelectedId(id);
    setSelectedIds([id]);
    onToast(`已创建“${name}”`);
  }, [groupableSelected, onToast, setNodes]);

  const ungroup = useCallback((groupId: string | null = selectedGroup?.id ?? null) => {
    if (!groupId) return;
    const group = nodes.find((node): node is WorkflowGroupNode => isWorkflowGroup(node) && node.id === groupId);
    if (!group) return;
    const childIds = nodes.filter((node) => isWorkflowNode(node) && node.parentId === groupId).map((node) => node.id);
    setNodes((items) => {
      const groups = items.filter((node) => isWorkflowGroup(node) && node.id !== groupId);
      const content = items.filter(isWorkflowNode).map((node) => {
        if (node.parentId !== groupId) return { ...node, selected: false };
        const { parentId: _parentId, extent: _extent, expandParent: _expandParent, ...rest } = node;
        return { ...rest, selected: true, position: { x: group.position.x + node.position.x, y: group.position.y + node.position.y } };
      });
      return [...groups, ...content];
    });
    setSelectedId(childIds[0] ?? null);
    setSelectedIds(childIds);
    onToast(`已解散“${group.data.name}”`);
  }, [nodes, onToast, selectedGroup, setNodes]);

  const removeFromGroup = useCallback((nodeId: string | null = selectedNode?.id ?? null) => {
    if (!nodeId) return;
    const node = nodes.find((item): item is WorkflowNode => isWorkflowNode(item) && item.id === nodeId);
    if (!node?.parentId) return;
    const group = nodes.find((item): item is WorkflowGroupNode => isWorkflowGroup(item) && item.id === node.parentId);
    if (!group) return;
    setNodes((items) => items.map((item): CanvasFlowNode => {
      if (!isWorkflowNode(item) || item.id !== nodeId) return { ...item, selected: item.id === nodeId };
      const { parentId: _parentId, extent: _extent, expandParent: _expandParent, ...rest } = item;
      return { ...rest, selected: true, position: { x: group.position.x + item.position.x, y: group.position.y + item.position.y } };
    }));
    setSelectedId(nodeId);
    setSelectedIds([nodeId]);
    onToast(`已将“${node.data.name}”移出“${group.data.name}”`);
  }, [nodes, onToast, selectedNode, setNodes]);

  const autoLayout = useCallback(() => {
    if (!contentNodes.length) return;
    setNodes((items) => layoutCanvasNodes(items, edges));
    window.requestAnimationFrame(() => window.requestAnimationFrame(() => fitView({ padding: 0.16, maxZoom: 1.15, duration: 260 })));
    onToast('已自动整理画布');
  }, [contentNodes.length, edges, fitView, onToast, setNodes]);

  const selectOutlineNode = useCallback((id: string) => {
    setNodes((items) => items.map((node) => ({ ...node, selected: node.id === id })));
    setSelectedId(id);
    setSelectedIds([id]);
    window.requestAnimationFrame(() => fitView({ nodes: [{ id }], padding: 0.65, maxZoom: 1.2, duration: 220 }));
  }, [fitView, setNodes]);

  const handleSelectionChange = useCallback(({ nodes: selected }: { nodes: CanvasFlowNode[]; edges: Edge[] }) => {
    const ids = selected.map((node) => node.id);
    setSelectedIds((current) => current.length === ids.length && current.every((id, index) => id === ids[index]) ? current : ids);
    const nextSelectedId = ids.at(-1) ?? null;
    setSelectedId((current) => current === nextSelectedId ? current : nextSelectedId);
  }, []);

  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if (event.target instanceof Element && event.target.closest('input,textarea,select,[role="combobox"],[contenteditable="true"]')) return;
      const command = event.metaKey || event.ctrlKey;
      if (command && event.key === 'Enter') { event.preventDefault(); runSelected(event.shiftKey); }
      else if (command && event.key.toLowerCase() === 'c') { event.preventDefault(); copySelection(); }
      else if (command && event.key.toLowerCase() === 'v') { event.preventDefault(); pasteSelection(); }
      else if (command && event.key.toLowerCase() === 'd') { event.preventDefault(); duplicateNode(); }
      else if (command && event.key.toLowerCase() === 'g' && event.shiftKey) { event.preventDefault(); ungroup(); }
      else if (command && event.key.toLowerCase() === 'g') { event.preventDefault(); groupSelected(); }
      else if (command && ['+', '='].includes(event.key)) { event.preventDefault(); zoomTo(clamp(zoom + 0.1, 0.35, 2)); }
      else if (command && event.key === '-') { event.preventDefault(); zoomTo(clamp(zoom - 0.1, 0.35, 2)); }
      else if (event.key === 'Delete' || event.key === 'Backspace') {
        event.preventDefault();
        if (selectedEdgeIds.length) deleteEdges();
        else if (selectedGroup) ungroup();
        else deleteNode();
      }
      else if (event.key.toLowerCase() === 'h') setPanMode(true);
      else if (event.key.toLowerCase() === 'v') setPanMode(false);
      else if (event.key.toLowerCase() === 'f') fitView({ padding: 0.18, maxZoom: 1.2, duration: 220 });
      else if (event.key === '?') setShortcutsOpen(true);
    };
    window.addEventListener('keydown', keydown);
    return () => window.removeEventListener('keydown', keydown);
  }, [copySelection, deleteEdges, deleteNode, duplicateNode, fitView, groupSelected, pasteSelection, runSelected, selectedEdgeIds.length, selectedGroup, ungroup, zoom, zoomTo]);

  const onConnect = useCallback((connection: Connection) => setEdges((items) => addEdge({ ...connection, animated: false }, items)), [setEdges]);
  const chooseAsset = (id: string) => {
    const chosen = assets.find((asset) => asset.id === id);
    if (!chosen || !selectedNode) return;
    const previous = selectedNode.data.assets?.[0] ? assets.find((asset) => asset.id === selectedNode.data.assets?.[0]) : undefined;
    if (previous && previous.kind !== chosen.kind) { onToast('替换素材时不能更改类型'); return; }
    const syncName = !previous || selectedNode.data.name === previous.name || selectedNode.data.name === '参考素材';
    updateSelected({ ...(syncName ? { name: chosen.name } : {}), assets: [id], previewAsset: chosen, config: { ...selectedNode.data.config, assetIds: [id] }, summary: chosen.meta, output: { port: 'media', kind: chosen.kind, file: chosen.name } });
    setAssetPickerOpen(false);
    onToast(previous ? `已替换为“${chosen.name}”` : `已选择“${chosen.name}”`);
  };
  const openContext = (event: Pick<MouseEvent, 'preventDefault' | 'clientX' | 'clientY'>, node: CanvasFlowNode | null = null, edge: Edge | null = null) => {
    event.preventDefault();
    if (edge) {
      setNodes((items) => items.map((item) => ({ ...item, selected: false })));
      setEdges((items) => items.map((item) => ({ ...item, selected: item.id === edge.id })));
      setSelectedId(null);
      setSelectedIds([]);
    } else if (node) {
      setEdges((items) => items.map((item) => ({ ...item, selected: false })));
      setSelectedId(node.id);
      setSelectedIds([node.id]);
    }
    setContext({ ...(node ? { nodeId: node.id } : {}), ...(edge ? { edgeId: edge.id } : {}), x: Math.min(event.clientX, window.innerWidth - 240), y: Math.min(event.clientY, window.innerHeight - 300) });
  };
  const contextAction = (action: ContextAction) => {
    const node = nodes.find((item) => item.id === context?.nodeId);
    if (action === 'run' && node && isWorkflowNode(node)) requestNodeRun('NODE', node.id);
    if (action === 'through' && node && isWorkflowNode(node)) requestNodeRun('THROUGH', node.id);
    if (action === 'duplicate' && node && isWorkflowNode(node)) duplicateNode(node);
    if (action === 'remove-from-group' && node && isWorkflowNode(node)) removeFromGroup(node.id);
    if (action === 'delete' && node && isWorkflowNode(node)) deleteNode(node.id);
    if (action === 'delete-edge' && context?.edgeId) deleteEdges([context.edgeId]);
    if (action === 'add-text') addNodeFromPalette({ name: '文本输入', kind: 'INPUT', glyph: 'TXT', nodeType: 'input.text' });
    if (action === 'add-media') addNodeFromPalette({ name: '参考素材', kind: 'MEDIA', glyph: 'REF', nodeType: 'asset.reference' });
    if (action === 'fit') fitView({ padding: 0.18, maxZoom: 1.2, duration: 220 });
    setContext(null);
  };
  const contextNode = nodes.find((node) => node.id === context?.nodeId);
  const contextEdge = edges.find((edge) => edge.id === context?.edgeId);
  const duplicateNodeRef = useRef(duplicateNode);
  const deleteNodeRef = useRef(deleteNode);
  const removeFromGroupRef = useRef(removeFromGroup);
  duplicateNodeRef.current = duplicateNode;
  deleteNodeRef.current = deleteNode;
  removeFromGroupRef.current = removeFromGroup;
  const runInspectorNode = useCallback(() => {
    const id = selectedIdRef.current;
    if (id) requestNodeRun('NODE', id);
  }, [requestNodeRun]);
  const duplicateInspectorNode = useCallback(() => duplicateNodeRef.current(), []);
  const deleteInspectorNode = useCallback(() => deleteNodeRef.current(), []);
  const removeInspectorNodeFromGroup = useCallback(() => removeFromGroupRef.current(), []);
  const openInspectorAssetPicker = useCallback(() => setAssetPickerOpen(true), []);

  return (
    <div className="workflow-layout">
      <NodePalette onAdd={addNodeFromPalette} onAddAsset={addAssetNode} assets={assets} outlineNodes={outlineNodes} outlineGroups={outlineGroups} selectedId={selectedId} onSelectOutline={selectOutlineNode} />
      <div
        className={`flow-stage ${canvasDropActive ? 'drop-active' : ''}`}
        ref={wrapperRef}
        onClick={() => setContext(null)}
        onDragEnter={(event) => { event.preventDefault(); dragDepthRef.current += 1; setCanvasDropActive(true); }}
        onDragOver={(event) => { event.preventDefault(); event.dataTransfer.dropEffect = 'copy'; }}
        onDragLeave={() => { dragDepthRef.current = Math.max(0, dragDepthRef.current - 1); if (!dragDepthRef.current) setCanvasDropActive(false); }}
        onDrop={(event) => void handleCanvasDrop(event)}
      >
        <ReactFlow
          nodes={renderNodes}
          edges={renderEdges}
          nodeTypes={nodeTypes}
          defaultViewport={initialGraph.viewport}
          onMoveEnd={(_, viewport) => setCanvasViewport(viewport)}
          onNodesChange={onNodesChange}
          onEdgesChange={onEdgesChange}
          onConnect={onConnect}
          onNodeClick={(_, node) => setSelectedId(node.id)}
          onEdgeClick={(_, edge) => {
            setSelectedId(null);
            setSelectedIds([]);
            setEdges((items) => items.map((item) => ({ ...item, selected: item.id === edge.id })));
          }}
          onPaneClick={() => { setSelectedId(null); setSelectedIds([]); setEdges((items) => items.map((item) => item.selected ? { ...item, selected: false } : item)); }}
          onNodeContextMenu={(event, node) => openContext(event, node)}
          onEdgeContextMenu={(event, edge) => openContext(event, null, edge)}
          onPaneContextMenu={(event) => openContext(event)}
          onSelectionChange={handleSelectionChange}
          nodesDraggable={!panMode}
          panOnDrag={panMode ? [0, 1, 2] : [1, 2]}
          selectionOnDrag={!panMode}
          multiSelectionKeyCode="Shift"
          zoomOnScroll
          zoomOnPinch
          minZoom={0.35}
          maxZoom={2}
          fitView={initialGraph.nodes.length > 0}
          fitViewOptions={{ padding: 0.18, maxZoom: 1.2 }}
          defaultEdgeOptions={defaultEdgeOptions}
        >
          <Background gap={18} size={1} color="var(--border)" />
          <MiniMap pannable zoomable nodeColor={(node) => node.type === 'group' ? 'rgba(72, 169, 131, .13)' : 'var(--surface)'} nodeStrokeColor="var(--muted)" maskColor="color-mix(in oklch, var(--bg) 68%, transparent)" />
        </ReactFlow>
        <div className="canvas-topbar">
          <div className="tool-group canvas-organize-tools">
            <button onClick={autoLayout} disabled={!contentNodes.length} title="自动整理节点"><LayoutTemplate size={14} />自动整理</button>
            <button onClick={groupSelected} disabled={groupableSelected.length < 2} title="选择至少两个节点后打组"><Group size={14} />打组</button>
            {selectedGroup && <button onClick={() => ungroup()} title="解散当前分组"><Ungroup size={14} />解组</button>}
            <button onClick={() => fitView({ padding: 0.18, maxZoom: 1.2, duration: 220 })}><Maximize2 size={14} />适应画布</button>
            <button onClick={() => setShortcutsOpen(true)}><Keyboard size={14} />快捷键</button>
          </div>
          <div className="tool-group"><button onClick={() => zoomTo(clamp(zoom - .1, .35, 2))}><Minus size={14} /></button><span>{Math.round(zoom * 100)}%</span><button onClick={() => zoomTo(clamp(zoom + .1, .35, 2))}><Plus size={14} /></button></div>
        </div>
        <div className="canvas-quick"><button className={!panMode ? 'active' : ''} onClick={() => setPanMode(false)} title="选择工具"><MousePointer2 size={15} /></button><button className={panMode ? 'active' : ''} onClick={() => setPanMode(true)} title="平移工具"><Hand size={15} /></button><button onClick={() => zoomTo(clamp(zoom + .1, .35, 2))}><Plus size={15} /></button><button onClick={() => zoomTo(clamp(zoom - .1, .35, 2))}><Minus size={15} /></button><button onClick={() => zoomTo(1)}><RotateCcw size={15} /></button><button onClick={() => fitView({ padding: .18, maxZoom: 1.2, duration: 220 })}><Crosshair size={15} /></button></div>
        <DetailDrawer node={selectedRuntimeNode} upstream={upstream} />
        {dropUploading && <div className="canvas-upload-status" role="status" aria-live="polite"><LoaderCircle className="spin" size={13} /><span>{dropUploadProgress?.phase === 'verifying' ? '正在校验素材' : '正在导入素材'}</span><strong>{dropUploadProgress?.percent ?? 0}%</strong></div>}
      </div>
      <NodeInspector node={selectedRuntimeNode} upstream={upstream} directUpstream={directUpstream} replacementCandidates={replacementCandidates} assets={assets} skills={skills ?? emptySkills} comfyUiConfigs={comfyUiConfigs ?? emptyComfyUiConfigs} textProviderConfigs={textProviderConfigs ?? emptyTextProviderConfigs} imageProviderConfigs={imageProviderConfigs ?? emptyImageProviderConfigs} referenceRoles={selectedReferenceRoles} onChangeReferenceRole={updateSelectedReferenceRole} onChange={updateSelected} onRun={runInspectorNode} {...(onOptimizeVideoPrompt ? { onOptimizeVideoPrompt } : {})} onDuplicate={duplicateInspectorNode} onRemoveFromGroup={removeInspectorNodeFromGroup} onDelete={deleteInspectorNode} onChooseAssets={openInspectorAssetPicker} onHighlight={highlightReference} onReplaceReference={replaceReference} onRenameAsset={onRenameAsset} />
      {context && <div className="context-menu" style={{ left: context.x, top: context.y }} onClick={(event) => event.stopPropagation()}>{contextEdge ? <><span>连线操作</span><button onClick={() => contextAction('delete-edge')}>删除连线 <kbd>Delete</kbd></button></> : contextNode && isWorkflowGroup(contextNode) ? <><span>分组操作</span><button onClick={() => { ungroup(contextNode.id); setContext(null); }}>解组 <kbd>⇧⌘G</kbd></button></> : contextNode && isWorkflowNode(contextNode) ? <><span>节点操作</span><button onClick={() => contextAction('run')}>运行当前节点 <kbd>⌘↵</kbd></button><button onClick={() => contextAction('through')}>运行到此节点 <kbd>⇧⌘↵</kbd></button><hr /><button onClick={() => contextAction('duplicate')}>复制节点 <kbd>⌘D</kbd></button>{contextNode.parentId && <button onClick={() => contextAction('remove-from-group')}>移出分组</button>}<button onClick={() => contextAction('delete')}>删除节点 <kbd>Delete</kbd></button></> : <><span>画布操作</span><button onClick={() => contextAction('add-text')}>添加文本输入</button><button onClick={() => contextAction('add-media')}>添加参考素材</button><hr /><button onClick={autoLayout}>自动整理</button><button onClick={() => contextAction('fit')}>适应画布 <kbd>F</kbd></button></>}</div>}
      {pendingRun && <div className="modal-backdrop" role="presentation"><div className="modal confirm-dialog rerun-confirm" role="dialog" aria-modal="true" aria-labelledby="rerun-confirm-title"><div className="rerun-mark"><RotateCcw size={18} /></div><h2 id="rerun-confirm-title">重新运行“{pendingRun.nodeName}”？</h2><p>该节点当前已有产物。继续后，画布中展示的当前结果会被新结果替换；历史运行记录和素材库文件仍会保留。</p><footer><button className="button secondary" onClick={() => setPendingRun(null)}>取消</button><button className="button primary" onClick={() => { const request = pendingRun; setPendingRun(null); onRun(request.mode, request.nodeId); }}>覆盖并运行</button></footer></div></div>}
      {shortcutsOpen && <div className="modal-backdrop"><div className="modal"><header><div><h2>画布快捷键</h2><p>键盘操作不会改变节点内容。</p></div><button className="icon-button" onClick={() => setShortcutsOpen(false)}>×</button></header><div className="shortcut-grid">{[['运行节点','Ctrl/⌘ Enter'],['运行到此','⇧ Ctrl/⌘ Enter'],['复制','Ctrl/⌘ C'],['粘贴','Ctrl/⌘ V'],['快速创建副本','Ctrl/⌘ D'],['打组','Ctrl/⌘ G'],['解组','⇧ Ctrl/⌘ G'],['选择／平移','V / H'],['适应画布','F'],['指针缩放','滚轮']].map(([label, key]) => <div key={label}><span>{label}</span><kbd>{key}</kbd></div>)}</div></div></div>}
      <AssetPicker key={`${assetPickerOpen}-${selectedId}`} open={assetPickerOpen} assets={assets} initialIds={(selectedNode?.data.assets || []).slice(0, 1)} onImport={onUpload} onCancel={() => setAssetPickerOpen(false)} onConfirm={chooseAsset} {...(selectedNode?.data.previewAsset ? { allowedKinds: [selectedNode.data.previewAsset.kind] } : {})} />
    </div>
  );
}
