import { createHash } from 'node:crypto';
import semver from 'semver';
import { parse as parseYaml } from 'yaml';
import { z } from 'zod';

const manifestSchema = z.object({
  name: z.string().trim().min(1).max(120).regex(/^[a-z0-9][a-z0-9._-]*$/i, 'Skill name contains unsupported characters'),
  version: z.string().trim().optional(),
  description: z.string().trim().min(1).max(5_000),
}).passthrough();

export interface ParsedSkill {
  manifest: z.infer<typeof manifestSchema> & { version: string };
  promptTemplate: string;
  resources: Record<string, string>;
}

export function parseSkillMarkdown(source: string, resources: Record<string, string> = {}): ParsedSkill {
  const normalized = source.replace(/^\uFEFF/, '').replaceAll('\r\n', '\n');
  const match = /^---\n([\s\S]*?)\n---\n([\s\S]+)$/.exec(normalized);
  if (!match) throw new Error('SKILL.md 必须包含 YAML frontmatter 和提示词模板');
  const parsedManifest = manifestSchema.parse(parseYaml(match[1]!));
  const version = parsedManifest.version ?? `0.0.0+sha.${createHash('sha256').update(normalized).digest('hex').slice(0, 12)}`;
  if (!semver.valid(version)) throw new Error('Skill version 必须是有效 SemVer');
  const promptTemplate = match[2]!.trim();
  if (!promptTemplate) throw new Error('Skill 提示词模板不能为空');
  const manifest = { ...parsedManifest, version };
  return { manifest, promptTemplate, resources };
}
