'use client';

import { useCallback, useEffect, useState } from 'react';
import { api, authenticate, loadSession, logout } from '../lib/api';
import type { Me } from '../lib/types';
import { AuditTab } from './audit';
import { CustomersTab } from './customers';
import { RolesTab } from './roles';
import { UsersTab } from './users';

type Tab = 'customers' | 'users' | 'roles' | 'audit';

const TABS: { id: Tab; label: string; needs: string }[] = [
  { id: 'customers', label: 'Customers', needs: 'customers:read' },
  { id: 'users', label: 'Users', needs: 'users:read' },
  { id: 'roles', label: 'Roles & permissions', needs: 'roles:read' },
  { id: 'audit', label: 'Audit log', needs: 'audit:read' },
];

export function App() {
  const [me, setMe] = useState<Me | null>(null);
  const [ready, setReady] = useState(false);
  const [tab, setTab] = useState<Tab>('customers');

  const load = useCallback(async () => {
    if (!loadSession()) return setReady(true);
    try {
      setMe(await api<Me>('/me'));
    } catch {
      setMe(null);
    }
    setReady(true);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  if (!ready) return null;
  if (!me) return <AuthForm onDone={load} />;

  const allowed = TABS.filter((t) => me.permissions.includes(t.needs));
  const current = allowed.find((t) => t.id === tab) ?? allowed[0];

  return (
    <div className="shell">
      <aside className="side">
        <h1>tenant-forge</h1>
        <div className="tenant">
          {me.tenant.name} · /{me.tenant.slug}
        </div>
        {allowed.map((t) => (
          <button
            key={t.id}
            className={current?.id === t.id ? 'on' : ''}
            onClick={() => setTab(t.id)}
          >
            {t.label}
          </button>
        ))}
        <div className="spacer" />
        <div className="tenant">
          {me.user.displayName}
          <br />
          {me.user.roles.map((r) => r.name).join(', ') || 'no role'}
        </div>
        <button onClick={() => logout().then(() => setMe(null))}>Sign out</button>
      </aside>
      <main className="main">
        {!current && <p className="muted">Your roles grant no admin pages.</p>}
        {current?.id === 'customers' && <CustomersTab me={me} />}
        {current?.id === 'users' && <UsersTab me={me} />}
        {current?.id === 'roles' && <RolesTab me={me} />}
        {current?.id === 'audit' && <AuditTab />}
      </main>
    </div>
  );
}

function AuthForm({ onDone }: { onDone: () => Promise<void> }) {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const data = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
    setBusy(true);
    setError('');
    try {
      await authenticate(mode === 'login' ? '/auth/login' : '/auth/register', data);
      await onDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="card auth">
      <h1>tenant-forge</h1>
      <div className="muted">Multi-tenant ERP core · Row-Level Security</div>
      <div className="tabs" style={{ marginTop: 16 }}>
        <button
          className={`btn ${mode === 'login' ? '' : 'ghost'}`}
          onClick={() => setMode('login')}
        >
          Sign in
        </button>
        <button
          className={`btn ${mode === 'register' ? '' : 'ghost'}`}
          onClick={() => setMode('register')}
        >
          Create tenant
        </button>
      </div>
      <form onSubmit={submit}>
        {mode === 'register' ? (
          <>
            <input name="tenantName" placeholder="Company name" required />
            <input name="slug" placeholder="Tenant slug (e.g. acme)" required />
            <input name="displayName" placeholder="Your name" required />
          </>
        ) : (
          <input name="tenant" placeholder="Tenant slug (e.g. acme)" required />
        )}
        <input name="email" type="email" placeholder="E-mail" required />
        <input
          name="password"
          type="password"
          placeholder="Password (10+ chars, letter + digit)"
          required
        />
        {error && <div className="err">{error}</div>}
        <button className="btn" disabled={busy}>
          {mode === 'login' ? 'Sign in' : 'Create tenant & admin'}
        </button>
      </form>
    </div>
  );
}
