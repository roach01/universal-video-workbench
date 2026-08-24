import type { Node } from '@xyflow/react';

export type AssetKind = 'image' | 'sound';

export interface MediaAsset {
  id: string;
  kind: AssetKind;
  name: string;
  meta: string;
}

export type OutputKind = 'text' | 'json' | 'image' | 'sound' | 'video' | 'file' | 'media';

export interface NodeOutput {
  port: string;
  kind: OutputKind;
  file: string;
}

export interface WorkflowNodeData extends Record<string, unknown> {
  name: string;
  kind: string;
  glyph: string;
  summary: string;
  group?: string;
  assets?: string[];
  output?: NodeOutput;
  highlighted?: boolean;
  disabled?: boolean;
  status?: '就绪' | '运行中' | '完成' | '失败';
}

export type WorkflowNode = Node<WorkflowNodeData, 'workbench'>;

export interface PaletteItem {
  name: string;
  kind: string;
  glyph: string;
  group?: string;
}

export type ScreenId = 'overview' | 'workflow' | 'runs' | 'skills' | 'media';
export type NavItem = readonly [ScreenId, string];

export interface CanvasContextMenu {
  nodeId?: string;
  x: number;
  y: number;
}

export type ContextAction = 'run' | 'through' | 'duplicate' | 'toggle' | 'delete' | 'add-text' | 'add-media' | 'fit';
