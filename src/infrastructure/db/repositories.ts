import { Kysely, Transaction, sql } from 'kysely';
import { Customer, CustomerStatus } from '../../domain/customer';
import {
  AuditEntry,
  AuditQuery,
  AuditRepository,
  CustomerPatch,
  CustomerRepository,
  CustomerVersion,
  NewCustomer,
  RefreshTokenRepository,
  RoleRecord,
  RoleRepository,
  RoleSummary,
  TenantRepository,
  UserRecord,
  UserRepository,
  UserWithSecret,
} from '../../application/ports';
import { Database } from './schema';

type Trx = Transaction<Database> | Kysely<Database>;

export class KyselyTenantRepository implements TenantRepository {
  constructor(private readonly trx: Trx) {}

  async create(input: { id: string; slug: string; name: string }): Promise<void> {
    await this.trx.insertInto('tenants').values(input).execute();
  }

  async findCurrent() {
    const row = await this.trx
      .selectFrom('tenants')
      .select(['id', 'slug', 'name'])
      .where('id', '=', sql<string>`current_tenant_id()`)
      .executeTakeFirst();
    return row ?? null;
  }
}

export class KyselyUserRepository implements UserRepository {
  constructor(
    private readonly trx: Trx,
    private readonly tenantId: string,
  ) {}

