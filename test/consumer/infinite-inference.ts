import { createEffect, type EffectError, type EffectResult, type StoreValue } from 'effector';
import { createInfiniteQuery, type AbortError, type ErrorOf } from 'effector-refetch';

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
type Check<T extends true> = T;
type Input = { params: string; pageParam: number };
type Page = { next: number };

const inline = createInfiniteQuery({
  effect: createEffect(({ pageParam }: { params: string; pageParam: number }) => ({
    next: pageParam + 1,
  })),
  initialPageParam: 0,
  getNextPageParam: ({ lastPage }) => lastPage.next,
});
const effect = createEffect(({ pageParam }: Input) => ({ next: pageParam + 1 }));
const extracted = createInfiniteQuery({
  effect,
  initialPageParam: 0,
  getNextPageParam: ({ lastPage }) => lastPage.next,
});
type SameFeed = Check<Equal<typeof inline, typeof extracted>>;
type Pages = Check<Equal<StoreValue<typeof inline.$pages>, Page[]>>;
type Params = Check<Equal<StoreValue<typeof inline.$params>, string | null>>;
type Cursor = Check<Equal<StoreValue<typeof inline.$pageParams>, number[]>>;
type AsyncPages = Check<Equal<EffectResult<typeof inline.startAsync>, Page[]>>;
type AsyncFailure = Check<Equal<EffectError<typeof inline.startAsync>, Error | AbortError>>;
// @ts-expect-error the public filter is a string
inline.start(42);

const both = createInfiniteQuery({
  effect: createEffect(async ({ pageParam }: Input) => ({ next: pageParam + 1, previous: pageParam - 1 })),
  initialPageParam: 0,
  getNextPageParam: ({ lastPage, allPages, lastPageParam, allPageParams }) => {
    type Last = Check<Equal<typeof lastPage, { next: number; previous: number }>>;
    type NextPages = Check<Equal<typeof allPages, (typeof lastPage)[]>>;
    type LastCursor = Check<Equal<typeof lastPageParam, number>>;
    type NextCursors = Check<Equal<typeof allPageParams, number[]>>;
    // @ts-expect-error unknown page fields must stay invalid
    lastPage.missing;
    return lastPage.next;
  },
  getPreviousPageParam: ({ firstPage, allPages, firstPageParam, allPageParams }) => {
    type First = Check<Equal<typeof firstPage, { next: number; previous: number }>>;
    type PreviousPages = Check<Equal<typeof allPages, (typeof firstPage)[]>>;
    type FirstCursor = Check<Equal<typeof firstPageParam, number>>;
    type PreviousCursors = Check<Equal<typeof allPageParams, number[]>>;
    // @ts-expect-error cursors are numbers
    firstPageParam.toUpperCase();
    return firstPage.previous;
  },
  mapError: ({ error, params }) => {
    type Raw = Check<Equal<typeof error, Error>>;
    type Filter = Check<Equal<typeof params, string>>;
    return { reason: error.message, filter: params };
  },
});
type Failure = Check<Equal<ErrorOf<typeof both>, { reason: string; filter: string }>>;

const handler = createInfiniteQuery({
  handler: async ({ pageParam }: Input) => ({ next: pageParam + 1 }),
  initialPageParam: 0,
  getNextPageParam: ({ lastPage }) => lastPage.next,
});
type HandlerPages = Check<Equal<StoreValue<typeof handler.$pages>, Page[]>>;
const explicit = createInfiniteQuery<string, number, Page>({
  handler: ({ pageParam }) => ({ next: pageParam + 1 }),
  initialPageParam: 0,
  getNextPageParam: ({ lastPage }) => lastPage.next,
});
type ExplicitPages = Check<Equal<StoreValue<typeof explicit.$pages>, Page[]>>;

createInfiniteQuery({
  effect: createEffect(({ pageParam }: Input) => ({ next: pageParam + 1 })),
  initialPageParam: 0,
  // @ts-expect-error the page effect expects a numeric cursor
  getNextPageParam: () => 'wrong',
});
