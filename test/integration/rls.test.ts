import { Client } from 'pg';
import { startTestEnv, TestEnv } from '../support/env';

const TENANT_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const TENANT_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

/**
 * Proves tenant isolation at the DATABASE level: the SQL below is what a buggy or malicious query
 * could do. No application code (and no WHERE tenant_id) is involved.
 */
describe('Row-Level Security', () => {
  let env: TestEnv;
  let pg: Client;

  /** Runs `fn` as the application role with the given tenant, in a transaction that is always rolled back. */
  async function asTenant<T>(tenantId: string | null, fn: () => Promise<T>): Promise<T> {
    await pg.query('BEGIN');
    try {
      await pg.query('SET LOCAL ROLE tf_app');
      if (tenantId) await pg.query("SELECT set_config('app.tenant_id', $1, true)", [tenantId]);
      return await fn();
    } finally {
      await pg.query('ROLLBACK');
    }
  }

  beforeAll(async () => {
    env = await startTestEnv();
    pg = await env.admin();
    // seed two tenants as the owner (bypasses RLS)
    await pg.query(
      `INSERT INTO tenants (id, slug, name) VALUES ($1, 'tenant-a', 'A'), ($2, 'tenant-b', 'B')`,
      [TENANT_A, TENANT_B],
    );
    await pg.query(
      `INSERT INTO customers (tenant_id, name, tax_no) VALUES
         ($1, 'A customer 1', '111'), ($1, 'A customer 2', '222'), ($2, 'B customer 1', '111')`,
      [TENANT_A, TENANT_B],
    );
    await pg.query(
      `INSERT INTO users (tenant_id, email, password_hash, display_name)
       VALUES ($1, 'a@a.com', 'x', 'A'), ($2, 'b@b.com', 'x', 'B')`,
      [TENANT_A, TENANT_B],
    );
  }, 120_000);
  afterAll(async () => {
    await pg.end();
    await env.stop();
  });

  it('the application role cannot bypass RLS', async () => {
    const { rows } = await pg.query(
      "SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = 'tf_app'",
    );
    expect(rows[0]).toEqual({ rolsuper: false, rolbypassrls: false });
  });

  it('a tenant only sees its own rows, with no WHERE clause at all', async () => {
    const a = await asTenant(
      TENANT_A,
      async () => (await pg.query('SELECT name FROM customers ORDER BY name')).rows,
    );
    const b = await asTenant(
      TENANT_B,
      async () => (await pg.query('SELECT name FROM customers')).rows,
    );
    expect(a.map((r) => r.name)).toEqual(['A customer 1', 'A customer 2']);
    expect(b.map((r) => r.name)).toEqual(['B customer 1']);
  });

  it('fails closed: no tenant in the session means zero rows, not all rows', async () => {
    const rows = await asTenant(null, async () => (await pg.query('SELECT * FROM customers')).rows);
    expect(rows).toHaveLength(0);
    const users = await asTenant(null, async () => (await pg.query('SELECT * FROM users')).rows);
    expect(users).toHaveLength(0);
  });

  it('an empty tenant setting is also treated as "no tenant"', async () => {
    const rows = await asTenant('', async () => (await pg.query('SELECT * FROM customers')).rows);
    expect(rows).toHaveLength(0);
  });

  it('cross-tenant UPDATE and DELETE touch zero rows', async () => {
    await asTenant(TENANT_A, async () => {
      const upd = await pg.query("UPDATE customers SET name = 'hacked' WHERE name LIKE 'B%'");
      const del = await pg.query("DELETE FROM customers WHERE name LIKE 'B%'");
      expect(upd.rowCount).toBe(0);
      expect(del.rowCount).toBe(0);
    });
  });

  it('inserting a row for another tenant is rejected by the WITH CHECK clause', async () => {
    await expect(
      asTenant(TENANT_A, () =>
        pg.query("INSERT INTO customers (tenant_id, name) VALUES ($1, 'sneaky')", [TENANT_B]),
      ),
    ).rejects.toMatchObject({ code: '42501' });
  });

  it('moving a row to another tenant via UPDATE is rejected too', async () => {
    await expect(
      asTenant(TENANT_A, () => pg.query('UPDATE customers SET tenant_id = $1', [TENANT_B])),
    ).rejects.toMatchObject({ code: '42501' });
  });

  it('a tenant can only create its own tenants row', async () => {
    await expect(
      asTenant(TENANT_A, () =>
        pg.query("INSERT INTO tenants (id, slug, name) VALUES ($1, 'evil-twin', 'x')", [
          'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
        ]),
      ),
    ).rejects.toMatchObject({ code: '42501' });
    const visible = await asTenant(
      TENANT_A,
      async () => (await pg.query('SELECT slug FROM tenants')).rows,
    );
    expect(visible).toEqual([{ slug: 'tenant-a' }]);
  });

  it('composite foreign keys make cross-tenant references impossible even for the owner', async () => {
    const { rows: userA } = await pg.query('SELECT id FROM users WHERE tenant_id = $1', [TENANT_A]);
    const { rows: roleB } = await pg.query(
      "INSERT INTO roles (tenant_id, name) VALUES ($1, 'b-role') RETURNING id",
      [TENANT_B],
    );
    await expect(
      pg.query('INSERT INTO user_roles (tenant_id, user_id, role_id) VALUES ($1, $2, $3)', [
        TENANT_A,
        userA[0].id,
        roleB[0].id,
      ]),
    ).rejects.toMatchObject({ code: '23503' });
  });

  it('tax numbers are unique per tenant, not globally (partial unique index)', async () => {
    // both tenants already use tax_no 111; a duplicate within one tenant fails
    await expect(
      pg.query("INSERT INTO customers (tenant_id, name, tax_no) VALUES ($1, 'dup', '111')", [
        TENANT_A,
      ]),
    ).rejects.toMatchObject({ code: '23505', constraint: 'customers_tenant_tax_no_key' });
    // NULL tax numbers never collide
    await pg.query("INSERT INTO customers (tenant_id, name) VALUES ($1, 'n1'), ($1, 'n2')", [
      TENANT_A,
    ]);
  });

  it('business rules live in CHECK constraints as well', async () => {
    await expect(
      pg.query("INSERT INTO customers (tenant_id, name, credit_limit) VALUES ($1, 'x', -1)", [
        TENANT_A,
      ]),
    ).rejects.toMatchObject({ code: '23514', constraint: 'customers_credit_limit_non_negative' });
    await expect(
      pg.query("INSERT INTO customers (tenant_id, name, status) VALUES ($1, 'x', 'weird')", [
        TENANT_A,
      ]),
    ).rejects.toMatchObject({ code: '23514', constraint: 'customers_status_valid' });
  });

  it('SET LOCAL context does not leak across transactions on a reused connection', async () => {
    await asTenant(TENANT_A, async () => undefined);
    const rows = await asTenant(null, async () => (await pg.query('SELECT * FROM customers')).rows);
    expect(rows).toHaveLength(0);
    const { rows: setting } = await pg.query("SELECT current_setting('app.tenant_id', true) AS t");
    expect(setting[0].t === '' || setting[0].t === null).toBe(true);
  });

  it('tenant_id_by_slug is the only lookup that crosses the boundary', async () => {
    const id = await asTenant(
      null,
      async () => (await pg.query("SELECT tenant_id_by_slug('tenant-b') AS id")).rows[0].id,
    );
    expect(id).toBe(TENANT_B);
  });

  it('permission catalog in the database matches the domain catalog', async () => {
    const { PERMISSIONS } = await import('../../src/domain/permissions');
    const { rows } = await pg.query('SELECT code FROM permissions ORDER BY code');
    expect(rows.map((r) => r.code)).toEqual([...PERMISSIONS].sort());
  });
});
