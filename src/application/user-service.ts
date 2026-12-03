import { assertStrongPassword, normaliseEmail } from '../domain/credentials';
import { DomainError } from '../domain/errors';
import { ADMIN_ROLE_NAME, Permission, hasAllPermissions } from '../domain/permissions';
import { PasswordHasher, TenantContext, TenantTx, TenantUnitOfWork, UserRecord } from './ports';

export class UserService {
  constructor(
    private readonly uow: TenantUnitOfWork,
    private readonly hasher: PasswordHasher,
  ) {}

  /** Effective permissions of an active user (roles are re-read on every request: revocation is immediate). */
  async permissionsOf(ctx: TenantContext & { userId: string }): Promise<Set<string> | null> {
    return this.uow.run(ctx, async (tx) => {
      const user = await tx.users.findById(ctx.userId);
      if (!user?.isActive) return null;
      return new Set(await tx.users.permissionsOf(ctx.userId));
    });
  }

  async assertAllowed(
    ctx: TenantContext & { userId: string },
    required: readonly Permission[],
  ): Promise<void> {
    const granted = await this.permissionsOf(ctx);
    if (!granted) throw new DomainError('UNAUTHENTICATED', 'User is inactive or no longer exists');
    if (!hasAllPermissions(granted, required)) {
      throw new DomainError('FORBIDDEN', `Missing permission: ${required.join(', ')}`, {
        required,
      });
    }
  }

  async me(ctx: TenantContext & { userId: string }) {
    return this.uow.run(ctx, async (tx) => {
      const [user, tenant, permissions] = await Promise.all([
        tx.users.findById(ctx.userId),
        tx.tenants.findCurrent(),
        tx.users.permissionsOf(ctx.userId),
      ]);
      if (!user || !tenant) throw new DomainError('NOT_FOUND', 'User not found');
      return { user, tenant, permissions };
    });
  }

  list(ctx: TenantContext): Promise<UserRecord[]> {
    return this.uow.run(ctx, (tx) => tx.users.list());
  }

  async create(
    ctx: TenantContext,
    input: { email: string; password: string; displayName: string; roleIds: string[] },
  ): Promise<UserRecord> {
    assertStrongPassword(input.password);
    const email = normaliseEmail(input.email);
    const passwordHash = await this.hasher.hash(input.password);
    return this.uow.run(ctx, async (tx) => {
      await this.assertRolesExist(tx, input.roleIds);
      const user = await tx.users.create({ email, passwordHash, displayName: input.displayName });
      await tx.users.setRoles(user.id, input.roleIds);
      return (await tx.users.findById(user.id)) as UserRecord;
    });
  }

  async update(
    ctx: TenantContext,
    id: string,
    patch: { displayName?: string; isActive?: boolean; roleIds?: string[] },
  ): Promise<UserRecord> {
    return this.uow.run(ctx, async (tx) => {
      const user = await tx.users.findById(id);
      if (!user) throw new DomainError('NOT_FOUND', 'User not found');
      if (patch.roleIds) await this.assertRolesExist(tx, patch.roleIds);

      const losesAdmin =
        user.roles.some((r) => r.name === ADMIN_ROLE_NAME) &&
        (patch.isActive === false ||
          (patch.roleIds !== undefined &&
            !user.roles.some((r) => r.name === ADMIN_ROLE_NAME && patch.roleIds?.includes(r.id))));
      if (losesAdmin) await this.assertAnotherAdminRemains(tx, user);

      if (patch.displayName !== undefined || patch.isActive !== undefined) {
        await tx.users.update(id, { displayName: patch.displayName, isActive: patch.isActive });
      }
      if (patch.roleIds) await tx.users.setRoles(id, patch.roleIds);
      return (await tx.users.findById(id)) as UserRecord;
    });
  }

  private async assertRolesExist(tx: TenantTx, roleIds: string[]): Promise<void> {
    const found = new Set(await tx.roles.existing(roleIds));
    const missing = roleIds.filter((id) => !found.has(id));
    if (missing.length > 0) throw new DomainError('VALIDATION', 'Unknown role id(s)', { missing });
  }

  /** A tenant must never lose its last active administrator (it could not recover without support). */
  private async assertAnotherAdminRemains(tx: TenantTx, user: UserRecord): Promise<void> {
    const admin = await tx.roles.findByName(ADMIN_ROLE_NAME);
    if (!admin) return;
    const others = await tx.users.countActiveWithRole(admin.id, user.id);
    if (others === 0) {
      throw new DomainError(
        'PROTECTED_RESOURCE',
        'The last active administrator cannot be removed',
      );
    }
  }
}
