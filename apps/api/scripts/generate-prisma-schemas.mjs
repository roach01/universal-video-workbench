import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const apiDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const canonicalPath = path.join(apiDirectory, 'prisma', 'schema.prisma');
const canonical = await readFile(canonicalPath, 'utf8');

function schemaFor(provider, clientDirectory) {
  return canonical
    .replace(/generator client \{[\s\S]*?\n\}/, `generator client {\n  provider = "prisma-client-js"\n  output   = "../../../generated/${clientDirectory}"\n}`)
    .replace(/datasource db \{[\s\S]*?\n\}/, `datasource db {\n  provider = "${provider}"\n}`)
    .replace(/\s+@db\.(?:VarChar\(\d+\)|Text|LongText)/g, '');
}

for (const target of [
  { provider: 'sqlite', directory: 'sqlite', clientDirectory: 'prisma-sqlite' },
  { provider: 'postgresql', directory: 'postgresql', clientDirectory: 'prisma-postgresql' },
]) {
  const directory = path.join(apiDirectory, 'prisma', 'providers', target.directory);
  await mkdir(directory, { recursive: true });
  await writeFile(path.join(directory, 'schema.prisma'), schemaFor(target.provider, target.clientDirectory), 'utf8');
}
