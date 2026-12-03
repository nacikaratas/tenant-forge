import { ColumnType, Generated } from 'kysely';

type Timestamp = ColumnType<Date, Date | string | undefined, Date | string>;
type Numeric = ColumnType<string, string | number | undefined, string | number>;

export interface TenantsTable {
  id: string;
  slug: string;
  name: string;
  created_at: Timestamp;
}
export interface UsersTable {
  id: Generated<string>;
  tenant_id: string;
  email: string;
  password_hash: string;
  display_name: string;
  is_active: ColumnType<boolean, boolean | undefined, boolean>;
  created_at: Timestamp;
  updated_at: Timestamp;
}
export interface RolesTable {
  id: Generated<string>;
  tenant_id: string;
  name: string;
  description: string;
  is_system: ColumnType<boolean, boolean | undefined, never>;
  created_at: Timestamp;
}
export interface RolePermissionsTable {
  tenant_id: string;
  role_id: string;
  permission: string;
}
export interface UserRolesTable {
  tenant_id: string;
  user_id: string;
  role_id: string;
}
export interface RefreshTokensTable {
  id: string;
  tenant_id: string;
  user_id: string;
  family_id: string;
  token_hash: string;
  expires_at: Date;
  revoked_at: Date | null;
  replaced_by: string | null;
  created_at: Timestamp;
}
export interface CustomersTable {
  id: Generated<string>;
  tenant_id: string;
  name: string;
  email: string | null;
  tax_no: string | null;
  credit_limit: Numeric;
  status: string;
  attributes: ColumnType<Record<string, unknown>, string | undefined, string>;
  created_at: Timestamp;
  updated_at: Timestamp;
  sys_from: Timestamp;
}

export interface Database {
  tenants: TenantsTable;
  users: UsersTable;
  roles: RolesTable;
  role_permissions: RolePermissionsTable;
  user_roles: UserRolesTable;
  refresh_tokens: RefreshTokensTable;
  customers: CustomersTable;
}