  async create(input: { id?: string; email: string; passwordHash: string; displayName: string }) {
    const row = await this.trx
      .insertInto('users')
      .values({
        ...(input.id ? { id: input.id } : {}),
        tenant_id: this.tenantId,
        email: input.email,
        password_hash: input.passwordHash,
        display_name: input.displayName,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    return (await this.findById(row.id)) as UserRecord;
  }

  async findByEmail(email: string): Promise<UserWithSecret | null> {
    const row = await this.trx
      .selectFrom('users')
      .select('id')
      .select('password_hash')
      .where('email', '=', email)
      .executeTakeFirst();
    if (!row) return null;
    const user = (await this.findById(row.id)) as UserRecord;
    return { ...user, passwordHash: row.password_hash };
  }

  async findById(id: string): Promise<UserRecord | null> {
    return (await this.load(id))[0] ?? null;
  }

  list(): Promise<UserRecord[]> {
    return this.load();
  }

  async update(id: string, patch: { displayName?: string; isActive?: boolean }): Promise<void> {
    await this.trx
      .updateTable('users')
      .set({
        ...(patch.displayName !== undefined ? { display_name: patch.displayName } : {}),
        ...(patch.isActive !== undefined ? { is_active: patch.isActive } : {}),
        updated_at: new Date(),
      })
      .where('id', '=', id)
      .execute();
  }

  async setRoles(userId: string, roleIds: string[]): Promise<void> {
    await this.trx.deleteFrom('user_roles').where('user_id', '=', userId).execute();
    if (roleIds.length === 0) return;
    await this.trx
      .insertInto('user_roles')
      .values(roleIds.map((role_id) => ({ tenant_id: this.tenantId, user_id: userId, role_id })))
      .execute();
  }

  async permissionsOf(userId: string): Promise<string[]> {
    const rows = await this.trx
      .selectFrom('user_roles as ur')
      .innerJoin('role_permissions as rp', 'rp.role_id', 'ur.role_id')
      .select('rp.permission')
      .distinct()
      .where('ur.user_id', '=', userId)
      .execute();
    return rows.map((r) => r.permission);
  }

  async countActiveWithRole(roleId: string, excludingUserId: string): Promise<number> {
    const row = await this.trx
      .selectFrom('user_roles as ur')
      .innerJoin('users as u', 'u.id', 'ur.user_id')
      .select((eb) => eb.fn.countAll<string>().as('n'))
      .where('ur.role_id', '=', roleId)
      .where('u.is_active', '=', true)
      .where('u.id', '!=', excludingUserId)
      .executeTakeFirstOrThrow();
    return Number(row.n);
  }

  private async load(id?: string): Promise<UserRecord[]> {
    let users = this.trx
      .selectFrom('users')
      .select(['id', 'email', 'display_name', 'is_active', 'created_at'])
      .orderBy('created_at')
      .orderBy('id');
    if (id) users = users.where('id', '=', id);
    const rows = await users.execute();
    if (rows.length === 0) return [];
    const memberships = await this.trx
      .selectFrom('user_roles as ur')
      .innerJoin('roles as r', 'r.id', 'ur.role_id')
      .select(['ur.user_id', 'r.id as role_id', 'r.name'])
      .where(
        'ur.user_id',
        'in',
        rows.map((r) => r.id),
      )
      .orderBy('r.name')
      .execute();
    const byUser = new Map<string, RoleSummary[]>();
    for (const m of memberships) {
      byUser.set(m.user_id, [...(byUser.get(m.user_id) ?? []), { id: m.role_id, name: m.name }]);
    }
    return rows.map((r) => ({
      id: r.id,
      email: r.email,
      displayName: r.display_name,
      isActive: r.is_active,
      createdAt: r.created_at,
      roles: byUser.get(r.id) ?? [],
    }));
  }
}

interface RoleRow {
  id: string;
  name: string;
  description: string;
  is_system: boolean;
  permissions: string[];
}

export class KyselyRoleRepository implements RoleRepository {
  constructor(
    private readonly trx: Trx,
    private readonly tenantId: string,
  ) {}

  async create(input: { name: string; description: string; isSystem?: boolean }) {
    const row = await this.trx
      .insertInto('roles')
      .values({
        tenant_id: this.tenantId,
        name: input.name,
        description: input.description,
        is_system: input.isSystem ?? false,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    return (await this.findById(row.id)) as RoleRecord;
  }

  async findById(id: string): Promise<RoleRecord | null> {
    return (await this.query(sql`WHERE r.id = ${id}`))[0] ?? null;
  }

  async findByName(name: string): Promise<RoleRecord | null> {
    return (await this.query(sql`WHERE r.name = ${name}`))[0] ?? null;
  }

  list(): Promise<RoleRecord[]> {
    return this.query(sql``);
  }

  async setPermissions(roleId: string, permissions: string[]): Promise<void> {
    await this.trx.deleteFrom('role_permissions').where('role_id', '=', roleId).execute();
    if (permissions.length === 0) return;
    await this.trx
      .insertInto('role_permissions')
      .values(
        [...new Set(permissions)].map((permission) => ({
          tenant_id: this.tenantId,
          role_id: roleId,
          permission,
        })),
      )
      .execute();
  }

  async delete(id: string): Promise<void> {
    await this.trx.deleteFrom('roles').where('id', '=', id).execute();
  }

  async existing(ids: string[]): Promise<string[]> {
    if (ids.length === 0) return [];
    const rows = await this.trx.selectFrom('roles').select('id').where('id', 'in', ids).execute();
    return rows.map((r) => r.id);
  }

  private async query(where: ReturnType<typeof sql>): Promise<RoleRecord[]> {
    const { rows } = await sql<RoleRow>`
      SELECT r.id, r.name, r.description, r.is_system,
             COALESCE(array_agg(rp.permission ORDER BY rp.permission)
                      FILTER (WHERE rp.permission IS NOT NULL), '{}') AS permissions
        FROM roles r
        LEFT JOIN role_permissions rp ON rp.role_id = r.id
        ${where}
       GROUP BY r.id
       ORDER BY r.is_system DESC, r.name`.execute(this.trx);
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      description: r.description,
      isSystem: r.is_system,
      permissions: r.permissions,
    }));
  }
}

export class KyselyRefreshTokenRepository implements RefreshTokenRepository {
  constructor(
    private readonly trx: Trx,
    private readonly tenantId: string,
  ) {}

