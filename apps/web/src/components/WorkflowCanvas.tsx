import { submissionRunBlockedReason } from './SubmissionReviewAction';
import { defaultCanvasNodeConfig } from '@uvb/contracts';
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type DragEvent as ReactDragEvent, type ReactNode, type RefObject } from 'react';
import { addEdge, Background, MiniMap, ReactFlow, useEdgesState, useNodesState, useReactFlow, useViewport, type Connection, type OnConnectEnd, type Edge, type NodeTypes } from '@xyflow/react';
import { Crosshair, Group, Hand, Keyboard, LayoutTemplate, LoaderCircle, Maximize2, Minus, MousePointer2, PanelLeftClose, PanelLeftOpen, PanelRightClose, PanelRightOpen, Plus, RotateCcw, Ungroup } from 'lucide-react';
import isEqual from 'lodash-es/isEqual';
import { AUTO_DL_DEFAULT_MODEL, canvasGraphSchema, normalizeComfyUiOmniReferencePrompt, normalizeComfyUiReferenceRole, resolveCanvasNodeNameMode, selectCoverArtifact, type AssetFolderDto, type AutoDlConfigDto, type CanvasGraph, type CanvasGroup, type CanvasNode, type ComfyUiConfigDto, type GenerationDefaults, type ImageProviderConfigDto, type NodeRuntimeDto, type OptimizeVideoPromptInput, type OptimizeVideoPromptResult, type PromptReferenceRole, type RunDetailDto, type TextProviderConfigDto } from '@uvb/contracts';
import { assetKindForFile, type MediaUploadProgress, type MediaUploadProgressHandler } from '../lib/assets';
import { copyCanvasSelection, pasteCanvasSelection, resultSnapshotFromRuntime } from '../lib/canvas-duplicate';
import { parseCanvasClipboard, readClipboardContents, serializeCanvasClipboard, writeClipboardText, type CanvasClipboardPayload } from '../lib/canvas-clipboard';
import { connectReferenceEdge, removeCanvasEdges } from '../lib/canvas-edges';
import { canvasNodeSize, generatedNodeSize, groupDimensions, layoutCanvasNodes } from '../lib/canvas-layout';
import { decorateCanvasNodes, runtimeByNodeFromRuns, runtimeFromResultSnapshot, type CanvasRenderCache } from '../lib/canvas-render';
import { isWorkflowGroup, isWorkflowNode, type CanvasContextMenu, type CanvasFlowNode, type MediaAsset, type NodeRuntime, type OutputKind, type PaletteItem, type ReferencePreview, type SkillOption, type WorkflowGroupNode, type WorkflowNode, type WorkflowNodeData } from '../types';
import { paletteItems } from '../data';
import CanvasMenu, { type CanvasMenuItem } from './CanvasMenu';
import { richTextContentFromTemplate } from './RichTextEditor';
import AssetPicker from './AssetPicker';
import GroupInspector from './GroupInspector';
import NodeInspector, { type PromptOptimizationState } from './NodeInspector';
import NodePalette, { ASSET_DRAG_TYPE, NODE_DRAG_TYPE } from './NodePalette';
import WorkbenchNode from './WorkbenchNode';
import WorkflowGroupNodeView from './WorkflowGroupNode';
import { referencePreviewForNode } from './ui/ReferenceTooltip';
import AppModal from './ui/AppModal';

const nodeTypes: NodeTypes = { workbench: WorkbenchNode, group: WorkflowGroupNodeView };
const defaultEdgeOptions = { zIndex: 0 };
const emptySkills: SkillOption[] = [];
const emptyComfyUiConfigs: ComfyUiConfigDto[] = [];
const emptyTextProviderConfigs: TextProviderConfigDto[] = [];
const emptyImageProviderConfigs: ImageProviderConfigDto[] = [];
const emptyRuns: RunDetailDto[] = [];
const CANVAS_MIN_ZOOM = 0.05;
const editableTarget = (target: EventTarget | null) => target instanceof Element && Boolean(target.closest('input,textarea,select,[role="combobox"],[contenteditable]:not([contenteditable="false"])'));
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const generatedNodeTitleFromArtifact = (name: string, multiple: boolean) => {
  const withoutExtension = name.replace(/\.[^.]+$/, '');
  return multiple ? withoutExtension.replace(/-(?:0?1)$/, '') : withoutExtension;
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
  assetFolders?: AssetFolderDto[];
  initialGraph: CanvasGraph;
  onGraphChange: (graph: CanvasGraph) => void;
  onUpload: (files: File[], onProgress?: MediaUploadProgressHandler, folderId?: string) => Promise<MediaAsset[]>;
  onRenameAsset: (assetId: string, name: string) => Promise<void>;
  onClearAssetImageAnalysis?: (assetId: string) => Promise<void>;
  onRun: (mode: 'NODE' | 'THROUGH' | 'GROUP' | 'ALL', targetId?: string) => void;
  onToast: (message: string) => void;
  runs?: RunDetailDto[];
  nodeRuntimes?: NodeRuntimeDto[];
  skills?: SkillOption[];
  comfyUiConfigs?: ComfyUiConfigDto[];
  autoDlConfig?: AutoDlConfigDto | null;
  textProviderConfigs?: TextProviderConfigDto[];
  imageProviderConfigs?: ImageProviderConfigDto[];
  generationDefaults?: GenerationDefaults;
  onOptimizeVideoPrompt?: (input: Omit<OptimizeVideoPromptInput, 'projectId' | 'canvasRevision'>) => Promise<OptimizeVideoPromptResult>;
  readOnly?: boolean;
  authoritativeGraphRevision?: number;
  sidePanel?: (nodes: WorkflowNode[]) => ReactNode;
  sidePanelOpen?: boolean;
  onSidePanelChange?: (open: boolean) => void;
  onSelectionChange?: (nodeIds: string[]) => void;
  graphSnapshotRef?: RefObject<(() => CanvasGraph) | null>;
  paletteHeader?: ReactNode;
}

const visuals: Record<CanvasNode['type'], { kind: string; glyph: string; output: OutputKind }> = {
  'input.text': { kind: 'INPUT', glyph: 'TXT', output: 'text' },
  'asset.reference': { kind: 'MEDIA', glyph: 'REF', output: 'media' },
  'generate.text': { kind: 'TEXT API', glyph: 'LLM', output: 'text' },
  'generate.image': { kind: 'IMAGE API', glyph: 'IMG', output: 'image' },
  'skill.prompt': { kind: 'SKILL', glyph: 'SKL', output: 'text' },
  output: { kind: 'OUTPUT', glyph: 'OUT', output: 'file' },
  'generate.video': { kind: 'VIDEO API', glyph: 'VID', output: 'video' },
};

const defaultConfig = defaultCanvasNodeConfig;

export function mediaFilesFromClipboard(data: { files: ArrayLike<File>; items?: ArrayLike<DataTransferItem> } | null): File[] {
  if (!data) return [];
  const files = Array.from(data.files ?? []);
  // Both lists describe the same files; getAsFile() can give them different timestamps.
  const clipboardFiles = files.length ? files : Array.from(data.items ?? []).flatMap((item) => {
    if (item.kind !== 'file') return [];
    const file = item.getAsFile();
    return file ? [file] : [];
  });
  const mimeTypes: Record<string, string> = {
    png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', bmp: 'image/bmp', avif: 'image/avif',
    mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4', aac: 'audio/aac', flac: 'audio/flac', ogg: 'audio/ogg', opus: 'audio/ogg',
    mp4: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', mkv: 'video/x-matroska', avi: 'video/x-msvideo', m4v: 'video/mp4',
  };
  return clipboardFiles
    .map(file => {
      const type = mimeTypes[file.name.split('.').at(-1)?.toLowerCase() ?? ''];
      return type && (!file.type || file.type === 'application/octet-stream') ? new File([file], file.name, { type, lastModified: file.lastModified }) : file;
    })
    .filter((file) => assetKindForFile(file))
    .map((file, index) => {
      if (file.name.trim()) return file;
      const subtype = file.type.split('/')[1]?.split('+')[0] || 'bin';
      const extension = subtype === 'jpeg' ? 'jpg' : subtype === 'quicktime' ? 'mov' : subtype.replace(/[^a-z0-9]/gi, '') || 'bin';
      return new File([file], `粘贴素材-${Date.now()}-${index + 1}.${extension}`, { type: file.type, lastModified: file.lastModified });
    });
}

