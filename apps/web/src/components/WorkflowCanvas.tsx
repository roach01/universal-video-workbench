import { productionRunDisabledReason } from '../lib/production-run-readiness';
import { submissionRunBlockedReason } from './SubmissionReviewAction';
import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent as ReactDragEvent, type ReactNode } from 'react';
import { addEdge, Background, MiniMap, ReactFlow, useEdgesState, useNodesState, useReactFlow, useViewport, type Connection, type Edge, type NodeTypes, type NodeChange } from '@xyflow/react';
import type { ProductionScriptSummary } from '@uvb/contracts';
import { productionCanvasProjection, productionPlanningPrefix, type ProductionPlanningNode } from '../lib/production-canvas';
import ProductionPlanningNodeView from './ProductionPlanningNode';
import ProductionShotLibrary from './ProductionShotLibrary';
import { Crosshair, Group, Hand, Keyboard, LayoutTemplate, LoaderCircle, Maximize2, Minus, MousePointer2, Plus, RotateCcw, Ungroup } from 'lucide-react';
import isEqual from 'lodash-es/isEqual';
import { AUTO_DL_DEFAULT_MODEL, canvasGraphSchema, compileCanvasProductionContext, normalizeComfyUiOmniReferencePrompt, normalizeComfyUiReferenceRole, projectProductionContextSchema, resolveCanvasNodeNameMode, sceneProductionContextSchema, type AssetFolderDto, type AutoDlConfigDto, type CanvasGraph, type CanvasGroup, type CanvasNode, type ComfyUiConfigDto, type GenerationDefaults, type ImageProviderConfigDto, type NodeRuntimeDto, type OptimizeVideoPromptInput, type OptimizeVideoPromptResult, type ProductionVariables, type ProjectProductionContext, type PromptReferenceRole, type RunDetailDto, type SceneProductionContext, type TextProviderConfigDto } from '@uvb/contracts';
import { assetKindForFile, type MediaUploadProgress, type MediaUploadProgressHandler } from '../lib/assets';
import { copyCanvasSelection, pasteCanvasSelection, resultSnapshotFromRuntime, type CanvasClipboard } from '../lib/canvas-duplicate';
import { connectReferenceEdge, removeCanvasEdges } from '../lib/canvas-edges';
import { canvasNodeSize, generatedNodeSize, groupDimensions, layoutCanvasNodes } from '../lib/canvas-layout';
import { decorateCanvasNodes, runtimeByNodeFromRuns, runtimeFromResultSnapshot, type CanvasRenderCache } from '../lib/canvas-render';
import { isWorkflowGroup, isWorkflowNode, type CanvasContextMenu, type CanvasFlowNode, type ContextAction, type MediaAsset, type NodeRuntime, type OutputKind, type PaletteItem, type ReferencePreview, type SkillOption, type WorkflowGroupNode, type WorkflowNode, type WorkflowNodeData } from '../types';
import AssetPicker from './AssetPicker';
import GroupInspector from './GroupInspector';
import NodeInspector from './NodeInspector';
import NodePalette, { ASSET_DRAG_TYPE, NODE_DRAG_TYPE } from './NodePalette';
import WorkbenchNode from './WorkbenchNode';
import WorkflowGroupNodeView from './WorkflowGroupNode';
import { referencePreviewForNode } from './ui/ReferenceTooltip';

