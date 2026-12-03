# tenant-forge

[![CI](https://github.com/nacikaratas/tenant-forge/actions/workflows/ci.yml/badge.svg)](https://github.com/nacikaratas/tenant-forge/actions/workflows/ci.yml)
![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178c6)
![NestJS](https://img.shields.io/badge/NestJS-11-e0234e)
![Next.js](https://img.shields.io/badge/Next.js-15-000000)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-16-336791)
![License](https://img.shields.io/badge/license-MIT-green)

**A multi-tenant SaaS ERP core where tenant isolation is enforced by PostgreSQL Row-Level Security, not by `WHERE tenant_id` clauses an engineer might forget.**
Plus RBAC with a permission matrix, rotating refresh tokens with reuse detection, a trigger-written partitioned audit log and system-versioned history that answers *"what did this record look like 3 days ago?"*.

> Day 02 of the *15 Days / 15 Projects* series: the multi-tenant backbone of a fictional company, "Ledgerline". Day 01: [ledger-core](https://github.com/nacikaratas/ledger-core).

| Customers + version history + time travel | Row-Level Security proof (raw SQL, no WHERE) |
|---|---|
| ![History](docs/screenshots/03-history-time-travel.png) | ![RLS](docs/screenshots/08-tenant-isolation-sql.png) |
| **Permission matrix** | **Audit log written by triggers (diffs)** |
| ![Matrix](docs/screenshots/04-permission-matrix.png) | ![Audit](docs/screenshots/05-audit-log.png) |

More: [sign-in](docs/screenshots/01-sign-in.png) · [customers](docs/screenshots/02-customers.png) · [a viewer's reduced menu](docs/screenshots/06-viewer-limited-menu.png) · [Swagger UI](docs/screenshots/07-swagger-ui.png) · [partition-pruning EXPLAIN ANALYZE](docs/screenshots/09-explain-partition-pruning.png)

## Features

- **Tenant isolation with RLS.** Every tenant table has a policy `tenant_id = current_tenant_id()`. Each unit of work runs `SET LOCAL ROLE tf_app` (no `BYPASSRLS`) and `set_config('app.tenant_id', …, true)`, so context is transaction-local and cannot leak through the connection pool. No tenant in the session ⇒ zero rows (fail closed). Composite FKs `(tenant_id, id)` make cross-tenant references impossible.
- **RBAC + permission matrix.** 9 catalogued permissions, 3 system roles per tenant (`admin`, `manager`, `viewer`), custom roles, user↔role assignment. Permissions are re-read on every request: revoking a role or deactivating a user is effective immediately. The last active admin cannot be removed.
- **Auth.** scrypt password hashing, 15-min JWT access tokens (algorithm pinned), **single-use rotating refresh tokens** stored as SHA-256, **reuse detection** that revokes the whole token family, enumeration-safe login errors.
- **Audit log (triggers).** INSERT/UPDATE/DELETE → `audit_log` with actor, old/new JSONB and a computed **diff**; no-op updates skipped, secrets redacted, append-only, **RANGE-partitioned by month** with automatic partition creation and a default partition.
- **Temporal history.** `customers` is system-versioned: every superseded version is kept with its validity `tstzrange` (`EXCLUDE USING gist` forbids overlaps). `GET /customers/:id/as-of?at=…` time-travels — even for deleted records.
- **Admin panel (Next.js 15).** Sign in / create tenant, customers with version timeline and time-travel, users, role matrix, audit feed with diff highlighting.
- Typed config (zod, fail-fast), central error mapping (domain + PostgreSQL error codes), OpenAPI at `/docs`.

## Architecture

```mermaid
flowchart LR
  UI[Next.js admin panel] -->|JWT| C
  subgraph api [NestJS API]
    direction LR
    subgraph interface [interface / HTTP]
      G[AccessGuard<br/>deny by default] --> C[Controllers + zod pipes]
    end
    subgraph application [application]
      S[Auth / User / Role /<br/>Customer / Audit services]
      P{{Ports}}
    end
    subgraph domain [domain - framework free]
      D[permissions, credentials,<br/>refresh-token rotation rules]
    end
    subgraph infra [infrastructure]
      U[TenantUnitOfWork<br/>SET LOCAL ROLE + app.tenant_id]
      R[Kysely repositories]
      H[scrypt, JWT]
    end
    C --> S --> P
    S --> D
    P -.implemented by.-> U & R & H
  end
  U --> DB[(PostgreSQL 16)]
  subgraph DB
    RLS[RLS policies]
    T[audit + versioning triggers]
    PT[audit_log monthly partitions]
  end
```

Dependencies point inwards: `domain` imports nothing, `application` depends on `domain` and *ports*, `infrastructure` implements the ports, and only `app.module.ts` wires them together.

## Tech stack

NestJS 11 · TypeScript (strict) · PostgreSQL 16 (RLS, partitioning, GiST/EXCLUDE, triggers) · Kysely · node-pg-migrate (plain SQL) · zod · jsonwebtoken · Node `crypto.scrypt` · Next.js 15 / React 19 · Jest + Testcontainers + supertest · Playwright (screenshots) · ESLint + Prettier · Docker Compose · GitHub Actions.

## Quick start

```bash
docker compose up --build
#  API + Swagger  http://localhost:3000/docs
#  Admin panel    http://localhost:3001  (click "Create tenant", or seed demo data:)
npm ci && npm run seed      # tenants acme / globex, users ada@acme.test … password Passw0rd-demo1
```

Local development (Node 20+, a PostgreSQL 16):

```bash
cp .env.example .env        # then export the variables (or use your shell's dotenv)
npm run migrate && npm run dev                 # API on :3000
cd admin && npm ci && npm run dev              # panel on :3001
```

## API examples

```bash
# create a tenant (default roles + first admin in one transaction)
curl -X POST localhost:3000/auth/register -H 'content-type: application/json' \
  -d '{"tenantName":"Acme","slug":"acme","email":"ada@acme.test","password":"Passw0rd-demo1","displayName":"Ada"}'

# sign in, call the API
TOKEN=$(curl -s -X POST localhost:3000/auth/login -H 'content-type: application/json' \
  -d '{"tenant":"acme","email":"ada@acme.test","password":"Passw0rd-demo1"}' | jq -r .accessToken)
curl -X POST localhost:3000/customers -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"name":"Anadolu Lojistik","taxNo":"1234567890","creditLimit":"25000"}'

# what did customer X look like at 09:00 UTC on 1 Dec?
curl "localhost:3000/customers/<id>/as-of?at=2026-12-01T09:00:00Z" -H "authorization: Bearer $TOKEN"
curl localhost:3000/customers/<id>/history           -H "authorization: Bearer $TOKEN"

# who changed what (cursor pagination, newest first)
curl "localhost:3000/audit-log?table=customers&limit=20" -H "authorization: Bearer $TOKEN"

# rotate tokens (each refresh token works exactly once)
curl -X POST localhost:3000/auth/refresh -H 'content-type: application/json' -d '{"refreshToken":"…"}'
```

Errors share one shape: `{"error": {"code": "FORBIDDEN", "message": "...", "details": {...}}}`.

## Tests

```bash
npm run test:unit     # 35 unit tests, domain coverage 100 % (≥ 80 % enforced)
npm test              # + 47 integration tests on a real PostgreSQL 16 (Testcontainers; needs Docker)
```

| Suite | What it proves |
|---|---|
| `unit/domain`, `unit/security` | password/slug policy, permission checks, refresh-token decisions, scrypt, JWT (tampering, `alg: none`, expiry), config |
| `integration/rls` (13) | as `tf_app`: own rows only with **no WHERE**, fail-closed without tenant, cross-tenant UPDATE/DELETE = 0 rows, cross-tenant INSERT/UPDATE rejected, composite FKs, per-tenant uniqueness, CHECKs, no context leak between transactions |
| `integration/audit-history` (13) | diff/actor/redaction, no-op skipping, append-only (even for the owner), monthly partitions + default partition + **partition pruning**, time-travel at 4 instants incl. after delete, `EXCLUDE` overlap rejection |
| `integration/api` (21) | register/login/enumeration safety, token tampering, immediate deactivation, **rotation + reuse detection**, RBAC matrix per endpoint, custom roles take effect instantly, last-admin protection, **200 interleaved requests on a shared pool never cross tenants**, cursor pagination, as-of API |

## Project structure

```
src/
  domain/          permissions, credentials policy, refresh-token rules (pure TypeScript)
  application/     use cases + ports (AuthService, UserService, RoleService, CustomerService…)
  infrastructure/  Kysely repositories, RLS unit of work, partitions, scrypt, JWT
  interface/http/  controllers, access guard, zod schemas, exception filter
  app.module.ts    composition root
migrations/        versioned SQL: schema + RLS, audit + history triggers
admin/             Next.js admin panel
test/              unit/ + integration/ (Testcontainers)
scripts/           seed.ts, screenshots.ts, migrate.ts
docs/              database.md, adr/, screenshots/, explain-*.txt
```

## Engineering decisions

- [ADR-001 — Shared schema + Row-Level Security instead of schema-per-tenant](docs/adr/001-rls-over-schema-per-tenant.md)
- [ADR-002 — Short-lived JWTs + rotating single-use refresh tokens with reuse detection](docs/adr/002-rotating-refresh-tokens-with-reuse-detection.md)
- [ADR-003 — Audit log and temporal history written by database triggers](docs/adr/003-trigger-based-audit-and-system-versioning.md)
- [Database design, indexes and EXPLAIN ANALYZE output](docs/database.md)

## Roadmap

- Login rate limiting / lockout, TOTP 2FA, e-mail invitation flow
- `FORCE ROW LEVEL SECURITY` + a dedicated migration role (owner never used at runtime)
- Scheduled partition maintenance with `pg_cron`, retention job that archives to object storage
- Generic `record_history` for more tables (roles, users) and a diff viewer between two versions
- Per-tenant usage metering and plan limits; tenant-level data export / deletion (GDPR)
- Playwright end-to-end tests for the admin panel

## Live demo

No hosted demo (zero-budget policy). To deploy for free: create a Neon (PostgreSQL) project → copy the connection string → deploy this repo's `Dockerfile` on Render/Koyeb as a web service with `DATABASE_URL`, `JWT_SECRET` (32+ random chars) and `CORS_ORIGIN` set (migrations run at container start) → deploy `admin/` on Vercel with `NEXT_PUBLIC_API_URL` pointing at the API.

## License

MIT

---

## 🇹🇷 Türkçe Özet

**tenant-forge**, çok kiracılı (multi-tenant) bir SaaS ERP çekirdeğidir. Kiracı izolasyonu uygulama kodundaki `WHERE tenant_id` filtrelerine değil, **PostgreSQL Row-Level Security** politikalarına emanet edilir: her işlem `SET LOCAL ROLE tf_app` ve `set_config('app.tenant_id', …, true)` ile çalışır; kiracı bilgisi yoksa hiç satır dönmez (fail closed). RBAC ile izin matrisi, tek kullanımlık **dönen refresh token'lar ve yeniden kullanım tespiti**, trigger tabanlı ve **aylık partition'lı audit log** (JSONB diff, parola gizleme), ayrıca "bu kayıt 3 gün önce neydi?" sorusunu yanıtlayan **zaman yolculuğu** (system-versioned history + `EXCLUDE` constraint) vardır. 82 test (35 unit + 47 Testcontainers entegrasyon) geçer. Hızlı başlangıç: `docker compose up --build` → API `http://localhost:3000/docs`, panel `http://localhost:3001`.
