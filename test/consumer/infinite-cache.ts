import { createEffect } from 'effector';
import { createInfiniteQuery, type CreateInfiniteQueryHandlerConfig } from 'effector-refetch';

const options: CreateInfiniteQueryHandlerConfig<string, number, number> = {
  initialPageParam: 0,
  maxPages: 3,
  cache: { maxEntries: 10 },
  getNextPageParam: ({ lastPageParam }) => lastPageParam + 1,
  handler: ({ pageParam }) => pageParam,
};
createInfiniteQuery(options).start('A');
const effect = createEffect(({ pageParam }: { params: string; pageParam: number }) => pageParam);
createInfiniteQuery({
  effect,
  cache: { maxEntries: 2 },
  initialPageParam: 0,
  getNextPageParam: () => null,
}).start('B');
// @ts-expect-error a window cache requires a numeric entry bound
createInfiniteQuery({ ...options, cache: { maxEntries: '5' } });
// @ts-expect-error maxPages belongs to the feed
createInfiniteQuery({ ...options, cache: { maxPages: 3 } });
