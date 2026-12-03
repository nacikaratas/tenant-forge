import { Customer, CustomerStatus } from '../domain/customer';
import { StoredRefreshToken } from '../domain/refresh-token';

export interface TenantContext {
  tenantId: string;
  /** The acting user; ends up in `audit_log.actor_id` via the `app.user_id` setting. */
  userId?: string;
}

export interface RoleSummary {
  id: string;
  name: string;
}

export interface UserRecord {
  id: string;
  email: string;
  displayName: string;
  isActive: boolean;
  createdAt: Date;
  roles: RoleSummary[];
}

export interface UserWithSecret extends UserRecord {
  passwordHash: string;
}

export interface RoleRecord {
  id: string;
  name: string;
  description: string;
  isSystem: boolean;
  permissions: string[];
}

export interface NewCustomer {
  name: string;
  email?: string | null;
  taxNo?: string | null;
  creditLimit?: string;
  status?: CustomerStatus;
  attributes?: Record<string, unknown>;
}
export type CustomerPatch = Partial<NewCustomer>;

export interface CustomerVersion {
  validFrom: Date;
  validTo: Date | null;
  operation: 'CURRENT' | 'UPDATE' | 'DELETE';
  endedBy: string | null;
  customer: Customer;
}

export interface AuditEntry {
  id: string;
  occurredAt: Date;
  tableName: string;
  recordId: string;
  operation: 'INSERT' | 'UPDATE' | 'DELETE';
  actorId: string | null;
  diff: Record<string, { old: unknown; new: unknown }> | null;
  oldData: Record<string, unknown> | null;
  newData: Record<string, unknown> | null;
}

export interface AuditQuery {
  tableName?: string;
  recordId?: string;
  /** Bounds on occurred_at let PostgreSQL prune monthly partitions. */
  from?: Date;
  to?: Date;
  limit: number;
  cursor?: string;
}

export interface TenantRepository {
  create(input: { id: string; slug: string; name: string }): Promise<void>;
  findCurrent(): Promise<{ id: string; slug: string; name: string } | null>;
}

export interface UserRepository {
  create(input: {
    id?: string;
    email: string;
    passwordHash: string;
    displayName: string;
  }): Promise<UserRecord>;
  findByEmail(email: string): Promise<UserWithSecret | null>;
  findById(id: string): Promise<UserRecord | null>;
  list(): Promise<UserRecord[]>;
  update(id: string, patch: { displayName?: string; isActive?: boolean }): Promise<void>;
  setRoles(userId: string, roleIds: string[]): Promise<void>;
  permissionsOf(userId: string): Promise<string[]>;
  countActiveWithRole(roleId: string, excludingUserId: string): Promise<number>;
}

export interface RoleRepository {
  create(input: { name: string; description: string; isSystem?: boolean }): Promise<RoleRecord>;
  findById(id: string): Promise<RoleRecord | null>;
  findByName(name: string): Promise<RoleRecord | null>;
  list(): Promise<RoleRecord[]>;
  setPermissions(roleId: string, permissions: string[]): Promise<void>;
  delete(id: string): Promise<void>;
  existing(ids: string[]): Promise<string[]>;
}

export interface RefreshTokenRepository {
  insert(input: {
    id: string;
    userId: string;
    familyId: string;
    tokenHash: string;
    expiresAt: Date;
  }): Promise<void>;
  findById(id: string): Promise<(StoredRefreshToken & { tokenHash: string }) | null>;
  markRotated(id: string, replacedBy: string, now: Date): Promise<void>;
  revokeFamily(familyId: string, now: Date): Promise<number>;
}

export interface CustomerRepository {
  create(input: NewCustomer): Promise<Customer>;
  findById(id: string): Promise<Customer | null>;
  list(query: { search?: string; limit: number; offset: number }): Promise<Customer[]>;
  update(id: string, patch: CustomerPatch): Promise<Customer | null>;
  delete(id: string): Promise<boolean>;
  /** Temporal query: the record as it was at `at` (current table + history table). */
  asOf(id: string, at: Date): Promise<Customer | null>;
  versions(id: string): Promise<CustomerVersion[]>;
}

export interface AuditRepository {
  list(query: AuditQuery): Promise<{ items: AuditEntry[]; nextCursor: string | null }>;
}

/** Everything reachable inside one tenant-scoped transaction (RLS active). */
export interface TenantTx {
  tenants: TenantRepository;
  users: UserRepository;
  roles: RoleRepository;
  refreshTokens: RefreshTokenRepository;
  customers: CustomerRepository;
  audit: AuditRepository;
}

export interface TenantUnitOfWork {
  /**
   * Runs `work` in a transaction whose database role is the RLS-bound application role and whose
   * `app.tenant_id` / `app.user_id` are set for that transaction only.
   */
  run<T>(ctx: TenantContext, work: (tx: TenantTx) => Promise<T>): Promise<T>;
}

export interface TenantDirectory {
  resolveSlug(slug: string): Promise<string | null>;
}

export interface PasswordHasher {
  hash(password: string): Promise<string>;
  verify(password: string, hash: string): Promise<boolean>;
}

export interface AccessClaims {
  userId: string;
  tenantId: string;
}

export interface TokenService {
  signAccessToken(claims: AccessClaims): string;
  /** Throws a DomainError('UNAUTHENTICATED') for bad signatures and expired tokens. */
  verifyAccessToken(token: string): AccessClaims;
  generateRefreshSecret(): string;
  hashRefreshSecret(secret: string): string;
}

export interface Clock {
  now(): Date;
}
