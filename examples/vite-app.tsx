import { useUnit } from 'effector-react';
import { usersQuery } from './vite-users.js';

export function App() {
  const { data, error, pending, refresh } = useUnit(usersQuery);
  if (error) return <button onClick={() => refresh()}>Retry</button>;
  if (!data) return <p>Loading…</p>;
  return (
    <main>
      <button disabled={pending} onClick={() => refresh()}>
        Refresh
      </button>
      <ul>
        {data.map((user) => (
          <li key={user.id}>{user.name}</li>
        ))}
      </ul>
    </main>
  );
}
