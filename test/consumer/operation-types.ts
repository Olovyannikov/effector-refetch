import { createEffect, createStore, type EffectError, type EventPayload } from 'effector';
import { useUnit } from 'effector-react';
import {
  createQuery,
  createMutation,
  createInfiniteQuery,
  createQueryFactory,
  createJsonQuery,
  createContract,
  combineQueries,
  retry,
  type Operation,
  type AbortError,
  type ParamsOf,
  type RawResultOf,
  type ResultOf,
  type DataOf,
  type ErrorOf,
  type PageOf,
  type PageParamOf,
  type ItemOf,
  type InfiniteQuery,
  type RequestError,
  type MappingError,
} from 'effector-refetch';

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
type Check<T extends true> = T;

type RawFailure = { status: number };
const effect = createEffect<number, string, RawFailure>();
const read = createQuery({
  effect,
  source: createStore(2),
  mapParams: (key: string, n) => key.length + n,
  contract: createContract({ parse: (raw) => Number(raw) }),
  mapData: ({ result }) => result > 0,
  mapError: ({ error, params }) => ({ key: params, code: 'status' in error ? (error.status ?? 0) : 0 }),
  initialData: false,
});
type Read = typeof read;
type Filter = Check<Equal<ParamsOf<Read>, string>>;
type Raw = Check<Equal<RawResultOf<Read>, string>>;
type Result = Check<Equal<ResultOf<Read>, boolean>>;
type Seeded = Check<Equal<DataOf<Read>, boolean>>;
type Failure = Check<Equal<ErrorOf<Read>, { key: string; code: number }>>;
// @ts-expect-error mapParams takes a public string
const wrongFilter: ParamsOf<Read> = 1;
// @ts-expect-error the initial value removes the empty state
const empty: DataOf<Read> = null;

const write = createMutation({
  effect,
  mapData: ({ result }) => result.length,
  mapError: ({ error }) => ('status' in error ? (error.status ?? 0) : 0),
});
type Write = typeof write;
type WriteInput = Check<Equal<ParamsOf<Write>, number>>;
type WriteRaw = Check<Equal<RawResultOf<Write>, string>>;
type WriteResult = Check<Equal<ResultOf<Write>, number>>;
type WriteData = Check<Equal<DataOf<Write>, number | null>>;
type WriteError = Check<Equal<ErrorOf<Write>, number>>;

const http = createJsonQuery({
  request: { url: '/count' },
  response: { format: 'text' },
  mapData: ({ result }) => result?.length ?? 0,
});
type Body = Check<Equal<RawResultOf<typeof http>, string | null>>;
type Count = Check<Equal<ResultOf<typeof http>, number>>;
type HttpFailure = Check<Equal<ErrorOf<typeof http>, RequestError | MappingError>>;

type Row = { id: string };
const nullable = createQueryFactory().createQuery({
  handler: (_: void): readonly Row[] | null => null,
  initialData: null,
});
type NoInput = Check<Equal<ParamsOf<typeof nullable>, void>>;
type IntentionalNull = Check<Equal<ResultOf<typeof nullable>, readonly Row[] | null>>;
type NullableData = Check<Equal<DataOf<typeof nullable>, readonly Row[] | null>>;
type RowItem = Check<Equal<ItemOf<typeof nullable>, Row>>;
const pair = combineQueries([read, nullable]);
type Pair = Check<Equal<DataOf<typeof pair>, readonly [boolean, readonly Row[] | null]>>;

type Cursor = { offset: number };
type Page = { items: readonly Row[]; next: Cursor | null };
const feed = createInfiniteQuery({
  effect: createEffect<{ params: { tag: string }; pageParam: Cursor }, Page, RawFailure>(),
  initialPageParam: { offset: 0 },
  getNextPageParam: ({ lastPage }) => lastPage.next,
  mapError: ({ error }) => error.status ?? 0,
});
type Feed = typeof feed;
type FeedInput = Check<Equal<ParamsOf<Feed>, { tag: string }>>;
type OnePage = Check<Equal<RawResultOf<Feed>, Page>>;
type WindowResult = Check<Equal<ResultOf<Feed>, Page[]>>;
type WindowData = Check<Equal<DataOf<Feed>, Page[]>>;
type FeedError = Check<Equal<ErrorOf<Feed>, number>>;
type FeedPage = Check<Equal<PageOf<Feed>, Page>>;
type FeedCursor = Check<Equal<PageParamOf<Feed>, Cursor>>;
type FeedRow = Check<Equal<ItemOf<Feed>, Row>>;
// @ts-expect-error a single page is not the committed window
const single: ResultOf<Feed> = { items: [], next: null };
// @ts-expect-error items are rows, not their IDs
const wrongRow: ItemOf<Feed> = 'one';