  async insert(input: {
    id: string;
    userId: string;
    familyId: string;
    tokenHash: string;
    expiresAt: Date;
  }): Promise<void> {
    await this.trx
      .insertInto('refresh_tokens')
      .values({
        id: input.id,
        tenant_id: this.tenantId,
        user_id: input.userId,
        family_id: input.familyId,
        token_hash: input.tokenHash,
        expires_at: input.expiresAt,
        revoked_at: null,
        replaced_by: null,
      })
      .execute();
  }

  async findById(id: string) {
    const row = await this.trx
      .selectFrom('refresh_tokens')
      .selectAll()
      .where('id', '=', id)
      .executeTakeFirst();
    if (!row) return null;
    return {
      id: row.id,
      familyId: row.family_id,
      userId: row.user_id,
      expiresAt: row.expires_at,
      revokedAt: row.revoked_at,
      tokenHash: row.token_hash,
    };
  }

  async markRotated(id: string, replacedBy: string, now: Date): Promise<void> {
    await this.trx
      .updateTable('refresh_tokens')
      .set({ revoked_at: now, replaced_by: replacedBy })
      .where('id', '=', id)
      .execute();
  }

  async revokeFamily(familyId: string, now: Date): Promise<number> {
    const result = await this.trx
      .updateTable('refresh_tokens')
      .set({ revoked_at: now })
      .where('family_id', '=', familyId)
      .where('revoked_at', 'is', null)
      .executeTakeFirst();
    return Number(result.numUpdatedRows);
  }
}

interface CustomerRow {
  id: string;
  name: string;
  email: string | null;
  tax_no: string | null;
  credit_limit: string | number;
  status: string;
  attributes: Record<string, unknown>;
  created_at: Date | string;
  updated_at: Date | string;
}

/** Works for table rows and for `to_jsonb(row)` snapshots stored in record_history. */
export function toCustomer(row: CustomerRow): Customer {
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    taxNo: row.tax_no,
    creditLimit: Number(row.credit_limit).toFixed(4),
    status: row.status as CustomerStatus,
    attributes: row.attributes,
    createdAt: new Date(row.created_at),
    updatedAt: new Date(row.updated_at),
  };
}

export class KyselyCustomerRepository implements CustomerRepository {
  constructor(
    private readonly trx: Trx,
    private readonly tenantId: string,
  ) {}

