import { describe, expect, it } from 'vitest';
import { requestsMvDelivery } from '../src/agent-sessions/mv-delivery-intent.js';

describe('MV delivery intent', () => {
  it.each(['做《十一年》MV', '用这些素材制作一个 MV', '完成音乐视频', '帮我生成一支MV', '导出成片', 'full music video', '制作MV，不要生成字幕'])('requires film delivery for %s', prompt => {
    expect(requestsMvDelivery(prompt)).toBe(true);
  });
  it.each(['只做MV分镜规划', '制作MV，但只要剧本', 'MV只生成节点', '规划MV，不要生成视频', '整理MV节点布局'])('respects planning or maintenance scope: %s', prompt => {
    expect(requestsMvDelivery(prompt)).toBe(false);
  });
});
