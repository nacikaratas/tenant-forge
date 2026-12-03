# ADR-001 — Shared schema + Row-Level Security instead of schema-per-tenant

**Status:** accepted · **Date:** 2026-12-03

## Context
A B2B SaaS must keep tenants strictly apart. The three classic options:

| | Isolation | Ops cost | Cross-tenant analytics | Scales to 10⁴+ tenants |
|---|---|---|---|---|
| Database-per-tenant | strongest | very high (connections, backups, migrations ×N) | hard | no |
| **Schema-per-tenant** | strong | high: migrations ×N, `pg_catalog` bloat, connection/search_path juggling | hard | poor (catalog size, slow `pg_dump`) |
| **Shared tables + `tenant_id` + RLS** | strong *if enforced in the database* | low: one migration, one pool | easy | yes |

The usual failure of shared tables is a forgotten `WHERE tenant_id = ?` in one query.

## Decision
Shared tables with a `tenant_id` column on every row, **and the filter is applied by PostgreSQL, not by the application**:

1. Every tenant table has `ENABLE ROW LEVEL SECURITY` and one policy `USING (tenant_id = current_tenant_id()) WITH CHECK (tenant_id = current_tenant_id())`.
2. `current_tenant_id()` reads `current_setting('app.tenant_id', true)`; unset → `NULL` → no rows (**fail closed**).
3. The app pool connects as a privileged role but every unit of work runs `SET LOCAL ROLE tf_app` (a role without `BYPASSRLS`) and `set_config('app.tenant_id', $1, true)`. Both are transaction-local, so a pooled connection cannot leak a tenant into the next request (tested with 200 interleaved requests).
4. Composite foreign keys `(tenant_id, id)` make cross-tenant references impossible even for the table owner.
5. Uniqueness is per tenant (`UNIQUE (tenant_id, email)`, partial unique index on `(tenant_id, tax_no)`).

## Consequences
+ A repository can omit the tenant filter and still return only the caller's rows — the SQL in `test/integration/rls.test.ts` proves it with no application code involved.
+ One migration, one connection pool, cheap cross-tenant analytics for the operator (as the owner role).
− Superusers and roles with `BYPASSRLS` ignore RLS; the application must never use them directly (hence `SET LOCAL ROLE`). Table owners also bypass unless `FORCE ROW LEVEL SECURITY` is set; we deliberately keep the owner usable for migrations and system tasks and rely on the role switch.
− Policies add a small per-row predicate; `tenant_id` therefore leads every index (see `docs/database.md`).
− Noisy-neighbour isolation (CPU/IO) is not provided; for very large tenants a dedicated database can be added later without changing the schema.

## Alternatives considered
- Schema-per-tenant — rejected: operational cost grows linearly with tenants and still needs `search_path` discipline in code.
- Application-level `WHERE tenant_id` via a repository base class — rejected: one raw query or one new developer bypasses it silently.
