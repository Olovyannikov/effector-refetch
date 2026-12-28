import { allSettled, fork, serialize } from 'effector';
import { $queryServer } from 'effector-refetch';
import { notFound } from 'next/navigation';
import { findUser } from '../../../src/db';
import { userPageStarted, userQuery } from '../../../src/users';
import { Providers } from '../../providers';
import { UserCard } from './user-card';

export const dynamic = 'force-dynamic';

export default async function UserPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[1-9]\d*$/.test(id) || !Number.isSafeInteger(Number(id))) notFound();

  const scope = fork({
    values: [[$queryServer, true]],
    handlers: [[userQuery.effect, findUser]],
  });
  await allSettled(userPageStarted, { scope, params: { id: Number(id) } });
  if (scope.getState(userQuery.$failed)) throw new Error('Cannot load user');
  if (scope.getState(userQuery.$data) === null) notFound();

  return (
    <Providers values={serialize(scope)}>
      <UserCard />
    </Providers>
  );
}
