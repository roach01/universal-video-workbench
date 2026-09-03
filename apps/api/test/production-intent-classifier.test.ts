import { describe, expect, it } from 'vitest';
import { ProductionIntentClassifier } from '../src/agent-production/production-intent-classifier.js';

const classifier = new ProductionIntentClassifier();
const classify = (prompt: string, workflowKind: 'general' | 'story-video' | 'music-video' = 'general', referencedNodeIds: string[] = []) => classifier.classify({
  prompt, workflowKind, referencedNodeIds, existingNodeTypes: referencedNodeIds.length ? ['generate.video'] : [],
});

describe('ProductionIntentClassifier', () => {
  it.each([
    ['把这个节点改名为成片', 'general', ['node-1'], 'DIRECT_EDIT'],
    ['移动当前节点到画布右侧', 'general', ['node-1'], 'DIRECT_EDIT'],
    ['生成一个 8 秒的产品视频镜头', 'general', [], 'SINGLE_SHOT'],
    ['用这张人物参考图生成一个 6 秒视频', 'general', ['asset-1'], 'SINGLE_SHOT'],
    ['做 3 个镜头的广告，每镜节奏不同', 'general', [], 'MULTI_SHOT'],
    ['制作 30 秒多镜头广告', 'general', [], 'MULTI_SHOT'],
    ['制作一支音乐视频，按节拍逐镜规划', 'music-video', [], 'MULTI_SHOT'],
    ['根据一个创意制作 30 秒短剧', 'story-video', [], 'STORY_TO_PRODUCTION'],
    ['写一个故事并生成视频分镜', 'story-video', [], 'STORY_TO_PRODUCTION'],
    ['检查已经生成的成片视频是否有连续性问题', 'general', [], 'MEDIA_REVIEW'],
  ] as const)('routes %s to %s', (prompt, workflowKind, referencedNodeIds, expected) => {
    expect(classify(prompt, workflowKind, [...referencedNodeIds]).profile).toBe(expected);
  });

  it('does not start the full team for a scoped direct edit', () => {
    expect(classify('把这个节点改名为主镜头', 'general', ['node-1']).assignments).toEqual([]);
  });

  it('uses the minimum single-shot team and adds continuity only for references', () => {
    expect(classify('生成一个 8 秒视频镜头').assignments.map((entry) => entry.role))
      .toEqual(['CINEMATOGRAPHER', 'PROMPT_AUTHOR', 'CRITIC']);
    expect(classify('用这张参考图生成一个 8 秒视频镜头', 'general', ['asset-1']).assignments.map((entry) => entry.role))
      .toEqual(['CONTINUITY_DESIGNER', 'CINEMATOGRAPHER', 'PROMPT_AUTHOR', 'CRITIC']);
  });

  it('establishes edit shot ids before cross-shot continuity', () => {
    expect(classify('根据一个创意制作 30 秒短剧', 'story-video').assignments.map((entry) => entry.role))
      .toEqual(['STORY_EDITOR', 'EDITOR', 'CONTINUITY_DESIGNER', 'CINEMATOGRAPHER', 'PROMPT_AUTHOR', 'CRITIC']);
  });

  it('parses integer millisecond targets without float accumulation', () => {
    expect(classifier.targetDurationMs('总时长 1.5 分钟')).toBe(90_000);
    expect(classifier.targetDurationMs('做一个 7.5 秒镜头')).toBe(7_500);
  });
});
