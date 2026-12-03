# ADR-003 — Audit log and temporal history written by database triggers

**Status:** accepted · **Date:** 2026-12-03

## Context
Auditors ask two different questions: *"who changed what?"* and *"what did this record look like on 1 December?"*. Application-level logging misses changes made by migrations, admin SQL or another service.

## Decision
Two complementary mechanisms, both in PostgreSQL triggers so no write path can skip them:

1. **`audit_log`** — one row per INSERT/UPDATE/DELETE with actor (`app.user_id`), old/new JSONB and a computed **diff** (`jsonb_diff`). Properties: no-op updates are skipped, bookkeeping columns (`updated_at`, `sys_from`) are ignored, secrets (`password_hash`) are redacted. The table is **RANGE-partitioned by month**, has `INSERT`/`SELECT` privileges only for the app role plus a trigger that rejects UPDATE/DELETE for everyone, and a DEFAULT partition as a safety net. `ensure_audit_partition()` creates months ahead; retention = `DETACH PARTITION` + archive.
2. **`record_history` (system-versioned)** — when a `customers` row is updated or deleted, the old version is copied to `record_history` with `sys_period tstzrange` = [when it became current, now). "As of T" = the history row whose period contains T, or the live row if `sys_from <= T`. An `EXCLUDE USING gist (table_name =, record_id =, sys_period &&)` constraint makes overlapping versions impossible, and its index doubles as the lookup index.

## Consequences
+ Complete, tamper-resistant trail, including deletes; time-travel works for deleted rows too.
+ Partition pruning keeps month-bounded audit queries fast (`docs/explain-audit-partition-pruning.txt`: 16 of 17 partitions removed).
− Write amplification: each change writes 1–2 extra rows. Acceptable for master data; unsuitable for high-churn tables.
− `to_jsonb(OLD)` stores numbers as JSON numbers (`credit_limit` goes through a float in the API's as-of path for historical rows). For money-critical history, store numerics as text.
− Versions created and replaced within one transaction are intentionally collapsed (they never existed to other sessions).

## Alternatives considered
- Application-level audit (interceptors/ORM hooks) — misses SQL-level changes.
- `temporal_tables` / pgaudit extensions — great, but not available on every managed Postgres; plain triggers are portable.
- Event sourcing for the whole system — see Day 04 (`walletstream`) for the comparison.