  async create(input: NewCustomer): Promise<Customer> {
    const row = await this.trx
      .insertInto('customers')
      .values({
        tenant_id: this.tenantId,
        name: input.name,
        email: input.email ?? null,
        tax_no: input.taxNo ?? null,
        credit_limit: input.creditLimit ?? '0',
        status: input.status ?? 'active',
        attributes: JSON.stringify(input.attributes ?? {}),
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    return toCustomer(row);
  }

  async findById(id: string): Promise<Customer | null> {
    const row = await this.trx
      .selectFrom('customers')
      .selectAll()
      .where('id', '=', id)
      .executeTakeFirst();
    return row ? toCustomer(row) : null;
  }

  async list(query: { search?: string; limit: number; offset: number }): Promise<Customer[]> {
    let q = this.trx.selectFrom('customers').selectAll();
    if (query.search) {
      // prefix search served by customers_tenant_name_idx (lower(name) text_pattern_ops)
      const escaped = query.search.toLowerCase().replace(/[\\%_]/g, (c) => `\\${c}`);
      q = q.where(sql<boolean>`lower(name) LIKE ${escaped + '%'}`);
    }
    const rows = await q
      .orderBy(sql`lower(name)`)
      .orderBy('id')
      .limit(query.limit)
      .offset(query.offset)
      .execute();
    return rows.map(toCustomer);
  }

  async update(id: string, patch: CustomerPatch): Promise<Customer | null> {
    const set = {
      ...(patch.name !== undefined ? { name: patch.name } : {}),
      ...(patch.email !== undefined ? { email: patch.email } : {}),
      ...(patch.taxNo !== undefined ? { tax_no: patch.taxNo } : {}),
      ...(patch.creditLimit !== undefined ? { credit_limit: patch.creditLimit } : {}),
      ...(patch.status !== undefined ? { status: patch.status } : {}),
      ...(patch.attributes !== undefined ? { attributes: JSON.stringify(patch.attributes) } : {}),
    };
    if (Object.keys(set).length === 0) return this.findById(id);
    const row = await this.trx
      .updateTable('customers')
      .set(set)
      .where('id', '=', id)
      .returningAll()
      .executeTakeFirst();
    return row ? toCustomer(row) : null;
  }

  async delete(id: string): Promise<boolean> {
    const result = await this.trx.deleteFrom('customers').where('id', '=', id).executeTakeFirst();
    return Number(result.numDeletedRows) > 0;
  }

  async asOf(id: string, at: Date): Promise<Customer | null> {
    const { rows } = await sql<{ data: CustomerRow }>`
      SELECT data FROM record_history
       WHERE table_name = 'customers' AND record_id = ${id} AND sys_period @> ${at}::timestamptz
      UNION ALL
      SELECT to_jsonb(c) FROM customers c
       WHERE c.id = ${id} AND c.sys_from <= ${at}::timestamptz`.execute(this.trx);
    return rows[0] ? toCustomer(rows[0].data) : null;
  }

  async versions(id: string): Promise<CustomerVersion[]> {
    const { rows } = await sql<{
      valid_from: Date;
      valid_to: Date | null;
      operation: CustomerVersion['operation'];
      ended_by: string | null;
      data: CustomerRow;
    }>`
      SELECT lower(sys_period) AS valid_from, upper(sys_period) AS valid_to, operation,
             changed_by AS ended_by, data
        FROM record_history WHERE table_name = 'customers' AND record_id = ${id}
      UNION ALL
      SELECT c.sys_from, NULL::timestamptz, 'CURRENT', NULL::uuid, to_jsonb(c)
        FROM customers c WHERE c.id = ${id}
      ORDER BY valid_from DESC`.execute(this.trx);
    return rows.map((r) => ({
      validFrom: r.valid_from,
      validTo: r.valid_to,
      operation: r.operation,
      endedBy: r.ended_by,
      customer: toCustomer(r.data),
    }));
  }
}

interface AuditRow {
  id: string;
  occurred_at: Date;
  table_name: string;
  record_id: string;
  operation: AuditEntry['operation'];
  actor_id: string | null;
  diff: AuditEntry['diff'];
  old_data: Record<string, unknown> | null;
  new_data: Record<string, unknown> | null;
}

export class KyselyAuditRepository implements AuditRepository {
  constructor(private readonly trx: Trx) {}

  async list(query: AuditQuery) {
    const filters = [
      query.tableName ? sql`AND table_name = ${query.tableName}` : sql``,
      query.recordId ? sql`AND record_id = ${query.recordId}::uuid` : sql``,
      query.from ? sql`AND occurred_at >= ${query.from}::timestamptz` : sql``,
      query.to ? sql`AND occurred_at < ${query.to}::timestamptz` : sql``,
      query.cursor ? sql`AND id < ${query.cursor}::bigint` : sql``,
    ];
    const { rows } = await sql<AuditRow>`
      SELECT id::text, occurred_at, table_name, record_id, operation, actor_id, diff, old_data, new_data
        FROM audit_log
       WHERE true ${sql.join(filters, sql` `)}
       ORDER BY id DESC
       LIMIT ${query.limit + 1}`.execute(this.trx);
    const page = rows.slice(0, query.limit);
    const last = page[page.length - 1];
    return {
      items: page.map((r) => ({
        id: r.id,
        occurredAt: r.occurred_at,
        tableName: r.table_name,
        recordId: r.record_id,
        operation: r.operation,
        actorId: r.actor_id,
        diff: r.diff,
        oldData: r.old_data,
        newData: r.new_data,
      })),
      nextCursor: rows.length > query.limit && last ? last.id : null,
    };
  }
}
