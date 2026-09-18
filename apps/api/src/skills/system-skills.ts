import { H3_REFERENCE_GUIDE, H3_BASE_GUIDE } from './h3-official-guide.js';
import type { SkillDto } from '@uvb/contracts';
import { readFileSync } from 'node:fs';
import { parseSkillMarkdown } from './skill-parser.js';

export interface SystemSkillVersion {
  id: string;
  version: string;
  promptTemplate: string;
  resources: Record<string, string>;
}

export interface SystemSkillDefinition {
  id: string;
  name: string;
  description: string;
  capability: 'minimax-h3-prompt' | 'canvas-mv-production' | 'canvas-ai-drama';
  version: SystemSkillVersion;
}

export const MINIMAX_H3_SYSTEM_SKILL: SystemSkillDefinition = {
  id: 'system-skill-minimax-h3',
  name: 'h3-prompt-writing',
  description: 'MiniMax H3 内置提示词优化规则。由系统源码维护，始终可用且不可修改或停用。',
  capability: 'minimax-h3-prompt',
  version: {
    id: 'system-skill-minimax-h3-v1',
    version: '2.0.2',
    promptTemplate: [
      '把用户消息编译为可直接提交给 MiniMax H3 的视频提示词。',
      '只输出最终提示词正文，不输出标题、分析、确认语、模式名或 Markdown 代码围栏。',
      '保留系统给出的画布节点 token；token 只绑定画布素材，不能替代 MiniMax H3 的 Subject、Picture、Video、Audio 引用。',
      'Picture、Video、Audio 编号严格匹配系统清单中的工作流输入顺序，不受 token 在文字里的出现顺序影响。',
      '人物、服装、物件、场景和风格作为可复用 Subject，并明确写成 <Subject N> is ... derived from <Picture N>；首帧、尾帧和关键帧直接使用对应 Picture。',
      '每个 Subject 编号只定义一次，不同人物、场景和道具不得共用编号；全文使用相同编号指代同一实体。身份、服装和材质在定义与保留项中说明，动作段只补充当前镜头必需的姿态、位置和变化，不反复罗列整套外观或大量禁止事项。',
      '同一人物或道具的不同视角、开合状态可以用多张 Picture 共同定义一个 Subject，无需按图片数量拆分主体。每个画布 token 保留一次并紧接其媒体标签；同一行引用多张图时，各 token 分别紧邻对应的 Picture。',
      '多参考使用 subject_definitions、summary、retention_analysis、detailed_description、overall_soundscape、non_diegetic_music 六段结构。',
      '六段字段名、镜头、动作和物理反应使用清晰英文，对白保留原语言。',
      'detailed_description 是精确时间计划：先写 0 秒已经成立的地点、站位、朝向、手中物与动静状态，再用连续、不重叠的时间段覆盖系统指定时长，结束状态服从剪辑计划，不强制停顿。',
      '[Shot 1] 后直接描述开场；后续切镜使用 [Shot N] At MM:SS.mmm。动作时间使用本片段局部时间。源素材裁切、保留前几秒、可丢弃尾部等信息放在剪辑配置或规划节点，生成正文只描述画面和声音，不混入剪辑操作说明。',
      '按用户给出的镜头结构执行：短单动作可连续拍摄，多节拍互动可使用有动机的 H3 multi-shot 切镜；不得擅自补前史、建立镜头、蒙太奇、切空镜或其他地点转场。',
      '动作量与时长匹配：简单的抬手、转头、微笑不要拉伸成 10–15 秒微动作清单。规划时在服务允许范围内选择能容纳动作的时长；用户已固定时长时遵守，并用有目的的连续行动或环境变化支撑。长镜头或切镜由叙事需要决定，不为凑时长强加节拍、切镜或新剧情。',
      '静态 Picture 只约束身份、场景、物件或构图，不提供动作过程或运镜；只有 Video motion 引用可以作为时间运动参考。',
      '用户需求：{{input}}',
      '上游内容：{{upstream}}',
    ].join('\n'),
    resources: { 'references/ref-en.txt': H3_REFERENCE_GUIDE, 'references/base-en.txt': H3_BASE_GUIDE },
  },
};

