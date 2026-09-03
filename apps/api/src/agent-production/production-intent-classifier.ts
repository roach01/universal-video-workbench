import { Injectable } from '@nestjs/common';
import {
  roleAssignmentPlanSchema,
  type ProductionArtifactKind,
  type ProductionRole,
  type RoleAssignmentPlan,
} from '@uvb/contracts';

export interface ProductionIntentInput {
  prompt: string;
  workflowKind: 'general' | 'story-video' | 'music-video';
  referencedNodeIds: string[];
  existingNodeTypes?: string[];
  targetDurationMs?: number | null;
}

const PROFILE_VERSION: Record<Exclude<ProductionRole, 'DIRECTOR'>, string> = {
  STORY_EDITOR: 'story-editor.v1',
  CONTINUITY_DESIGNER: 'continuity-designer.v1',
  CINEMATOGRAPHER: 'cinematographer.v2',
  EDITOR: 'editor-rhythm.v1',
  PROMPT_AUTHOR: 'prompt-author.v2',
  CRITIC: 'independent-critic.v1',
  MEDIA_QC: 'media-qc.v1',
};

const OUTPUT_KIND: Record<Exclude<ProductionRole, 'DIRECTOR'>, ProductionArtifactKind | null> = {
  STORY_EDITOR: 'STORY',
  CONTINUITY_DESIGNER: 'ASSET_BIBLE',
  CINEMATOGRAPHER: 'SHOT_PLAN',
  EDITOR: 'EDIT_PLAN',
  PROMPT_AUTHOR: 'PROMPT_PACKAGE',
  CRITIC: null,
  MEDIA_QC: null,
};

const createAssignment = (
  role: Exclude<ProductionRole, 'DIRECTOR'>,
  required: boolean,
  reasonCodes: string[],
) => ({
  id: `route-${role.toLocaleLowerCase().replaceAll('_', '-')}`,
  role,
  required,
  reasonCodes,
  inputArtifactIds: [],
  outputKind: OUTPUT_KIND[role],
  profileVersion: PROFILE_VERSION[role],
});

/**
 * Deliberately deterministic. Creative ambiguity belongs to the Director, while
 * deciding which contracts and gates are required must remain reproducible.
 */
