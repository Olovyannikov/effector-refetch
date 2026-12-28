import { createFileRoute, Link, notFound } from '@tanstack/react-router';
import { useUnit } from 'effector-react';
import { load } from '../load';
import { detail } from '../model';
import { PageScope } from '../PageScope';

export const Route = createFileRoute('/users/$id')({
  loader: ({ params, abortController }) => {
    const id = Number(params.id);
    if (!/^[1-9]\d*$/.test(params.id) || !Number.isSafeInteger(id)) throw notFound();
    return load(detail, id, abortController.signal);
  },
  component: UserPage,
});

function UserPage() {
  const { values } = Route.useLoaderData();
  return (
    <PageScope values={values}>
      <User />
    </PageScope>
  );
}

function User() {
  const user = useUnit(detail.$data);
  return (
    <main>
      <h1>{user?.name}</h1>
      <Link to="/users" search={{ q: '' }}>
        Back to users
      </Link>
    </main>
  );
}
