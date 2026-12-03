'use client';

import { useCallback, useEffect, useState } from 'react';
import { api, json } from '../lib/api';
import type { Matrix, Me, UserRow } from '../lib/types';

export function UsersTab({ me }: { me: Me }) {
  const [users, setUsers] = useState<UserRow[]>([]);
  const [roles, setRoles] = useState<Matrix['roles']>([]);
  const [error, setError] = useState('');
  const canWrite = me.permissions.includes('users:write');

  const load = useCallback(async () => {
    try {
      setUsers(await api<UserRow[]>('/users'));
      setRoles((await api<Matrix>('/roles/matrix')).roles);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load');
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function create(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const d = Object.fromEntries(new FormData(form)) as Record<string, string>;
    try {
      await api(
        '/users',
        json('POST', {
          email: d.email,
          displayName: d.displayName,
          password: d.password,
          roleIds: d.roleId ? [d.roleId] : [],
        }),
      );
      form.reset();
      setError('');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed');
    }
  }

  async function patch(id: string, body: Record<string, unknown>) {
    try {
      await api(`/users/${id}`, json('PATCH', body));
      setError('');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed');
    }
  }

  return (
    <>
      <div className="top">
        <h2>Users</h2>
      </div>
      {canWrite && (
        <form className="card grid" onSubmit={create}>
          <input name="displayName" placeholder="Name" required />
          <input name="email" type="email" placeholder="E-mail" required />
          <input name="password" type="password" placeholder="Initial password" required />
          <select name="roleId" defaultValue="">
            <option value="">No role</option>
            {roles.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
          </select>
          <button className="btn">Invite user</button>
        </form>
      )}
      {error && <div className="err">{error}</div>}
      <div className="card">
        <table>
          <thead>
            <tr>
              <th>User</th>
              <th>Roles</th>
              <th>Status</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {users.map((u) => (
              <tr key={u.id}>
                <td>
                  <b>{u.displayName}</b>
                  <div className="muted">{u.email}</div>
                </td>
                <td>
                  {canWrite ? (
                    <select
                      value={u.roles[0]?.id ?? ''}
                      onChange={(e) =>
                        patch(u.id, { roleIds: e.target.value ? [e.target.value] : [] })
                      }
                    >
                      <option value="">No role</option>
                      {roles.map((r) => (
                        <option key={r.id} value={r.id}>
                          {r.name}
                        </option>
                      ))}
                    </select>
                  ) : (
                    u.roles.map((r) => r.name).join(', ')
                  )}
                </td>
                <td>
                  <span className={`pill ${u.isActive ? 'active' : 'archived'}`}>
                    {u.isActive ? 'active' : 'inactive'}
                  </span>
                </td>
                <td>
                  {canWrite && (
                    <button
                      className="btn ghost"
                      onClick={() => patch(u.id, { isActive: !u.isActive })}
                    >
                      {u.isActive ? 'Deactivate' : 'Activate'}
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
