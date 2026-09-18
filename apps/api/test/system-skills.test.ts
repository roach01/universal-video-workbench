import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ONEIRIC_SYSTEM_SKILLS } from '../src/skills/system-skills.js';

const manifest = JSON.parse(readFileSync(new URL('../../../docs/references/oneiric-source-skills/manifest.json', import.meta.url), 'utf8')) as {
  files: Array<{ filename: string; entrypoint: string; members: Array<{ path: string; bytes: number; sha256: string }> }>;
};

describe('ONEIRIC original skill resources', () => {
  it.each(manifest.files)('makes every original Markdown from $filename callable without changing its bytes', source => {
    const name = source.entrypoint.split('/')[0];
    const skill = ONEIRIC_SYSTEM_SKILLS.find(candidate => candidate.name === name);
    expect(skill).toBeDefined();
    const expectedResources = source.members.map(member => `references/original/${member.path.split('/').slice(1).join('/')}`);
    expect(Object.keys(skill!.version.resources).sort()).toEqual(expectedResources.sort());
    for (const member of source.members) {
      const path = `references/original/${member.path.split('/').slice(1).join('/')}`;
      const bytes = Buffer.from(skill!.version.resources[path]!, 'utf8');
      expect(bytes.byteLength).toBe(member.bytes);
      expect(createHash('sha256').update(bytes).digest('hex')).toBe(member.sha256);
    }
  });
});
