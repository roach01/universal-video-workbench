import { stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import git from 'isomorphic-git';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseSkillMarkdown, type ParsedSkill } from '../src/skills/skill-parser.js';
import { SkillsService } from '../src/skills/skills.service.js';
import { MINIMAX_H3_SYSTEM_SKILL } from '../src/skills/system-skills.js';

afterEach(() => vi.restoreAllMocks());

describe('SkillsService resource snapshots', () => {
  it('backfills bundled resources into a legacy Skill version without changing its id', async () => {
    const update = vi.fn().mockResolvedValue({});
    const transaction = {
      skill: {
        upsert: vi.fn().mockResolvedValue({ id: 'skill-1' }),
        findUniqueOrThrow: vi.fn().mockResolvedValue({ id: 'skill-1', versions: [{ id: 'version-1' }] }),
      },
      skillVersion: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'version-1',
          checksum: 'legacy-checksum',
          promptTemplate: '# Storyboard Prompt Writing',
          resources: null,
        }),
        update,
      },
    };
    const prisma = { $transaction: vi.fn((callback: (client: typeof transaction) => unknown) => callback(transaction)) };
    const service = new SkillsService(prisma as never, {} as never);
    const parsed = parseSkillMarkdown(
      `---\nname: storyboard-writing\ndescription: Write storyboard prompts\n---\n# Storyboard Prompt Writing`,
      { 'references/base-en.txt': 'integrated_multimodal_description: ...' },
    );

    await (service as unknown as {
      persist(userId: string, skill: ParsedSkill, sourceType: 'GIT', sourceUri: string, sourceRevision: string): Promise<unknown>;
    }).persist('user-1', parsed, 'GIT', 'https://github.com/MiniMax-AI/MiniMax-H3/tree/main/skills/h3-prompt-writing', 'revision-1');

    expect(update).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'version-1' },
      data: expect.objectContaining({
        resources: { 'references/base-en.txt': 'integrated_multimodal_description: ...' },
        sourceRevision: 'revision-1',
      }),
    }));
  });

  it('lists MiniMax H3 from source as an always-enabled read-only Skill', async () => {
    const prisma = { skill: { findMany: vi.fn().mockResolvedValue([]) } };
    const service = new SkillsService(prisma as never, {} as never);

    await expect(service.list('user-1')).resolves.toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: MINIMAX_H3_SYSTEM_SKILL.id,
        name: 'h3-prompt-writing',
        enabled: true,
        readOnly: true,
        versions: [expect.objectContaining({ id: MINIMAX_H3_SYSTEM_SKILL.version.id, sourceType: 'SYSTEM' })],
      }),
    ]));
  });

  it('rejects installing a user copy over a source-owned system Skill', async () => {
    const service = new SkillsService({} as never, {} as never);
    const parsed = parseSkillMarkdown('---\nname: h3-prompt-writing\ndescription: duplicate\n---\nDuplicate prompt');

    await expect((service as unknown as {
      persist(userId: string, skill: ParsedSkill, sourceType: 'GIT', sourceUri: string, sourceRevision: string): Promise<unknown>;
    }).persist('user-1', parsed, 'GIT', 'https://github.com/example/duplicate', 'revision-1')).rejects.toMatchObject({
      code: 'SYSTEM_SKILL_RESERVED',
    });
  });
});

describe('SkillsService Git sources', () => {
  it.each([
    'https://git.example.test:8443/team/skill.git',
    'http://192.168.1.20:3000/team/skill.git',
    'http://127.0.0.1:3000/team/skill.git',
    'http://[::1]:3000/team/skill.git',
    'https://reader:test-password@git.example.test/team/skill.git?source=workbench',
  ])('installs from %s without host registration or a DNS precheck', async (url) => {
    const clone = vi.spyOn(git, 'clone').mockImplementation(async ({ dir }) => {
      await writeFile(path.join(dir, 'SKILL.md'), '---\nname: local-storyboard\nversion: 1.0.0\ndescription: Test skill\n---\nWrite a storyboard.');
    });
    vi.spyOn(git, 'resolveRef').mockResolvedValue('revision-1');
    const create = vi.fn().mockResolvedValue({ id: 'version-1' });
    const result = { id: 'skill-1', versions: [{ id: 'version-1' }] };
    const transaction = {
      skill: { upsert: vi.fn().mockResolvedValue({ id: 'skill-1' }), findUniqueOrThrow: vi.fn().mockResolvedValue(result) },
      skillVersion: { findUnique: vi.fn().mockResolvedValue(null), create },
    };
    const prisma = { $transaction: vi.fn((callback: (client: typeof transaction) => unknown) => callback(transaction)) };
    const service = new SkillsService(prisma as never, {} as never);

    await expect(service.installGit('user-1', { url })).resolves.toEqual(result);

    expect(clone).toHaveBeenCalledWith(expect.objectContaining({ url, depth: 1 }));
    expect(create).toHaveBeenCalledWith({ data: expect.objectContaining({ sourceType: 'GIT', sourceUri: url, sourceRevision: 'revision-1', promptTemplate: 'Write a storyboard.' }) });
    await expect(stat(clone.mock.calls[0]![0].dir)).rejects.toMatchObject({ code: 'ENOENT' });
  });
});
