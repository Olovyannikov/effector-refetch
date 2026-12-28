import { allSettled, fork, serialize } from 'effector';
import { $queryServer } from 'effector-refetch';
import { findUsers } from '../src/db';
import { pageStarted, usersQuery } from '../src/users';
import { Providers } from './providers';
import { UsersScreen } from './users-screen';

export const dynamic = 'force-dynamic';

type Props = { searchParams: Promise<{ q?: string | string[] }> };

export default async function Page({ searchParams }: Props) {
  const { q } = await searchParams;
  const term = (Array.isArray(q) ? q[0] : q) ?? '';
  const scope = fork({
    values: [[$queryServer, true]],
    handlers: [[usersQuery.effect, findUsers]],
  });
  await allSettled(pageStarted, { scope, params: { q: term } });
  if (scope.getState(usersQuery.$failed)) throw new Error('Cannot load users');

  return (
    <Providers values={serialize(scope)}>
      <UsersScreen />
    </Providers>
  );
}
