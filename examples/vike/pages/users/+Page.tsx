import { useUnit } from 'effector-react';
import { list } from '../../src/model.js';
import { PageScope } from '../../src/PageScope.js';

function Users() {
  const { data, error } = useUnit(list);
  if (error) return <p>Could not load users</p>;
  return (
    <main>
      <nav>
        <a href="/users">All</a> <a href="/users?q=Marg">Marg</a> <a href="/users?q=Ada">Ada</a>
      </nav>
      <ul>
        {data?.map((user) => (
          <li key={user.id}>
            <a href={`/users/${user.id}`}>{user.name}</a>
          </li>
        ))}
      </ul>
    </main>
  );
}

export default function Page() {
  return (
    <PageScope>
      <Users />
    </PageScope>
  );
}
