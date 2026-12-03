'use client';

import { useCallback, useEffect, useState } from 'react';
import { api } from '../lib/api';
import type { AuditItem } from '../lib/types';

const show = (v: unknown) => (typeof v === 'string' ? v : JSON.stringify(v));

export function AuditTab() {
  const [items, setItems] = useState<AuditItem[]>([]);
  const [table, setTable] = useState('');
  const [cursor, setCursor] = useState<string | null>(null);
  const [error, setError] = useState('');

  const load = useCallback(
    async (after?: string) => {
      try {
        const params = new URLSearchParams({ limit: '25' });
        if (table) params.set('table', table);
        if (after) params.set('cursor', after);
        const page = await api<{ items: AuditItem[]; nextCursor: string | null }>(
          `/audit-log?${params}`,
        );
        setItems((prev) => (after ? [...prev, ...page.items] : page.items));
        setCursor(page.nextCursor);
        setError('');
      } catch (e) {
        setError(e instanceof Error ? e.message : 'Failed to load');
      }
    },
    [table],
  );

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <>
      <div className="top">
        <h2>Audit log</h2>
        <select value={table} onChange={(e) => setTable(e.target.value)}>
          <option value="">All tables</option>
          <option value="customers">customers</option>
          <option value="users">users</option>
          <option value="roles">roles</option>
        </select>
      </div>
      {error && <div className="err">{error}</div>}
      <div className="card">
        <table>
          <thead>
            <tr>
              <th>When</th>
              <th>Op</th>
              <th>Table</th>
              <th>Changes (written by a database trigger)</th>
            </tr>
          </thead>
          <tbody>
            {items.map((i) => (
              <tr key={i.id}>
                <td className="muted">{new Date(i.occurredAt).toLocaleString()}</td>
                <td>
                  <span className={`pill ${i.operation}`}>{i.operation}</span>
                </td>
                <td>{i.tableName}</td>
                <td className="diff">
                  {i.diff ? (
                    Object.entries(i.diff).map(([k, v]) => (
                      <div key={k}>
                        {k}: <del>{show(v.old)}</del> → <ins>{show(v.new)}</ins>
                      </div>
                    ))
                  ) : (
                    <span className="muted">
                      {show(
                        (i.newData ?? i.oldData)?.name ??
                          (i.newData ?? i.oldData)?.email ??
                          i.recordId,
                      )}
                    </span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {cursor && (
          <p>
            <button className="btn ghost" onClick={() => load(cursor)}>
              Load older
            </button>
          </p>
        )}
      </div>
    </>
  );
}