const nodeTypes: NodeTypes = { workbench: WorkbenchNode, group: WorkflowGroupNodeView, productionPlanning: ProductionPlanningNodeView };
const defaultEdgeOptions = { zIndex: 0 };
const emptySkills: SkillOption[] = [];
const emptyComfyUiConfigs: ComfyUiConfigDto[] = [];
const emptyTextProviderConfigs: TextProviderConfigDto[] = [];
const emptyImageProviderConfigs: ImageProviderConfigDto[] = [];
const emptyRuns: RunDetailDto[] = [];
const emptyProjectProductionContext = projectProductionContextSchema.parse({});
const emptySceneProductionContext = sceneProductionContextSchema.parse({});
const CANVAS_MIN_ZOOM = 0.05;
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
  onRun: (mode: 'NODE' | 'THROUGH', targetNodeId: string) => void;
  onToast: (message: string) => void;
  onReview?: (nodeId: string, assetId: string, status: 'selected' | 'accepted' | 'rejected', note: string) => Promise<void>;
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
  agentPanel?: ReactNode;
  paletteHeader?: ReactNode;
  projectProductionContext?: ProjectProductionContext;
  sceneProductionContext?: SceneProductionContext;
  productionSessionId?: string;
  productionSummary?: ProductionScriptSummary;
  productionActivity?: string;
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
    : generationDefaults?.video?.provider === 'autodl'
      ? { provider: 'autodl', autoDlModel: generationDefaults.video.autoDlModel, resolution: '768p' }
      : generationDefaults?.video?.provider === 'libtv'
      ? { provider: 'libtv', libtvModel: generationDefaults.video.libtvModel }
      : generationDefaults?.video ? { ...generationDefaults.video } : {};
  return ({
  'input.text': { text: '' },
  'asset.reference': { assetIds: [] },
  'generate.text': { prompt: '请填写提示词', ...textDefaults },
  'optimize.prompt': { targetModel: 'minimax-h3', prompt: '描述希望生成的视频', referenceRoles: {}, ...textDefaults },
  'generate.image': { prompt: '请填写图片提示词', size: '1:1', resolution: '2k', generationCount: 1, imageAssetIds: [], ...imageDefaults },
  'skill.prompt': { skillVersionId: 'unconfigured', input: '', ...textDefaults },
  output: {},
  'generate.video': { prompt: '', provider: 'comfyui', comfyUiConfigId: 'unconfigured', autoDlModel: AUTO_DL_DEFAULT_MODEL, libtvModel: 'seedance-2.5', aspectRatio: '16:9', resolution: '480p', durationSeconds: 5, generationCount: 1, ...videoDefaults, promptOptimization: { targetModel: 'minimax-h3', ...textDefaults } },
  }[type]);
};

