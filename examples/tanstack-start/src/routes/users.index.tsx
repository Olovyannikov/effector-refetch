import { createFileRoute, Link } from '@tanstack/react-router';
import { useUnit } from 'effector-react';
import { load } from '../load';
import { list } from '../model';
import { PageScope } from '../PageScope';

export const Route = createFileRoute('/users/')({
  validateSearch: ({ q }) => ({ q: typeof q === 'string' ? q : '' }),
  loaderDeps: ({ search }) => ({ q: search.q }),
  loader: ({ deps, abortController }) => load(list, deps.q, abortController.signal),
  component: UsersPage,
});

function UsersPage() {
  const { values } = Route.useLoaderData();
  return (
    <PageScope values={values}>
      <Users />
    </PageScope>
  );
}

function Users() {
  const users = useUnit(list.$data);
  return (
    <main>
      <h1>Users</h1>
      <Link to="/users" search={{ q: '' }}>
        All
      </Link>{' '}
      <Link to="/users" search={{ q: 'Ada' }}>
        Filter by Ada
      </Link>
      <ul>
        {users?.map((user) => (
          <li key={user.id}>
            <Link to="/users/$id" params={{ id: String(user.id) }}>
              {user.name}
            </Link>
          </li>
        ))}
      </ul>
    </main>
  );
}
