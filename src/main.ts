import 'reflect-metadata';
import { createApp } from './create-app';
import { loadConfig } from './config';
import { createDatabase } from './infrastructure/db/database';
import { ensureAuditPartitions } from './infrastructure/db/partitions';

async function bootstrap(): Promise<void> {
  const config = loadConfig();
  const db = createDatabase(config.DATABASE_URL, config.DB_POOL_SIZE);
  await ensureAuditPartitions(db);
  const app = await createApp({ config, db });
  app.enableShutdownHooks();
  await app.listen(config.PORT);
}

bootstrap().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
