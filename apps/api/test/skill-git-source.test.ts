import { describe, expect, it } from 'vitest';
import { parseGitSkillSource } from '../src/skills/git-source.js';

describe('Git Skill source URLs', () => {
  it('normalizes a GitHub tree URL into repository, ref and safe Skill directory', () => {
    expect(parseGitSkillSource(new URL('https://github.com/MiniMax-AI/MiniMax-H3/tree/main/skills/h3-prompt-writing'))).toEqual({
      repositoryUrl: 'https://github.com/MiniMax-AI/MiniMax-H3.git',
      ref: 'main',
      directorySegments: ['skills', 'h3-prompt-writing'],
    });
  });

  it('keeps an ordinary repository URL at its root', () => {
    expect(parseGitSkillSource(new URL('https://github.com/example/storyboard.git'), 'release')).toEqual({
      repositoryUrl: 'https://github.com/example/storyboard.git',
      ref: 'release',
      directorySegments: [],
    });
  });

  it('rejects encoded path traversal in a GitHub tree directory', () => {
    expect(() => parseGitSkillSource(new URL('https://github.com/example/storyboard/tree/main/skills/%2E%2E%2Fprivate'))).toThrow(/目录/);
  });
});
