import jwt from 'jsonwebtoken';
import { loadConfig } from '../../src/config';
import { DomainError } from '../../src/domain/errors';
import { JwtTokenService } from '../../src/infrastructure/security/jwt-token-service';
import { ScryptPasswordHasher } from '../../src/infrastructure/security/scrypt-hasher';

const SECRET = 'a-very-long-secret-with-at-least-32-characters!!';
const claims = {
  userId: '11111111-1111-4111-8111-111111111111',
  tenantId: '22222222-2222-4222-8222-222222222222',
};

describe('ScryptPasswordHasher', () => {
  const hasher = new ScryptPasswordHasher(2 ** 10); // cheap cost: tests only

  it('verifies the right password and rejects the wrong one', async () => {
    const hash = await hasher.hash('correct-horse-9');
    expect(await hasher.verify('correct-horse-9', hash)).toBe(true);
    expect(await hasher.verify('wrong-horse-9', hash)).toBe(false);
  });

  it('salts: the same password hashes differently each time', async () => {
    expect(await hasher.hash('same-password-1')).not.toBe(await hasher.hash('same-password-1'));
  });

  it('never throws on garbage stored hashes', async () => {
    expect(await hasher.verify('x', 'not-a-hash')).toBe(false);
    expect(await hasher.verify('x', 'bcrypt$1$a$b')).toBe(false);
  });
});

describe('JwtTokenService', () => {
  const service = new JwtTokenService(SECRET, 60);

  it('round-trips claims', () => {
    expect(service.verifyAccessToken(service.signAccessToken(claims))).toEqual(claims);
  });

  it('rejects tampered, foreign-key, expired and alg=none tokens', () => {
    const token = service.signAccessToken(claims);
    const tampered = token.slice(0, -2) + (token.endsWith('AA') ? 'BB' : 'AA');
    const foreign = jwt.sign({ tid: claims.tenantId }, 'another-secret-another-secret-another', {
      subject: claims.userId,
      issuer: 'tenant-forge',
    });
    const expired = jwt.sign({ tid: claims.tenantId }, SECRET, {
      subject: claims.userId,
      issuer: 'tenant-forge',
      expiresIn: -10,
    });
    const none = `${Buffer.from('{"alg":"none"}').toString('base64url')}.${Buffer.from(
      JSON.stringify({ sub: claims.userId, tid: claims.tenantId, iss: 'tenant-forge' }),
    ).toString('base64url')}.`;
    for (const bad of [tampered, foreign, expired, none, 'garbage']) {
      expect(() => service.verifyAccessToken(bad)).toThrow(DomainError);
    }
  });

  it('refresh secrets are random and hashed deterministically', () => {
    const a = service.generateRefreshSecret();
    expect(a).not.toBe(service.generateRefreshSecret());
    expect(service.hashRefreshSecret(a)).toBe(service.hashRefreshSecret(a));
    expect(service.hashRefreshSecret(a)).not.toContain(a);
  });
});

describe('loadConfig', () => {
  const env = { DATABASE_URL: 'postgres://u:p@localhost:5432/db', JWT_SECRET: SECRET };

  it('applies defaults', () => {
    const config = loadConfig(env);
    expect(config.PORT).toBe(3000);
    expect(config.ACCESS_TOKEN_TTL_SECONDS).toBe(900);
  });

  it('fails fast on a short JWT secret or bad URL', () => {
    expect(() => loadConfig({ ...env, JWT_SECRET: 'short' })).toThrow('JWT_SECRET');
    expect(() => loadConfig({ ...env, DATABASE_URL: 'nope' })).toThrow('DATABASE_URL');
  });
});
