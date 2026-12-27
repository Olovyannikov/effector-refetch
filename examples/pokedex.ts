import { createInfiniteQuery, createJsonRequestFx } from 'effector-refetch';

interface PokemonListPage {
  count: number;
  next: string | null;
  results: Array<{ name: string; url: string }>;
}

export function createPokedex(pageSize = 12) {
  const fetchPageFx = createJsonRequestFx<{ params: void; pageParam: number }, PokemonListPage>({
    url: 'https://pokeapi.co/api/v2/pokemon',
    query: ({ pageParam }) => ({ offset: pageParam, limit: pageSize }),
  });

  return createInfiniteQuery({
    effect: fetchPageFx,
    initialPageParam: 0,
    getNextPageParam: ({ lastPage, lastPageParam }) => {
      if (!lastPage.next) return null;
      const offset = Number(new URL(lastPage.next).searchParams.get('offset'));
      return Number.isSafeInteger(offset) && offset > lastPageParam ? offset : null;
    },
  });
}
