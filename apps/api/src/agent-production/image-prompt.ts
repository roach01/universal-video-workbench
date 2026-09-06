import type { ImagePromptPackageV1 } from '@uvb/contracts';

/** Exact display form only; callers must compare bytes before omitting a copy. */
export function serializeImagePrompt(content: ImagePromptPackageV1): string {
  return [
    `用途：${content.purpose}`, `画面：${content.scene}`, `主体：${content.subjects}`,
    `细节：${content.details}`, `构图：${content.composition}`, `镜头：${content.camera}`,
    `光线：${content.lighting}`, `色彩：${content.color}`, `约束：${content.constraints.join('；')}。`,
  ].join('\n');
}
