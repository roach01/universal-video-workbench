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
    ['在空项目只整理四项已有基础素材，放为参考节点。不要复制旧项目的剧本、分镜，不创建生成节点，不运行图片或视频服务。', 'general', [], 'DIRECT_EDIT'],
    ['先整理已有素材，再制作完整 MV 并生成视频分镜', 'music-video', [], 'MULTI_SHOT'],
    ['生成一个 8 秒的产品视频镜头', 'general', [], 'SINGLE_SHOT'],
    ['用这张人物参考图生成一个 6 秒视频', 'general', ['asset-1'], 'SINGLE_SHOT'],
    ['做 3 个镜头的广告，每镜节奏不同', 'general', [], 'MULTI_SHOT'],
    ['制作 30 秒多镜头广告', 'general', [], 'MULTI_SHOT'],
    ['制作一支音乐视频，按节拍逐镜规划', 'music-video', [], 'MULTI_SHOT'],
    ['根据一个创意制作 30 秒短剧', 'story-video', [], 'STORY_TO_PRODUCTION'],
    ['写一个故事并生成视频分镜', 'story-video', [], 'STORY_TO_PRODUCTION'],
    ['检查已经生成的成片视频是否有连续性问题', 'general', [], 'MEDIA_REVIEW'],
    ['由主导演和专业智能体完整制作并交付《十一年》MV，包括剧本、分镜、生成视频、实际审片和最终原曲合成。不要把文字评审当作实际质量通过。', 'music-video', [], 'MULTI_SHOT'],
    ['检查已经完整制作的成片视频是否有连续性问题', 'general', [], 'MEDIA_REVIEW'],
    ['程序更新好了，继续制作。人物只跟原曲对嘴型，成片保留原曲；请检查并解除旧稿里等待程序修复的暂停，先把剩余规划和节点补齐。', 'music-video', [], 'MULTI_SHOT'],
    ['继续制作MV，成片用原曲。检查旧稿并补齐节点。', 'music-video', [], 'MULTI_SHOT'],
    ['继续制作MV，检查旧稿；成片用原曲。', 'music-video', [], 'MULTI_SHOT'],
    ['继续制作MV，检查旧稿，成片用原曲。', 'music-video', [], 'MULTI_SHOT'],
    ['先不要生成。请检查实际视频的连续性。', 'music-video', [], 'MEDIA_REVIEW'],
    ['Please review the video for continuity.', 'general', [], 'MEDIA_REVIEW'],
    ['Prepare the video preview.', 'music-video', [], 'MULTI_SHOT'],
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
    expect(classifier.targetDurationMs('每段5–15秒。此前实测217574ms，请核实母版。')).toBe(217_574);
    expect(classifier.targetDurationMs('每段5–15秒，母版已核实为217.574秒')).toBe(217_574);
    expect(classifier.targetDurationMs('每段5–15秒')).toBeNull();
    expect(classifier.targetDurationMs('总时长15秒。修改：总时长217.574秒')).toBe(217_574);
    expect(classifier.targetDurationMs('此前实测217574ms，请核实母版。已实测217574ms母版、每个生成及成片视频段至少5秒。')).toBe(217_574);
    expect(classifier.explicitTargetDurationMs('母版、每个生成及成片视频段至少5秒')).toBeNull();
  });
  it.each([
    '重新制作《十一年》MV，视频用MiniMax H3 768p，每段至少5秒',
    '制作整曲 MV，每个编辑槽位和独立生成至少5秒',
    '每段5秒，跟着原曲走',
    '一段视频最低5秒',
    '视频5秒起步',
    'Full-song MV. Each clip is 5 seconds',
    'Make the MV with 5 seconds per clip',
    'Every video segment needs at least 5 seconds',
  ])('does not turn a clip constraint into the total duration: %s', prompt => {
    expect(classifier.targetDurationMs(prompt)).toBeNull();
  });
  it('keeps a separate whole-film duration after ignoring per-clip instructions', () => {
    expect(classifier.targetDurationMs('每段至少5秒，制作一个90秒的MV')).toBe(90_000);
    expect(classifier.targetDurationMs('每段5秒，总时长217.574秒')).toBe(217_574);
  });
  it.each([
    '制作《哥只是个传说》的完整MV。保留21和其他成果，预算不变，只为22再生成一个7秒候选。',
    '只修第22镜，再生成一个7秒的新候选，其他成果保留。',
    '把镜头22改成7秒，保留其他镜头。',
    'Replace shot 22 with a 7 second video; keep the rest of the film.',
    'Generate another 7 second candidate for shot 22.',
  ])('does not replace a film duration with a shot revision duration: %s', prompt => {
    expect(classifier.targetDurationMs(prompt)).toBeNull();
  });
  it('preserves an explicit whole-film duration alongside a numbered shot repair', () => {
    expect(classifier.targetDurationMs('只为22再生成一个7秒候选。全片时长247.928秒，其他镜头保留。')).toBe(247_928);
    expect(classifier.targetDurationMs('全片时长247.928秒。把第22镜改成7秒。')).toBe(247_928);
    expect(classifier.targetDurationMs('做一个7.5秒镜头')).toBe(7_500);
    expect(classifier.targetDurationMs('以第22镜为开场制作一个90秒的完整MV。')).toBe(90_000);
    expect(classifier.targetDurationMs('Use shot 22 as the opening of a 90 second music video.')).toBe(90_000);
  });
});
