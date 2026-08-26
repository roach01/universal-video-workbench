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
      '保留系统给出的画布节点 token，并根据引用用途区分主体参考、首帧、尾帧、风格、场景、动作与声音。',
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
