import { BookOpen, ChevronRight } from 'lucide-react';
import { memo } from 'react';
import type { NodeProps } from '@xyflow/react';
import type { ProductionPlanningNode } from '../lib/production-canvas';

export default memo(function ProductionPlanningNodeView({ data }: NodeProps<ProductionPlanningNode>) {
  const summary = data.summary;
  return <article className="production-planning-node production-script-node" aria-label="MV 剧本总节点">
    <header><BookOpen size={16} /><strong>MV 剧本</strong><small>{summary.durationMs ? `${Number((summary.durationMs / 1000).toFixed(3))} 秒` : '规划中'}</small></header>
    <dl><div><dt>视频段</dt><dd>{summary.plannedSegments || '待规划'}</dd></div><div><dt>分镜已写</dt><dd>{summary.writtenSegments}/{summary.plannedSegments}</dd></div><div><dt>视频提示词</dt><dd>{summary.videoPrompts}/{summary.plannedSegments}</dd></div></dl>
    <span className="production-script-duration">每段生成至少 {summary.minGenerationDurationMs / 1000} 秒 · 取用区间另行标注</span>
    <footer><span>{summary.imagePlans ? `图片稿 ${summary.imagePlans} 份${summary.staleSegments ? ` · ${summary.staleSegments} 段待复核` : ''}` : summary.staleSegments ? `${summary.staleSegments} 段待复核` : summary.documentCount ? '剧本、分镜与资产设计' : '等待智能体编写'}</span><button className="nodrag nopan" type="button" aria-label="展开 MV 剧本详情" onClick={event => { event.stopPropagation(); data.onOpen?.(); }}>展开详情<ChevronRight size={12} /></button></footer>
  </article>;
});
