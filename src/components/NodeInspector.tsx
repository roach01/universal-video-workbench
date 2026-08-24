import { Copy, Image, Trash2 } from 'lucide-react';
import type { MediaAsset, WorkflowNode, WorkflowNodeData } from '../types';
import MediaPreview from './MediaPreview';

function Mention({ node, onHighlight }: { node: WorkflowNode; onHighlight: (id: string) => void }) {
  const output = node.data.output;
  if (!output) return null;
  return <button className="mention" onClick={() => onHighlight(node.id)}>{output.kind === 'image' && <span className="mention-image"><Image size={13} /></span>}@{node.data.name}.{output.port}<small>{output.file}</small></button>;
}

interface NodeInspectorProps {
  node: WorkflowNode | null;
  upstream: WorkflowNode[];
  assets: MediaAsset[];
  onChange: (patch: Partial<WorkflowNodeData>) => void;
  onDuplicate: () => void;
  onDelete: () => void;
  onChooseAssets: () => void;
  onHighlight: (id: string) => void;
}

export default function NodeInspector({ node, upstream, assets, onChange, onDuplicate, onDelete, onChooseAssets, onHighlight }: NodeInspectorProps) {
  if (!node) return <aside className="node-inspector"><div className="panel-title"><strong>节点设置</strong></div><div className="empty-inspector">选择节点后进行配置</div></aside>;
  const isMedia = node.data.kind === 'MEDIA';
  const selectedAssets = (node.data.assets || []).map(id => assets.find(asset => asset.id === id)).filter((asset): asset is MediaAsset => Boolean(asset));
  return (
    <aside className="node-inspector" data-od-id="node-inspector">
      <div className="panel-title"><strong>节点设置</strong><span className="node-glyph">{node.data.glyph}</span></div>
      <div className="inspector-scroll"><div className="inspector-identity"><h2>{node.data.name}</h2><code>{node.data.kind} · {node.id}</code></div>
        <label className="switch-row"><span><strong>启用节点</strong><small>运行时执行此节点</small></span><input type="checkbox" checked={!node.data.disabled} onChange={event => onChange({ disabled: !event.target.checked })} /></label>
        <label className="field"><span>节点名称</span><input value={node.data.name} onChange={event => onChange({ name: event.target.value })} /></label>
        {isMedia ? <><div className="selected-assets">{selectedAssets.map(asset => <div key={asset.id}><MediaPreview asset={asset} compact /><code>{asset.name}</code></div>)}</div><button className="button secondary full" onClick={onChooseAssets}>从素材库选择</button></> : <><label className="field"><span>富文本提示词 · 输入 @ 引用</span><div className="rich-editor" contentEditable suppressContentEditableWarning>使用 {upstream.filter(item => item.data.output).slice(-3).map(item => <Mention key={item.id} node={item} onHighlight={onHighlight} />)} 生成连续镜头并保持人物一致。</div></label><div className="reference-list"><span>可用的上游引用</span>{upstream.map(item => <Mention key={item.id} node={item} onHighlight={onHighlight} />)}</div></>}
        <div className="inspector-actions"><button className="button secondary" onClick={onDuplicate}><Copy size={14} />复制节点</button><button className="button secondary" onClick={onDelete}><Trash2 size={14} />删除节点</button></div>
      </div>
    </aside>
  );
}
