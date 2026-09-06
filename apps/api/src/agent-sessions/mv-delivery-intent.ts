/** Ordinary "make an MV" requests also require delivery. The old full/complete
 * keyword gate let them finish at a canvas-only milestone. */
export function requestsMvDelivery(prompt: string): boolean {
  if (/(?:只(?:需要|要|做|完成|制作|生成)?|仅(?:需要|要)?)[^，,。；;\n]{0,16}(?:规划|剧本|分镜|提示词|节点|画布)|(?:不要|无需|不必).{0,6}(?:生成|合成|导出)(?:视频|成片|MV|音乐视频|[，,。；;\n]|$)|(?:不要|无需|不必)成片/iu.test(prompt)) return false;
  return /(?:做|制作|生成|完成|交付|合成|导出).{0,40}(?:MV|音乐视频|成片)|(?:MV|音乐视频).{0,20}(?:制作|生成|成片|导出|交付)|full\s*(?:mv|music\s*video)/iu.test(prompt);
}
