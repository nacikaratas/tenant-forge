'use client';

import { useCallback, useEffect, useState } from 'react';
import { api, json } from '../lib/api';
import type { Matrix, Me } from '../lib/types';

export function RolesTab({ me }: { me: Me }) {
  const [matrix, setMatrix] = useState<Matrix | null>(null);
  const [error, setError] = useState('');
  const canWrite = me.permissions.includes('roles:write');

  const load = useCallback(async () => {
    try {
      setMatrix(await api<Matrix>('/roles/matrix'));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load');
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function toggle(roleId: string, permission: string, granted: boolean) {
    const role = matrix?.roles.find((r) => r.id === roleId);
    if (!role) return;
    const next = Object.entries(role.grants)
      .filter(([p, on]) => (p === permission ? !granted : on))
      .map(([p]) => p);
    try {
      await api(`/roles/${roleId}/permissions`, json('PUT', { permissions: next }));
      setError('');
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed');
    }
  }

  async function create(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const d = Object.fromEntries(new FormData(form)) as Record<string, string>;
    try {
      await api('/roles', json('POST', { name: d.name, permissions: [] }));
      form.reset();
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed');
    }
  }

  return (
    <>
      <div className="top">
        <h2>Roles &amp; permission matrix</h2>
      </div>
      {canWrite && (
        <form className="card row" onSubmit={create}>
          <input name="name" placeholder="New role name (e.g. accountant)" required />
          <button className="btn">Create role</button>
          <span className="muted">
            System roles (admin, manager, viewer) are read-only; custom roles are editable below.
          </span>
        </form>
      )}
      {error && <div className="err">{error}</div>}
      {matrix && (
        <div className="card" style={{ overflowX: 'auto' }}>
          <table className="matrix">
            <thead>
              <tr>
                <th>Permission</th>
                {matrix.roles.map((r) => (
                  <th key={r.id}>
                    {r.name}
                    {r.isSystem ? ' 🔒' : ''}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {matrix.permissions.map((p) => (
                <tr key={p}>
                  <td>
                    <code>{p}</code>
                  </td>
                  {matrix.roles.map((r) => (
                    <td key={r.id}>
                      <input
                        type="checkbox"
                        checked={r.grants[p] ?? false}
                        disabled={r.isSystem || !canWrite}
                        onChange={() => toggle(r.id, p, r.grants[p] ?? false)}
                        aria-label={`${r.name} ${p}`}
                      />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