@Injectable()
export class ProductionIntentClassifier {
  classify(input: ProductionIntentInput): RoleAssignmentPlan {
    const prompt = input.prompt.normalize('NFKC');
    const targetDurationMs = input.targetDurationMs ?? this.targetDurationMs(prompt);
    const mediaReview = /(?:(?:质检|检查|审片|验片|review).{0,24}(?:成片|生成结果|实际(?:图片|视频)|render|video|image)|(?:成片|生成结果|实际(?:图片|视频)).{0,24}(?:质检|检查|审片|验片|review)|media\s*(?:qc|review))/iu.test(prompt);
    if (mediaReview) {
      return roleAssignmentPlanSchema.parse({
        profile: 'MEDIA_REVIEW',
        reasonCodes: ['GENERATED_MEDIA_REVIEW_REQUESTED'],
        assignments: [createAssignment('MEDIA_QC', true, ['GENERATED_MEDIA_REVIEW_REQUESTED'])],
      });
    }

    const directEdit = this.isDirectEdit(prompt, input);
    if (directEdit) {
      return roleAssignmentPlanSchema.parse({
        profile: 'DIRECT_EDIT',
        reasonCodes: ['SCOPED_EXISTING_CANVAS_EDIT'],
        assignments: [],
      });
    }

    const storyCreation = /(?:创作|编写|写|构思|设计|生成|改写|重写|续写).{0,12}(?:故事|剧情|剧本|短剧|情节)|(?:从|根据).{0,18}(?:创意|想法|主题).{0,12}(?:做|制作|生成)|story\s*(?:creation|to\s*production)|write\s+(?:a\s+)?(?:story|script)/iu.test(prompt);
    const productionVideo = input.workflowKind !== 'general'
      || /(?:分镜|镜头|关键帧|生视频|生成.{0,12}视频|视频制作|video\s*(?:generation|production)|shot\s*plan)/iu.test(prompt);
    const explicitMultipleShots = /(?:多镜头|多镜|逐镜|分镜|镜头组|至少\s*[二两2-9]\s*镜|[2-9]\s*(?:个|支)?\s*镜头|\b[2-9]\+?\s*shots?\b|multiple\s*shots?)/iu.test(prompt);
    const multiShot = input.workflowKind !== 'general'
      || explicitMultipleShots
      || (targetDurationMs !== null && targetDurationMs > 15_000);

    if (storyCreation && productionVideo) {
      return roleAssignmentPlanSchema.parse({
        profile: 'STORY_TO_PRODUCTION',
        reasonCodes: [
          'STORY_CREATION_REQUESTED',
          ...(multiShot ? ['MULTIPLE_SHOTS_REQUIRED'] : []),
          ...(input.referencedNodeIds.length ? ['REFERENCED_MEDIA_PRESENT'] : []),
        ],
        assignments: [
          createAssignment('STORY_EDITOR', true, ['STORY_CREATION_REQUESTED']),
          createAssignment('CONTINUITY_DESIGNER', true, ['PRODUCTION_CONTINUITY_REQUIRED']),
          createAssignment('EDITOR', true, ['GLOBAL_RHYTHM_REQUIRED']),
          createAssignment('CINEMATOGRAPHER', true, ['SHOT_DESIGN_REQUIRED']),
          createAssignment('PROMPT_AUTHOR', true, ['GENERATION_PROMPTS_REQUIRED']),
          createAssignment('CRITIC', true, ['INDEPENDENT_PREFLIGHT_REQUIRED']),
        ],
      });
    }

    if (multiShot) {
      const needsStoryStructuring = /(?:剧本|故事|剧情|短剧|情节|叙事|script|story|narrative)/iu.test(prompt);
      return roleAssignmentPlanSchema.parse({
        profile: 'MULTI_SHOT',
        reasonCodes: [
          input.workflowKind === 'music-video' ? 'MUSIC_VIDEO_WORKFLOW' : 'MULTIPLE_SHOTS_REQUIRED',
          ...(targetDurationMs !== null ? ['TARGET_DURATION_REQUIRES_EDIT_PLAN'] : []),
          ...(input.referencedNodeIds.length ? ['REFERENCED_MEDIA_PRESENT'] : []),
        ],
        assignments: [
          ...(needsStoryStructuring ? [createAssignment('STORY_EDITOR', true, ['STORY_STRUCTURE_PRESENT'])] : []),
          createAssignment('CONTINUITY_DESIGNER', true, ['CROSS_SHOT_CONTINUITY_REQUIRED']),
          createAssignment('EDITOR', true, ['GLOBAL_RHYTHM_REQUIRED']),
          createAssignment('CINEMATOGRAPHER', true, ['MULTIPLE_SHOTS_REQUIRED']),
          createAssignment('PROMPT_AUTHOR', true, ['GENERATION_PROMPTS_REQUIRED']),
          createAssignment('CRITIC', true, ['INDEPENDENT_PREFLIGHT_REQUIRED']),
        ],
      });
    }

    if (productionVideo) {
      const continuityRequired = input.referencedNodeIds.length > 0
        || /(?:人物一致|角色一致|连续性|参考图|引用素材|服装|道具|场景锚点|continuity|reference\s+image)/iu.test(prompt);
      return roleAssignmentPlanSchema.parse({
        profile: 'SINGLE_SHOT',
        reasonCodes: ['SINGLE_GENERATION_SHOT'],
        assignments: [
          ...(continuityRequired ? [createAssignment('CONTINUITY_DESIGNER', true, ['REFERENCE_CONTINUITY_REQUIRED'])] : []),
          createAssignment('CINEMATOGRAPHER', true, ['SHOT_DESIGN_REQUIRED']),
          createAssignment('PROMPT_AUTHOR', true, ['GENERATION_PROMPTS_REQUIRED']),
          createAssignment('CRITIC', true, ['INDEPENDENT_PREFLIGHT_REQUIRED']),
        ],
      });
    }

    return roleAssignmentPlanSchema.parse({
      profile: 'DIRECT_EDIT',
      reasonCodes: ['NO_PRODUCTION_PIPELINE_REQUIRED'],
      assignments: [],
    });
  }

  targetDurationMs(prompt: string): number | null {
    const normalized = prompt.normalize('NFKC');
    const minuteMatch = normalized.match(/(?:约|大约|总共|总时长)?\s*(\d+(?:\.\d+)?)\s*(?:分钟|分|min(?:ute)?s?)/iu);
    if (minuteMatch) return Math.round(Number(minuteMatch[1]) * 60_000);
    const secondMatch = normalized.match(/(?:约|大约|总共|总时长)?\s*(\d+(?:\.\d+)?)\s*(?:秒|s(?:ec(?:ond)?)?s?\b)/iu);
    return secondMatch ? Math.round(Number(secondMatch[1]) * 1_000) : null;
  }

  private isDirectEdit(prompt: string, input: ProductionIntentInput): boolean {
    const strongEditVerb = /(?:改名|重命名|移动|删除|移除|连线|断开|rename|move|delete|remove|connect|disconnect)/iu.test(prompt);
    const editVerb = strongEditVerb || /(?:调整|修改|替换|设置|改成|change|update|set)/iu.test(prompt);
    const existingTarget = input.referencedNodeIds.length > 0
      || (input.existingNodeTypes?.length ?? 0) > 0
      || /(?:这个|该|现有|已有|当前).{0,8}(?:节点|画布|参数|提示词)|existing\s+(?:node|canvas|prompt)/iu.test(prompt);
    const productionExpansion = /(?:新增|生成|制作|创作|分镜|镜头|短剧|MV|音乐视频|故事|剧本|generate|create|story|script|shot)/iu.test(prompt);
    return editVerb && existingTarget && (strongEditVerb || !productionExpansion);
  }
}
