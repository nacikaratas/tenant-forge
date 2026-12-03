/** The permission catalog. Mirrors the `permissions` table (a test keeps the two in sync). */
export const PERMISSIONS = [
  'customers:read',
  'customers:write',
  'customers:delete',
  'customers:history',
  'users:read',
  'users:write',
  'roles:read',
  'roles:write',
  'audit:read',
] as const;

export type Permission = (typeof PERMISSIONS)[number];

export function isPermission(value: string): value is Permission {
  return (PERMISSIONS as readonly string[]).includes(value);
}

/** Roles every new tenant starts with. `admin` always holds the whole catalog. */
export const DEFAULT_ROLES: ReadonlyArray<{
  name: string;
  description: string;
  permissions: readonly Permission[];
}> = [
  { name: 'admin', description: 'Full access to the tenant', permissions: PERMISSIONS },
  {
    name: 'manager',
    description: 'Runs day-to-day operations',
    permissions: [
      'customers:read',
      'customers:write',
      'customers:history',
      'users:read',
      'roles:read',
      'audit:read',
    ],
  },
  { name: 'viewer', description: 'Read-only access', permissions: ['customers:read'] },
];

export const ADMIN_ROLE_NAME = 'admin';

/** A user is allowed when at least one of their roles grants every required permission in total. */
export function hasAllPermissions(
  granted: ReadonlySet<string>,
  required: readonly Permission[],
): boolean {
  return required.every((p) => granted.has(p));
}