type Arrays = InfiniteQuery<void, number, readonly Row[]>;
type ArrayItem = Check<Equal<ItemOf<Arrays>, Row>>;
declare const custom: InfiniteQuery<void, string, { records: readonly Row[] }>;
const $ids = custom.selectItems((page) => page.records.map((row) => row.id));
type Projected = Check<Equal<ItemOf<typeof $ids>, string>>;
type Custom = Check<Equal<ItemOf<typeof custom>, never>>;
type NoPage = Check<Equal<PageOf<Read>, never>>;
type NoCursor = Check<Equal<PageParamOf<Write>, never>>;
type NoItem = Check<Equal<ItemOf<Read>, never>>;
type NoOperation = Check<Equal<RawResultOf<typeof effect>, never>>;
type Mixed = Check<Equal<ResultOf<Read | Write | Feed>, boolean | number | Page[]>>;
type MixedInput = Check<Equal<ParamsOf<Write | Feed>, number | { tag: string }>>;
type MixedRows = Check<Equal<ItemOf<Feed | typeof $ids>, Row | string>>;

// A shared helper can infer all four public types without knowing the constructor.
function common<P, R, E, D>(operation: Operation<P, R, E, D>): Operation<P, R, E, D> {
  return operation;
}
const commonRead = common(read);
const commonWrite = common(write);
const commonFeed = common(feed);
const commonHttp = common(http);
const commonNullable = common(nullable);
type SharedRead = Check<
  Equal<typeof commonRead, Operation<string, boolean, { key: string; code: number }, boolean>>
>;
type SharedWrite = Check<Equal<typeof commonWrite, Operation<number, number, number>>>;
type SharedFeed = Check<Equal<typeof commonFeed, Operation<{ tag: string }, Page[], number, Page[]>>>;
type SharedHttp = Check<Equal<typeof commonHttp, Operation<void, number, RequestError | MappingError>>>;
type PublicParams = Check<Equal<ParamsOf<typeof commonRead>, string>>;
type PublicResult = Check<Equal<ResultOf<typeof commonFeed>, Page[]>>;
type PublicData = Check<Equal<DataOf<typeof commonNullable>, readonly Row[] | null>>;
type PublicError = Check<Equal<ErrorOf<typeof commonFeed>, number>>;
type AsyncError = Check<Equal<EffectError<typeof commonFeed.startAsync>, number | AbortError>>;
type FailedInput = Check<
  Equal<EventPayload<typeof commonWrite.finished.fail>, { params: number; error: number }>
>;
type NoTransport = Check<Equal<RawResultOf<typeof commonRead>, never>>;
const bound = useUnit(commonRead);
type BoundData = Check<Equal<typeof bound.data, boolean>>;
type BoundResult = Check<Equal<ReturnType<typeof bound.startAsync>, Promise<boolean>>>;
bound.start('7');
commonNullable.start();
commonFeed.cancel();
commonWrite.reset();
// @ts-expect-error the public input is the string before mapParams
commonRead.start(7);
// @ts-expect-error even the common interface requires the feed filter
commonFeed.startAsync();
// @ts-expect-error writes may still have no data
const definite: number = commonWrite.$data.getState();
// @ts-expect-error finished.done on a feed describes a page, not the entire start result
commonFeed.finished.done.watch(({ result }) => result);
// @ts-expect-error cache access needs the concrete query type
commonRead.cache.read('7');
// @ts-expect-error mutate is a concrete write alias
commonWrite.mutate(1);
// @ts-expect-error directional controls require the concrete feed
commonFeed.fetchNext();
// @ts-expect-error raw effects do not implement Operation
common(effect);
const basic: Operation<string, boolean> = read;
const loading: boolean = basic.$pending.getState();
// @ts-expect-error a shared operation does not guarantee engine configuration support
retry(commonRead, 1);
// @ts-expect-error an infinite query only supports its own retry configuration
retry(feed, 1);
// @ts-expect-error a query with nullable data cannot be presented as seeded
const seededHttp: Operation<void, number, RequestError, number> = http;
