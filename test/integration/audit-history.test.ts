import { Client } from 'pg';
import { startTestEnv, TestEnv } from '../support/env';

const TENANT_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const TENANT_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const ACTOR = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('audit log and temporal history (triggers)', () => {
  let env: TestEnv;
  let pg: Client;

  /** Commits `fn` as tenant A's application role, acting as ACTOR. Each call = its own transaction. */
  async function asApp<T>(tenantId: string, fn: () => Promise<T>): Promise<T> {
    await pg.query('BEGIN');
    try {
      await pg.query('SET LOCAL ROLE tf_app');
      await pg.query(
        "SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true)",
        [tenantId, ACTOR],
      );
      const result = await fn();
      await pg.query('COMMIT');
      return result;
    } catch (error) {
      await pg.query('ROLLBACK');
      throw error;
    }
  }

  beforeAll(async () => {
    env = await startTestEnv();
    pg = await env.admin();
    await pg.query(
      `INSERT INTO tenants (id, slug, name) VALUES ($1,'tenant-a','A'), ($2,'tenant-b','B')`,
      [TENANT_A, TENANT_B],
    );
  }, 120_000);
  afterAll(async () => {
    await pg.end();
    await env.stop();
  });

  it('writes INSERT / UPDATE / DELETE rows with the actor and a JSONB diff', async () => {
    const id = await asApp(TENANT_A, async () => {
      const { rows } = await pg.query(
        "INSERT INTO customers (tenant_id, name, credit_limit) VALUES ($1, 'Acme', 100) RETURNING id",
        [TENANT_A],
      );
      await pg.query("UPDATE customers SET name = 'Acme Ltd', credit_limit = 250 WHERE id = $1", [
        rows[0].id,
      ]);
      return rows[0].id as string;
    });
    await asApp(TENANT_A, () => pg.query('DELETE FROM customers WHERE id = $1', [id]));

    const { rows } = await asApp(TENANT_A, () =>
      pg.query(
        'SELECT operation, actor_id, diff, old_data, new_data FROM audit_log WHERE record_id = $1 ORDER BY id',
        [id],
      ),
    );
    expect(rows.map((r) => r.operation)).toEqual(['INSERT', 'UPDATE', 'DELETE']);
    expect(rows.every((r) => r.actor_id === ACTOR)).toBe(true);
    expect(rows[1].diff).toEqual({
      name: { old: 'Acme', new: 'Acme Ltd' },
      credit_limit: { old: 100, new: 250 },
    });
    expect(rows[2].old_data.name).toBe('Acme Ltd');
    expect(rows[2].new_data).toBeNull();
  });

  it('skips no-op updates and ignores bookkeeping columns', async () => {
    const id = await asApp(TENANT_A, async () => {
      const { rows } = await pg.query(
        "INSERT INTO customers (tenant_id, name) VALUES ($1, 'Quiet Co') RETURNING id",
        [TENANT_A],
      );
      return rows[0].id as string;
    });
    await asApp(TENANT_A, () =>
      pg.query("UPDATE customers SET name = 'Quiet Co' WHERE id = $1", [id]),
    );
    const { rows } = await asApp(TENANT_A, () =>
      pg.query('SELECT operation FROM audit_log WHERE record_id = $1', [id]),
    );
    expect(rows).toEqual([{ operation: 'INSERT' }]);
  });

  it('redacts password hashes everywhere in the log but still records that they changed', async () => {
    const id = await asApp(TENANT_A, async () => {
      const { rows } = await pg.query(
        "INSERT INTO users (tenant_id, email, password_hash, display_name) VALUES ($1,'x@y.com','SECRET-HASH-1','X') RETURNING id",
        [TENANT_A],
      );
      await pg.query("UPDATE users SET password_hash = 'SECRET-HASH-2' WHERE id = $1", [
        rows[0].id,
      ]);
      return rows[0].id as string;
    });
    const { rows } = await asApp(TENANT_A, () =>
      pg.query('SELECT old_data, new_data, diff FROM audit_log WHERE record_id = $1 ORDER BY id', [
        id,
      ]),
    );
    expect(JSON.stringify(rows)).not.toContain('SECRET-HASH');
    expect(rows[1].diff).toEqual({ password_hash: { old: '[REDACTED]', new: '[REDACTED]' } });
  });

  it("tenants cannot read each other's audit trail", async () => {
    await asApp(TENANT_B, () =>
      pg.query("INSERT INTO customers (tenant_id, name) VALUES ($1, 'B only')", [TENANT_B]),
    );
    const seenByA = await asApp(TENANT_A, () =>
      pg.query("SELECT 1 FROM audit_log WHERE new_data->>'name' = 'B only'"),
    );
    expect(seenByA.rowCount).toBe(0);
  });

  it('is append-only for the application role and for the owner', async () => {
    await expect(
      asApp(TENANT_A, () => pg.query("UPDATE audit_log SET operation = 'INSERT'")),
    ).rejects.toMatchObject({
      code: '42501',
    });
    await expect(asApp(TENANT_A, () => pg.query('DELETE FROM audit_log'))).rejects.toMatchObject({
      code: '42501',
    });
    // the owner has the privilege, but the trigger still refuses
    await expect(pg.query('DELETE FROM audit_log')).rejects.toMatchObject({ code: '23001' });
  });

  it('routes rows into monthly partitions and the next months exist in advance', async () => {
    const { rows: parts } = await pg.query(
      `SELECT c.relname FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid
        WHERE i.inhparent = 'audit_log'::regclass ORDER BY c.relname`,
    );
    const names = parts.map((p) => p.relname as string);
    expect(names).toContain('audit_log_default');
    expect(names.filter((n) => /^audit_log_\d{4}_\d{2}$/.test(n)).length).toBeGreaterThanOrEqual(5);

    const { rows } = await pg.query(
      `SELECT tableoid::regclass::text AS part, to_char(occurred_at AT TIME ZONE 'UTC', 'YYYY_MM') AS month
         FROM audit_log LIMIT 1`,
    );
    expect(rows[0].part).toBe(`audit_log_${rows[0].month}`);
  });

  it('ensure_audit_partition is idempotent and rows outside any partition fall into the default one', async () => {
    const first = await pg.query("SELECT ensure_audit_partition('2031-05-17') AS p");
    const second = await pg.query("SELECT ensure_audit_partition('2031-05-30') AS p");
    expect(first.rows[0].p).toBe('audit_log_2031_05');
    expect(second.rows[0].p).toBe('audit_log_2031_05');

    await pg.query(
      `INSERT INTO audit_log (occurred_at, tenant_id, table_name, record_id, operation)
       VALUES ('2040-01-15', $1, 'customers', gen_random_uuid(), 'INSERT'),
              ('2031-05-20', $1, 'customers', gen_random_uuid(), 'INSERT')`,
      [TENANT_A],
    );
    const { rows } = await pg.query(
      `SELECT occurred_at::date::text AS d, tableoid::regclass::text AS part
         FROM audit_log WHERE occurred_at >= '2031-01-01' ORDER BY occurred_at`,
    );
    expect(rows).toEqual([
      { d: '2031-05-20', part: 'audit_log_2031_05' },
      { d: '2040-01-15', part: 'audit_log_default' },
    ]);
  });

  it('queries bounded by time only scan the matching partition (partition pruning)', async () => {
    const { rows } = await pg.query(
      `EXPLAIN (FORMAT JSON) SELECT * FROM audit_log
        WHERE occurred_at >= '2031-05-01' AND occurred_at < '2031-06-01'`,
    );
    const plan = JSON.stringify(rows[0]['QUERY PLAN']);
    expect(plan).toContain('audit_log_2031_05');
    expect(plan).not.toContain('audit_log_2031_06');
    expect(plan).not.toContain('audit_log_default');
  });

  describe('temporal history ("what did this record look like back then?")', () => {
    it('keeps every superseded version with its validity period and answers as-of queries', async () => {
      const id = await asApp(TENANT_A, async () => {
        const { rows } = await pg.query(
          "INSERT INTO customers (tenant_id, name, credit_limit) VALUES ($1, 'v1', 100) RETURNING id",
          [TENANT_A],
        );
        return rows[0].id as string;
      });
      await sleep(30);
      const { rows: t1 } = await pg.query('SELECT clock_timestamp() AS t');
      await sleep(30);
      await asApp(TENANT_A, () =>
        pg.query("UPDATE customers SET name = 'v2', credit_limit = 200 WHERE id = $1", [id]),
      );
      await sleep(30);
      const { rows: t2 } = await pg.query('SELECT clock_timestamp() AS t');
      await sleep(30);
      await asApp(TENANT_A, () => pg.query("UPDATE customers SET name = 'v3' WHERE id = $1", [id]));
      await sleep(30);
      const { rows: t3 } = await pg.query('SELECT clock_timestamp() AS t');
      await asApp(TENANT_A, () => pg.query('DELETE FROM customers WHERE id = $1', [id]));
      await sleep(30);
      const { rows: t4 } = await pg.query('SELECT clock_timestamp() AS t');

      const asOf = (at: Date) =>
        asApp(TENANT_A, async () => {
          const { rows } = await pg.query(
            `SELECT data->>'name' AS name FROM record_history
              WHERE table_name = 'customers' AND record_id = $1 AND sys_period @> $2::timestamptz
             UNION ALL
             SELECT name FROM customers WHERE id = $1 AND sys_from <= $2::timestamptz`,
            [id, at],
          );
          return rows.map((r) => r.name);
        });

      expect(await asOf(t1[0].t)).toEqual(['v1']);
      expect(await asOf(t2[0].t)).toEqual(['v2']);
      expect(await asOf(t3[0].t)).toEqual(['v3']);
      expect(await asOf(t4[0].t)).toEqual([]); // deleted by then
      expect(await asOf(new Date(Date.now() - 3_600_000))).toEqual([]); // before it existed
    });

    it('collapses versions created and replaced inside one transaction', async () => {
      const id = await asApp(TENANT_A, async () => {
        const { rows } = await pg.query(
          "INSERT INTO customers (tenant_id, name) VALUES ($1, 'tmp-1') RETURNING id",
          [TENANT_A],
        );
        await pg.query("UPDATE customers SET name = 'tmp-2' WHERE id = $1", [rows[0].id]);
        await pg.query("UPDATE customers SET name = 'tmp-3' WHERE id = $1", [rows[0].id]);
        return rows[0].id as string;
      });
      const { rows } = await asApp(TENANT_A, () =>
        pg.query('SELECT 1 FROM record_history WHERE record_id = $1', [id]),
      );
      expect(rows).toHaveLength(0);
    });

    it('the database refuses overlapping versions of the same record (EXCLUDE constraint)', async () => {
      const id = '99999999-9999-4999-8999-999999999999';
      const insert = (from: string, to: string) =>
        pg.query(
          `INSERT INTO record_history (tenant_id, table_name, record_id, sys_period, operation, data)
           VALUES ($1, 'customers', $2, tstzrange($3::timestamptz, $4::timestamptz), 'UPDATE', '{}')`,
          [TENANT_A, id, from, to],
        );
      await insert('2026-01-01', '2026-02-01');
      await insert('2026-02-01', '2026-03-01'); // adjacent is fine: ranges are [)
      await expect(insert('2026-01-15', '2026-02-15')).rejects.toMatchObject({
        code: '23P01',
        constraint: 'record_history_no_overlap',
      });
    });

    it('history is tenant-scoped and append-only for the application role', async () => {
      const visibleToB = await asApp(TENANT_B, () =>
        pg.query("SELECT 1 FROM record_history WHERE data->>'name' LIKE 'v%'"),
      );
      expect(visibleToB.rowCount).toBe(0);
      await expect(
        asApp(TENANT_A, () => pg.query('DELETE FROM record_history')),
      ).rejects.toMatchObject({ code: '42501' });
    });
  });
});
