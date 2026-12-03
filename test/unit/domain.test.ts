import {
  assertStrongPassword,
  assertValidSlug,
  normaliseEmail,
} from '../../src/domain/credentials';
import { DomainError } from '../../src/domain/errors';
import {
  DEFAULT_ROLES,
  PERMISSIONS,
  hasAllPermissions,
  isPermission,
} from '../../src/domain/permissions';
import {
  decideRefresh,
  formatRefreshToken,
  parseRefreshToken,
} from '../../src/domain/refresh-token';

const UUID_A = '11111111-1111-4111-8111-111111111111';
const UUID_B = '22222222-2222-4222-8222-222222222222';

describe('credentials', () => {
  it('accepts a strong password', () => {
    expect(() => assertStrongPassword('correct-horse-9')).not.toThrow();
  });

  it.each([
    ['short1', 'at least 10'],
    ['onlyletterslong', 'digit'],
    ['1234567890123', 'letter'],
    ['a1'.repeat(70), 'at most 128'],
  ])('rejects %s', (password, fragment) => {
    expect(() => assertStrongPassword(password)).toThrow(fragment);
  });

  it('normalises e-mail addresses and rejects garbage', () => {
    expect(normaliseEmail('  Ada@Example.COM ')).toBe('ada@example.com');
    expect(() => normaliseEmail('not-an-email')).toThrow(DomainError);
  });

  it.each(['acme', 'acme-corp-42', 'a1b'])('accepts slug %s', (slug) => {
    expect(() => assertValidSlug(slug)).not.toThrow();
  });

  it.each(['ab', '-acme', 'acme-', 'Acme', 'ac me', 'a'.repeat(41)])('rejects slug %s', (slug) => {
    expect(() => assertValidSlug(slug)).toThrow(DomainError);
  });
});

describe('permissions', () => {
  it('recognises catalog entries only', () => {
    expect(isPermission('customers:read')).toBe(true);
    expect(isPermission('customers:fly')).toBe(false);
  });

  it('requires every permission, not just one', () => {
    const granted = new Set(['customers:read']);
    expect(hasAllPermissions(granted, ['customers:read'])).toBe(true);
    expect(hasAllPermissions(granted, ['customers:read', 'customers:write'])).toBe(false);
    expect(hasAllPermissions(granted, [])).toBe(true);
  });

  it('gives the admin role the whole catalog and only known permissions to every default role', () => {
    const admin = DEFAULT_ROLES.find((r) => r.name === 'admin');
    expect([...(admin?.permissions ?? [])].sort()).toEqual([...PERMISSIONS].sort());
    for (const role of DEFAULT_ROLES) {
      expect(role.permissions.every((p) => isPermission(p))).toBe(true);
    }
  });
});

describe('refresh token rotation rules', () => {
  const now = new Date('2026-12-03T09:00:00Z');
  const base = {
    id: UUID_B,
    familyId: UUID_A,
    userId: UUID_A,
    expiresAt: new Date('2026-12-10T00:00:00Z'),
    revokedAt: null,
  };

  it('round-trips the wire format', () => {
    const wire = formatRefreshToken({ tenantId: UUID_A, tokenId: UUID_B, secret: 'abc_DEF-123' });
    expect(parseRefreshToken(wire)).toEqual({
      tenantId: UUID_A,
      tokenId: UUID_B,
      secret: 'abc_DEF-123',
    });
  });

  it.each(['', 'a.b', `${UUID_A}.${UUID_B}`, `x.${UUID_B}.s`, `${UUID_A}.${UUID_B}.s.extra`])(
    'rejects malformed token %j',
    (token) => {
      expect(() => parseRefreshToken(token)).toThrow(DomainError);
    },
  );

  it('rotates a live token', () => {
    expect(decideRefresh(base, now)).toBe('rotate');
  });

  it('flags an already used token as reuse (even if it is also expired)', () => {
    const used = { ...base, revokedAt: new Date('2026-12-02T00:00:00Z') };
    expect(decideRefresh(used, now)).toBe('reuse');
    expect(decideRefresh({ ...used, expiresAt: new Date('2026-12-01T00:00:00Z') }, now)).toBe(
      'reuse',
    );
  });

  it('expires old tokens, including at the exact boundary', () => {
    expect(decideRefresh({ ...base, expiresAt: now }, now)).toBe('expired');
    expect(decideRefresh({ ...base, expiresAt: new Date(now.getTime() - 1) }, now)).toBe('expired');
  });
});
