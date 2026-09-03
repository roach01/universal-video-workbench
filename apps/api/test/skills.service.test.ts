import { describe, expect, it, vi } from 'vitest';
import { parseSkillMarkdown, type ParsedSkill } from '../src/skills/skill-parser.js';
import { SkillsService } from '../src/skills/skills.service.js';
import { MINIMAX_H3_SYSTEM_SKILL, MV_PRODUCTION_SYSTEM_SKILL } from '../src/skills/system-skills.js';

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
    const service = new SkillsService(prisma as never, {} as never, {} as never);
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
    const service = new SkillsService(prisma as never, {} as never, {} as never);

    await expect(service.list('user-1')).resolves.toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: MINIMAX_H3_SYSTEM_SKILL.id,
        name: 'h3-prompt-writing',
        enabled: true,
        readOnly: true,
        versions: [expect.objectContaining({ id: MINIMAX_H3_SYSTEM_SKILL.version.id, sourceType: 'SYSTEM' })],
      }),
      expect.objectContaining({
        id: MV_PRODUCTION_SYSTEM_SKILL.id,
        name: 'mv-production-directing',
        enabled: true,
        readOnly: true,
        versions: [expect.objectContaining({ id: MV_PRODUCTION_SYSTEM_SKILL.version.id, sourceType: 'SYSTEM' })],
      }),
    ]));
  });

  it('rejects installing a user copy over a source-owned system Skill', async () => {
    const service = new SkillsService({} as never, {} as never, {} as never);
    const parsed = parseSkillMarkdown('---\nname: h3-prompt-writing\ndescription: duplicate\n---\nDuplicate prompt');

    await expect((service as unknown as {
      persist(userId: string, skill: ParsedSkill, sourceType: 'GIT', sourceUri: string, sourceRevision: string): Promise<unknown>;
    }).persist('user-1', parsed, 'GIT', 'https://github.com/example/duplicate', 'revision-1')).rejects.toMatchObject({
      code: 'SYSTEM_SKILL_RESERVED',
    });
  });
});
