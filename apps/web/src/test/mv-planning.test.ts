import { describe, expect, it } from 'vitest';
import { canvasNodeSchema, type CanvasNode } from '@uvb/contracts';
import { mvPlanRatio, mvShotDescription } from '../lib/mv-planning';

function shot(id: string, duration: number, mode?: 'performance' | 'insert'): Extract<CanvasNode, { type: 'generate.video' }> {
  return canvasNodeSchema.parse({ id, name: id, type: 'generate.video', position: { x: 0, y: 0 }, config: {
    productionReadiness: { status: 'PLANNED', missing: [] },
    productionPlanning: { shotId: id, ...(mode ? { mode } : {}) },
    editMapping: { timelineStartMs: 0, timelineEndMs: duration, sourceStartMs: 0, sourceEndMs: duration },
  } }) as Extract<CanvasNode, { type: 'generate.video' }>;
}

describe('MV planning metadata', () => {
  it('does not count undefined shots or inserts as story time', () => {
    expect(mvPlanRatio([shot('defined', 8000, 'performance'), shot('insert', 10000, 'insert'), shot('unknown', 82000)]))
      .toBe('镜头分类（部分待定义） · 对口型 8% / 空镜 10% / 待定义 82%');
  });
  it('does not invent an era when only the mode was authored', () => {
    expect(mvShotDescription(shot('defined', 8000, 'performance'))).toBe('对口型 · 年代待确定');
  });
});
