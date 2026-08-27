import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'prisma/config';

const directory = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  schema: path.resolve(directory, 'prisma/providers/sqlite/schema.prisma'),
  migrations: { path: path.resolve(directory, 'prisma/providers/sqlite/migrations') },
  datasource: { url: process.env.UVB_DATABASE_URL || `file:${path.resolve(directory, '../../data/sqlite/app.db').replaceAll('\\', '/')}` },
});
