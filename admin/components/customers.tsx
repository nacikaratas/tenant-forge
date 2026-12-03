'use client';

import { useCallback, useEffect, useState } from 'react';
import { api, json } from '../lib/api';
import type { Customer, CustomerVersion, Me } from '../lib/types';

const fmt = (iso: string) => new Date(iso).toLocaleString();
const toLocalInput = (d: Date) =>
  new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 19);

export function CustomersTab({ me }: { me: Me }) {
  const [items, setItems] = useState<Customer[]>([]);
  const [q, setQ] = useState('');
  const [selected, setSelected] = useState<Customer | null>(null);
  const [error, setError] = useState('');
  const canWrite = me.permissions.includes('customers:write');

  const load = useCallback(async () => {
    try {
      setItems(
        await api<Customer[]>(`/customers?limit=100${q ? `&q=${encodeURIComponent(q)}` : ''}`),
      );
      setError('');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load');
    }
  }, [q]);

  useEffect(() => {
    void load();
  }, [load]);

  async function create(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const d = Object.fromEntries(new FormData(form)) as Record<string, string>;
    try {
      await api(
        '/customers',
        json('POST', {
          name: d.name,
          email: d.email || null,
          taxNo: d.taxNo || null,
          creditLimit: d.creditLimit || '0',
        }),
      );
      form.reset();
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed');
    }
  }

  return (
    <>
      <div className="top">
        <h2>Customers</h2>
        <input
          placeholder="Search by name prefix…"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
      </div>
      {canWrite && (
        <form className="card grid" onSubmit={create}>
          <input name="name" placeholder="Name" required />
          <input name="email" type="email" placeholder="E-mail" />
          <input name="taxNo" placeholder="Tax no (unique per tenant)" />
          <input name="creditLimit" placeholder="Credit limit" pattern="\d+(\.\d{1,4})?" />
          <button className="btn">Add customer</button>
        </form>
      )}
      {error && <div className="err">{error}</div>}
      <div className="card">
        <table>
          <thead>
            <tr>
              <th>Name</th>
              <th>Tax no</th>
              <th>Credit limit</th>
              <th>Status</th>
              <th>Updated</th>
            </tr>
          </thead>
          <tbody>
            {items.map((c) => (
              <tr key={c.id} className="click" onClick={() => setSelected(c)}>
                <td>
                  <b>{c.name}</b>
                  <div className="muted">{c.email}</div>
                </td>
                <td>{c.taxNo ?? '—'}</td>
                <td>{c.creditLimit}</td>
                <td>
                  <span className={`pill ${c.status}`}>{c.status}</span>
                </td>
                <td className="muted">{fmt(c.updatedAt)}</td>
              </tr>
            ))}
            {items.length === 0 && (
              <tr>
                <td colSpan={5} className="muted">
                  No customers yet.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {selected && (
        <CustomerDetail
          key={selected.id}
          customer={selected}
          me={me}
          onClose={() => setSelected(null)}
          onChanged={async () => {
            await load();
          }}
        />
      )}
    </>
  );
}

function CustomerDetail({
  customer,
  me,
  onClose,
  onChanged,
}: {
  customer: Customer;
  me: Me;
  onClose: () => void;
  onChanged: () => Promise<void>;
}) {
  const [versions, setVersions] = useState<CustomerVersion[]>([]);
  const [at, setAt] = useState(toLocalInput(new Date()));
  const [past, setPast] = useState<Customer | null>(null);
  const [error, setError] = useState('');
  const canWrite = me.permissions.includes('customers:write');
  const canHistory = me.permissions.includes('customers:history');

  const loadHistory = useCallback(async () => {
    if (!canHistory) return;
    setVersions(await api<CustomerVersion[]>(`/customers/${customer.id}/history`));
  }, [customer.id, canHistory]);

  useEffect(() => {
    void loadHistory();
  }, [loadHistory]);

  async function patch(body: Record<string, unknown>) {
    try {
      await api(`/customers/${customer.id}`, json('PATCH', body));
      await Promise.all([onChanged(), loadHistory()]);
      setError('');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed');
    }
  }

  async function travel() {
    try {
      setPast(
        await api<Customer>(
          `/customers/${customer.id}/as-of?at=${encodeURIComponent(new Date(at).toISOString())}`,
        ),
      );
      setError('');
    } catch (e) {
      setPast(null);
      setError(e instanceof Error ? e.message : 'Failed');
    }
  }

  return (
    <div className="card">
      <div className="top">
        <h2>{customer.name}</h2>
        <div className="row">
          {canWrite && (
            <>
              <button
                className="btn ghost"
                onClick={() =>
                  patch({ creditLimit: (Number(customer.creditLimit) + 1000).toFixed(2) })
                }
              >
                +1000 credit
              </button>
              <button
                className="btn ghost"
                onClick={() =>
                  patch({ status: customer.status === 'blocked' ? 'active' : 'blocked' })
                }
              >
                {customer.status === 'blocked' ? 'Unblock' : 'Block'}
              </button>
              <button
                className="btn ghost"
                onClick={() => {
                  const name = window.prompt('New name', customer.name);
                  if (name) void patch({ name });
                }}
              >
                Rename
              </button>
            </>
          )}
          <button className="btn danger" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
      {error && <div className="err">{error}</div>}
      {canHistory && (
        <>
          <h3>
            Version history{' '}
            <span className="muted">(system-versioned: every change keeps the old row)</span>
          </h3>
          <div className="timeline">
            {versions.map((v) => (
              <div className="dot" key={v.validFrom}>
                <b>{v.customer.name}</b> · credit {v.customer.creditLimit} ·{' '}
                <span className={`pill ${v.customer.status}`}>{v.customer.status}</span>
                <div className="muted">
                  {fmt(v.validFrom)} → {v.validTo ? fmt(v.validTo) : 'now'}{' '}
                  {v.operation === 'CURRENT' ? '(current)' : ''}
                </div>
              </div>
            ))}
          </div>
          <div className="time-travel">
            <b>⏳ Time travel</b> — what did this record look like at…
            <div className="row" style={{ marginTop: 8 }}>
              <input
                type="datetime-local"
                step="1"
                value={at}
                onChange={(e) => setAt(e.target.value)}
              />
              <button className="btn" onClick={travel}>
                Show
              </button>
            </div>
            {past && (
              <p>
                <b>{past.name}</b> · credit {past.creditLimit} ·{' '}
                <span className={`pill ${past.status}`}>{past.status}</span>
              </p>
            )}
          </div>
        </>
      )}
    </div>
  );
}
