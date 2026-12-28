import { createEvent, createEffect, createStore, sample } from 'effector';
import { $queryServer, createJsonQuery, debounce } from 'effector-refetch';

export interface User {
  id: number;
  name: string;
  email: string;
}

export interface UserDetails extends User {
  role: string;
  location: string;
  bio: string;
}

// The browser calls the API. Server components supply local handlers in their forks.
export const usersQuery = createJsonQuery<{ q: string }, User[]>({
  name: 'users',
  request: { url: '/api/users', query: ({ q }) => (q ? { q } : {}) },
  concurrency: 'TAKE_LATEST',
});
debounce(
  usersQuery,
  $queryServer.map((server) => (server ? 0 : 200)),
);

export const pageStarted = createEvent<{ q: string }>();
export const searchChanged = createEvent<string>();

// null means the page has not opened. An empty string must reach the client
// when navigating from a filtered page back to the full list.
export const $search = createStore<string | null>(null, { sid: 'app/$search' })
  .on(pageStarted, (_, { q }) => q)
  .on(searchChanged, (_, q) => q);

sample({ clock: pageStarted, target: usersQuery.start });
sample({ clock: searchChanged, fn: (q) => ({ q }), target: usersQuery.start });

const syncUrlFx = createEffect((q: string) => {
  const url = new URL(window.location.href);
  if (q) url.searchParams.set('q', q);
  else url.searchParams.delete('q');
  window.history.replaceState(null, '', url);
});
sample({ clock: searchChanged, target: syncUrlFx });

export const userQuery = createJsonQuery<{ id: number }, UserDetails | null>({
  name: 'user',
  request: { url: ({ id }) => `/api/users/${id}` },
});
export const userPageStarted = createEvent<{ id: number }>();
sample({ clock: userPageStarted, target: userQuery.start });
