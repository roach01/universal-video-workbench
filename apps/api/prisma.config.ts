import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { defineConfig } from 'prisma/config';

const directory = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(directory, '../../.env'), quiet: true });

export default defineConfig({
  schema: path.resolve(directory, 'prisma/schema.prisma'),
  migrations: { path: path.resolve(directory, 'prisma/migrations') },
  datasource: {
    url: process.env.DATABASE_URL || 'mysql://user:password@127.0.0.1:3306/video_generator',
  },
});
