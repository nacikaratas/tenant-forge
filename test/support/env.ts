import { PostgreSqlContainer, StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { INestApplication } from '@nestjs/common';
import { Kysely } from 'kysely';
import { Client } from 'pg';
import 'reflect-metadata';
import { createApp } from '../../src/create-app';
import { AppConfig, loadConfig } from '../../src/config';
import { createDatabase } from '../../src/infrastructure/db/database';
import { migrateUp } from '../../src/infrastructure/db/migrate';
import { Database } from '../../src/infrastructure/db/schema';
import { ScryptPasswordHasher } from '../../src/infrastructure/security/scrypt-hasher';

export const JWT_SECRET = 'integration-test-secret-integration-test-secret';

export interface TestEnv {
  container: StartedPostgreSqlContainer;
  url: string;
  db: Kysely<Database>;
  config: AppConfig;
  app: INestApplication;
  /** A raw superuser connection, for assertions that must bypass the application. */
  admin(): Promise<Client>;
  stop(): Promise<void>;
}

/** Real PostgreSQL 16 in Docker, migrated with the project's own SQL migrations. */
export async function startTestEnv(overrides: Record<string, string> = {}): Promise<TestEnv> {
  const container = await new PostgreSqlContainer('postgres:16-alpine').start();
  const url = container.getConnectionUri();
  await migrateUp(url);
  const config = loadConfig({ DATABASE_URL: url, JWT_SECRET, ...overrides });
  const db = createDatabase(url, config.DB_POOL_SIZE);
  const app = await createApp({
    config,
    db,
    hasher: new ScryptPasswordHasher(2 ** 10), // cheap scrypt cost keeps the suite fast
    logger: false,
  });
  await app.init();
  return {
    container,
    url,
    db,
    config,
    app,
    async admin() {
      const client = new Client({ connectionString: url });
      await client.connect();
      return client;
    },
    async stop() {
      await app.close();
      await db.destroy();
      await container.stop();
    },
  };
}
