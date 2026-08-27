import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'prisma/config';

const directory = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  schema: path.resolve(directory, 'prisma/providers/postgresql/schema.prisma'),
  migrations: { path: path.resolve(directory, 'prisma/providers/postgresql/migrations') },
  datasource: { url: process.env.UVB_DATABASE_URL || 'postgresql://user:password@127.0.0.1:5432/video_generator' },
});
