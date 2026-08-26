import { describe, expect, it, vi } from 'vitest';
import { parseSkillMarkdown, type ParsedSkill } from '../src/skills/skill-parser.js';
import { SkillsService } from '../src/skills/skills.service.js';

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
          promptTemplate: '# H3 Prompt Writing',
          resources: null,
        }),
        update,
      },
    };
    const prisma = { $transaction: vi.fn((callback: (client: typeof transaction) => unknown) => callback(transaction)) };
    const service = new SkillsService(prisma as never, {} as never);
    const parsed = parseSkillMarkdown(
      `---\nname: h3-prompt-writing\ndescription: Write H3 prompts\n---\n# H3 Prompt Writing`,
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
});
