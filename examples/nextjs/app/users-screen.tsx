'use client';

import Link from 'next/link';
import { useUnit } from 'effector-react';
import { $search, searchChanged, usersQuery } from '../src/users';

export function UsersScreen() {
  const { users, status, pending, q, onSearch } = useUnit({
    users: usersQuery.$data,
    status: usersQuery.$status,
    pending: usersQuery.$pending,
    q: $search,
    onSearch: searchChanged,
  });

  return (
    <main>
      <h1>effector-refetch × Next.js</h1>
      <p>
        Try <Link href="/?q=Marg">/?q=Marg</Link> to open a filtered list.
      </p>
      <input
        aria-label="Search users"
        value={q ?? ''}
        placeholder="Search users… (debounced, TAKE_LATEST)"
        onChange={(e) => onSearch(e.target.value)}
        style={{ width: '100%', padding: '0.5rem', margin: '1rem 0' }}
      />

      <div style={{ minHeight: '1.5rem', opacity: 0.6 }}>{pending ? 'updating…' : `status: ${status}`}</div>

      <ul>
        {(users ?? []).map((u) => (
          <li key={u.id}>
            <Link href={`/users/${u.id}`}>
              <strong>{u.name}</strong>
            </Link>{' '}
            — {u.email}
          </li>
        ))}
      </ul>
      {status === 'fail' && <p>Search failed. Try another term.</p>}
      {users?.length === 0 && <p>Nobody matches “{q}”.</p>}
    </main>
  );
}
