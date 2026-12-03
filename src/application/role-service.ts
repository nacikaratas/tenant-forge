import { DomainError } from '../domain/errors';
import { PERMISSIONS, isPermission } from '../domain/permissions';
import { RoleRecord, TenantContext, TenantUnitOfWork } from './ports';

export class RoleService {
  constructor(private readonly uow: TenantUnitOfWork) {}

  list(ctx: TenantContext): Promise<RoleRecord[]> {
    return this.uow.run(ctx, (tx) => tx.roles.list());
  }

  /** The permission matrix: every role against the full catalog. */
  async matrix(ctx: TenantContext) {
    const roles = await this.list(ctx);
    return {
      permissions: [...PERMISSIONS],
      roles: roles.map((r) => ({
        id: r.id,
        name: r.name,
        isSystem: r.isSystem,
        grants: Object.fromEntries(PERMISSIONS.map((p) => [p, r.permissions.includes(p)])),
      })),
    };
  }

  async create(
    ctx: TenantContext,
    input: { name: string; description?: string; permissions: string[] },
  ): Promise<RoleRecord> {
    this.assertKnownPermissions(input.permissions);
    return this.uow.run(ctx, async (tx) => {
      const role = await tx.roles.create({
        name: input.name,
        description: input.description ?? '',
      });
      await tx.roles.setPermissions(role.id, input.permissions);
      return (await tx.roles.findById(role.id)) as RoleRecord;
    });
  }

  async setPermissions(
    ctx: TenantContext,
    roleId: string,
    permissions: string[],
  ): Promise<RoleRecord> {
    this.assertKnownPermissions(permissions);
    return this.uow.run(ctx, async (tx) => {
      const role = await tx.roles.findById(roleId);
      if (!role) throw new DomainError('NOT_FOUND', 'Role not found');
      if (role.isSystem) {
        throw new DomainError(
          'PROTECTED_RESOURCE',
          `System role "${role.name}" cannot be modified`,
        );
      }
      await tx.roles.setPermissions(roleId, permissions);
      return (await tx.roles.findById(roleId)) as RoleRecord;
    });
  }

  async delete(ctx: TenantContext, roleId: string): Promise<void> {
    await this.uow.run(ctx, async (tx) => {
      const role = await tx.roles.findById(roleId);
      if (!role) throw new DomainError('NOT_FOUND', 'Role not found');
      if (role.isSystem) {
        throw new DomainError('PROTECTED_RESOURCE', `System role "${role.name}" cannot be deleted`);
      }
      await tx.roles.delete(roleId);
    });
  }

  private assertKnownPermissions(permissions: string[]): void {
    const unknown = permissions.filter((p) => !isPermission(p));
    if (unknown.length > 0) {
      throw new DomainError('VALIDATION', 'Unknown permission(s)', { unknown });
    }
  }
}
