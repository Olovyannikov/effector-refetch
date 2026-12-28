import { useUnit } from 'effector-react';
import { detail } from '../../../src/model.js';
import { PageScope } from '../../../src/PageScope.js';

function User() {
  const { data } = useUnit(detail);
  return (
    <main>
      <h1>{data?.name}</h1>
      <a href="/users">All users</a>
    </main>
  );
}

export default function Page() {
  return (
    <PageScope>
      <User />
    </PageScope>
  );
}
