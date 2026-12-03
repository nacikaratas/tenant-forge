export const API_URL = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3000';

export interface Session {
  accessToken: string;
  refreshToken: string;
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

const STORAGE_KEY = 'tenant-forge.session';

export function loadSession(): Session | null {
  if (typeof window === 'undefined') return null;
  const raw = window.localStorage.getItem(STORAGE_KEY);
  return raw ? (JSON.parse(raw) as Session) : null;
}

function saveSession(session: Session | null): void {
  if (session) window.localStorage.setItem(STORAGE_KEY, JSON.stringify(session));
  else window.localStorage.removeItem(STORAGE_KEY);
}

async function raw(path: string, init: RequestInit, token?: string): Promise<Response> {
  return fetch(`${API_URL}${path}`, {
    ...init,
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
  });
}

async function parse<T>(res: Response): Promise<T> {
  if (res.status === 204) return undefined as T;
  const body = (await res.json()) as { error?: { code: string; message: string } } & T;
  if (!res.ok) {
    throw new ApiError(res.status, body.error?.code ?? 'ERROR', String(body.error?.message ?? res.statusText));
  }
  return body;
}

export async function authenticate(
  path: '/auth/login' | '/auth/register',
  payload: Record<string, string>,
): Promise<Session> {
  const session = await parse<Session>(await raw(path, { method: 'POST', body: JSON.stringify(payload) }));
  saveSession({ accessToken: session.accessToken, refreshToken: session.refreshToken });
  return session;
}

export async function logout(): Promise<void> {
  const session = loadSession();
  saveSession(null);
  if (session) {
    await raw('/auth/logout', { method: 'POST', body: JSON.stringify({ refreshToken: session.refreshToken }) }).catch(
      () => undefined,
    );
  }
}

let refreshing: Promise<Session | null> | null = null;

/** Single-flight refresh: refresh tokens are single-use, so parallel 401s must share one rotation. */
function refresh(): Promise<Session | null> {
  refreshing ??= (async () => {
    const current = loadSession();
    if (!current) return null;
    const res = await raw('/auth/refresh', { method: 'POST', body: JSON.stringify({ refreshToken: current.refreshToken }) });
    if (!res.ok) {
      saveSession(null);
      return null;
    }
    const next = (await res.json()) as Session;
    saveSession({ accessToken: next.accessToken, refreshToken: next.refreshToken });
    return next;
  })().finally(() => {
    refreshing = null;
  });
  return refreshing;
}

export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  let session = loadSession();
  let res = await raw(path, init, session?.accessToken);
  if (res.status === 401 && session) {
    session = await refresh();
    if (!session) throw new ApiError(401, 'SESSION_EXPIRED', 'Session expired, please sign in again');
    res = await raw(path, init, session.accessToken);
  }
  return parse<T>(res);
}

export const json = (method: string, body: unknown): RequestInit => ({ method, body: JSON.stringify(body) });
