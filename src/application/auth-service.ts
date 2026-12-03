import { randomUUID, timingSafeEqual } from 'node:crypto';
import { assertStrongPassword, assertValidSlug, normaliseEmail } from '../domain/credentials';
import { DomainError } from '../domain/errors';
import { ADMIN_ROLE_NAME, DEFAULT_ROLES } from '../domain/permissions';
import { decideRefresh, formatRefreshToken, parseRefreshToken } from '../domain/refresh-token';
import {
  Clock,
  PasswordHasher,
  TenantDirectory,
  TenantTx,
  TenantUnitOfWork,
  TokenService,
} from './ports';

const MS_PER_DAY = 86_400_000;

export interface AuthTokens {
  accessToken: string;
  refreshToken: string;
  tokenType: 'Bearer';
  expiresIn: number;
}

export interface AuthOptions {
  accessTtlSeconds: number;
  refreshTtlDays: number;
}

export class AuthService {
  constructor(
    private readonly uow: TenantUnitOfWork,
    private readonly directory: TenantDirectory,
    private readonly hasher: PasswordHasher,
    private readonly tokens: TokenService,
    private readonly clock: Clock,
    private readonly options: AuthOptions,
  ) {}

  /** Sign-up: creates the tenant, its default roles and the first admin in ONE transaction. */
  async register(input: {
    tenantName: string;
    slug: string;
    email: string;
    password: string;
    displayName: string;
  }): Promise<AuthTokens & { tenantId: string; userId: string }> {
    assertValidSlug(input.slug);
    assertStrongPassword(input.password);
    const email = normaliseEmail(input.email);
    const passwordHash = await this.hasher.hash(input.password);
    const tenantId = randomUUID();
    const userId = randomUUID();

    const tokens = await this.uow.run({ tenantId, userId }, async (tx) => {
      // RLS lets a tenant insert exactly its own row: id = current_tenant_id()
      await tx.tenants.create({ id: tenantId, slug: input.slug, name: input.tenantName });
      let adminRoleId = '';
      for (const def of DEFAULT_ROLES) {
        const role = await tx.roles.create({
          name: def.name,
          description: def.description,
          isSystem: true,
        });
        await tx.roles.setPermissions(role.id, [...def.permissions]);
        if (def.name === ADMIN_ROLE_NAME) adminRoleId = role.id;
      }
      await tx.users.create({ id: userId, email, passwordHash, displayName: input.displayName });
      await tx.users.setRoles(userId, [adminRoleId]);
      return this.issue(tx, tenantId, userId, randomUUID());
    });
    return { ...tokens, tenantId, userId };
  }

  async login(input: { tenant: string; email: string; password: string }): Promise<AuthTokens> {
    const tenantId = await this.directory.resolveSlug(input.tenant);
    const email = input.email.trim().toLowerCase();
    // Same error for unknown tenant / unknown user / wrong password: no account enumeration.
    const invalid = new DomainError('UNAUTHENTICATED', 'Invalid credentials');
    if (!tenantId) {
      await this.hasher.verify(input.password, await this.hasher.hash('timing-equaliser-1'));
      throw invalid;
    }
    return this.uow.run({ tenantId }, async (tx) => {
      const user = await tx.users.findByEmail(email);
      const hash = user?.passwordHash ?? (await this.hasher.hash('timing-equaliser-2'));
      const ok = await this.hasher.verify(input.password, hash);
      if (!user || !ok || !user.isActive) throw invalid;
      return this.issue(tx, tenantId, user.id, randomUUID());
    });
  }

  /** Exchanges a refresh token for a new pair. Re-using an old token revokes the whole family. */
  async refresh(refreshToken: string): Promise<AuthTokens> {
    const parts = parseRefreshToken(refreshToken);
    const now = this.clock.now();
    const outcome = await this.uow.run({ tenantId: parts.tenantId }, async (tx) => {
      const stored = await tx.refreshTokens.findById(parts.tokenId);
      if (!stored || !this.secretMatches(parts.secret, stored.tokenHash)) {
        return { kind: 'invalid' as const };
      }
      const decision = decideRefresh(stored, now);
      if (decision === 'reuse') {
        await tx.refreshTokens.revokeFamily(stored.familyId, now);
        return { kind: 'reuse' as const };
      }
      if (decision === 'expired') return { kind: 'invalid' as const };
      const user = await tx.users.findById(stored.userId);
      if (!user?.isActive) return { kind: 'invalid' as const };
      const next = await this.issue(tx, parts.tenantId, stored.userId, stored.familyId);
      await tx.refreshTokens.markRotated(
        stored.id,
        parseRefreshToken(next.refreshToken).tokenId,
        now,
      );
      return { kind: 'ok' as const, tokens: next };
    });
    // thrown AFTER commit so that the family revocation is persisted
    if (outcome.kind === 'reuse') {
      throw new DomainError(
        'TOKEN_REUSE_DETECTED',
        'Refresh token reuse detected: all sessions of this login were revoked',
      );
    }
    if (outcome.kind === 'invalid')
      throw new DomainError('UNAUTHENTICATED', 'Invalid refresh token');
    return outcome.tokens;
  }

  async logout(refreshToken: string): Promise<void> {
    const parts = parseRefreshToken(refreshToken);
    await this.uow.run({ tenantId: parts.tenantId }, async (tx) => {
      const stored = await tx.refreshTokens.findById(parts.tokenId);
      if (stored && this.secretMatches(parts.secret, stored.tokenHash)) {
        await tx.refreshTokens.revokeFamily(stored.familyId, this.clock.now());
      }
    });
  }

  private async issue(
    tx: TenantTx,
    tenantId: string,
    userId: string,
    familyId: string,
  ): Promise<AuthTokens> {
    const tokenId = randomUUID();
    const secret = this.tokens.generateRefreshSecret();
    await tx.refreshTokens.insert({
      id: tokenId,
      userId,
      familyId,
      tokenHash: this.tokens.hashRefreshSecret(secret),
      expiresAt: new Date(this.clock.now().getTime() + this.options.refreshTtlDays * MS_PER_DAY),
    });
    return {
      accessToken: this.tokens.signAccessToken({ userId, tenantId }),
      refreshToken: formatRefreshToken({ tenantId, tokenId, secret }),
      tokenType: 'Bearer',
      expiresIn: this.options.accessTtlSeconds,
    };
  }

  private secretMatches(secret: string, storedHash: string): boolean {
    const candidate = Buffer.from(this.tokens.hashRefreshSecret(secret));
    const expected = Buffer.from(storedHash);
    return candidate.length === expected.length && timingSafeEqual(candidate, expected);
  }
}