const mvSkill = parseSkillMarkdown(readFileSync(new URL('../../skills/mv-production/SKILL.md', import.meta.url), 'utf8'), {
  'references/visual-anchors.md': readFileSync(new URL('../../skills/mv-production/references/visual-anchors.md', import.meta.url), 'utf8'),
});
export const MV_PRODUCTION_SYSTEM_SKILL: SystemSkillDefinition = {
  id: 'system-skill-mv-production', name: mvSkill.manifest.name, description: mvSkill.manifest.description,
  capability: 'canvas-mv-production',
  version: { id: 'system-skill-mv-production-v1', version: mvSkill.manifest.version, promptTemplate: mvSkill.promptTemplate, resources: mvSkill.resources },
};

const aiDramaSkill = parseSkillMarkdown(readFileSync(new URL('../../skills/ai-drama/SKILL.md', import.meta.url), 'utf8'),
  Object.fromEntries([
    'references/workbench-integration.md',
    'references/story-and-shots.md',
    'references/visual-assets.md',
    'references/staging-and-continuity.md',
    'references/camera-and-lighting.md',
    'references/action-and-worlds.md',
    'references/shot-prompts.md',
    'references/generation-and-review.md',
    'references/evidence.md',
    'assets/production-pack.md',
    'assets/prompt-pack.md',
  ].map(resource => [resource, readFileSync(new URL('../../skills/ai-drama/' + resource, import.meta.url), 'utf8')])),
);
export const AI_DRAMA_SYSTEM_SKILL: SystemSkillDefinition = {
  id: 'system-skill-ai-drama', name: aiDramaSkill.manifest.name, description: aiDramaSkill.manifest.description,
  capability: 'canvas-ai-drama',
  version: { id: 'system-skill-ai-drama-v1', version: aiDramaSkill.manifest.version, promptTemplate: aiDramaSkill.promptTemplate, resources: aiDramaSkill.resources },
};

export const ONEIRIC_SYSTEM_SKILLS: SystemSkillDefinition[] = [
  'tig-scene-engine', 'cinedance', 'tig-blocking-map', 'tig-acting-task',
].map((name): SystemSkillDefinition => {
  const resourcePaths = [
    'references/original/SKILL.md',
    ...(name === 'cinedance' ? [
      'references/original/references/blocking.md',
      'references/original/references/optics.md',
      'references/original/references/physics-lighting.md',
    ] : []),
  ];
  const parsed = parseSkillMarkdown(readFileSync(new URL(`../../skills/${name}/SKILL.md`, import.meta.url), 'utf8'),
    Object.fromEntries(resourcePaths.map(resource => [resource, readFileSync(new URL(`../../skills/${name}/${resource}`, import.meta.url), 'utf8')])),
  );
  return {
    id: `system-skill-${name}`, name: parsed.manifest.name, description: parsed.manifest.description,
    capability: 'canvas-ai-drama',
    version: { id: `system-skill-${name}-v1`, version: parsed.manifest.version, promptTemplate: parsed.promptTemplate, resources: parsed.resources },
  };
});

export const SYSTEM_SKILLS = [MINIMAX_H3_SYSTEM_SKILL, MV_PRODUCTION_SYSTEM_SKILL, AI_DRAMA_SYSTEM_SKILL, ...ONEIRIC_SYSTEM_SKILLS] as const;

export function systemSkillVersionById(versionId: string): (SystemSkillVersion & { skill: SystemSkillDefinition }) | undefined {
  const skill = SYSTEM_SKILLS.find((candidate) => candidate.version.id === versionId);
  return skill ? { ...skill.version, skill } : undefined;
}

export function isSystemSkillId(skillId: string): boolean {
  return SYSTEM_SKILLS.some((skill) => skill.id === skillId);
}

export function isSystemSkillName(name: string): boolean {
  const normalized = name.trim().toLowerCase();
  return SYSTEM_SKILLS.some((skill) => skill.name.toLowerCase() === normalized);
}

export function isMinimaxH3SkillName(name: string): boolean {
  return name.trim().toLowerCase() === MINIMAX_H3_SYSTEM_SKILL.name.toLowerCase();
}

export function systemSkillDtos(legacyVersions: Map<string, SkillDto['versions']> = new Map()): SkillDto[] {
  return SYSTEM_SKILLS.map((skill) => ({
    id: skill.id,
    name: skill.name,
    description: skill.description,
    enabled: true,
    readOnly: true,
    versions: [
      { id: skill.version.id, version: skill.version.version, sourceType: 'SYSTEM' },
      ...(legacyVersions.get(skill.name.toLowerCase()) ?? []),
    ],
  }));
}
