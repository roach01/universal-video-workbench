import semver from 'semver';
import { parse as parseYaml } from 'yaml';
import { z } from 'zod';

const manifestSchema = z.object({
  name: z.string().trim().min(1).max(120).regex(/^[a-z0-9][a-z0-9._-]*$/i, 'Skill name contains unsupported characters'),
  version: z.string().trim(),
  description: z.string().trim().min(1).max(5_000),
}).passthrough();

export interface ParsedSkill {
  manifest: z.infer<typeof manifestSchema>;
  promptTemplate: string;
}

export function parseSkillMarkdown(source: string): ParsedSkill {
  const normalized = source.replace(/^\uFEFF/, '').replaceAll('\r\n', '\n');
  const match = /^---\n([\s\S]*?)\n---\n([\s\S]+)$/.exec(normalized);
  if (!match) throw new Error('SKILL.md 必须包含 YAML frontmatter 和提示词模板');
  const manifest = manifestSchema.parse(parseYaml(match[1]!));
  if (!semver.valid(manifest.version)) throw new Error('Skill version 必须是有效 SemVer');
  const promptTemplate = match[2]!.trim();
  if (!promptTemplate) throw new Error('Skill 提示词模板不能为空');
  return { manifest, promptTemplate };
}