export function mediaFilesFromClipboard(data: DataTransfer | null): File[] {
  if (!data) return [];
  const itemFiles = Array.from(data.items ?? []).flatMap((item) => {
    if (item.kind !== 'file') return [];
    const file = item.getAsFile();
    return file ? [file] : [];
  });
  const seen = new Set<string>();
  return [...Array.from(data.files ?? []), ...itemFiles]
    .filter((file) => assetKindForFile(file))
    .filter((file) => {
      const key = `${file.name}\u0000${file.type}\u0000${file.size}\u0000${file.lastModified}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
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
  const legacyTextModelId = (node.type === 'generate.text' || node.type === 'optimize.prompt' || node.type === 'skill.prompt') && !node.config.textModelId ? node.config.model : undefined;
  const config = node.type === 'generate.image' ? { ...node.config, imageAssetIds: [] }
    : node.type === 'asset.reference' ? { ...node.config, assetIds: configuredAssets ?? [] }
      : node.type === 'generate.video' ? normalizeComfyUiVideoConfig({ ...node.config, promptOptimization: node.config.promptOptimization ?? { targetModel: 'minimax-h3' } })
        : legacyTextModelId ? { ...node.config, textModelId: legacyTextModelId }
          : node.config;
  const assets = configuredAssets;
  const previewAsset = assets?.length ? allAssets.find((asset) => asset.id === assets[0]) : undefined;
  const mediaSize = generatedNodeSize(node.type, config);
  return {
    id: node.id,
    type: 'workbench',
    position: node.position,
    zIndex: 2,
    width: mediaSize?.width ?? node.width ?? defaultNodeWidth(node, previewAsset),
    ...(mediaSize ? { height: mediaSize.height } : node.height ? { height: node.height } : node.type === 'input.text' ? { height: 164 } : {}),
    ...(node.groupId ? { parentId: node.groupId, extent: 'parent' as const, expandParent: true } : {}),
    data: {
      name: node.name,
      nameMode: resolveCanvasNodeNameMode(node),
      ...(node.resultSnapshot ? { resultSnapshot: node.resultSnapshot } : {}),
      ...(node.selectedOutputAssetId ? { selectedOutputAssetId: node.selectedOutputAssetId } : {}),
      ...(node.mediaReview ? { mediaReview: node.mediaReview } : {}),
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
        ...(node.data.selectedOutputAssetId ? { selectedOutputAssetId: node.data.selectedOutputAssetId } : {}),
        ...(node.data.mediaReview ? { mediaReview: node.data.mediaReview } : {}),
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

export default function WorkflowCanvas({ assets, assetFolders, initialGraph, onGraphChange, onUpload, onRenameAsset, onClearAssetImageAnalysis, onRun, onToast, onReview, runs = emptyRuns, nodeRuntimes, skills, comfyUiConfigs, autoDlConfig = null, textProviderConfigs, imageProviderConfigs, generationDefaults, onOptimizeVideoPrompt, readOnly = false, authoritativeGraphRevision, agentPanel, paletteHeader, projectProductionContext = emptyProjectProductionContext, sceneProductionContext = emptySceneProductionContext, productionSessionId, productionSummary, productionActivity }: WorkflowCanvasProps) {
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
  const [scriptOpen, setScriptOpen] = useState(false);
  const planningNodes = useMemo(() => productionCanvasProjection(initialGraph, productionSummary).map(node => ({ ...node, data: { ...node.data, onOpen: () => setScriptOpen(true) } })), [initialGraph, productionSummary]);
  const [panMode, setPanMode] = useState(false);
  const [assetPickerOpen, setAssetPickerOpen] = useState(false);
  const [context, setContext] = useState<CanvasContextMenu | null>(null);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [canvasDropActive, setCanvasDropActive] = useState(false);
  const [dropUploading, setDropUploading] = useState(false);
  const [dropUploadProgress, setDropUploadProgress] = useState<MediaUploadProgress | null>(null);
  const [pendingRun, setPendingRun] = useState<{ mode: 'NODE' | 'THROUGH'; nodeId: string; nodeName: string } | null>(null);
  const [rightTab, setRightTab] = useState<'node' | 'agent'>(readOnly ? 'agent' : 'node');
  const [agentChangedIds, setAgentChangedIds] = useState<Set<string>>(new Set());
  const [agentChangedEdgeIds, setAgentChangedEdgeIds] = useState<Set<string>>(new Set());
  const wrapperRef = useRef<HTMLDivElement>(null);
  const dragDepthRef = useRef(0);
  const addSequenceRef = useRef(0);
  const groupSequenceRef = useRef((initialGraph.groups ?? []).length + 1);
  const clipboardRef = useRef<CanvasClipboard | null>(null);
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
    if (readOnly) {
      setRightTab('agent');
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
    const previous = externalGraphRef.current;
    externalGraphRef.current = initialGraph;
    const previousNodes = new Map(previous.nodes.map((node) => [node.id, node]));
    const previousGroups = new Map((previous.groups ?? []).map((group) => [group.id, group]));
    const changedNodes = new Set(initialGraph.nodes.filter((node) => !isEqual(previousNodes.get(node.id), node)).map((node) => node.id));
    for (const group of initialGraph.groups ?? []) if (!isEqual(previousGroups.get(group.id), group)) changedNodes.add(group.id);
    const previousEdges = new Map(previous.edges.map((edge) => [edge.id, edge]));
    setAgentChangedIds(changedNodes);
    setAgentChangedEdgeIds(new Set(initialGraph.edges.filter((edge) => !isEqual(previousEdges.get(edge.id), edge)).map((edge) => edge.id)));
    const nextNodes: CanvasFlowNode[] = [
      ...(initialGraph.groups ?? []).map((group) => toGroupNode(group, initialGraph.nodes.filter((node) => node.groupId === group.id).length)),
      ...initialGraph.nodes.map((node) => toWorkflowNode(node, assets)),
    ];
    setNodes((current) => {
      const selected = new Set(current.filter((node) => node.selected).map((node) => node.id));
      return nextNodes.map((node) => ({ ...node, selected: selected.has(node.id) }));
    });
    setEdges(initialGraph.edges.map(({ referenceRole, ...edge }) => ({ ...edge, ...(referenceRole ? { data: { referenceRole } } : {}) })));
    setCanvasViewport(initialGraph.viewport);
    const timer = window.setTimeout(() => { setAgentChangedIds(new Set()); setAgentChangedEdgeIds(new Set()); }, 900);
    return () => window.clearTimeout(timer);
  }, [assets, authoritativeGraphRevision, initialGraph, readOnly, setEdges, setNodes]);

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
      const agentUpdated = agentChangedEdgeIds.has(edge.id);
      const className = `${(edge.className ?? '').replace(/\b(?:edge-running|edge-agent-updated)\b/g, '').trim()} ${running ? 'edge-running' : ''} ${agentUpdated ? 'edge-agent-updated' : ''}`.trim();
      return { ...edge, animated: running || agentUpdated, className };
    });
  }, [activeNodeIds, agentChangedEdgeIds, edges]);
  const selectedNode = contentNodes.find((node) => node.id === selectedId) ?? null;
  const selectedGroup = groupNodes.find((node) => node.id === selectedId) ?? null;
  const selectedNodeGroup = selectedNode?.parentId ? groupNodes.find((group) => group.id === selectedNode.parentId) : undefined;
  const selectedCompiledProduction = useMemo(() => {
    if (!selectedNode || (selectedNode.data.nodeType !== 'generate.image' && selectedNode.data.nodeType !== 'generate.video')) return undefined;
    return compileCanvasProductionContext({
      graph: toCanvasGraph(nodes, edges, canvasViewport),
      project: projectProductionContext,
      scene: sceneProductionContext,
    }).nodes[selectedNode.id];
  }, [canvasViewport, edges, nodes, projectProductionContext, sceneProductionContext, selectedNode]);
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
    const blockedReason = submissionRunBlockedReason(runtime) || (node ? productionRunDisabledReason(node.data.nodeType, node.data.config) : '');
    if (blockedReason) { onToast(blockedReason); return; }
    const hasCurrentOutput = (runtime?.status === 'SUCCEEDED' && (runtime.artifacts.length > 0 || runtime.output !== null)) || Boolean(node?.data.resultSnapshot);
    if (hasCurrentOutput && !replaceCurrent) {
      setPendingRun({ mode, nodeId, nodeName: node?.data.name ?? '当前节点' });
      return;
    }
    onRunRef.current(mode, nodeId);
  }, [onToast]);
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
    return result.nodes.map((node): CanvasFlowNode => ({
      ...node,
      data: {
        ...node.data,
        interactionLocked: readOnly,
        runLocked: readOnly && node.data.nodeType !== 'generate.image' && node.data.nodeType !== 'generate.video',
        agentUpdated: agentChangedIds.has(node.id),
      },
    }) as CanvasFlowNode);
  }, [agentChangedIds, assetUrls, mentionNames, mentionSources, nodes, readOnly, renameEntity, runThroughNode, runtimeByNode]);
  const renderedContentNodes = useMemo(() => renderNodes.filter(isWorkflowNode), [renderNodes]);
  const overviewIds = useMemo(() => new Set(planningNodes.length ? renderNodes.filter(node => isWorkflowNode(node) && node.data.stableKey?.startsWith('production:overview:')).map(node => node.id) : []), [renderNodes, planningNodes.length]);
  const flowNodes = useMemo(() => [...renderNodes.filter(node => !overviewIds.has(node.id)), ...planningNodes], [renderNodes, planningNodes, overviewIds]);
  const flowEdges = useMemo(() => renderEdges.map(edge => ({ ...edge, source: overviewIds.has(edge.source) ? `${productionPlanningPrefix}script` : edge.source, target: overviewIds.has(edge.target) ? `${productionPlanningPrefix}script` : edge.target })), [renderEdges, overviewIds]);
  const productionMedia = renderedContentNodes.filter(node => ['generate.image', 'generate.video'].includes(node.data.nodeType));
  const productionVideos = productionMedia.filter(node => node.data.nodeType === 'generate.video').sort((a, b) =>
    Number((a.data.config.editMapping as { timelineStartMs?: number } | undefined)?.timelineStartMs ?? Infinity)
      - Number((b.data.config.editMapping as { timelineStartMs?: number } | undefined)?.timelineStartMs ?? Infinity)
      || a.data.name.localeCompare(b.data.name, 'zh-CN', { numeric: true }));
  const producedVideos = productionMedia.filter(node => node.data.nodeType === 'generate.video' && node.data.runtime?.artifacts.some(artifact => artifact.kind === 'VIDEO')).length;
  const characterReferences = renderedContentNodes.filter(node =>
    node.data.nodeType === 'generate.image' && ['character.turnaround', 'character-costume.turnaround'].includes(String(node.data.config.productionRole))
    || node.data.nodeType === 'asset.reference' && Boolean(node.data.productionContext?.characterIds.length));
  const videoReadinessLabel = (node: WorkflowNode) => {
    if (node.data.runtime?.artifacts.some(artifact => artifact.kind === 'VIDEO')) return '已生成';
    const readiness = node.data.config.productionReadiness as { status: string } | undefined;
    return ({ PLANNED: '待摄影', AWAITING_PROMPT: '待提示词', AWAITING_REFERENCE: '待参考图', NEEDS_REPAIR: '待修复', READY: '待生成' } as Record<string, string>)[readiness?.status ?? 'READY'] ?? '待生成';
  };
  const reviewedVideos = productionMedia.filter(node => node.data.nodeType === 'generate.video' && node.data.mediaReview?.status === 'accepted' && node.data.runtime?.artifacts.some(artifact => artifact.assetId === node.data.mediaReview?.assetId)).length;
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
  const updateSelectedGroupContext = useCallback((productionContext: ProductionVariables) => {
    const id = selectedIdRef.current;
    if (!id) return;
    setNodes((items) => items.map((node) => isWorkflowGroup(node) && node.id === id ? { ...node, data: { ...node.data, productionContext } } : node));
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
    const config = defaultConfig(item.nodeType, generationDefaults);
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
    const paste = (event: ClipboardEvent) => {
      if (readOnly || (event.target instanceof Element && event.target.closest('input,textarea,select,[role="combobox"],[contenteditable="true"]'))) return;
      const files = mediaFilesFromClipboard(event.clipboardData);
      if (files.length) {
        event.preventDefault();
        const element = wrapperRef.current;
        if (!element) return;
        const rect = element.getBoundingClientRect();
        const pointer = lastCanvasPointerRef.current;
        const screenPoint = pointer && pointer.x >= rect.left && pointer.x <= rect.right && pointer.y >= rect.top && pointer.y <= rect.bottom
          ? pointer
          : { x: rect.left + rect.width * 0.5, y: rect.top + rect.height * 0.4 };
        void uploadAndPlaceAssets(files, screenToFlowPosition(screenPoint));
        return;
      }
      if (clipboardRef.current?.nodes.length) {
        event.preventDefault();
        pasteSelection();
      }
    };
    window.addEventListener('paste', paste);
    return () => window.removeEventListener('paste', paste);
  }, [pasteSelection, readOnly, screenToFlowPosition, uploadAndPlaceAssets]);

  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if (event.target instanceof Element && event.target.closest('input,textarea,select,[role="combobox"],[contenteditable="true"]')) return;
      const command = event.metaKey || event.ctrlKey;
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
      else if (command && event.key.toLowerCase() === 'c') { event.preventDefault(); copySelection(); }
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
  }, [copySelection, deleteEdges, deleteNode, duplicateNode, fitView, groupSelected, readOnly, runSelected, selectedEdgeIds.length, selectedGroup, ungroup, zoom, zoomTo]);

  const onConnect = useCallback((connection: Connection) => {
    if (!readOnly) setEdges((items) => addEdge({ ...connection, animated: false }, items));
  }, [readOnly, setEdges]);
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
  const contextRunDisabledReason = contextNode && isWorkflowNode(contextNode) ? productionRunDisabledReason(contextNode.data.nodeType, contextNode.data.config) : '';
  const contextEdge = edges.find((edge) => edge.id === context?.edgeId);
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
    <div className={`workflow-layout ${readOnly ? 'agent-locked' : ''}`}>
      <div className="palette-slot"><NodePalette {...(paletteHeader ? { header: paletteHeader } : {})} readOnly={readOnly} onAdd={addNodeFromPalette} onAddAsset={addAssetNode} assets={assets} folders={assetFolders ?? []} outlineNodes={outlineNodes} outlineGroups={outlineGroups} selectedId={selectedId} onSelectOutline={selectOutlineNode} /></div>
      <div
        className={`flow-stage ${canvasDropActive ? 'drop-active' : ''}`}
        ref={wrapperRef}
        onClick={() => setContext(null)}
        onPointerMove={(event) => { lastCanvasPointerRef.current = { x: event.clientX, y: event.clientY }; }}
        onDragEnter={(event) => { if (readOnly) return; event.preventDefault(); dragDepthRef.current += 1; setCanvasDropActive(true); }}
        onDragOver={(event) => { if (readOnly) return; event.preventDefault(); event.dataTransfer.dropEffect = 'copy'; }}
        onDragLeave={() => { dragDepthRef.current = Math.max(0, dragDepthRef.current - 1); if (!dragDepthRef.current) setCanvasDropActive(false); }}
        onDrop={(event) => { if (!readOnly) void handleCanvasDrop(event); }}
      >
        <ReactFlow<CanvasFlowNode | ProductionPlanningNode, Edge>
          nodes={flowNodes}
          edges={flowEdges}
          nodeTypes={nodeTypes}
          defaultViewport={initialGraph.viewport}
          onMoveEnd={(_, viewport) => setCanvasViewport(viewport)}
          onNodesChange={changes => onNodesChange(changes.filter(change => change.type !== 'add' && !('id' in change && change.id.startsWith(productionPlanningPrefix))) as NodeChange<CanvasFlowNode>[])}
          onEdgesChange={onEdgesChange}
          onConnect={onConnect}
          onNodeClick={(_, node) => { if (node.type === 'productionPlanning') setScriptOpen(true); else setSelectedId(node.id); }}
          onEdgeClick={(_, edge) => {
            setSelectedId(null);
            setSelectedIds([]);
            setEdges((items) => items.map((item) => ({ ...item, selected: item.id === edge.id })));
          }}
          onPaneClick={() => { setSelectedId(null); setSelectedIds([]); setEdges((items) => items.map((item) => item.selected ? { ...item, selected: false } : item)); }}
          onNodeContextMenu={(event, node) => { if (node.type === 'productionPlanning') event.preventDefault(); else openContext(event, node); }}
          onEdgeContextMenu={(event, edge) => openContext(event, null, edge)}
          onPaneContextMenu={(event) => openContext(event)}
          onSelectionChange={({ nodes: selected, edges: selectedEdges }) => handleSelectionChange({ nodes: selected.filter((node): node is CanvasFlowNode => node.type !== 'productionPlanning'), edges: selectedEdges })}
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
          fitView={flowNodes.length > 0}
          fitViewOptions={{ nodes: flowNodes.map(node => ({ id: node.id })), padding: 0.18, maxZoom: 1.2 }}
          defaultEdgeOptions={defaultEdgeOptions}
        >
          <Background gap={18} size={1} color="var(--border)" />
          <MiniMap nodeColor={(node) => node.type === 'group' ? 'rgba(72, 169, 131, .13)' : 'var(--surface)'} nodeStrokeColor="var(--muted)" maskColor="color-mix(in oklch, var(--bg) 68%, transparent)" />
        </ReactFlow>
        {productionSummary && <div className="canvas-production-status" aria-label="MV 制作进度" role="status">
          <strong>{productionActivity || '制作进度'}</strong><span>分镜 {productionSummary.writtenSegments}/{productionSummary.plannedSegments}</span>
          <select aria-label="定位视频节点" value="" disabled={!productionVideos.length} onChange={event => { if (event.target.value) selectOutlineNode(event.target.value); }}>
            <option value="">视频节点 {productionVideos.length}/{productionSummary.plannedSegments}</option>
            {productionVideos.map(node => <option key={node.id} value={node.id}>{node.data.name} · {videoReadinessLabel(node)}</option>)}
          </select>
          {characterReferences.length > 0 && <select aria-label="定位人物与造型" value="" onChange={event => { if (event.target.value) selectOutlineNode(event.target.value); }}>
            <option value="">人物与造型 {characterReferences.length}</option>
            {characterReferences.map(node => <option key={node.id} value={node.id}>{node.data.name} · {node.data.nodeType === 'asset.reference' ? '已复用' : node.data.runtime?.artifacts.some(artifact => artifact.kind === 'IMAGE') ? '已生成' : '待生成'}</option>)}
          </select>}
          <span>已生成 {producedVideos}</span><span>审片 {reviewedVideos}/{productionSummary.plannedSegments}</span>
          <button type="button" onClick={() => fitView({ nodes: planningNodes.map(node => ({ id: node.id })), padding: .4, maxZoom: 1, duration: 220 })}>MV 剧本</button>
          <button type="button" onClick={() => fitView({ nodes: productionMedia.map(node => ({ id: node.id })), padding: .2, maxZoom: 1, duration: 220 })} disabled={!productionMedia.length}>资产图与视频</button>
        </div>}
        <div className="canvas-topbar">
          <div className="tool-group canvas-organize-tools">
            <button onClick={autoLayout} disabled={readOnly || !contentNodes.length} title="自动整理节点"><LayoutTemplate size={14} />自动整理</button>
            <button onClick={groupSelected} disabled={readOnly || groupableSelected.length < 2} title="选择至少两个节点后打组"><Group size={14} />打组</button>
            {selectedGroup && <button onClick={() => ungroup()} disabled={readOnly} title="解散当前分组"><Ungroup size={14} />解组</button>}
            <button onClick={() => fitView({ padding: 0.18, maxZoom: 1.2, duration: 220 })}><Maximize2 size={14} />适应画布</button>
            <button onClick={() => setShortcutsOpen(true)}><Keyboard size={14} />快捷键</button>
          </div>
          <div className="tool-group"><button aria-label="缩小画布" onClick={() => zoomTo(clamp(zoom - .1, CANVAS_MIN_ZOOM, 2))}><Minus size={14} /></button><span>{Math.round(zoom * 100)}%</span><button aria-label="放大画布" onClick={() => zoomTo(clamp(zoom + .1, CANVAS_MIN_ZOOM, 2))}><Plus size={14} /></button></div>
        </div>
        <div className="canvas-quick"><button className={!panMode ? 'active' : ''} onClick={() => setPanMode(false)} title="选择工具"><MousePointer2 size={15} /></button><button className={panMode ? 'active' : ''} onClick={() => setPanMode(true)} title="平移工具"><Hand size={15} /></button><button aria-label="放大画布" onClick={() => zoomTo(clamp(zoom + .1, CANVAS_MIN_ZOOM, 2))}><Plus size={15} /></button><button aria-label="缩小画布" onClick={() => zoomTo(clamp(zoom - .1, CANVAS_MIN_ZOOM, 2))}><Minus size={15} /></button><button onClick={() => zoomTo(1)}><RotateCcw size={15} /></button><button onClick={() => fitView({ padding: .18, maxZoom: 1.2, duration: 220 })}><Crosshair size={15} /></button></div>
        {dropUploading && <div className="canvas-upload-status" role="status" aria-live="polite"><LoaderCircle className="spin" size={13} /><span>{dropUploadProgress?.phase === 'verifying' ? '正在校验素材' : '正在导入素材'}</span><strong>{dropUploadProgress?.percent ?? 0}%</strong></div>}
      </div>
      <aside className="canvas-side-panel">
        <nav className="canvas-side-tabs"><button className={rightTab === 'node' ? 'active' : ''} onClick={() => setRightTab('node')}>配置</button><button className={rightTab === 'agent' ? 'active' : ''} disabled={!agentPanel} onClick={() => setRightTab('agent')}>Agent</button></nav>
        <div className="canvas-side-content" hidden={rightTab !== 'node'} inert={rightTab !== 'node'}>{selectedGroup
          ? <GroupInspector group={selectedGroup} projectContext={projectProductionContext} sceneContext={sceneProductionContext} readOnly={readOnly} onChange={updateSelectedGroupContext} onUngroup={() => ungroup(selectedGroup.id)} />
          : <NodeInspector {...(onReview ? { onReview } : {})} readOnly={readOnly} node={selectedRuntimeNode} upstream={upstream} directUpstream={directUpstream} replacementCandidates={replacementCandidates} assets={assets} skills={skills ?? emptySkills} comfyUiConfigs={comfyUiConfigs ?? emptyComfyUiConfigs} autoDlConfig={autoDlConfig} textProviderConfigs={textProviderConfigs ?? emptyTextProviderConfigs} imageProviderConfigs={imageProviderConfigs ?? emptyImageProviderConfigs} referenceRoles={selectedReferenceRoles} onChangeReferenceRole={updateSelectedReferenceRole} onChange={updateSelected} onRun={runInspectorNode} {...(onOptimizeVideoPrompt ? { onOptimizeVideoPrompt } : {})} onDuplicate={duplicateInspectorNode} onRemoveFromGroup={removeInspectorNodeFromGroup} onDelete={deleteInspectorNode} onChooseAssets={openInspectorAssetPicker} onHighlight={highlightReference} onReplaceReference={replaceReference} onRenameAsset={onRenameAsset} projectContext={projectProductionContext} sceneContext={sceneProductionContext} {...(selectedNodeGroup?.data.productionContext ? { groupContext: selectedNodeGroup.data.productionContext } : {})} {...(selectedCompiledProduction ? { compiledProduction: selectedCompiledProduction } : {})} {...(onClearAssetImageAnalysis ? { onClearAssetImageAnalysis } : {})} />}</div>
        <div className="canvas-side-content" hidden={rightTab !== 'agent'}>{agentPanel}</div>
      </aside>
      {scriptOpen && productionSessionId && <ProductionShotLibrary sessionId={productionSessionId} reviewVerdicts={{}} onClose={() => setScriptOpen(false)} />}
      {!readOnly && context && <div className="context-menu" style={{ left: context.x, top: context.y }} onClick={(event) => event.stopPropagation()}>{contextEdge ? <><span>连线操作</span><button onClick={() => contextAction('delete-edge')}>删除连线 <kbd>Delete</kbd></button></> : contextNode && isWorkflowGroup(contextNode) ? <><span>分组操作</span><button onClick={() => { ungroup(contextNode.id); setContext(null); }}>解组 <kbd>⇧⌘G</kbd></button></> : contextNode && isWorkflowNode(contextNode) ? <><span>节点操作</span><button disabled={Boolean(contextRunDisabledReason)} title={contextRunDisabledReason || undefined} onClick={() => contextAction('run')}>运行当前节点 <kbd>⌘↵</kbd></button><button disabled={Boolean(contextRunDisabledReason)} title={contextRunDisabledReason || undefined} onClick={() => contextAction('through')}>运行到此节点 <kbd>⇧⌘↵</kbd></button><hr /><button onClick={() => contextAction('duplicate')}>复制节点 <kbd>⌘D</kbd></button>{contextNode.parentId && <button onClick={() => contextAction('remove-from-group')}>移出分组</button>}<button onClick={() => contextAction('delete')}>删除节点 <kbd>Delete</kbd></button></> : <><span>画布操作</span><button onClick={() => contextAction('add-text')}>添加文本输入</button><button onClick={() => contextAction('add-media')}>添加参考素材</button><hr /><button onClick={autoLayout}>自动整理</button><button onClick={() => contextAction('fit')}>适应画布 <kbd>F</kbd></button></>}</div>}
      {pendingRun && <div className="modal-backdrop" role="presentation"><div className="modal confirm-dialog rerun-confirm" role="dialog" aria-modal="true" aria-labelledby="rerun-confirm-title"><div className="rerun-mark"><RotateCcw size={18} /></div><h2 id="rerun-confirm-title">重新运行“{pendingRun.nodeName}”？</h2><p>该节点当前已有产物。继续后，画布中展示的当前结果会被新结果替换；历史运行记录和素材库文件仍会保留。</p><footer><button className="button secondary" onClick={() => setPendingRun(null)}>取消</button><button className="button primary" onClick={() => { const request = pendingRun; setPendingRun(null); requestNodeRun(request.mode, request.nodeId, true); }}>覆盖并运行</button></footer></div></div>}
      {shortcutsOpen && <div className="modal-backdrop"><div className="modal"><header><div><h2>画布快捷键</h2><p>键盘操作不会改变节点内容。</p></div><button className="icon-button" onClick={() => setShortcutsOpen(false)}>×</button></header><div className="shortcut-grid">{[['运行节点','Ctrl/⌘ Enter'],['运行到此','⇧ Ctrl/⌘ Enter'],['复制','Ctrl/⌘ C'],['粘贴','Ctrl/⌘ V'],['快速创建副本','Ctrl/⌘ D'],['打组','Ctrl/⌘ G'],['解组','⇧ Ctrl/⌘ G'],['选择／平移','V / H'],['适应画布','F'],['指针缩放','滚轮']].map(([label, key]) => <div key={label}><span>{label}</span><kbd>{key}</kbd></div>)}</div></div></div>}
      <AssetPicker key={`${assetPickerOpen}-${selectedId}`} open={assetPickerOpen} assets={assets} folders={assetFolders ?? []} initialIds={(selectedNode?.data.assets || []).slice(0, 1)} onImport={onUpload} onCancel={() => setAssetPickerOpen(false)} onConfirm={chooseAsset} {...(selectedNode?.data.previewAsset ? { allowedKinds: [selectedNode.data.previewAsset.kind] } : {})} />
    </div>
  );
}
