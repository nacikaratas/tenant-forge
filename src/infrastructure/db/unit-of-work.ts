import { Kysely, Transaction, sql } from 'kysely';
import {
  TenantContext,
  TenantDirectory,
  TenantTx,
  TenantUnitOfWork,
} from '../../application/ports';
import { Database } from './schema';
import {
  KyselyAuditRepository,
  KyselyCustomerRepository,
  KyselyRefreshTokenRepository,
  KyselyRoleRepository,
  KyselyTenantRepository,
  KyselyUserRepository,
} from './repositories';

/** The non-BYPASSRLS role every tenant transaction drops to (created by the first migration). */
export const APP_ROLE = 'tf_app';

/**
 * The heart of tenant isolation. Every unit of work:
 *   1. opens a transaction,
 *   2. `SET LOCAL ROLE tf_app`      -> RLS policies now apply, even if the pool connects as owner/superuser,
 *   3. `set_config(..., true)`      -> tenant and actor are scoped to THIS transaction (SET LOCAL semantics),
 *      so a pooled connection can never leak one tenant's context into the next request.
 */
export class KyselyTenantUnitOfWork implements TenantUnitOfWork, TenantDirectory {
  constructor(private readonly db: Kysely<Database>) {}

  async run<T>(ctx: TenantContext, work: (tx: TenantTx) => Promise<T>): Promise<T> {
    return this.db.transaction().execute(async (trx) => {
      await this.enter(trx, ctx);
      return work(this.bind(trx, ctx.tenantId));
    });
  }

  async resolveSlug(slug: string): Promise<string | null> {
    return this.db.transaction().execute(async (trx) => {
      await sql.raw(`SET LOCAL ROLE ${APP_ROLE}`).execute(trx);
      const { rows } = await sql<{
        id: string | null;
      }>`SELECT tenant_id_by_slug(${slug}) AS id`.execute(trx);
      return rows[0]?.id ?? null;
    });
  }

  private async enter(trx: Transaction<Database>, ctx: TenantContext): Promise<void> {
    await sql.raw(`SET LOCAL ROLE ${APP_ROLE}`).execute(trx);
    await sql`SELECT set_config('app.tenant_id', ${ctx.tenantId}, true),
                     set_config('app.user_id', ${ctx.userId ?? ''}, true)`.execute(trx);
  }

  private bind(trx: Transaction<Database>, tenantId: string): TenantTx {
    return {
      tenants: new KyselyTenantRepository(trx),
      users: new KyselyUserRepository(trx, tenantId),
      roles: new KyselyRoleRepository(trx, tenantId),
      refreshTokens: new KyselyRefreshTokenRepository(trx, tenantId),
      customers: new KyselyCustomerRepository(trx, tenantId),
      audit: new KyselyAuditRepository(trx),
    };
  }
}
