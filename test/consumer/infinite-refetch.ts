import { createEffect } from 'effector';
import { createInfiniteQuery, type CreateInfiniteQueryHandlerConfig } from 'effector-refetch';

const offsets: CreateInfiniteQueryHandlerConfig<string, number, number> = {
  refetchPageParams: 'stored',
  initialPageParam: 0,
  handler: ({ pageParam }) => pageParam,
  getNextPageParam: ({ lastPageParam }) => lastPageParam + 10,
};
createInfiniteQuery(offsets).start('feed');

const effect = createEffect(({ pageParam }: { params: string; pageParam: number }) => ({
  next: pageParam + 1,
}));
const feed = createInfiniteQuery({
  effect,
  initialPageParam: 0,
  getNextPageParam: ({ lastPage }) => lastPage.next,
  refetchPageParams: 'fresh',
});
feed.start('feed');
feed.refetchAll();
// @ts-expect-error unsupported cursor policy
createInfiniteQuery({ ...offsets, refetchPageParams: 'auto' });
