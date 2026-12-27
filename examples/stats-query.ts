import { createJsonRequestFx, createQuery, isHttpError, type Barrier } from 'effector-refetch';

type Stats = { visitors: number | null };

export function createStatsQuery(barrier: Barrier, url = '/api/stats') {
  return createQuery({
    effect: createJsonRequestFx<void, Stats>({ url }),
    barrier,
    cache: true,
    refetchInterval: 5_000,
    retry: {
      times: 1,
      delay: () => 500,
      filter: ({ error }) => isHttpError(error, 429) || isHttpError(error, 503),
    },
    fallback: { visitors: null },
  });
}
