export interface Me {
  user: { id: string; email: string; displayName: string; roles: { id: string; name: string }[] };
  tenant: { id: string; slug: string; name: string };
  permissions: string[];
}
export interface Customer {
  id: string;
  name: string;
  email: string | null;
  taxNo: string | null;
  creditLimit: string;
  status: 'active' | 'blocked' | 'archived';
  attributes: Record<string, unknown>;
  updatedAt: string;
}
export interface CustomerVersion {
  validFrom: string;
  validTo: string | null;
  operation: 'CURRENT' | 'UPDATE' | 'DELETE';
  endedBy: string | null;
  customer: Customer;
}
export interface UserRow {
  id: string;
  email: string;
  displayName: string;
  isActive: boolean;
  roles: { id: string; name: string }[];
}
export interface Matrix {
  permissions: string[];
  roles: { id: string; name: string; isSystem: boolean; grants: Record<string, boolean> }[];
}
export interface AuditItem {
  id: string;
  occurredAt: string;
  tableName: string;
  recordId: string;
  operation: 'INSERT' | 'UPDATE' | 'DELETE';
  actorId: string | null;
  diff: Record<string, { old: unknown; new: unknown }> | null;
  newData: Record<string, unknown> | null;
  oldData: Record<string, unknown> | null;
}
