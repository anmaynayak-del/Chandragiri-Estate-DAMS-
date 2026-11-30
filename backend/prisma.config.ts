import 'dotenv/config';
import { defineConfig } from 'prisma/config';

// Prisma supplies legacy model types. The running API uses Firestore.
// A SQLite URL is only needed when explicitly using the legacy database tools.
export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: {
    path: 'prisma/migrations',
    seed: 'tsx prisma/seed.ts',
  },
  datasource: {
    url: process.env.DATABASE_URL,
  },
});