const defaultNodeWidth = (node: CanvasNode, previewAsset?: MediaAsset) => previewAsset || node.type === 'asset.reference'
  ? 232
  : node.type === 'input.text' ? 248 : 216;

function normalizeComfyUiVideoConfig(config: Record<string, unknown>): Record<string, unknown> {
  if (config.provider !== 'comfyui') return config;
  const content = config.content;
  const normalizedContent = content && typeof content === 'object' && !Array.isArray(content)
    ? {
        ...content,
        ...('template' in content && typeof content.template === 'string' ? { template: normalizeComfyUiOmniReferencePrompt(content.template) } : {}),
        ...('html' in content && typeof content.html === 'string' ? { html: normalizeComfyUiOmniReferencePrompt(content.html) } : {}),
      }
    : content;
  return {
    ...config,
    ...(typeof config.prompt === 'string' ? { prompt: normalizeComfyUiOmniReferencePrompt(config.prompt) } : {}),
    ...(normalizedContent ? { content: normalizedContent } : {}),
  };
}

export const toWorkflowNode = (node: CanvasNode, allAssets: MediaAsset[]): WorkflowNode => {
  const visual = visuals[node.type];
  const configuredAssets = node.type === 'asset.reference' && Array.isArray(node.config.assetIds) ? node.config.assetIds.slice(0, 1) : undefined;
  const legacyTextModelId = (node.type === 'generate.text' || node.type === 'skill.prompt') && !node.config.textModelId ? node.config.model : undefined;
  const config = node.type === 'generate.image' ? { ...node.config, imageAssetIds: [] }
    : node.type === 'asset.reference' ? { ...node.config, assetIds: configuredAssets ?? [] }
      : node.type === 'generate.video' ? normalizeComfyUiVideoConfig({ ...node.config, promptOptimization: node.config.promptOptimization ?? { targetModel: 'minimax-h3' } })
        : legacyTextModelId ? { ...node.config, textModelId: legacyTextModelId }
          : node.config;
  const assets = configuredAssets;
  const previewAsset = assets?.length ? allAssets.find((asset) => asset.id === assets[0]) : undefined;
  const mediaSize = generatedNodeSize(node.type, config);
  const nodeHeight = node.type === 'input.text' && (!node.height || node.height === 164) ? 98 : node.height;
  return {
    id: node.id,
    type: 'workbench',
    position: node.position,
    zIndex: 2,
    width: mediaSize?.width ?? node.width ?? defaultNodeWidth(node, previewAsset),
    ...(mediaSize ? { height: mediaSize.height } : nodeHeight ? { height: nodeHeight } : {}),
    ...(node.groupId ? { parentId: node.groupId, extent: 'parent' as const, expandParent: true } : {}),
    data: {
      name: node.name,
      nameMode: resolveCanvasNodeNameMode(node),
      ...(node.resultSnapshot ? { resultSnapshot: node.resultSnapshot } : {}),
      ...(node.coverAssetId ? { coverAssetId: node.coverAssetId } : {}),
      ...(node.stableKey ? { stableKey: node.stableKey } : {}),
      ...(node.productionSource ? { productionSource: node.productionSource } : {}),
      ...(node.productionContext ? { productionContext: node.productionContext } : {}),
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
  data: { name: group.name, childCount, ...(group.productionContext ? { productionContext: group.productionContext } : {}) },
});

export const toCanvasGraph = (nodes: CanvasFlowNode[], edges: Edge[], viewport: CanvasGraph['viewport']): CanvasGraph => {
  const content = nodes.filter(isWorkflowNode);
  const groups = nodes.filter(isWorkflowGroup);
  const comfyUiVideoIds = new Set(content.filter((node) => node.data.nodeType === 'generate.video' && node.data.config.provider === 'comfyui').map((node) => node.id));
  return canvasGraphSchema.parse({
    nodes: content.map((node) => {
      const size = canvasNodeSize(node);
      return {
        id: node.id,
        name: node.data.name,
        ...(node.data.nameMode ? { nameMode: node.data.nameMode } : {}),
        ...(node.data.resultSnapshot ? { resultSnapshot: node.data.resultSnapshot } : {}),
        ...(node.data.coverAssetId ? { coverAssetId: node.data.coverAssetId } : {}),
        ...(node.data.stableKey ? { stableKey: node.data.stableKey } : {}),
        ...(node.data.productionSource ? { productionSource: node.data.productionSource } : {}),
        ...(node.data.productionContext ? { productionContext: node.data.productionContext } : {}),
        type: node.data.nodeType,
        position: node.position,
        width: Math.max(size.width, 200),
        ...(node.height ? { height: Math.max(size.height, 96) } : {}),
        ...(node.parentId ? { groupId: node.parentId } : {}),
        disabled: Boolean(node.data.disabled),
        config: node.data.nodeType === 'generate.video' ? normalizeComfyUiVideoConfig(node.data.config) : node.data.config,
      };
    }),
    edges: edges.map((edge) => {
      const stableKey = (edge as Edge & { stableKey?: string }).stableKey;
      const referenceRole = (edge.data as { referenceRole?: PromptReferenceRole } | undefined)?.referenceRole;
      const normalizedRole = referenceRole && comfyUiVideoIds.has(edge.target) ? normalizeComfyUiReferenceRole(referenceRole) : referenceRole;
      return { id: edge.id, source: edge.source, target: edge.target, ...(stableKey ? { stableKey } : {}), ...(normalizedRole ? { referenceRole: normalizedRole } : {}) };
    }),
    groups: groups.map((group) => {
      const size = canvasNodeSize(group);
      return { id: group.id, name: group.data.name, position: group.position, width: size.width, height: size.height, ...(group.data.productionContext ? { productionContext: group.data.productionContext } : {}) };
    }),
    viewport,
  });
};

export default function WorkflowCanvas({ assets, assetFolders, initialGraph, onGraphChange, onUpload, onRenameAsset, onClearAssetImageAnalysis, onRun, onToast, runs = emptyRuns, nodeRuntimes, skills, comfyUiConfigs, autoDlConfig = null, textProviderConfigs, imageProviderConfigs, generationDefaults, onOptimizeVideoPrompt, readOnly = false, authoritativeGraphRevision, paletteHeader, sidePanel, sidePanelOpen, onSidePanelChange, onSelectionChange, graphSnapshotRef }: WorkflowCanvasProps) {
  const panelId = useId();
  const [paletteCollapsed, setPaletteCollapsed] = useState(false);
  const [inspectorCollapsed, setInspectorCollapsed] = useState(false);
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
  useLayoutEffect(() => {
    if (!graphSnapshotRef) return;
    graphSnapshotRef.current = () => toCanvasGraph(nodes, edges, canvasViewport);
    return () => { graphSnapshotRef.current = null; };
  }, [graphSnapshotRef, nodes, edges, canvasViewport]);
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
  const [promptOptimizations, setPromptOptimizations] = useState<Record<string, PromptOptimizationState>>({});
  const optimizingNodeIdsRef = useRef(new Set<string>());
  const wrapperRef = useRef<HTMLDivElement>(null);
  const dragDepthRef = useRef(0);
  const addSequenceRef = useRef(0);
  const groupSequenceRef = useRef((initialGraph.groups ?? []).length + 1);
  const lastCanvasPointerRef = useRef<{ x: number; y: number } | null>(null);
  const pasteSequenceRef = useRef(1);
  const mentionNamesRef = useRef<Record<string, string>>({});
  const mentionSourcesRef = useRef<Record<string, ReferencePreview>>({});
  const renderNodeCacheRef = useRef<CanvasRenderCache>(new Map());
  const selectedIdRef = useRef<string | null>(null);
  const externalGraphRef = useRef(initialGraph);
  const authoritativeGraphRevisionRef = useRef(authoritativeGraphRevision);
  const { fitView, screenToFlowPosition, zoomTo } = useReactFlow<CanvasFlowNode, Edge>();
  const { zoom } = useViewport();
  const contentNodes = useMemo(() => nodes.filter(isWorkflowNode), [nodes]);
  const groupNodes = useMemo(() => nodes.filter(isWorkflowGroup), [nodes]);
  const assetUrls = useMemo(() => new Map(assets.flatMap((asset) => asset.url ? [[asset.id, asset.url] as const] : [])), [assets]);
  const selectedEdgeIds = useMemo(() => edges.filter((edge) => edge.selected).map((edge) => edge.id), [edges]);
  const runtimeByNode = useMemo(() => nodeRuntimes
    ? new Map(nodeRuntimes.map((runtime) => [runtime.nodeId, runtime]))
    : runtimeByNodeFromRuns(runs), [nodeRuntimes, runs]);
  const runtimeContentNodes = useMemo(() => contentNodes.map((node): WorkflowNode => {
    const runtime = runtimeByNode.get(node.id) ?? runtimeFromResultSnapshot(node, assetUrls);
    if (!runtime) return node;
    const artifact = selectCoverArtifact(runtime.artifacts, node.data.coverAssetId);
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
    if (readOnly) {
      setAssetPickerOpen(false);
      setPendingRun(null);
      setContext(null);
    }
  }, [readOnly]);

  useEffect(() => {
    const authoritativeChange = authoritativeGraphRevision !== undefined
      && authoritativeGraphRevision !== authoritativeGraphRevisionRef.current;
    if (isEqual(externalGraphRef.current, initialGraph) && !authoritativeChange) {
      externalGraphRef.current = initialGraph;
      return;
    }
    if (!readOnly && !authoritativeChange) return;
    authoritativeGraphRevisionRef.current = authoritativeGraphRevision;
    const previousGraph = externalGraphRef.current;
    externalGraphRef.current = initialGraph;
    const nextNodes: CanvasFlowNode[] = [
      ...(initialGraph.groups ?? []).map((group) => toGroupNode(group, initialGraph.nodes.filter((node) => node.groupId === group.id).length)),
      ...initialGraph.nodes.map((node) => toWorkflowNode(node, assets)),
    ];
    setNodes((current) => {
      const existing = new Map(current.map(node => [node.id, node]));
      return nextNodes.map((node) => {
        const previous = existing.get(node.id);
        const before = previousGraph.nodes.find(item => item.id === node.id) ?? previousGraph.groups?.find(item => item.id === node.id);
        const after = initialGraph.nodes.find(item => item.id === node.id) ?? initialGraph.groups?.find(item => item.id === node.id);
        if (previous && isEqual(before, after) && (isWorkflowNode(previous) || isEqual(previous.data, node.data))) return previous;
        return { ...node, selected: previous?.selected ?? false };
      });
    });
    setEdges(current => initialGraph.edges.map(({ referenceRole, ...edge }) => {
      const next = { ...edge, ...(referenceRole ? { data: { referenceRole } } : {}) };
      const existing = current.find(item => item.id === edge.id);
      return existing && isEqual(previousGraph.edges.find(item => item.id === edge.id), { ...edge, ...(referenceRole ? { referenceRole } : {}) }) ? existing : next;
    }));
    setCanvasViewport(initialGraph.viewport);
  }, [assets, authoritativeGraphRevision, initialGraph, readOnly, setEdges, setNodes]);

  const selectedNodeKey = JSON.stringify(selectedIds.filter(id => nodes.some(node => node.id === id && isWorkflowNode(node))));
  useEffect(() => { onSelectionChange?.(JSON.parse(selectedNodeKey) as string[]); }, [onSelectionChange, selectedNodeKey]);

  useEffect(() => {
    if (!runtimeByNode.size) return;
    setNodes((items) => {
      let changed = false;
      const next = items.map((node): CanvasFlowNode => {
        if (!isWorkflowNode(node)) return node;
        const runtime = runtimeByNode.get(node.id);
        if (!runtime || runtime.status !== 'SUCCEEDED') return node;
        let data = node.data;
        const resultSnapshot = resultSnapshotFromRuntime(runtime);
        if (resultSnapshot && !isEqual(resultSnapshot, node.data.resultSnapshot)) {
          data = { ...data, resultSnapshot };
        }
        if ((node.data.nodeType === 'generate.image' || node.data.nodeType === 'generate.video') && node.data.nameMode === 'auto' && runtime.artifacts.length) {
          const name = generatedNodeTitleFromArtifact(runtime.artifacts[0]!.name, runtime.artifacts.length > 1);
          if (name && name !== data.name) data = { ...data, name };
        }
        if (data === node.data) return node;
        changed = true;
        return { ...node, data };
      });
      return changed ? next : items;
    });
  }, [runtimeByNode, setNodes]);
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
    return edges.map((edge) => {
      const running = activeNodeIds.has(edge.source) || activeNodeIds.has(edge.target);
      const className = `${(edge.className ?? '').replace(/\bedge-running\b/g, '').trim()} ${running ? 'edge-running' : ''}`.trim();
      return { ...edge, animated: running, className };
    });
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
  const requestNodeRun = useCallback((mode: 'NODE' | 'THROUGH', nodeId: string, replaceCurrent = false) => {
    const runtime = runtimeByNodeRef.current.get(nodeId);
    const node = contentNodesRef.current.find((item) => item.id === nodeId);
    const blockedReason = submissionRunBlockedReason(runtime);
    if (blockedReason) { onToast(blockedReason); return; }
    const hasCurrentOutput = (runtime?.status === 'SUCCEEDED' && (runtime.artifacts.length > 0 || runtime.output !== null)) || Boolean(node?.data.resultSnapshot);
    if (hasCurrentOutput && !replaceCurrent) {
      setPendingRun({ mode, nodeId, nodeName: node?.data.name ?? '当前节点' });
      return;
    }
    onRunRef.current(mode, nodeId);
  }, [onToast]);
  const runThroughNode = useCallback((id: string) => requestNodeRun('THROUGH', id), [requestNodeRun]);
  const runGroup = useCallback((id: string) => { if (!readOnly) onRunRef.current('GROUP', id); }, [readOnly]);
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
    return result.nodes.map((node): CanvasFlowNode => ({
      ...node,
      data: {
        ...node.data,
        ...(isWorkflowGroup(node) ? { onRun: runGroup } : {}),
        interactionLocked: readOnly,
        runLocked: readOnly && node.data.nodeType !== 'generate.image' && node.data.nodeType !== 'generate.video',
      },
    }) as CanvasFlowNode);
  }, [assetUrls, mentionNames, mentionSources, nodes, readOnly, renameEntity, runGroup, runThroughNode, runtimeByNode]);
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
    if (readOnly) return undefined;
    const timer = window.setTimeout(() => {
      try {
        onGraphChange(toCanvasGraph(nodes, edges, canvasViewport));
      } catch (error) {
        onToast(error instanceof Error ? `画布暂时无法保存：${error.message}` : '画布暂时无法保存：数据校验失败');
      }
    }, 100);
    return () => window.clearTimeout(timer);
  }, [canvasViewport, edges, nodes, onGraphChange, onToast, readOnly]);

  useEffect(() => {
    setNodes((items) => items.map((node) => {
      if (!isWorkflowNode(node)) return node;
      const firstAssetId = node.data.assets?.[0];
      const previewAsset = firstAssetId ? assets.find((asset) => asset.id === firstAssetId) : undefined;
      if (previewAsset?.name === node.data.previewAsset?.name
        && previewAsset?.url === node.data.previewAsset?.url
        && previewAsset?.imageAnalysis?.updatedAt === node.data.previewAsset?.imageAnalysis?.updatedAt) return node;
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
    const current = contentNodesRef.current.find((node) => node.id === id);
    if (patch.config && current && (patch.config.prompt !== current.data.config.prompt || !isEqual(patch.config.content, current.data.config.content))) {
      setPromptOptimizations((states) => states[id]?.undo || states[id]?.error
        ? { ...states, [id]: { ...states[id]!, undo: null, error: '' } }
        : states);
    }
    setNodes((items) => items.map((node) => {
      if (!isWorkflowNode(node) || node.id !== id) return node;
      const patchedData = { ...node.data, ...patch, ...('name' in patch ? { nameMode: 'manual' as const } : {}) };
      const data = patchedData.nodeType === 'generate.video'
        ? { ...patchedData, config: normalizeComfyUiVideoConfig(patchedData.config) }
        : patchedData;
      const mediaSize = generatedNodeSize(data.nodeType, data.config);
      return { ...node, data, ...(mediaSize ? { width: mediaSize.width, height: mediaSize.height } : {}) };
    }));
  }, [setNodes]);
  const optimizeVideoPrompt = useCallback(async (input: Omit<OptimizeVideoPromptInput, 'projectId' | 'canvasRevision'>) => {
    const id = input.nodeId;
    if (!onOptimizeVideoPrompt || optimizingNodeIdsRef.current.has(id)) return;
    optimizingNodeIdsRef.current.add(id);
    setPromptOptimizations((states) => ({ ...states, [id]: { pending: true, error: '', undo: null, editorRevision: states[id]?.editorRevision ?? 0 } }));
    try {
      const result = await onOptimizeVideoPrompt(input);
      const currentNode = contentNodesRef.current.find((node) => node.id === id);
      if (!currentNode) return;
      const currentContent = currentNode.data.config.content as { template?: string } | undefined;
      if ((currentContent?.template ?? currentNode.data.config.prompt ?? '') !== input.content.template) {
        throw new Error('优化期间提示词已修改，已保留当前内容，请重新优化');
      }
      const content = richTextContentFromTemplate(result.text, contentNodesRef.current);
      setNodes((items) => items.map((node) => node.id === id && isWorkflowNode(node)
        ? { ...node, data: { ...node.data, config: normalizeComfyUiVideoConfig({ ...node.data.config, content, prompt: content.template }) } }
        : node));
      setPromptOptimizations((states) => ({ ...states, [id]: { pending: false, error: '', undo: input.content, editorRevision: (states[id]?.editorRevision ?? 0) + 1 } }));
    } catch (error) {
      setPromptOptimizations((states) => ({ ...states, [id]: { pending: false, error: error instanceof Error ? error.message : '提示词优化失败', undo: null, editorRevision: states[id]?.editorRevision ?? 0 } }));
    } finally {
      optimizingNodeIdsRef.current.delete(id);
    }
  }, [onOptimizeVideoPrompt, setNodes]);
  const undoPromptOptimization = () => {
    if (!selectedId) return;
    const state = promptOptimizations[selectedId];
    if (!state?.undo) return;
    const content = state.undo;
    setNodes((items) => items.map((node) => node.id === selectedId && isWorkflowNode(node)
      ? { ...node, data: { ...node.data, config: normalizeComfyUiVideoConfig({ ...node.data.config, content, prompt: content.template }) } }
      : node));
    setPromptOptimizations((states) => ({ ...states, [selectedId]: { ...state, undo: null, editorRevision: state.editorRevision + 1 } }));
  };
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
    onToast('已创建节点副本');
  }, [edges, nodes, onToast, selectedNode, setEdges, setNodes]);
  const selectionClipboard = useCallback((ids = selectedIds.length ? selectedIds : selectedId ? [selectedId] : []) => {
    const clipboard = copyCanvasSelection(nodes, edges, ids, runtimeByNode);
    if (!clipboard.nodes.length) return null;
    const copiedIds = clipboard.nodes.map(node => node.id);
    const parents = nodes.filter(node => isWorkflowGroup(node) && !copiedIds.includes(node.id) && clipboard.nodes.some(child => child.parentId === node.id));
    const graph = toCanvasGraph([...parents, ...clipboard.nodes], clipboard.edges, { x: 0, y: 0, zoom: 1 });
    return { text: serializeCanvasClipboard(graph, copiedIds), count: clipboard.nodes.length };
  }, [edges, nodes, runtimeByNode, selectedId, selectedIds]);
  const copySelection = useCallback(async (ids?: string[]) => {
    try {
      const clipboard = selectionClipboard(ids);
      if (!clipboard) return;
      await writeClipboardText(clipboard.text);
      pasteSequenceRef.current = 1;
      onToast(`已复制 ${clipboard.count} 个节点`);
    } catch {
      onToast('无法写入系统剪贴板，请选中节点后按 Ctrl/⌘ C 重试');
    }
  }, [onToast, selectionClipboard]);
  const pasteSelection = useCallback((payload: CanvasClipboardPayload, position?: { x: number; y: number }) => {
    const { graph, selectedIds: copiedIds } = payload;
    const groups = (graph.groups ?? []).filter(group => copiedIds.includes(group.id));
    const copiedNodes: CanvasFlowNode[] = [
      ...groups.map(group => toGroupNode(group, graph.nodes.filter(node => node.groupId === group.id && copiedIds.includes(node.id)).length)),
      ...graph.nodes.filter(node => copiedIds.includes(node.id)).map(node => {
        const copy = toWorkflowNode(node, assets);
        if (!copy.parentId || copiedIds.includes(copy.parentId) || nodes.some(parent => isWorkflowGroup(parent) && parent.id === copy.parentId)) return copy;
        const parent = graph.groups?.find(group => group.id === copy.parentId);
        const { parentId: _parent, extent: _extent, expandParent: _expand, ...root } = copy;
        return { ...root, position: { x: copy.position.x + (parent?.position.x ?? 0), y: copy.position.y + (parent?.position.y ?? 0) } };
      }),
    ];
    let sequence = 0;
    const pasted = pasteCanvasSelection(
      { nodes: copiedNodes, edges: graph.edges.map(({ referenceRole, ...edge }) => ({ ...edge, ...(referenceRole ? { data: { referenceRole } } : {}) })) },
      () => `p-${Date.now()}-${sequence++}-${Math.random().toString(36).slice(2, 6)}`,
      Math.min(pasteSequenceRef.current++, 8) * 32,
    );
    if (position) {
      const roots = pasted.nodes.filter(node => !node.parentId || !pasted.nodes.some(parent => parent.id === node.parentId));
      const dx = position.x - Math.min(...roots.map(node => node.position.x));
      const dy = position.y - Math.min(...roots.map(node => node.position.y));
      for (const node of roots) node.position = { x: node.position.x + dx, y: node.position.y + dy };
    }
    const pastedIds = pasted.nodes.map((node) => node.id);
    const availableIds = new Set([...nodes.map(node => node.id), ...pastedIds]);
    setNodes((items) => [...items.map((item) => ({ ...item, selected: false })), ...pasted.nodes]);
    setEdges((items) => [...items, ...pasted.edges.filter(edge => availableIds.has(edge.source) && availableIds.has(edge.target))]);
    setSelectedIds(pastedIds);
    setSelectedId(pastedIds.at(-1) ?? null);
    onToast(`已粘贴 ${pasted.nodes.length} 个节点`);
  }, [assets, nodes, onToast, setEdges, setNodes]);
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

  const addNodeFromPalette = useCallback((item: PaletteItem, explicitPosition?: { x: number; y: number }, sourceId?: string) => {
    const position = resolveAddPosition(explicitPosition);
    if (!position) return;
    const id = `n-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const outputKind: OutputKind = visuals[item.nodeType].output;
    const config = defaultConfig(item.nodeType, generationDefaults);
    if (sourceId && item.nodeType !== 'output') {
      const content = richTextContentFromTemplate('{{node:' + sourceId + '}}', contentNodesRef.current);
      Object.assign(config, { content, [item.nodeType === 'input.text' ? 'text' : item.nodeType === 'skill.prompt' ? 'input' : 'prompt']: content.template });
    }
    const mediaSize = generatedNodeSize(item.nodeType, config);
    const node: WorkflowNode = {
      id,
      type: 'workbench',
      position,
      zIndex: 2,
      width: mediaSize?.width ?? (item.nodeType === 'input.text' ? 248 : item.nodeType === 'asset.reference' ? 232 : 216),
      ...(mediaSize ? { height: mediaSize.height } : {}),
      selected: true,
      data: { ...item, nameMode: item.nodeType === 'generate.image' || item.nodeType === 'generate.video' ? 'auto' : 'manual', config, summary: '等待配置输入与输出', ...(item.nodeType === 'asset.reference' ? { assets: [] } : {}), output: { port: 'output', kind: outputKind, file: `${item.name}_输出.dat` } },
    };
    setNodes((items) => [...items.map((current) => ({ ...current, selected: false })), node]);
    setSelectedId(id);
    setSelectedIds([id]);
    if (sourceId) setEdges(items => connectReferenceEdge(items, sourceId, id, 'e-' + sourceId + '-' + id));
    onToast(sourceId ? '已添加节点并引用来源' : '已添加“' + item.name + '”节点');
  }, [generationDefaults, onToast, resolveAddPosition, setEdges, setNodes]);

  const addAssetNode = useCallback((asset: MediaAsset, explicitPosition?: { x: number; y: number }) => {
    const position = resolveAddPosition(explicitPosition);
    if (!position) return;
    const id = `n-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const node: WorkflowNode = {
      id,
      type: 'workbench',
      position,
      zIndex: 2,
      width: 232,
      selected: true,
      data: { name: asset.name, kind: 'MEDIA', glyph: 'REF', nodeType: 'asset.reference', config: { assetIds: [asset.id] }, assets: [asset.id], previewAsset: asset, summary: asset.meta, output: { port: 'media', kind: asset.kind, file: asset.name } },
    };
    setNodes((items) => [...items.map((current) => ({ ...current, selected: false })), node]);
    setSelectedId(id);
    setSelectedIds([id]);
    onToast(`已把“${asset.name}”放到画布`);
  }, [onToast, resolveAddPosition, setNodes]);

  const uploadAndPlaceAssets = useCallback(async (files: File[], position: { x: number; y: number }) => {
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
  }, [addAssetNode, onToast, onUpload]);

  const handleCanvasDrop = useCallback(async (event: ReactDragEvent<HTMLDivElement>) => {
    event.preventDefault();
    dragDepthRef.current = 0;
    setCanvasDropActive(false);
    const position = screenToFlowPosition({ x: event.clientX, y: event.clientY });
    const files = Array.from(event.dataTransfer.files).filter((file) => assetKindForFile(file));
    if (files.length) {
      await uploadAndPlaceAssets(files, position);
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
  }, [addAssetNode, addNodeFromPalette, onToast, screenToFlowPosition, uploadAndPlaceAssets]);

  const highlightReference = useCallback((id: string) => {
    setNodes((items) => items.map((node) => isWorkflowNode(node) ? { ...node, data: { ...node.data, highlighted: node.id === id } } : node));
    window.setTimeout(() => setNodes((items) => items.map((node) => isWorkflowNode(node) ? { ...node, data: { ...node.data, highlighted: false } } : node)), 1400);
  }, [setNodes]);
  const runSelected = useCallback((through = false) => {
    if (selectedGroup) runGroup(selectedGroup.id);
    else if (selectedNode) requestNodeRun(through ? 'THROUGH' : 'NODE', selectedNode.id);
  }, [requestNodeRun, runGroup, selectedGroup, selectedNode]);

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
    onSidePanelChange?.(false);
    setNodes((items) => items.map((node) => ({ ...node, selected: node.id === id })));
    setSelectedId(id);
    setSelectedIds([id]);
    window.requestAnimationFrame(() => fitView({ nodes: [{ id }], padding: 0.65, maxZoom: 1.2, duration: 220 }));
  }, [fitView, onSidePanelChange, setNodes]);

  const handleSelectionChange = useCallback(({ nodes: selected }: { nodes: CanvasFlowNode[]; edges: Edge[] }) => {
    const ids = selected.map((node) => node.id);
    setSelectedIds((current) => current.length === ids.length && current.every((id, index) => id === ids[index]) ? current : ids);
    const nextSelectedId = ids.at(-1) ?? null;
    setSelectedId((current) => current === nextSelectedId ? current : nextSelectedId);
  }, []);

  const pasteContents = useCallback((text: string, files: File[], position?: { x: number; y: number }) => {
    if (readOnly) return false;
    if (files.length) {
      const element = wrapperRef.current;
      if (!element) return false;
      const rect = element.getBoundingClientRect();
      const pointer = lastCanvasPointerRef.current;
      const screenPoint = pointer && pointer.x >= rect.left && pointer.x <= rect.right && pointer.y >= rect.top && pointer.y <= rect.bottom
        ? pointer
        : { x: rect.left + rect.width * 0.5, y: rect.top + rect.height * 0.4 };
      pasteSequenceRef.current = 1;
      void uploadAndPlaceAssets(files, position ?? screenToFlowPosition(screenPoint));
      return true;
    }
    const payload = parseCanvasClipboard(text);
    if (!payload) return false;
    pasteSelection(payload, position);
    return true;
  }, [pasteSelection, readOnly, screenToFlowPosition, uploadAndPlaceAssets]);
  const pasteSystemClipboard = useCallback(async (position?: { x: number; y: number }) => {
    try {
      const contents = await readClipboardContents();
      if (!pasteContents(contents.text, mediaFilesFromClipboard(contents), position)) onToast('剪贴板里没有可粘贴的节点或媒体');
    } catch {
      onToast('无法读取系统剪贴板，请聚焦画布后按 Ctrl/⌘ V 粘贴');
    }
  }, [onToast, pasteContents]);

  useEffect(() => {
    const copy = (event: ClipboardEvent) => {
      if (event.defaultPrevented || readOnly || !event.clipboardData || !wrapperRef.current?.contains(document.activeElement)
        || editableTarget(event.target) || editableTarget(document.activeElement) || window.getSelection()?.toString()) return;
      try {
        const clipboard = selectionClipboard();
        if (!clipboard) return;
        event.clipboardData.setData('text/plain', clipboard.text);
        event.preventDefault();
        pasteSequenceRef.current = 1;
        onToast(`已复制 ${clipboard.count} 个节点`);
      } catch {
        onToast('无法复制节点，请重试');
      }
    };
    const paste = (event: ClipboardEvent) => {
      if (event.defaultPrevented || readOnly || !wrapperRef.current?.contains(document.activeElement) || editableTarget(event.target) || editableTarget(document.activeElement)) return;
      const files = mediaFilesFromClipboard(event.clipboardData);
      if (pasteContents(files.length ? '' : event.clipboardData?.getData('text/plain') ?? '', files)) event.preventDefault();
    };
    window.addEventListener('copy', copy);
    window.addEventListener('paste', paste);
    return () => {
      window.removeEventListener('copy', copy);
      window.removeEventListener('paste', paste);
    };
  }, [onToast, pasteContents, readOnly, selectionClipboard]);

  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      const command = event.metaKey || event.ctrlKey;
      const editing = editableTarget(event.target) || editableTarget(document.activeElement);
      const selectedText = Boolean(window.getSelection()?.toString());
      if (event.defaultPrevented || editing || selectedText || !wrapperRef.current?.contains(document.activeElement)) return;
      if (command && ['c', 'x', 'v'].includes(event.key.toLowerCase())) return;
      if (readOnly) {
        if (command && ['+', '='].includes(event.key)) { event.preventDefault(); zoomTo(clamp(zoom + 0.1, CANVAS_MIN_ZOOM, 2)); }
        else if (command && event.key === '-') { event.preventDefault(); zoomTo(clamp(zoom - 0.1, CANVAS_MIN_ZOOM, 2)); }
        else if (event.key.toLowerCase() === 'h') setPanMode(true);
        else if (event.key.toLowerCase() === 'v') setPanMode(false);
        else if (event.key.toLowerCase() === 'f') fitView({ padding: 0.18, maxZoom: 1.2, duration: 220 });
        else if (event.key === '?') setShortcutsOpen(true);
        return;
      }
      if (command && event.key === 'Enter') { event.preventDefault(); runSelected(event.shiftKey); }
      else if (command && event.key.toLowerCase() === 'd') { event.preventDefault(); duplicateNode(); }
      else if (command && event.key.toLowerCase() === 'g' && event.shiftKey) { event.preventDefault(); ungroup(); }
      else if (command && event.key.toLowerCase() === 'g') { event.preventDefault(); groupSelected(); }
      else if (command && ['+', '='].includes(event.key)) { event.preventDefault(); zoomTo(clamp(zoom + 0.1, CANVAS_MIN_ZOOM, 2)); }
      else if (command && event.key === '-') { event.preventDefault(); zoomTo(clamp(zoom - 0.1, CANVAS_MIN_ZOOM, 2)); }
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
  }, [deleteEdges, deleteNode, duplicateNode, fitView, groupSelected, readOnly, runSelected, selectedEdgeIds.length, selectedGroup, ungroup, zoom, zoomTo]);

  const onConnect = useCallback((connection: Connection) => {
    if (!readOnly) setEdges((items) => addEdge({ ...connection, animated: false }, items));
  }, [readOnly, setEdges]);
  const onConnectEnd: OnConnectEnd = useCallback((event, connection) => {
    if (readOnly || connection.isValid || !connection.fromNode || connection.fromHandle?.type !== 'source' || connection.toNode) return;
    const point = 'changedTouches' in event ? event.changedTouches[0] : event;
    if (!point) return;
    const target = document.elementFromPoint(point.clientX, point.clientY);
    if (!target?.closest('.react-flow__pane')) return;
    setContext({ sourceId: connection.fromNode.id, position: screenToFlowPosition({ x: point.clientX, y: point.clientY }), x: point.clientX, y: point.clientY });
  }, [readOnly, screenToFlowPosition]);
  const chooseAsset = (id: string) => {
    const chosen = assets.find((asset) => asset.id === id);
    if (!chosen || !selectedNode) return;
    const previous = selectedNode.data.assets?.[0] ? assets.find((asset) => asset.id === selectedNode.data.assets?.[0]) : undefined;
    if (previous && previous.kind !== chosen.kind) { onToast('替换素材时不能更改类型'); return; }
    const syncName = !previous || selectedNode.data.name === previous.name || selectedNode.data.name === '参考素材';
    updateSelected({ ...(syncName ? { name: chosen.name } : {}), assets: [id], previewAsset: chosen, config: { ...selectedNode.data.config, assetIds: [id], ...(selectedNode.data.assets?.[0] === id ? {} : { imageAnalysis: undefined }) }, summary: chosen.meta, output: { port: 'media', kind: chosen.kind, file: chosen.name } });
    setAssetPickerOpen(false);
    onToast(previous ? `已替换为“${chosen.name}”` : `已选择“${chosen.name}”`);
  };
  const openContext = (event: Pick<MouseEvent, 'preventDefault' | 'clientX' | 'clientY'>, node: CanvasFlowNode | null = null, edge: Edge | null = null) => {
    event.preventDefault();
    if (readOnly) return;
    if (edge) {
      setNodes((items) => items.map((item) => ({ ...item, selected: false })));
      setEdges((items) => items.map((item) => ({ ...item, selected: item.id === edge.id })));
      setSelectedId(null);
      setSelectedIds([]);
    } else if (node) {
      onSidePanelChange?.(false);
      setEdges((items) => items.map((item) => ({ ...item, selected: false })));
      if (!selectedIds.includes(node.id)) {
        setNodes(items => items.map(item => ({ ...item, selected: item.id === node.id })));
        setSelectedIds([node.id]);
      }
      setSelectedId(node.id);
    }
    setContext({ ...(node ? { nodeId: node.id } : {}), ...(edge ? { edgeId: edge.id } : {}), position: screenToFlowPosition({ x: event.clientX, y: event.clientY }), x: event.clientX, y: event.clientY });
  };
  const contextNode = nodes.find(node => node.id === context?.nodeId);
  const contextEdge = edges.find(edge => edge.id === context?.edgeId);
  const closeContext = useCallback(() => {
    setContext(null);
    wrapperRef.current?.focus({ preventScroll: true });
  }, []);
  const menuAction = (action: () => void) => () => { action(); closeContext(); };
  const addMenuItems: CanvasMenuItem[] = [
    ...paletteItems,
    { name: 'Skill 提示词', kind: 'SKILL', glyph: 'SKL', nodeType: 'skill.prompt' as const },
  ].filter(item => !context?.sourceId || item.nodeType !== 'asset.reference').map(item => ({
    label: '添加' + item.name,
    onSelect: menuAction(() => addNodeFromPalette(item, context?.position, context?.sourceId)),
  }));
  const selectionMenuItems: CanvasMenuItem[] = [
    { label: '运行画布', disabled: !contentNodes.some(node => !node.data.disabled), separator: true, onSelect: menuAction(() => onRunRef.current('ALL')) },
    { label: '粘贴', shortcut: 'Ctrl/⌘ V', separator: true, onSelect: menuAction(() => void pasteSystemClipboard(context?.position)) },
    { label: '全选节点', disabled: !nodes.length, onSelect: menuAction(() => {
      setNodes(items => items.map(item => ({ ...item, selected: true })));
      setSelectedIds(nodes.map(node => node.id));
      setSelectedId(contentNodes.at(-1)?.id ?? null);
    }) },
    { label: '打组', shortcut: 'Ctrl/⌘ G', disabled: groupableSelected.length < 2, onSelect: menuAction(groupSelected) },
    { label: '自动整理', separator: true, onSelect: menuAction(autoLayout) },
    { label: '适应画布', shortcut: 'F', onSelect: menuAction(() => { void fitView({ padding: 0.18, maxZoom: 1.2, duration: 220 }); }) },
  ];
  const nodeMenuItems: CanvasMenuItem[] = contextNode && isWorkflowNode(contextNode) ? [
    { label: '添加引用节点…', onSelect: () => setContext({ position: context!.position, x: context!.x, y: context!.y, sourceId: contextNode.id }) },
    { label: '运行当前节点', shortcut: 'Ctrl/⌘ ↵', disabled: ['input.text', 'asset.reference'].includes(contextNode.data.nodeType), onSelect: menuAction(() => requestNodeRun('NODE', contextNode.id)) },
    { label: '运行到此节点', shortcut: '⇧ Ctrl/⌘ ↵', onSelect: menuAction(() => requestNodeRun('THROUGH', contextNode.id)) },
    { label: '重命名', separator: true, onSelect: menuAction(() => requestAnimationFrame(() => {
      const input = document.querySelector<HTMLInputElement>('.node-inspector input[aria-label="节点名称"]');
      input?.focus(); input?.select();
    })) },
    { label: '复制节点', shortcut: 'Ctrl/⌘ C', onSelect: menuAction(() => void copySelection()) },
    { label: '创建副本', shortcut: 'Ctrl/⌘ D', onSelect: menuAction(() => duplicateNode(contextNode)) },
    ...(contextNode.parentId ? [{ label: '移出分组', onSelect: menuAction(() => removeFromGroup(contextNode.id)) }] : []),
    { label: '删除节点', shortcut: 'Delete', onSelect: menuAction(() => deleteNode(contextNode.id)) },
  ] : [];
  const menuTitle = context?.sourceId ? '引用来源 · 添加节点' : contextEdge ? '连线操作' : contextNode ? isWorkflowGroup(contextNode) ? '分组操作' : '节点操作' : '画布操作';
  const menuItems: CanvasMenuItem[] = context?.sourceId ? addMenuItems
    : contextEdge ? [{ label: '删除连线', shortcut: 'Delete', onSelect: menuAction(() => deleteEdges([contextEdge.id])) }]
      : contextNode && isWorkflowGroup(contextNode) ? [
        { label: '运行组', shortcut: 'Ctrl/⌘ ↵', disabled: !contextNode.data.childCount, onSelect: menuAction(() => runGroup(contextNode.id)) },
        { label: '复制分组', onSelect: menuAction(() => void copySelection([contextNode.id])) },
        { label: '解组', shortcut: '⇧ Ctrl/⌘ G', onSelect: menuAction(() => ungroup(contextNode.id)) },
      ] : contextNode ? nodeMenuItems : [...addMenuItems, ...selectionMenuItems];
  const duplicateNodeRef = useRef(duplicateNode);
  const deleteNodeRef = useRef(deleteNode);
  const removeFromGroupRef = useRef(removeFromGroup);
  duplicateNodeRef.current = duplicateNode;
  deleteNodeRef.current = deleteNode;
  removeFromGroupRef.current = removeFromGroup;
  const runInspectorNode = useCallback(() => {
    const id = selectedIdRef.current;
    if (!id) return;
    const node = contentNodesRef.current.find((item) => item.id === id);
    if (readOnly && node?.data.nodeType !== 'generate.image' && node?.data.nodeType !== 'generate.video') return;
    requestNodeRun('NODE', id);
  }, [readOnly, requestNodeRun]);
  const duplicateInspectorNode = useCallback(() => duplicateNodeRef.current(), []);
  const deleteInspectorNode = useCallback(() => deleteNodeRef.current(), []);
  const removeInspectorNodeFromGroup = useCallback(() => removeFromGroupRef.current(), []);
  const openInspectorAssetPicker = useCallback(() => setAssetPickerOpen(true), []);

  return (
    <div className={`workflow-layout${paletteCollapsed ? ' palette-collapsed' : ''}${inspectorCollapsed ? ' inspector-collapsed' : ''}`}>
      <div className="palette-slot" id={panelId + '-palette'} hidden={paletteCollapsed}><NodePalette {...(paletteHeader ? { header: paletteHeader } : {})} readOnly={readOnly} onAdd={addNodeFromPalette} onAddAsset={addAssetNode} assets={assets} folders={assetFolders ?? []} outlineNodes={outlineNodes} outlineGroups={outlineGroups} selectedId={selectedId} onSelectOutline={selectOutlineNode} /></div>
      <div
        className={`flow-stage ${canvasDropActive ? 'drop-active' : ''}`}
        ref={wrapperRef}
        tabIndex={0}
        aria-label="工作流画布"
        onPointerDownCapture={(event) => { if (!editableTarget(event.target)) wrapperRef.current?.focus({ preventScroll: true }); }}
        onContextMenuCapture={(event) => { if (!editableTarget(event.target)) event.preventDefault(); }}
        onPointerMove={(event) => { lastCanvasPointerRef.current = { x: event.clientX, y: event.clientY }; }}
        onDragEnter={(event) => { if (readOnly) return; event.preventDefault(); dragDepthRef.current += 1; setCanvasDropActive(true); }}
        onDragOver={(event) => { if (readOnly) return; event.preventDefault(); event.dataTransfer.dropEffect = 'copy'; }}
        onDragLeave={() => { dragDepthRef.current = Math.max(0, dragDepthRef.current - 1); if (!dragDepthRef.current) setCanvasDropActive(false); }}
        onDrop={(event) => { if (!readOnly) void handleCanvasDrop(event); }}
      >
        <ReactFlow<CanvasFlowNode, Edge>
          nodes={renderNodes}
          edges={renderEdges}
          nodeTypes={nodeTypes}
          defaultViewport={initialGraph.viewport}
          onMoveEnd={(_, viewport) => setCanvasViewport(viewport)}
          onNodesChange={onNodesChange}
          onEdgesChange={onEdgesChange}
          onConnect={onConnect}
          onConnectEnd={onConnectEnd}
          onNodeClick={(_, node) => { setSelectedId(node.id); onSidePanelChange?.(false); }}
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
          nodesDraggable={!panMode && !readOnly}
          nodesConnectable={!readOnly}
          edgesReconnectable={!readOnly}
          deleteKeyCode={readOnly ? null : ['Backspace', 'Delete']}
          panOnDrag={panMode ? [0, 1, 2] : [1, 2]}
          selectionOnDrag={!panMode}
          multiSelectionKeyCode="Shift"
          zoomOnScroll
          zoomOnPinch
          minZoom={CANVAS_MIN_ZOOM}
          maxZoom={2}
          fitView={renderNodes.length > 0}
          fitViewOptions={{ nodes: renderNodes.map(node => ({ id: node.id })), padding: 0.18, maxZoom: 1.2 }}
          defaultEdgeOptions={defaultEdgeOptions}
        >
          <Background gap={18} size={1} color="var(--border)" />
          <MiniMap nodeColor={(node) => node.type === 'group' ? 'rgba(72, 169, 131, .13)' : 'var(--surface)'} nodeStrokeColor="var(--muted)" maskColor="color-mix(in oklch, var(--bg) 68%, transparent)" />
        </ReactFlow>
        <div className="canvas-topbar">
          <div className="tool-group canvas-organize-tools">
            <button className="canvas-panel-toggle" aria-label={paletteCollapsed ? '展开左侧面板' : '收起左侧面板'} title={paletteCollapsed ? '展开左侧面板' : '收起左侧面板'} aria-expanded={!paletteCollapsed} aria-controls={panelId + '-palette'} onClick={() => setPaletteCollapsed(value => !value)}>{paletteCollapsed ? <PanelLeftOpen size={15} /> : <PanelLeftClose size={15} />}</button>
            <button onClick={autoLayout} disabled={readOnly || !contentNodes.length} title="自动整理节点"><LayoutTemplate size={14} />自动整理</button>
            <button onClick={groupSelected} disabled={readOnly || groupableSelected.length < 2} title="选择至少两个节点后打组"><Group size={14} />打组</button>
            {selectedGroup && <button onClick={() => ungroup()} disabled={readOnly} title="解散当前分组"><Ungroup size={14} />解组</button>}
            <button onClick={() => fitView({ padding: 0.18, maxZoom: 1.2, duration: 220 })}><Maximize2 size={14} />适应画布</button>
            <button onClick={() => setShortcutsOpen(true)}><Keyboard size={14} />快捷键</button>
          </div>
          <div className="tool-group"><button aria-label="缩小画布" onClick={() => zoomTo(clamp(zoom - .1, CANVAS_MIN_ZOOM, 2))}><Minus size={14} /></button><span>{Math.round(zoom * 100)}%</span><button aria-label="放大画布" onClick={() => zoomTo(clamp(zoom + .1, CANVAS_MIN_ZOOM, 2))}><Plus size={14} /></button><button className="canvas-panel-toggle canvas-right-toggle" aria-label={inspectorCollapsed ? '展开右侧面板' : '收起右侧面板'} title={inspectorCollapsed ? '展开右侧面板' : '收起右侧面板'} aria-expanded={!inspectorCollapsed} aria-controls={panelId + '-inspector'} onClick={() => setInspectorCollapsed(value => !value)}>{inspectorCollapsed ? <PanelRightOpen size={15} /> : <PanelRightClose size={15} />}</button></div>
        </div>
        <div className="canvas-quick"><button className={!panMode ? 'active' : ''} onClick={() => setPanMode(false)} title="选择工具"><MousePointer2 size={15} /></button><button className={panMode ? 'active' : ''} onClick={() => setPanMode(true)} title="平移工具"><Hand size={15} /></button><button aria-label="放大画布" onClick={() => zoomTo(clamp(zoom + .1, CANVAS_MIN_ZOOM, 2))}><Plus size={15} /></button><button aria-label="缩小画布" onClick={() => zoomTo(clamp(zoom - .1, CANVAS_MIN_ZOOM, 2))}><Minus size={15} /></button><button onClick={() => zoomTo(1)}><RotateCcw size={15} /></button><button onClick={() => fitView({ padding: .18, maxZoom: 1.2, duration: 220 })}><Crosshair size={15} /></button></div>
        {dropUploading && <div className="canvas-upload-status" role="status" aria-live="polite"><LoaderCircle className="spin" size={13} /><span>{dropUploadProgress?.phase === 'verifying' ? '正在校验素材' : '正在导入素材'}</span><strong>{dropUploadProgress?.percent ?? 0}%</strong></div>}
      </div>
      <aside className="canvas-side-panel" id={panelId + '-inspector'} hidden={inspectorCollapsed}>
        {sidePanel && <div className="canvas-side-tabs" role="tablist" aria-label="右侧面板" onKeyDown={event => {
          if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
          event.preventDefault();
          const next = event.key === 'Home' ? false : event.key === 'End' ? true : !sidePanelOpen;
          onSidePanelChange?.(next);
          event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next ? 1 : 0]?.focus();
        }}>
          <button type="button" role="tab" id={panelId + '-nodes-tab'} aria-controls={panelId + '-nodes'} aria-selected={!sidePanelOpen} tabIndex={sidePanelOpen ? -1 : 0} onClick={() => onSidePanelChange?.(false)}>节点</button>
          <button type="button" role="tab" id={panelId + '-agent-tab'} aria-controls={panelId + '-agent'} aria-selected={Boolean(sidePanelOpen)} tabIndex={sidePanelOpen ? 0 : -1} onClick={() => onSidePanelChange?.(true)}>智能体</button>
        </div>}
        {sidePanel && <div className="canvas-agent-tab-content" role="tabpanel" id={panelId + '-agent'} aria-labelledby={panelId + '-agent-tab'} hidden={!sidePanelOpen}>{sidePanel(contentNodes)}</div>}
        <div className="canvas-side-content" role={sidePanel ? 'tabpanel' : undefined} id={panelId + '-nodes'} aria-labelledby={sidePanel ? panelId + '-nodes-tab' : undefined} hidden={sidePanelOpen}>{selectedGroup
          ? <GroupInspector group={selectedGroup} readOnly={readOnly} onRun={() => runGroup(selectedGroup.id)} onUngroup={() => ungroup(selectedGroup.id)} />
          : <NodeInspector readOnly={readOnly} node={selectedRuntimeNode} upstream={upstream} directUpstream={directUpstream} replacementCandidates={replacementCandidates} assets={assets} skills={skills ?? emptySkills} comfyUiConfigs={comfyUiConfigs ?? emptyComfyUiConfigs} autoDlConfig={autoDlConfig} textProviderConfigs={textProviderConfigs ?? emptyTextProviderConfigs} imageProviderConfigs={imageProviderConfigs ?? emptyImageProviderConfigs} referenceRoles={selectedReferenceRoles} onChangeReferenceRole={updateSelectedReferenceRole} onChange={updateSelected} onRun={runInspectorNode} {...(onOptimizeVideoPrompt ? { onOptimizeVideoPrompt: optimizeVideoPrompt } : {})} {...(selectedId && promptOptimizations[selectedId] ? { promptOptimizationState: promptOptimizations[selectedId] } : {})} onUndoPromptOptimization={undoPromptOptimization} onDuplicate={duplicateInspectorNode} onRemoveFromGroup={removeInspectorNodeFromGroup} onDelete={deleteInspectorNode} onChooseAssets={openInspectorAssetPicker} onHighlight={highlightReference} onReplaceReference={replaceReference} onRenameAsset={onRenameAsset} {...(onClearAssetImageAnalysis ? { onClearAssetImageAnalysis } : {})} />}</div>
      </aside>
      {!readOnly && context && <CanvasMenu x={context.x} y={context.y} title={menuTitle} items={menuItems} onClose={closeContext} />}
      {pendingRun && <AppModal title={`重新运行“${pendingRun.nodeName}”？`} className="confirm-dialog" onClose={() => setPendingRun(null)} footer={<><button className="button secondary" onClick={() => setPendingRun(null)}>取消</button><button className="button primary" onClick={() => { const request = pendingRun; setPendingRun(null); requestNodeRun(request.mode, request.nodeId, true); }}>覆盖并运行</button></>}><p>该节点当前已有产物。继续后，画布中展示的当前结果会被新结果替换；历史运行记录和素材库文件仍会保留。</p></AppModal>}
      {shortcutsOpen && <AppModal title="画布快捷键" description="键盘操作不会改变节点内容。" onClose={() => setShortcutsOpen(false)} footer={<button className="button secondary" onClick={() => setShortcutsOpen(false)}>关闭</button>}><div className="shortcut-grid">{[['运行节点','Ctrl/⌘ Enter'],['运行到此','⇧ Ctrl/⌘ Enter'],['复制','Ctrl/⌘ C'],['粘贴','Ctrl/⌘ V'],['快速创建副本','Ctrl/⌘ D'],['打组','Ctrl/⌘ G'],['解组','⇧ Ctrl/⌘ G'],['选择／平移','V / H'],['适应画布','F'],['指针缩放','滚轮']].map(([label, key]) => <div key={label}><span>{label}</span><kbd>{key}</kbd></div>)}</div></AppModal>}
      <AssetPicker key={`${assetPickerOpen}-${selectedId}`} open={assetPickerOpen} assets={assets} folders={assetFolders ?? []} initialIds={(selectedNode?.data.assets || []).slice(0, 1)} onImport={onUpload} onCancel={() => setAssetPickerOpen(false)} onConfirm={chooseAsset} {...(selectedNode?.data.config.mediaRole === 'master-audio' ? { allowedKinds: ['audio'] } : selectedNode?.data.previewAsset ? { allowedKinds: [selectedNode.data.previewAsset.kind] } : {})} />
    </div>
  );
}
