/**
 * Produces docs/screenshots/* and docs/explain-*.txt from a running stack (docker compose up):
 * seeds demo data via the API, bulk-loads audit volume with SQL, then drives the admin UI with Playwright.
 */
import fs from 'node:fs';
import path from 'node:path';
import { chromium, Page } from 'playwright';
import { Client } from 'pg';
import { API, DEMO_PASSWORD, call, seedDemo } from './seed';

const ADMIN = process.env.ADMIN_URL ?? 'http://localhost:3001';
const DATABASE_URL =
  process.env.DATABASE_URL ?? 'postgres://tenantforge:tenantforge@localhost:5432/tenantforge';
const OUT = path.resolve(__dirname, '../docs/screenshots');
const DOCS = path.resolve(__dirname, '../docs');
const BULK_AUDIT_ROWS = 400_000;

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');

function card(title: string, subtitle: string, body: string, width = 1180): string {
  return `<html><body style="margin:0;background:#0d1117;font-family:ui-monospace,Consolas,monospace;color:#c9d1d9">
  <div style="padding:20px 26px;width:${width}px">
    <div style="font:600 18px system-ui;color:#58a6ff">${esc(title)}</div>
    <div style="font:13px system-ui;color:#8b949e;margin:4px 0 14px">${esc(subtitle)}</div>
    <pre style="margin:0;font-size:13px;line-height:1.5;white-space:pre-wrap">${body}</pre></div></body></html>`;
}

async function renderCard(page: Page, file: string, html: string): Promise<void> {
  await page.setContent(html);
  await page.screenshot({ path: path.join(OUT, file), fullPage: true });
  console.log('wrote', file);
}

async function asTenant<T>(pg: Client, tenantId: string | null, fn: () => Promise<T>): Promise<T> {
  await pg.query('BEGIN');
  try {
    await pg.query('SET LOCAL ROLE tf_app');
    if (tenantId) await pg.query("SELECT set_config('app.tenant_id', $1, true)", [tenantId]);
    return await fn();
  } finally {
    await pg.query('ROLLBACK');
  }
}

