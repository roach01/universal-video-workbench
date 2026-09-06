import type { Node } from '@xyflow/react';
import type { CanvasNode, CanvasNodeNameMode, CanvasNodeResultSnapshot, NodeRunDto, NodeRuntimeDto, ProductionVariables } from '@uvb/contracts';

export type AssetKind = 'image' | 'audio' | 'video';

export interface MediaAsset {
  id: string;
  kind: AssetKind;
  name: string;
  sourceType: 'UPLOAD' | 'GENERATED';
  folderId: string | null;
  meta: string;
  mimeType: string;
  size: string;
  url?: string;
  imageAnalysis?: { text: string; updatedAt: string } | null;
}

export type OutputKind = 'text' | 'json' | 'image' | 'audio' | 'video' | 'file' | 'media';

export interface NodeOutput {
  port: string;
  kind: OutputKind;
  file: string;
}

export type NodeRuntime = NodeRuntimeDto;

export interface ReferencePreview {
  id: string;
  name: string;
  kind: string;
  file?: string;
  text?: string;
  imageUrl?: string;
  imageKey?: string;
  status?: NodeRunDto['status'];
  mentionNames?: Record<string, string>;
}

export interface WorkflowNodeData extends Record<string, unknown> {
  name: string;
  nameMode?: CanvasNodeNameMode;
  resultSnapshot?: CanvasNodeResultSnapshot;
  selectedOutputAssetId?: string | undefined;
  mediaReview?: CanvasNode['mediaReview'];
  stableKey?: CanvasNode['stableKey'];
  productionSource?: CanvasNode['productionSource'];
  kind: string;
  glyph: string;
  summary: string;
  group?: string;
  assets?: string[];
  output?: NodeOutput;
  highlighted?: boolean;
  interactionLocked?: boolean;
  runLocked?: boolean;
  agentUpdated?: boolean;
  disabled?: boolean;
  productionContext?: ProductionVariables;
  status?: '就绪' | '运行中' | '完成' | '失败';
  runtime?: NodeRuntime;
  previewAsset?: MediaAsset;
  nodeType: CanvasNode['type'];
  config: Record<string, unknown>;
  mentionNames?: Record<string, string>;
  mentionSources?: Record<string, ReferencePreview>;
  onRename?: (nodeId: string, name: string) => void;
  onRun?: (nodeId: string) => void;
}

export type WorkflowNode = Node<WorkflowNodeData, 'workbench'>;

export interface WorkflowGroupData extends Record<string, unknown> {
  name: string;
  childCount: number;
  interactionLocked?: boolean;
  agentUpdated?: boolean;
  productionContext?: ProductionVariables;
  onRename?: (groupId: string, name: string) => void;
}

export type WorkflowGroupNode = Node<WorkflowGroupData, 'group'>;
export type CanvasFlowNode = WorkflowNode | WorkflowGroupNode;

export const isWorkflowGroup = (node: CanvasFlowNode): node is WorkflowGroupNode => node.type === 'group';
export const isWorkflowNode = (node: CanvasFlowNode): node is WorkflowNode => node.type === 'workbench';

export interface PaletteItem {
  name: string;
  kind: string;
  glyph: string;
  group?: string;
  nodeType: CanvasNode['type'];
}

export interface SkillOption {
  id: string;
  name: string;
  description?: string;
  enabled: boolean;
  readOnly?: boolean;
  versions: Array<{ id: string; version: string; sourceType?: 'ZIP' | 'GIT' | 'SYSTEM' }>;
}

export interface CanvasContextMenu {
  nodeId?: string;
  edgeId?: string;
  x: number;
  y: number;
}

export type ContextAction = 'run' | 'through' | 'duplicate' | 'remove-from-group' | 'delete' | 'delete-edge' | 'add-text' | 'add-media' | 'fit';
