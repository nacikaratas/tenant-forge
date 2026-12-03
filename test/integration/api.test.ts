import request from 'supertest';
import { startTestEnv, TestEnv } from '../support/env';

interface Session {
  tenantId: string;
  userId: string;
  accessToken: string;
  refreshToken: string;
}

const PASSWORD = 'correct-horse-9';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('tenant-forge HTTP API', () => {
  let env: TestEnv;
  const server = () => env.app.getHttpServer();
  const api = {
    get: (path: string, token?: string) => withAuth(request(server()).get(path), token),
    post: (path: string, token?: string) => withAuth(request(server()).post(path), token),
    patch: (path: string, token?: string) => withAuth(request(server()).patch(path), token),
    put: (path: string, token?: string) => withAuth(request(server()).put(path), token),
    del: (path: string, token?: string) => withAuth(request(server()).delete(path), token),
  };
  function withAuth(req: request.Test, token?: string): request.Test {
    return token ? req.set('Authorization', `Bearer ${token}`) : req;
  }

  const register = async (slug: string, email = `admin@${slug}.test`): Promise<Session> => {
    const res = await api
      .post('/auth/register')
      .send({
        tenantName: slug.toUpperCase(),
        slug,
        email,
        password: PASSWORD,
        displayName: 'Admin',
      })
      .expect(201);
    return res.body as Session;
  };

  let acme: Session;
  let globex: Session;

  beforeAll(async () => {
    env = await startTestEnv();
    acme = await register('acme');
    globex = await register('globex');
  }, 120_000);
  afterAll(() => env.stop());

  describe('registration and login', () => {
    it('creates a tenant with default roles and an admin who holds every permission', async () => {
      const me = await api.get('/me', acme.accessToken).expect(200);
      expect(me.body.tenant.slug).toBe('acme');
      expect(me.body.user.roles.map((r: { name: string }) => r.name)).toEqual(['admin']);
      expect(me.body.permissions).toHaveLength(9);
      const roles = await api.get('/roles', acme.accessToken).expect(200);
      expect(roles.body.map((r: { name: string }) => r.name).sort()).toEqual([
        'admin',
        'manager',
        'viewer',
      ]);
    });

    it('rejects duplicate slugs, weak passwords and bad slugs', async () => {
      const dup = await api
        .post('/auth/register')
        .send({
          tenantName: 'x',
          slug: 'acme',
          email: 'e@x.com',
          password: PASSWORD,
          displayName: 'E',
        })
        .expect(409);
      expect(dup.body.error.code).toBe('CONFLICT');
      await api
        .post('/auth/register')
        .send({
          tenantName: 'x',
          slug: 'weak-co',
          email: 'e@x.com',
          password: 'short',
          displayName: 'E',
        })
        .expect(400);
      await api
        .post('/auth/register')
        .send({
          tenantName: 'x',
          slug: '-bad-',
          email: 'e@x.com',
          password: PASSWORD,
          displayName: 'E',
        })
        .expect(400);
      // the failed sign-up left nothing behind (one transaction)
      await api
        .post('/auth/login')
        .send({ tenant: 'weak-co', email: 'e@x.com', password: PASSWORD })
        .expect(401);
    });

    it('logs in, and gives the same 401 for wrong password, unknown user and unknown tenant', async () => {
      const ok = await api
        .post('/auth/login')
        .send({ tenant: 'acme', email: 'ADMIN@acme.test', password: PASSWORD })
        .expect(200);
      expect(ok.body.tokenType).toBe('Bearer');
      const bodies = await Promise.all([
        api
          .post('/auth/login')
          .send({ tenant: 'acme', email: 'admin@acme.test', password: 'wrong-pass-1' }),
        api
          .post('/auth/login')
          .send({ tenant: 'acme', email: 'nobody@acme.test', password: PASSWORD }),
        api
          .post('/auth/login')
          .send({ tenant: 'nope', email: 'admin@acme.test', password: PASSWORD }),
      ]);
      for (const res of bodies) expect(res.status).toBe(401);
      expect(new Set(bodies.map((r) => r.body.error.message)).size).toBe(1);
    });

    it('the same e-mail can exist in two tenants (unique per tenant, not globally)', async () => {
      const other = await register('initech', 'admin@acme.test');
      expect(other.tenantId).not.toBe(acme.tenantId);
    });
  });

  describe('access tokens', () => {
    it('are required, verified and tenant-bound', async () => {
      await api.get('/customers').expect(401);
      await api.get('/customers', 'garbage').expect(401);
      const tampered = acme.accessToken.slice(0, -3) + 'abc';
      await api.get('/customers', tampered).expect(401);
      await api.get('/health').expect(200); // public
    });

    it('stop working the moment the user is deactivated', async () => {
      const created = await api
        .post('/users', acme.accessToken)
        .send({ email: 'temp@acme.test', password: PASSWORD, displayName: 'Temp', roleIds: [] })
        .expect(201);
      const login = await api
        .post('/auth/login')
        .send({ tenant: 'acme', email: 'temp@acme.test', password: PASSWORD })
        .expect(200);
      await api.get('/me', login.body.accessToken).expect(200);
      await api
        .patch(`/users/${created.body.id}`, acme.accessToken)
        .send({ isActive: false })
        .expect(200);
      await api.get('/me', login.body.accessToken).expect(401);
      await api.post('/auth/refresh').send({ refreshToken: login.body.refreshToken }).expect(401);
      await api
        .post('/auth/login')
        .send({ tenant: 'acme', email: 'temp@acme.test', password: PASSWORD })
        .expect(401);
    });
  });

  describe('refresh token rotation', () => {
    it('rotates on every use and detects reuse by revoking the whole family', async () => {
      const login = await api
        .post('/auth/login')
        .send({ tenant: 'acme', email: 'admin@acme.test', password: PASSWORD })
        .expect(200);
      const t1 = login.body.refreshToken as string;

      const r2 = await api.post('/auth/refresh').send({ refreshToken: t1 }).expect(200);
      const t2 = r2.body.refreshToken as string;
      expect(t2).not.toBe(t1);
      await api.get('/me', r2.body.accessToken).expect(200);

      const r3 = await api.post('/auth/refresh').send({ refreshToken: t2 }).expect(200);
      const t3 = r3.body.refreshToken as string;

      // an attacker (or a buggy client) replays the first token
      const replay = await api.post('/auth/refresh').send({ refreshToken: t1 }).expect(401);
      expect(replay.body.error.code).toBe('TOKEN_REUSE_DETECTED');
      // ...which killed the legitimate descendant as well
      await api.post('/auth/refresh').send({ refreshToken: t3 }).expect(401);
    });

    it('does not touch other sessions of the same user', async () => {
      const loginA = await api
        .post('/auth/login')
        .send({ tenant: 'acme', email: 'admin@acme.test', password: PASSWORD })
        .expect(200);
      const loginB = await api
        .post('/auth/login')
        .send({ tenant: 'acme', email: 'admin@acme.test', password: PASSWORD })
        .expect(200);
      await api.post('/auth/logout').send({ refreshToken: loginA.body.refreshToken }).expect(204);
      await api.post('/auth/refresh').send({ refreshToken: loginA.body.refreshToken }).expect(401);
      await api.post('/auth/refresh').send({ refreshToken: loginB.body.refreshToken }).expect(200);
    });

    it('rejects malformed tokens, wrong secrets and tokens from another tenant context', async () => {
      await api.post('/auth/refresh').send({ refreshToken: 'nonsense' }).expect(401);
      const login = await api
        .post('/auth/login')
        .send({ tenant: 'acme', email: 'admin@acme.test', password: PASSWORD })
        .expect(200);
      const [tenantId, tokenId] = (login.body.refreshToken as string).split('.');
      await api
        .post('/auth/refresh')
        .send({ refreshToken: `${tenantId}.${tokenId}.wrong-secret` })
        .expect(401);
      // swapping in another tenant's id: RLS hides the row, so it is simply "not found"
      await api
        .post('/auth/refresh')
        .send({ refreshToken: `${globex.tenantId}.${tokenId}.x` })
        .expect(401);
    });

    it('rejects expired refresh tokens', async () => {
      const login = await api
        .post('/auth/login')
        .send({ tenant: 'acme', email: 'admin@acme.test', password: PASSWORD })
        .expect(200);
      const tokenId = (login.body.refreshToken as string).split('.')[1];
      const pg = await env.admin();
      await pg.query(
        "UPDATE refresh_tokens SET expires_at = now() - interval '1 minute' WHERE id = $1",
        [tokenId],
      );
      await pg.end();
      await api.post('/auth/refresh').send({ refreshToken: login.body.refreshToken }).expect(401);
    });
  });

  describe('RBAC', () => {
    let viewerToken: string;
    let managerToken: string;

    beforeAll(async () => {
      const roles = (await api.get('/roles', acme.accessToken)).body as {
        id: string;
        name: string;
      }[];
      const id = (name: string) => roles.find((r) => r.name === name)?.id;
      for (const name of ['viewer', 'manager']) {
        await api
          .post('/users', acme.accessToken)
          .send({
            email: `${name}@acme.test`,
            password: PASSWORD,
            displayName: name,
            roleIds: [id(name)],
          })
          .expect(201);
      }
      const login = async (name: string) =>
        (
          await api
            .post('/auth/login')
            .send({ tenant: 'acme', email: `${name}@acme.test`, password: PASSWORD })
            .expect(200)
        ).body.accessToken as string;
      viewerToken = await login('viewer');
      managerToken = await login('manager');
    });

    it('enforces the permission matrix per endpoint', async () => {
      await api.get('/customers', viewerToken).expect(200);
      const denied = await api.post('/customers', viewerToken).send({ name: 'Nope' }).expect(403);
      expect(denied.body.error.code).toBe('FORBIDDEN');
      await api.get('/users', viewerToken).expect(403);
      await api.get('/audit-log', viewerToken).expect(403);
      await api.post('/customers', managerToken).send({ name: 'By manager' }).expect(201);
      await api.get('/audit-log', managerToken).expect(200);
      const forbiddenDelete = await api.get('/customers', managerToken);
      await api.del(`/customers/${forbiddenDelete.body[0].id}`, managerToken).expect(403); // manager has no customers:delete
      await api.post('/roles', managerToken).send({ name: 'x', permissions: [] }).expect(403);
    });

    it('lets an admin build a custom role and takes effect immediately', async () => {
      const role = await api
        .post('/roles', acme.accessToken)
        .send({ name: 'auditor', permissions: ['audit:read'] })
        .expect(201);
      const user = await api
        .post('/users', acme.accessToken)
        .send({
          email: 'auditor@acme.test',
          password: PASSWORD,
          displayName: 'Aud',
          roleIds: [role.body.id],
        })
        .expect(201);
      const token = (
        await api
          .post('/auth/login')
          .send({ tenant: 'acme', email: 'auditor@acme.test', password: PASSWORD })
          .expect(200)
      ).body.accessToken as string;
      await api.get('/audit-log', token).expect(200);
      await api.get('/customers', token).expect(403);

      await api
        .put(`/roles/${role.body.id}/permissions`, acme.accessToken)
        .send({ permissions: ['customers:read'] })
        .expect(200);
      await api.get('/audit-log', token).expect(403); // no re-login needed
      await api.get('/customers', token).expect(200);

      await api.patch(`/users/${user.body.id}`, acme.accessToken).send({ roleIds: [] }).expect(200);
      await api.get('/customers', token).expect(403);
    });

    it('returns the permission matrix and rejects unknown permissions', async () => {
      const matrix = await api.get('/roles/matrix', acme.accessToken).expect(200);
      expect(matrix.body.permissions).toHaveLength(9);
      const viewer = matrix.body.roles.find((r: { name: string }) => r.name === 'viewer');
      expect(viewer.grants['customers:read']).toBe(true);
      expect(viewer.grants['customers:write']).toBe(false);
      const bad = await api
        .post('/roles', acme.accessToken)
        .send({ name: 'bad', permissions: ['root:everything'] })
        .expect(400);
      expect(bad.body.error.details.unknown).toEqual(['root:everything']);
    });

    it('protects system roles and the last active administrator', async () => {
      const roles = (await api.get('/roles', acme.accessToken)).body as {
        id: string;
        name: string;
      }[];
      const admin = roles.find((r) => r.name === 'admin');
      await api
        .put(`/roles/${admin?.id}/permissions`, acme.accessToken)
        .send({ permissions: [] })
        .expect(409);
      await api.del(`/roles/${admin?.id}`, acme.accessToken).expect(409);
      await api
        .patch(`/users/${acme.userId}`, acme.accessToken)
        .send({ isActive: false })
        .expect(409);
      await api.patch(`/users/${acme.userId}`, acme.accessToken).send({ roleIds: [] }).expect(409);
    });
  });

  describe('tenant isolation through the API', () => {
    it("a tenant cannot read, change, delete or even see another tenant's customers", async () => {
      const secret = await api
        .post('/customers', acme.accessToken)
        .send({ name: 'Acme secret client', taxNo: 'TAX-1' })
        .expect(201);
      const id = secret.body.id as string;

      await api.get(`/customers/${id}`, globex.accessToken).expect(404);
      await api.patch(`/customers/${id}`, globex.accessToken).send({ name: 'pwned' }).expect(404);
      await api.del(`/customers/${id}`, globex.accessToken).expect(404);
      await api.get(`/customers/${id}/history`, globex.accessToken).expect(404);
      const list = await api.get('/customers?q=acme', globex.accessToken).expect(200);
      expect(list.body).toEqual([]);
      const audit = await api.get(`/audit-log?recordId=${id}`, globex.accessToken).expect(200);
      expect(audit.body.items).toEqual([]);
      await api.get(`/customers/${id}`, acme.accessToken).expect(200);

      // the same tax number is fine in another tenant, but not twice in the same one
      await api
        .post('/customers', globex.accessToken)
        .send({ name: 'Globex client', taxNo: 'TAX-1' })
        .expect(201);
      const dup = await api
        .post('/customers', acme.accessToken)
        .send({ name: 'dup', taxNo: 'TAX-1' })
        .expect(409);
      expect(dup.body.error.message).toMatch(/tax number/);
    });

    it('stays isolated under 200 interleaved concurrent requests on a shared 20-connection pool', async () => {
      // each tenant creates identifiable customers while both read back at the same time:
      // if SET LOCAL context ever leaked across pooled connections, rows would cross over.
      const tag = (s: Session) => (s === acme ? 'ACME' : 'GLOBEX');
      const jobs: Promise<void>[] = [];
      for (let i = 0; i < 50; i++) {
        for (const session of [acme, globex]) {
          jobs.push(
            api
              .post('/customers', session.accessToken)
              .send({ name: `${tag(session)}-pool-${i}` })
              .expect(201)
              .then(() => undefined),
          );
          jobs.push(
            api
              .get('/customers?q=' + tag(session) + '-pool&limit=200', session.accessToken)
              .expect(200)
              .then((res) => {
                const wrong = (res.body as { name: string }[]).filter(
                  (c) => !c.name.startsWith(tag(session)),
                );
                expect(wrong).toEqual([]);
              }),
          );
        }
      }
      await Promise.all(jobs);
      const final = await api.get('/customers?q=ACME-pool&limit=200', acme.accessToken).expect(200);
      expect(final.body).toHaveLength(50);
    });

    it('audit log shows who did what, only for the own tenant', async () => {
      const audit = await api
        .get('/audit-log?table=customers&limit=5', acme.accessToken)
        .expect(200);
      expect(audit.body.items.length).toBeGreaterThan(0);
      expect(audit.body.items[0].actorId).toBe(acme.userId);
      const tenantIds = new Set(
        audit.body.items.map((i: { newData: { tenant_id: string } }) => i.newData.tenant_id),
      );
      expect([...tenantIds]).toEqual([acme.tenantId]);
    });

    it('paginates the audit log with a cursor', async () => {
      const first = await api.get('/audit-log?limit=10', acme.accessToken).expect(200);
      expect(first.body.items).toHaveLength(10);
      expect(first.body.nextCursor).toBeTruthy();
      const second = await api
        .get(`/audit-log?limit=10&cursor=${first.body.nextCursor}`, acme.accessToken)
        .expect(200);
      const ids = [...first.body.items, ...second.body.items].map((i: { id: string }) => i.id);
      expect(new Set(ids).size).toBe(20);
      expect(Number(second.body.items[0].id)).toBeLessThan(Number(first.body.items[9].id));
    });
  });

  describe('customers: validation, history and time travel', () => {
    it('validates input and maps constraint violations to 4xx', async () => {
      await api.post('/customers', acme.accessToken).send({}).expect(400);
      await api
        .post('/customers', acme.accessToken)
        .send({ name: 'x', creditLimit: '-5' })
        .expect(400);
      await api
        .post('/customers', acme.accessToken)
        .send({ name: 'x', status: 'weird' })
        .expect(400);
      await api.get('/customers/not-a-uuid', acme.accessToken).expect(400);
      await api
        .get('/customers/00000000-0000-4000-8000-000000000000', acme.accessToken)
        .expect(404);
    });

    it('answers "what did this record look like at time T?" through the API', async () => {
      const created = await api
        .post('/customers', acme.accessToken)
        .send({ name: 'Time Co', creditLimit: '1000', attributes: { tier: 'bronze' } })
        .expect(201);
      const id = created.body.id as string;
      await sleep(40);
      const t1 = new Date().toISOString();
      await sleep(40);
      await api
        .patch(`/customers/${id}`, acme.accessToken)
        .send({ name: 'Time Co Ltd', creditLimit: '5000', attributes: { tier: 'gold' } })
        .expect(200);
      await sleep(40);
      const t2 = new Date().toISOString();
      await sleep(40);
      await api.patch(`/customers/${id}`, acme.accessToken).send({ status: 'blocked' }).expect(200);

      const at1 = await api
        .get(`/customers/${id}/as-of?at=${encodeURIComponent(t1)}`, acme.accessToken)
        .expect(200);
      expect(at1.body).toMatchObject({
        name: 'Time Co',
        creditLimit: '1000.0000',
        attributes: { tier: 'bronze' },
        status: 'active',
      });
      const at2 = await api
        .get(`/customers/${id}/as-of?at=${encodeURIComponent(t2)}`, acme.accessToken)
        .expect(200);
      expect(at2.body).toMatchObject({
        name: 'Time Co Ltd',
        creditLimit: '5000.0000',
        status: 'active',
      });
      const now = await api.get(`/customers/${id}`, acme.accessToken).expect(200);
      expect(now.body.status).toBe('blocked');

      const history = await api.get(`/customers/${id}/history`, acme.accessToken).expect(200);
      expect(history.body.map((v: { operation: string }) => v.operation)).toEqual([
        'CURRENT',
        'UPDATE',
        'UPDATE',
      ]);
      expect(history.body[1].endedBy).toBe(acme.userId);
      expect(history.body[0].validTo).toBeNull();

      await api.get(`/customers/${id}/as-of?at=2001-01-01T00:00:00Z`, acme.accessToken).expect(404);
      await api.get(`/customers/${id}/as-of?at=banana`, acme.accessToken).expect(400);
    });

    it('can still show a deleted record as it was, and the audit trail keeps the delete', async () => {
      const created = await api
        .post('/customers', acme.accessToken)
        .send({ name: 'Doomed Co' })
        .expect(201);
      const id = created.body.id as string;
      await sleep(40);
      const before = new Date().toISOString();
      await sleep(40);
      await api.del(`/customers/${id}`, acme.accessToken).expect(204);
      await api.get(`/customers/${id}`, acme.accessToken).expect(404);
      const ghost = await api
        .get(`/customers/${id}/as-of?at=${encodeURIComponent(before)}`, acme.accessToken)
        .expect(200);
      expect(ghost.body.name).toBe('Doomed Co');
      const audit = await api.get(`/audit-log?recordId=${id}`, acme.accessToken).expect(200);
      expect(audit.body.items.map((i: { operation: string }) => i.operation)).toEqual([
        'DELETE',
        'INSERT',
      ]);
    });
  });
});
