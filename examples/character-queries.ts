import { sample } from 'effector';
import { connectQuery, createJsonRequestFx, createQuery } from 'effector-refetch';

type Character = { id: number; name: string; origin: { url: string } };
type Location = { name: string; dimension: string };

export const characterQuery = createQuery({
  name: 'character',
  effect: createJsonRequestFx<number, Character>({
    url: (id) => `https://rickandmortyapi.com/api/character/${id}`,
  }),
  retry: 3,
  cache: true,
});

export const originQuery = createQuery({
  name: 'origin',
  cache: { staleAfter: 60_000 },
  effect: createJsonRequestFx<{ url: string }, Location>({ url: ({ url }) => url }),
});

sample({ clock: characterQuery.started, target: originQuery.reset });

connectQuery({
  source: characterQuery,
  filter: ({ result }) => result.origin.url !== '',
  fn: ({ result }) => ({ params: { url: result.origin.url } }),
  target: originQuery,
});