async function main(): Promise<void> {
  fs.mkdirSync(OUT, { recursive: true });
  const { acme } = await seedDemo();

  const pg = new Client({ connectionString: DATABASE_URL });
  await pg.connect();
  const tenants = (await pg.query('SELECT id, slug FROM tenants')).rows as {
    id: string;
    slug: string;
  }[];
  const acmeId = tenants.find((t) => t.slug === 'acme')?.id as string;
  const globexId = tenants.find((t) => t.slug === 'globex')?.id as string;

  // ---- bulk-load audit history across 12 monthly partitions (volume for the EXPLAIN demo)
  const { rows: cnt } = await pg.query(
    "SELECT count(*)::int AS n FROM audit_log WHERE table_name = 'bulk'",
  );
  if (cnt[0].n === 0) {
    console.log(`Bulk-loading ${BULK_AUDIT_ROWS} audit rows over 12 months...`);
    await pg.query(
      'SELECT ensure_audit_partition((now() - make_interval(months => m))::date) FROM generate_series(1, 12) AS m',
    );
    await pg.query(
      `INSERT INTO audit_log (occurred_at, tenant_id, table_name, record_id, operation, diff)
       SELECT now() - (random() * interval '365 days'), $1, 'bulk', gen_random_uuid(),
              (ARRAY['INSERT','UPDATE','DELETE'])[1 + (g % 3)], '{}'::jsonb
         FROM generate_series(1, $2::int) g`,
      [acmeId, BULK_AUDIT_ROWS],
    );
    await pg.query('ANALYZE audit_log');
  }

  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1360, height: 860 } });

  // ---- 1. sign-in
  await page.goto(ADMIN);
  await page.fill('input[name=tenant]', 'acme');
  await page.fill('input[name=email]', 'ada@acme.test');
  await page.fill('input[name=password]', DEMO_PASSWORD);
  await page.screenshot({ path: path.join(OUT, '01-sign-in.png') });

  // ---- 2. customers
  await page.click('button:has-text("Sign in") >> nth=-1');
  await page.waitForSelector('text=Anadolu Lojistik Holding');
  await page.screenshot({ path: path.join(OUT, '02-customers.png') });

  // ---- 3. history + time travel (pick an instant inside the 2nd-oldest version)
  const customers = (
    await call<{ id: string; name: string }[]>('GET', '/customers?q=anadolu', acme.accessToken)
  ).body;
  const history = (
    await call<{ validFrom: string; validTo: string | null }[]>(
      'GET',
      `/customers/${customers[0]?.id}/history`,
      acme.accessToken,
    )
  ).body;
  const target = history[history.length - 2] as { validFrom: string; validTo: string };
  const probe = new Date(Math.ceil(new Date(target.validFrom).getTime() / 1000) * 1000);
  await page.click('text=Anadolu Lojistik Holding');
  await page.waitForSelector('text=Time travel');
  const local = new Date(probe.getTime() - probe.getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 19);
  await page.fill('input[type=datetime-local]', local);
  await page.click('button:has-text("Show")');
  await page.waitForSelector('.time-travel p');
  await page.locator('.time-travel').scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(OUT, '03-history-time-travel.png'), fullPage: true });

  // ---- 4. permission matrix
  await page.click('button:has-text("Roles & permissions")');
  await page.waitForSelector('table.matrix');
  await page.screenshot({ path: path.join(OUT, '04-permission-matrix.png') });

  // ---- 5. audit log
  await page.click('button:has-text("Audit log")');
  await page.selectOption('select', 'customers');
  await page.waitForSelector('.diff del');
  await page.screenshot({ path: path.join(OUT, '05-audit-log.png') });

  // ---- 6. restricted user: a viewer sees only what the matrix grants
  await page.click('button:has-text("Sign out")');
  await page.fill('input[name=tenant]', 'acme');
  await page.fill('input[name=email]', 'zeynep@acme.test');
  await page.fill('input[name=password]', DEMO_PASSWORD);
  await page.click('button:has-text("Sign in") >> nth=-1');
  await page.waitForSelector('text=Customers');
  await page.screenshot({ path: path.join(OUT, '06-viewer-limited-menu.png') });

  // ---- 7. Swagger
  await page.goto(`${API}/docs`);
  await page.waitForSelector('.swagger-ui .opblock-tag');
  await page.screenshot({ path: path.join(OUT, '07-swagger-ui.png') });

  // ---- 8. tenant isolation proof, straight from SQL as the application role
  const lines: string[] = [];
  const run = async (label: string, tenant: string | null, sql: string) => {
    const rows = await asTenant(pg, tenant, async () => (await pg.query(sql)).rows);
    lines.push(
      `<span style="color:#7ee787">-- ${esc(label)}</span>`,
      `<span style="color:#79c0ff">${esc(sql)}</span>`,
    );
    lines.push(
      ...rows.map((r) => '  ' + esc(Object.values(r).join(' | '))),
      `  (${rows.length} rows)`,
      '',
    );
  };
  lines.push(
    '<span style="color:#8b949e">-- role: tf_app (NOSUPERUSER, NOBYPASSRLS). Note: no WHERE tenant_id anywhere.</span>',
    '',
  );
  await run('app.tenant_id = acme', acmeId, 'SELECT name, tax_no FROM customers ORDER BY name');
  await run('app.tenant_id = globex', globexId, 'SELECT name, tax_no FROM customers ORDER BY name');
  await run('no tenant in the session -> fail closed', null, 'SELECT name FROM customers');
  const attack = await asTenant(pg, acmeId, async () => {
    try {
      await pg.query("INSERT INTO customers (tenant_id, name) VALUES ($1, 'planted by acme')", [
        globexId,
      ]);
      return 'unexpectedly succeeded';
    } catch (e) {
      return (e as Error).message;
    }
  });
  lines.push(
    '<span style="color:#7ee787">-- acme tries to INSERT a row owned by globex</span>',
    `<span style="color:#ff7b72">ERROR: ${esc(attack)}</span>`,
  );
  const page2 = await browser.newPage({ viewport: { width: 1240, height: 400 } });
  await renderCard(
    page2,
    '08-tenant-isolation-sql.png',
    card(
      'Row-Level Security: isolation enforced by PostgreSQL',
      'Same table, same query text, different SET LOCAL app.tenant_id',
      lines.join('\n'),
    ),
  );

  // ---- 9. EXPLAIN ANALYZE: partition pruning on the audit log
  const explainSql = `EXPLAIN (ANALYZE, BUFFERS, COSTS OFF, TIMING OFF)
SELECT id, occurred_at, operation FROM audit_log
 WHERE occurred_at >= date_trunc('month', now() - interval '3 months')
   AND occurred_at <  date_trunc('month', now() - interval '2 months')
   AND table_name = 'bulk'
 ORDER BY occurred_at DESC LIMIT 50`;
  const explain = await asTenant(pg, acmeId, async () =>
    (await pg.query(explainSql)).rows.map((r) => r['QUERY PLAN'] as string),
  );
  const total = (await pg.query('SELECT count(*)::int AS n FROM audit_log')).rows[0].n;
  const parts = (
    await pg.query(
      "SELECT count(*)::int AS n FROM pg_inherits WHERE inhparent = 'audit_log'::regclass",
    )
  ).rows[0].n;
  const text = `-- audit_log: ${total} rows in ${parts} partitions (monthly + default)\n${explainSql};\n\n${explain.join('\n')}\n`;
  fs.writeFileSync(path.join(DOCS, 'explain-audit-partition-pruning.txt'), text);

  const explainRecord = await asTenant(pg, acmeId, async () => {
    const id = (await pg.query("SELECT id FROM customers WHERE name LIKE 'Anadolu%'")).rows[0].id;
    const sql = `EXPLAIN (ANALYZE, BUFFERS, COSTS OFF, TIMING OFF)
SELECT data FROM record_history
 WHERE table_name = 'customers' AND record_id = '${id}' AND sys_period @> now() - interval '5 seconds'`;
    return { sql, rows: (await pg.query(sql)).rows.map((r) => r['QUERY PLAN'] as string) };
  });
  fs.writeFileSync(
    path.join(DOCS, 'explain-history-as-of.txt'),
    `${explainRecord.sql};\n\n${explainRecord.rows.join('\n')}\n`,
  );

  await renderCard(
    page2,
    '09-explain-partition-pruning.png',
    card(
      'EXPLAIN ANALYZE: monthly partition pruning on audit_log',
      `${total.toLocaleString()} rows over ${parts} partitions; a one-month filter touches exactly one of them`,
      esc(text),
    ),
  );
  await browser.close();
  await pg.end();
}

main().catch((e: unknown) => {
  console.error(e);
  process.exit(1);
});
