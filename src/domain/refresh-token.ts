import { DomainError } from './errors';

export interface RefreshTokenParts {
  tenantId: string;
  tokenId: string;
  secret: string;
}

export interface StoredRefreshToken {
  id: string;
  familyId: string;
  userId: string;
  expiresAt: Date;
  revokedAt: Date | null;
}

/** Opaque wire format: `<tenantId>.<tokenId>.<secret>`. The tenant id lets us open the right RLS context. */
export function formatRefreshToken(parts: RefreshTokenParts): string {
  return `${parts.tenantId}.${parts.tokenId}.${parts.secret}`;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function parseRefreshToken(token: string): RefreshTokenParts {
  const [tenantId, tokenId, secret, ...rest] = token.split('.');
  if (
    !tenantId ||
    !tokenId ||
    !secret ||
    rest.length > 0 ||
    !UUID.test(tenantId) ||
    !UUID.test(tokenId)
  ) {
    throw new DomainError('UNAUTHENTICATED', 'Malformed refresh token');
  }
  return { tenantId, tokenId, secret };
}

export type RefreshDecision = 'rotate' | 'expired' | 'reuse';

/**
 * Rotation rules:
 *  - a live token is exchanged exactly once (`rotate`);
 *  - presenting an already-used (revoked) token means it leaked or was replayed: `reuse`
 *    => the whole family is revoked, forcing a fresh login on every device holding a descendant;
 *  - an unused but old token is simply `expired`.
 */
export function decideRefresh(token: StoredRefreshToken, now: Date): RefreshDecision {
  if (token.revokedAt) return 'reuse';
  if (token.expiresAt.getTime() <= now.getTime()) return 'expired';
  return 'rotate';
}
