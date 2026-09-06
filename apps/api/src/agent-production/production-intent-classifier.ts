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
  CONTINUITY_DESIGNER: 'continuity-designer.v2',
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
    // Review intent must name media within the same clause. Otherwise an
    // ordinary continuation such as “成片保留原曲；检查旧稿” becomes MEDIA_QC.
    const mediaReview = prompt.split(/[，,。；;！？!?\n]/u).some(clause =>
      /(?:(?:质检|检查|审片|验片|\breview\b).{0,24}(?:成片|生成结果|实际(?:图片|视频)|\b(?:render|video|image)\b)|(?:成片|生成结果|实际(?:图片|视频)).{0,24}(?:质检|检查|审片|验片|\breview\b)|\bmedia\s*(?:qc|review)\b)/iu.test(clause));
    const primaryRequest = prompt.split(/[。\n]/u)[0] ?? prompt;
    const primaryReview = /^(?:请|帮我|麻烦)?(?:质检|检查|审片|验片|审查|review)/iu.test(primaryRequest.trim());
    const fullProduction = !primaryReview && /(?:完整(?:制作|生成|合成)(?!的)|制作并交付).{0,40}(?:MV|音乐视频|视频|短剧|成片)|(?:制作|创作).{0,24}(?:MV|音乐视频|短剧).{0,24}(?:生成|交付|导出)/iu.test(primaryRequest);
    if (mediaReview && !fullProduction) {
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
          ...(input.workflowKind === 'music-video' ? ['MUSIC_VIDEO_WORKFLOW'] : []),
          ...(multiShot ? ['MULTIPLE_SHOTS_REQUIRED'] : []),
          ...(input.referencedNodeIds.length ? ['REFERENCED_MEDIA_PRESENT'] : []),
        ],
        assignments: [
          createAssignment('STORY_EDITOR', true, ['STORY_CREATION_REQUESTED']),
          createAssignment('EDITOR', true, ['GLOBAL_RHYTHM_REQUIRED']),
          createAssignment('CONTINUITY_DESIGNER', true, ['PRODUCTION_CONTINUITY_REQUIRED']),
          createAssignment('CINEMATOGRAPHER', true, ['SHOT_DESIGN_REQUIRED']),
          createAssignment('PROMPT_AUTHOR', true, ['GENERATION_PROMPTS_REQUIRED']),
          createAssignment('CRITIC', true, ['INDEPENDENT_PREFLIGHT_REQUIRED']),
        ],
      });
    }

    if (multiShot) {
      const needsStoryStructuring = input.workflowKind === 'music-video' || /(?:剧本|故事|剧情|短剧|情节|叙事|script|story|narrative)/iu.test(prompt);
      return roleAssignmentPlanSchema.parse({
        profile: 'MULTI_SHOT',
        reasonCodes: [
          input.workflowKind === 'music-video' ? 'MUSIC_VIDEO_WORKFLOW' : 'MULTIPLE_SHOTS_REQUIRED',
          ...(targetDurationMs !== null ? ['TARGET_DURATION_REQUIRES_EDIT_PLAN'] : []),
          ...(input.referencedNodeIds.length ? ['REFERENCED_MEDIA_PRESENT'] : []),
        ],
        assignments: [
          ...(needsStoryStructuring ? [createAssignment('STORY_EDITOR', true, ['STORY_STRUCTURE_PRESENT'])] : []),
          createAssignment('EDITOR', true, ['GLOBAL_RHYTHM_REQUIRED']),
          createAssignment('CONTINUITY_DESIGNER', true, ['CROSS_SHOT_CONTINUITY_REQUIRED']),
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
    const explicit = this.explicitTargetDurationMs(prompt);
    if (explicit !== null) return explicit;
    // A provider range describes an individual clip, not the duration of the film.
    const normalized = prompt.normalize('NFKC').replace(/\d+(?:\.\d+)?\s*[–—~～至到-]\s*\d+(?:\.\d+)?\s*(?:秒|seconds?|s\b)/giu, '');
    for (const match of normalized.matchAll(/(\d+(?:\.\d+)?)\s*(分钟|分|min(?:ute)?s?\b|秒|s(?:ec(?:ond)?)?s?\b)/giu)) {
      const before = normalized.slice(0, match.index).split(/[，,。；;！!？?\n]/u).at(-1) ?? '';
      const after = normalized.slice(match.index + match[0].length).split(/[，,。；;！!？?\n]/u)[0] ?? '';
      // Per-shot/provider limits are not an exact whole-film target. In
      // particular, "每段至少5秒" must not constrain a full-song MV to 5s.
      const clipScope = /(?:每|各|单)(?:个|条|一)?[^，,。；;！!？?\n]{0,30}(?:段|镜|片|槽位|视频|生成)|(?:每段|单段)|\b(?:each|every|per|individual)\s+(?:(?:generated|video|edit)\s+)?(?:clip|shot|segment|slot)\b/iu;
      // A replacement candidate or numbered shot has a local duration. Keep
      // existing whole-film plans intact when a user repairs just one take.
      const numberedShot = /(?:第\s*\d+\s*镜|镜头\s*\d+|\bshot\s*#?\s*\d+\b)/iu;
      const candidateDuration = /^\s*(?:的)?(?:新|额外|追加|修订)?(?:的)?候选|^\s*(?:long\s+)?(?:new\s+)?(?:candidate|take|variation)\b/iu;
      const wholeFilmDuration = /^\s*(?:的)?(?:完整|整部|整支|全长)?(?:MV\b|音乐视频|影片|电影|短片)|^\s*(?:long\s+)?(?:(?:complete|full(?:[- ]length)?)\s+)?(?:music\s+video|film|movie)\b/iu;
      const lowerOrUpperBound = /(?:至少|最低|最少|最多|最长|最短|不低于|不短于|不少于|不超过|上限|下限|\b(?:at\s+least|at\s+most|minimum|maximum|min|max)\b)\s*$/iu;
      if (clipScope.test(before) || (numberedShot.test(before) && !wholeFilmDuration.test(after)) || candidateDuration.test(after) || lowerOrUpperBound.test(before)
        || /^\s*(?:\/\s*|(?:long\s+)?(?:per|for\s+each)\s+)(?:clip|shot|segment|slot)\b/iu.test(after)
        || /^\s*(?:每段|每镜|起(?:步)?(?:[，,。；;！!？?\n]|$)|以上|以下)/u.test(after)) continue;
      return Math.round(Number(match[1]) * (/^(?:分钟|分|min)/iu.test(match[2]!) ? 60_000 : 1_000));
    }
    return null;
  }

  explicitTargetDurationMs(prompt: string): number | null {
    const matches = [...prompt.normalize('NFKC').matchAll(/(?:总时长|全片时长|母版(?:时长)?|原曲(?:时长)?|整曲(?:时长)?|实测|核实)(?:\s|[:：=]|已|确认|实测|核实|测得|为|是|约|共)*(\d+(?:\.\d+)?)\s*(毫秒|ms|分钟|minutes?|秒|seconds?)/giu)];
    const match = matches.at(-1);
    if (!match) return null;
    const factor = /^(?:毫秒|ms)$/iu.test(match[2]!) ? 1 : /^(?:分钟|minutes?)$/iu.test(match[2]!) ? 60_000 : 1_000;
    const duration = Math.round(Number(match[1]) * factor);
    return duration >= 5_000 && duration <= 3_600_000 ? duration : null;
  }

  private isDirectEdit(prompt: string, input: ProductionIntentInput): boolean {
    // Negative mentions of scripts/generation must not turn reference-only setup
    // into a production job, including when the canvas is still empty.
    const referenceSetupOnly = /(?:只|仅)(?:整理|添加|放置|导入|摆放).{0,24}(?:素材|参考节点)/u.test(prompt)
      && /(?:不|不要)(?:创建|运行|调用|生成|制作).{0,16}(?:生成节点|生成服务|图片|视频|剧本|分镜)/u.test(prompt);
    if (referenceSetupOnly) return true;
    const strongEditVerb = /(?:改名|重命名|移动|删除|移除|连线|断开|rename|move|delete|remove|connect|disconnect)/iu.test(prompt);
    const editVerb = strongEditVerb || /(?:调整|修改|替换|设置|改成|change|update|set)/iu.test(prompt);
    const existingTarget = input.referencedNodeIds.length > 0
      || (input.existingNodeTypes?.length ?? 0) > 0
      || /(?:这个|该|现有|已有|当前).{0,8}(?:节点|画布|参数|提示词)|existing\s+(?:node|canvas|prompt)/iu.test(prompt);
    const productionExpansion = /(?:新增|生成|制作|创作|分镜|镜头|短剧|MV|音乐视频|故事|剧本|generate|create|story|script|shot)/iu.test(prompt);
    return editVerb && existingTarget && (strongEditVerb || !productionExpansion);
  }
}
