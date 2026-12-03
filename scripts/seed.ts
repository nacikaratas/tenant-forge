/**
 * Demo data through the PUBLIC API only: two tenants (Acme, Globex), users with different roles,
 * customers and a few edits spread over time so that history / time-travel has something to show.
 */
export const API = process.env.API_URL ?? 'http://localhost:3000';
export const DEMO_PASSWORD = 'Passw0rd-demo1';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface Tokens {
  accessToken: string;
  refreshToken: string;
}

export async function call<T>(
  method: string,
  path: string,
  token?: string,
  body?: unknown,
): Promise<{ status: number; body: T }> {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: (text ? JSON.parse(text) : undefined) as T };
}

async function adminFor(
  slug: string,
  name: string,
  email: string,
  displayName: string,
): Promise<Tokens> {
  const registered = await call<Tokens>('POST', '/auth/register', undefined, {
    tenantName: name,
    slug,
    email,
    password: DEMO_PASSWORD,
    displayName,
  });
  if (registered.status === 201) return registered.body;
  const login = await call<Tokens>('POST', '/auth/login', undefined, {
    tenant: slug,
    email,
    password: DEMO_PASSWORD,
  });
  if (login.status !== 200) throw new Error(`cannot sign in to ${slug}`);
  return login.body;
}

export async function seedDemo(): Promise<{ acme: Tokens; globex: Tokens }> {
  const acme = await adminFor('acme', 'Acme Logistics', 'ada@acme.test', 'Ada Yılmaz');
  const globex = await adminFor('globex', 'Globex Retail', 'gina@globex.test', 'Gina Demir');

  const existing = await call<unknown[]>('GET', '/customers?limit=1', acme.accessToken);
  if (existing.body.length > 0) return { acme, globex }; // already seeded

  const roles = (await call<{ id: string; name: string }[]>('GET', '/roles', acme.accessToken))
    .body;
  const roleId = (n: string) => roles.find((r) => r.name === n)?.id as string;
  await call('POST', '/users', acme.accessToken, {
    email: 'mert@acme.test',
    displayName: 'Mert Kaya',
    password: DEMO_PASSWORD,
    roleIds: [roleId('manager')],
  });
  await call('POST', '/users', acme.accessToken, {
    email: 'zeynep@acme.test',
    displayName: 'Zeynep Arslan',
    password: DEMO_PASSWORD,
    roleIds: [roleId('viewer')],
  });
  const custom = await call<{ id: string }>('POST', '/roles', acme.accessToken, {
    name: 'accountant',
    description: 'Finance team',
    permissions: ['customers:read', 'customers:history', 'audit:read'],
  });
  await call('POST', '/users', acme.accessToken, {
    email: 'selin@acme.test',
    displayName: 'Selin Öztürk',
    password: DEMO_PASSWORD,
    roleIds: [custom.body.id],
  });

  const acmeCustomers = [
    ['Anadolu Lojistik A.Ş.', 'info@anadolulojistik.example', '1234567890', '25000'],
    ['Bosphorus Freight Ltd.', 'ops@bosphorus.example', '2345678901', '80000'],
    ['Cappadocia Tours', 'hello@cappadocia.example', '3456789012', '12000'],
    ['Delta Gıda San.', 'satin@deltagida.example', '4567890123', '45000'],
    ['Ege Tekstil', 'muhasebe@egetekstil.example', '5678901234', '30000'],
    ['Forum Elektronik', 'bilgi@forum.example', '6789012345', '9000'],
  ];
  const ids: string[] = [];
  for (const [name, email, taxNo, creditLimit] of acmeCustomers) {
    const res = await call<{ id: string }>('POST', '/customers', acme.accessToken, {
      name,
      email,
      taxNo,
      creditLimit,
      attributes: { tier: 'silver' },
    });
    ids.push(res.body.id);
  }
  // a customer whose record changes over time (history + time travel demo)
  const id = ids[0] as string;
  await sleep(3000);
  await call('PATCH', `/customers/${id}`, acme.accessToken, {
    creditLimit: '60000',
    attributes: { tier: 'gold' },
  });
  await sleep(3000);
  await call('PATCH', `/customers/${id}`, acme.accessToken, {
    name: 'Anadolu Lojistik Holding',
    status: 'blocked',
  });
  await sleep(3000);
  await call('PATCH', `/customers/${id}`, acme.accessToken, {
    status: 'active',
    creditLimit: '75000',
  });
  await call(
    'PATCH',
    `/users/${(await call<{ id: string }[]>('GET', '/users', acme.accessToken)).body[2]?.id}`,
    acme.accessToken,
    { displayName: 'Zeynep Arslan-Kaya' },
  );

  // same tax number as an Acme customer: allowed, tenants are separate worlds
  for (const [name, taxNo] of [
    ['Harbor Retail Group', '1234567890'],
    ['Iris Cosmetics', '7890123456'],
    ['Jade Home Store', '8901234567'],
  ]) {
    await call('POST', '/customers', globex.accessToken, { name, taxNo, creditLimit: '15000' });
  }
  return { acme, globex };
}

if (require.main === module) {
  seedDemo()
    .then(() =>
      console.log(
        'Demo data ready: acme (ada@acme.test) and globex (gina@globex.test), password',
        DEMO_PASSWORD,
      ),
    )
    .catch((e: unknown) => {
      console.error(e);
      process.exit(1);
    });
}
