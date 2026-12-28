import { createEvent, fork, sample } from 'effector';
import { $queryCache, createJsonQuery, localStorageCache } from 'effector-refetch';

type User = { id: number; name: string };

export const usersQuery = createJsonQuery<void, User[]>({
  name: 'public-users',
  cache: { staleAfter: 60_000 },
  request: { url: '/api/users' },
});

export const appStarted = createEvent();
sample({ clock: appStarted, target: usersQuery.start });

export function createAppScope(persist = false) {
  if (!persist) return fork();
  const cache = localStorageCache({ prefix: 'directory:', version: 1, maxAge: 3_600_000 });
  return fork({ values: [[$queryCache, cache]] });
}
