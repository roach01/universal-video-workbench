import type { SkillDto } from '@uvb/contracts';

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
  capability: 'minimax-h3-prompt';
  version: SystemSkillVersion;
}

export const MINIMAX_H3_SYSTEM_SKILL: SystemSkillDefinition = {
  id: 'system-skill-minimax-h3',
  name: 'h3-prompt-writing',
  description: 'MiniMax H3 内置提示词优化规则。由系统源码维护，始终可用且不可修改或停用。',
  capability: 'minimax-h3-prompt',
  version: {
    id: 'system-skill-minimax-h3-v1',
    version: '1.0.0',
    promptTemplate: [
      '把用户消息编译为可直接提交给 MiniMax H3 的视频提示词。',
      '只输出最终提示词正文，不输出标题、分析、确认语、模式名或 Markdown 代码围栏。',
      '保留系统给出的画布节点 token；token 只绑定画布素材，不能替代 MiniMax H3 的 Subject、Picture、Video、Audio 引用。',
      'Picture、Video、Audio 编号严格匹配系统清单中的工作流输入顺序，不受 token 在文字里的出现顺序影响。',
      '人物、服装、物件、场景和风格作为可复用 Subject，并明确写成 <Subject N> is ... derived from <Picture N>；首帧、尾帧和关键帧直接使用对应 Picture。',
      '多参考使用 subject_definitions、summary、retention_analysis、detailed_description、overall_soundscape、non_diegetic_music 六段结构。',
      '六段字段名、镜头、动作和物理反应使用清晰英文，对白保留原语言。',
      'detailed_description 是精确时间计划：先写 0 秒已经成立的地点、站位、朝向、手中物与动静状态，再用连续、不重叠的时间段覆盖系统指定时长，最后约 0.5 秒保持稳定终态。',
      '默认一个连续不切镜的镜头、一个主运镜和一条主动作链；不得为了填满时长添加前史、建立镜头、蒙太奇、切空镜或其他地点转场。',
      '静态 Picture 只约束身份、场景、物件或构图，不提供动作过程或运镜；只有 Video motion 引用可以作为时间运动参考。',
      '用户需求：{{input}}',
      '上游内容：{{upstream}}',
    ].join('\n'),
    resources: {},
  },
};

export const SYSTEM_SKILLS = [MINIMAX_H3_SYSTEM_SKILL] as const;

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
