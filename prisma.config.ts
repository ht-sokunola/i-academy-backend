import 'dotenv/config';
import { defineConfig } from 'prisma/config';

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: {
    path: 'prisma/migrations',
  },
  datasource: {
    // Optional so `prisma generate` works in image builds; migrate commands fail fast without it.
    url: process.env.DATABASE_URL ?? '',
  },
});
