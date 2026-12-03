import { Kysely, sql } from 'kysely';
import { Database } from './schema';

/**
 * Creates the audit_log partitions for the current month and the next `monthsAhead` months.
 * Runs as the owner connection (DDL), once at start-up; in production also from a scheduler.
 */
export async function ensureAuditPartitions(
  db: Kysely<Database>,
  monthsAhead = 3,
  today: Date = new Date(),
): Promise<string[]> {
  const created: string[] = [];
  for (let m = 0; m <= monthsAhead; m++) {
    const month = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() + m, 1));
    const { rows } = await sql<{ name: string }>`
      SELECT ensure_audit_partition(${month.toISOString().slice(0, 10)}::date) AS name`.execute(db);
    if (rows[0]) created.push(rows[0].name);
  }
  return created;
}
