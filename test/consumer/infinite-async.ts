import { useUnit } from 'effector-react';
import { createEffect, type Effect } from 'effector';
import { createInfiniteQuery, type AbortError, type TimeoutError, isTimeoutError } from 'effector-refetch';

type Page = { items: number[] };
type Failure = { code: number };
declare function expectAssignable<T>(value: T): void;
const options = {
  effect: createEffect<{ params: string; pageParam: number }, Page, Failure>(),
  initialPageParam: 0,
  getNextPageParam: () => null,
};
const feed = createInfiniteQuery(options);
expectAssignable<Effect<string, Page[], Failure | TimeoutError | AbortError>>(feed.startAsync);
expectAssignable<Promise<Page[]>>(feed.startAsync('A'));
const shape = feed['@@unitShape']();
expectAssignable<typeof feed.startAsync>(shape.startAsync);
expectAssignable<Effect<string, Page[] | null, Failure | TimeoutError | AbortError>>(shape.prefetchAsync);
for (const trigger of [shape.fetchNextAsync, shape.fetchPreviousAsync, shape.refetchAllAsync]) {
  expectAssignable<Effect<void, Page[] | null, Failure | TimeoutError | AbortError>>(trigger);
  // @ts-expect-error a skipped trigger resolves with null
  expectAssignable<Promise<Page[]>>(trigger());
}
// @ts-expect-error the public filter is required
feed.startAsync();
// @ts-expect-error the cursor is chosen by the feed
feed.fetchNextAsync(1);
const mapped = createInfiniteQuery({
  ...options,
  mapError: ({ error }) => (isTimeoutError(error) ? 0 : error.code),
});
expectAssignable<Effect<string, Page[], number | AbortError>>(mapped.startAsync);
const handler = createInfiniteQuery<string, number, Page, Failure>({
  handler: () => ({ items: [] }),
  initialPageParam: 0,
  getNextPageParam: () => null,
});
expectAssignable<Effect<string, Page[] | null, Failure | TimeoutError | AbortError>>(handler.prefetchAsync);

function useFeed() {
  const { startAsync, fetchNextAsync } = useUnit(feed);
  expectAssignable<Promise<Page[]>>(startAsync('A'));
  expectAssignable<Promise<Page[] | null>>(fetchNextAsync());
}
