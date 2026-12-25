import { createEffect, createStore } from 'effector';
import {
  createQuery,
  createMutation,
  createInfiniteQuery,
  createQueryFactory,
  createJsonQuery,
  createContract,
  combineQueries,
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
  mapError: ({ error, params }) => ({ key: params, code: error.status }),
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
  mapError: ({ error }) => error.status,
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
type HttpFailure = Check<Equal<ErrorOf<typeof http>, RequestError>>;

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
  mapError: ({ error }) => error.status,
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
