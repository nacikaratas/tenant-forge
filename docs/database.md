# Database design

PostgreSQL 16. Plain SQL migrations (`migrations/`, node-pg-migrate), queries through Kysely. No ORM.

## ER diagram

```mermaid
erDiagram
  tenants ||--o{ users : "tenant_id"
  tenants ||--o{ roles : "tenant_id"
  tenants ||--o{ customers : "tenant_id"
  users   ||--o{ user_roles : "(tenant_id, user_id)"
  roles   ||--o{ user_roles : "(tenant_id, role_id)"
  roles   ||--o{ role_permissions : "(tenant_id, role_id)"
  permissions ||--o{ role_permissions : "permission"
  users   ||--o{ refresh_tokens : "(tenant_id, user_id)"
  customers ||--o{ record_history : "record_id (logical)"
  tenants ||--o{ audit_log : "tenant_id (logical, partitioned)"

  tenants { uuid id PK  text slug UK  text name }
  users { uuid id PK  uuid tenant_id FK  text email  text password_hash  bool is_active }
  roles { uuid id PK  uuid tenant_id FK  text name  bool is_system }
  permissions { text code PK }
  role_permissions { uuid role_id PK  text permission PK }
  user_roles { uuid user_id PK  uuid role_id PK }
  refresh_tokens { uuid id PK  uuid family_id  text token_hash  timestamptz expires_at  timestamptz revoked_at }
  customers { uuid id PK  uuid tenant_id FK  text name  text tax_no  numeric credit_limit  jsonb attributes  timestamptz sys_from }
  record_history { bigint id PK  tstzrange sys_period  jsonb data }
  audit_log { bigint id  timestamptz occurred_at "PK(occurred_at,id), RANGE partition key"  jsonb diff }
```

## Row-Level Security

Every tenant table: `ENABLE ROW LEVEL SECURITY` + `POLICY tenant_isolation FOR ALL TO tf_app USING (tenant_id = current_tenant_id()) WITH CHECK (tenant_id = current_tenant_id())`.
`audit_log` and `record_history` split the policy into SELECT and INSERT (no UPDATE/DELETE policy and no privilege).
`tenants` uses `id = current_tenant_id()`, which lets a new tenant insert exactly its own row during sign-up.
`tenant_id_by_slug(text)` is a `SECURITY DEFINER` function (granted to `tf_app`) so a login can resolve a slug before any tenant context exists.

## Constraints that carry business rules

| Constraint | Rule |
|---|---|
| `UNIQUE (tenant_id, id)` + composite FKs | A child row can only reference a parent in the **same** tenant |
| `users_tenant_email_key` | E-mail unique per tenant, not globally |
| `customers_tenant_tax_no_key` (partial unique) | Tax number unique per tenant; `NULL`s never collide |
| `customers_credit_limit_non_negative`, `customers_status_valid` | Domain rules duplicated in the database |
| `users_email_normalised` | E-mail stored lower-cased |
| `tenants_slug_format` | Slug shape validated in SQL as well as in code |
| `record_history_no_overlap` (EXCLUDE gist) | One record cannot have two versions valid at the same instant |
| `audit_log_immutable` trigger + missing privileges | Append-only |

## Index rationale

| Index | Serves | Why |
|---|---|---|
| `users (tenant_id, email)` UNIQUE | login lookup | `tenant_id` first: every policy predicate and every query is tenant-scoped |
| `customers (tenant_id, lower(name) text_pattern_ops)` | `GET /customers?q=` prefix search | `text_pattern_ops` lets `LIKE 'abc%'` use the index regardless of collation |
| `customers (tenant_id, tax_no) WHERE tax_no IS NOT NULL` | uniqueness | partial: no index entries for customers without a tax number |
| `refresh_tokens (family_id)` | revoke a token family | reuse detection touches every token of one login |
| `refresh_tokens (user_id) WHERE revoked_at IS NULL` | "live sessions of a user" | partial index stays tiny: revoked tokens are the vast majority |
| `audit_log (tenant_id, table_name, record_id, occurred_at DESC)` | history of one record | exact-match prefix + newest first |
| `audit_log (tenant_id, occurred_at DESC)` | tenant-wide feed | each partition gets its own copy |
| `record_history_no_overlap` (GiST on table_name, record_id, sys_period) | time-travel lookup **and** the overlap constraint | one index, two jobs (see plan below) |

## Partitioned audit log

`audit_log` is `PARTITION BY RANGE (occurred_at)`, one partition per month (`audit_log_2026_12`, ...), plus `audit_log_default`.
The primary key is `(occurred_at, id)` because a PK on a partitioned table must include the partition key.
`ensure_audit_partition(date)` is idempotent; the API calls it at start-up for the current and next 3 months, and the first migration pre-creates `-1 … +3` months.

### EXPLAIN ANALYZE — month-bounded audit query (400 025 rows, 17 partitions)

```
Limit (actual rows=50 loops=1)
  Buffers: shared hit=52
  ->  Merge Append (actual rows=50 loops=1)
        Sort Key: audit_log.occurred_at DESC
        Subplans Removed: 16
        ->  Index Scan using audit_log_2026_09_tenant_id_occurred_at_idx on audit_log_2026_09
              Index Cond: ((tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid)
                           AND (occurred_at >= date_trunc('month', now() - '3 mons'::interval))
                           AND (occurred_at <  date_trunc('month', now() - '2 mons'::interval)))
              Filter: (table_name = 'bulk'::text)
Execution Time: 0.247 ms
```

`Subplans Removed: 16`: 16 of 17 partitions were pruned at executor start (the bounds depend on `now()`, so pruning is a run-time decision). Note how the RLS predicate (`tenant_id = current_tenant_id()`) is pushed into the index condition: RLS costs nothing here because `tenant_id` leads the index.
Full output: [explain-audit-partition-pruning.txt](explain-audit-partition-pruning.txt).

### EXPLAIN ANALYZE — time-travel lookup

```
Index Scan using record_history_no_overlap on record_history (actual rows=0 loops=1)
  Index Cond: ((table_name = 'customers'::text) AND (record_id = '…'::uuid))
  Filter: ((tenant_id = …) AND (sys_period @> (now() - '00:00:05'::interval)))
Execution Time: 0.762 ms
```

The GiST index that enforces "no overlapping versions" is also the access path for "as of T" queries. Full output: [explain-history-as-of.txt](explain-history-as-of.txt).

## Operations

- **Retention:** `ALTER TABLE audit_log DETACH PARTITION audit_log_2025_01;` then archive or drop. Dropping a partition is instant and bypasses the row-level append-only trigger by design.
- **Scheduler:** run `SELECT ensure_audit_partition(...)` monthly (pg_cron or the app's start-up hook).
- **Roles:** the connection user owns the schema (migrations); `tf_app` (NOLOGIN, NOBYPASSRLS) is what every request runs as.
