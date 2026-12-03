import { Kysely, PostgresDialect } from 'kysely';
import { Pool, types } from 'pg';
import { Database } from './schema';

// NUMERIC (1700) and DATE (1082) stay strings: no float rounding, no timezone shifts.
types.setTypeParser(1700, (value) => value);
types.setTypeParser(1082, (value) => value);

export function createDatabase(databaseUrl: string, poolSize = 20): Kysely<Database> {
  return new Kysely<Database>({
    dialect: new PostgresDialect({
      pool: new Pool({ connectionString: databaseUrl, max: poolSize }),
    }),
  });
}
