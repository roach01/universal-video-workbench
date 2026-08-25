import { describe, expect, it } from 'vitest';
import { parseSkillMarkdown } from '../src/skills/skill-parser.js';

describe('declarative Skill parser', () => {
  it('parses YAML frontmatter and preserves the prompt template', () => {
    const parsed = parseSkillMarkdown(`---\nname: storyboard\nversion: 1.2.3\ndescription: Split a script into shots\n---\nCreate shots for {{input}}`);
    expect(parsed.manifest).toMatchObject({ name: 'storyboard', version: '1.2.3' });
    expect(parsed.promptTemplate).toBe('Create shots for {{input}}');
  });

  it('rejects non-semver versions', () => {
    expect(() => parseSkillMarkdown(`---\nname: broken\nversion: latest\ndescription: broken\n---\nprompt`)).toThrow(/SemVer/);
  });
});
