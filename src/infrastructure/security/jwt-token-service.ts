import { createHash, randomBytes } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { AccessClaims, TokenService } from '../../application/ports';
import { DomainError } from '../../domain/errors';

const REFRESH_SECRET_BYTES = 32;
const ISSUER = 'tenant-forge';

export class JwtTokenService implements TokenService {
  constructor(
    private readonly secret: string,
    private readonly accessTtlSeconds: number,
  ) {}

  signAccessToken(claims: AccessClaims): string {
    return jwt.sign({ tid: claims.tenantId }, this.secret, {
      algorithm: 'HS256',
      subject: claims.userId,
      issuer: ISSUER,
      expiresIn: this.accessTtlSeconds,
    });
  }

  verifyAccessToken(token: string): AccessClaims {
    try {
      // pin the algorithm: never let the token header choose it ("alg: none" / key-confusion attacks)
      const payload = jwt.verify(token, this.secret, { algorithms: ['HS256'], issuer: ISSUER });
      if (typeof payload === 'string' || !payload.sub || typeof payload.tid !== 'string') {
        throw new Error('missing claims');
      }
      return { userId: payload.sub, tenantId: payload.tid };
    } catch (error) {
      const expired = error instanceof jwt.TokenExpiredError;
      throw new DomainError(
        'UNAUTHENTICATED',
        expired ? 'Access token expired' : 'Invalid access token',
      );
    }
  }

  generateRefreshSecret(): string {
    return randomBytes(REFRESH_SECRET_BYTES).toString('base64url');
  }

  /** Refresh secrets are high-entropy random values, so a fast hash is sufficient (no salt/KDF needed). */
  hashRefreshSecret(secret: string): string {
    return createHash('sha256').update(secret).digest('hex');
  }
}
