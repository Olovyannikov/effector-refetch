import {
  combine,
  createEffect,
  createEvent,
  createStore,
  merge,
  sample,
  setStoreName,
  type Effect,
  type EventCallable,
  type Event,
  type Store,
} from 'effector';
import type { AbortError } from './abort';
import { createWindowCalls, type Skipped, type WithCaller } from './engine/infinite-async';
import { errorStore, lifecycle, paramsStore, storeOptions } from './engine/snapshot';
import { configOf } from './engine/config';
import { stableStringify } from './utils';
import { createWindowCache } from './engine/window-cache';
import { createLayers } from './engine/layers';
import { buildQuery } from './create-query';
import { invalidateTag, tagPolicy } from './invalidate';
import type {
  ConcurrencyStrategy,
  ExposedError,
  ProcessingError,
  Operation,
  OperationShape,
  ParamsSerialize,
  RetryConfig,
} from './types';
import type { Barrier } from './barrier';

export interface GetNextPageParamCtx<PageParam, Page> {
  lastPage: Page;
  allPages: Page[];
  lastPageParam: PageParam;
  allPageParams: PageParam[];
}

export interface GetPreviousPageParamCtx<PageParam, Page> {
  firstPage: Page;
  allPages: Page[];
  firstPageParam: PageParam;
  allPageParams: PageParam[];
}

type PageFailure<E, M> = ExposedError<ProcessingError<E>, M>;

interface BaseInfiniteConfig<Params, PageParam, Page, Error = unknown, MappedError = ProcessingError<Error>> {
  /** Map page and reload failures using the public input. */
  mapError?: (ctx: { error: ProcessingError<Error>; params: Params }) => MappedError;
  initialPageParam: PageParam;
  /** Return the next page param, or `null` / `undefined` when there are no more pages. */
  getNextPageParam: (ctx: GetNextPageParamCtx<PageParam, Page>) => PageParam | null | undefined;
  /** Enable `fetchPrevious`: return the previous page param, or `null`/`undefined` at the start. */
  getPreviousPageParam?: (ctx: GetPreviousPageParamCtx<PageParam, Page>) => PageParam | null | undefined;
  /**
   * Reload from the first retained param and follow fresh cursors (default).
   * Use 'stored' to replay the original page params, e.g. for fixed offsets.
   */
  refetchPageParams?: 'fresh' | 'stored';
  /** Opt into a per-scope LRU of confirmed filter windows. A positive integer includes the active window. */
  cache?: { maxEntries: number };
  /** Cap the window. Evicting a boundary invalidates an outstanding load from it. */
  maxPages?: number;
  /**
   * Keep the loaded pages in `$pages` (default `true`). With `false` the query keeps only
   * the LAST page — enough to drive the cursors — and every page is delivered through
   * `finished.done` instead, for feeds that normalize pages into their own store. Cursor
   * callbacks then see that page alone as `lastPage` / `allPages`, `maxPages` is moot, and
   * `refetchAll` reloads just the current page.
   */
  accumulate?: boolean;
  /** Controls competing starts. Opposite page loads can run together under every strategy. */
  concurrency?: ConcurrencyStrategy;
  /**
   * Retry a failed page fetch, same shape as `createQuery`'s. Applies to `start`,
   * `fetchNext`, `fetchPrevious` and to each page of a `refetchAll` window reload. With a
   * `barrier`, a retried attempt waits for it to open — that is what turns a 401 into
   * "refresh the token, then load the page again".
   */
  retry?: number | RetryConfig<ProcessingError<Error>>;
  /** Per-attempt deadline (ms) for a page fetch; exceeding it fails the attempt (retryable). 0 = off. */
  timeout?: number | Store<number>;
  /** Invalidation tags: a matching `invalidateTag(...)` triggers `refetchAll`. */
  tags?: string[];
  /**
   * How this query's `$params` crosses the SSR boundary — same meaning as on
   * `createQuery`. Covers the PUBLIC params only; page params ride in `$infinite` and
   * must be JSON-shaped.
   */
  paramsSerialize?: ParamsSerialize<Params>;
  /** Devtools label and SSR identity. Use a unique, stable name to hydrate across bundles. */
  name?: string;
  /** Label the public/internal units for the inspector even without a `name`. */
  debug?: boolean;
  /** Gate execution on a barrier — fetches wait while the barrier is locked (e.g. token refresh). */
  barrier?: Barrier;
}

export interface CreateInfiniteQueryConfig<
  Params,
  PageParam,
  Page,
  Error = unknown,
  MappedError = ProcessingError<Error>,
> extends BaseInfiniteConfig<Params, PageParam, Page, Error, MappedError> {
  /** Effect fetching a single page. */
  effect: Effect<{ params: Params; pageParam: PageParam }, Page, unknown>;
}
export interface CreateInfiniteQueryHandlerConfig<
  Params,
  PageParam,
  Page,
  Error = unknown,
  MappedError = ProcessingError<Error>,
> extends BaseInfiniteConfig<Params, PageParam, Page, Error, MappedError> {
  handler: (ctx: { params: Params; pageParam: PageParam }) => Promise<Page> | Page;
}

type ItemOptions<Item> = { dedupeBy: (item: Item) => PropertyKey };

type InfiniteAsync<Params, Page, Error> = {
  /** Optional triggers resolve with null when skipped. */
  fetchNextAsync: Effect<void, Page[] | null, Error | AbortError>;
  fetchPreviousAsync: Effect<void, Page[] | null, Error | AbortError>;
  refetchAllAsync: Effect<void, Page[] | null, Error | AbortError>;
  prefetchAsync: Effect<Params, Page[] | null, Error | AbortError>;
};

export interface InfiniteQuery<Params, PageParam, Page, Error = unknown>
  extends Operation<Params, Page[], Error, Page[]>, InfiniteAsync<Params, Page, Error> {
  /** Resolve with the committed window, including cache restores. */
  startAsync: Effect<Params, Page[], Error | AbortError>;
  /** Select a filter, restoring its cached window or loading the first page. */
  start: EventCallable<Params>;
  /** Append the next page. A different previous cursor can load concurrently. */
  fetchNext: EventCallable<void>;
  /** Prepend the previous page. Repeated cursors and busy directions are skipped. */
  fetchPrevious: EventCallable<void>;
  /** Reload up to the retained page count and replace pages and params together. */
  refetchAll: EventCallable<void>;
  /**
   * Restore a cached window or load the first page in the background. On success
   * the window is filled as `start` would fill it; on failure nothing is touched — no
   * `$error`, no `fail` status — so the next real `start` is still a cold first load.
   * A no-op once the feed has pages or while it is busy.
   */
  prefetch: EventCallable<Params>;
  /** Stop all feed loads in this scope and retain the selected window. */
  cancel: EventCallable<void>;
  /** Cancel loads and clear all filter windows, params and errors in this scope. */
  reset: EventCallable<void>;

  $pages: Store<Page[]>;
  /** Flatten visible pages into a derived store. For duplicate keys, keep the first item in page order. */
  selectItems<Item>(getItems: (page: Page) => readonly Item[], options?: ItemOptions<Item>): Store<Item[]>;
  /** Alias of `$pages`. */
  $data: Store<Page[]>;
  $pageParams: Store<PageParam[]>;
  $hasNextPage: Store<boolean>;
  $hasPreviousPage: Store<boolean>;
  /** A run is in flight with no pages accumulated yet — show a skeleton. */
  $isInitialLoading: Store<boolean>;
  /** The next page is loading (`fetchNext`). */
  $isFetchingNextPage: Store<boolean>;
  /** The previous page is loading (`fetchPrevious`). */
  $isFetchingPreviousPage: Store<boolean>;
  /** `refetchAll` is reloading the window over the visible pages. */
  $isRefetching: Store<boolean>;
  /** A background `prefetch` is in flight. Deliberately NOT part of `$pending`. */
  $isPrefetching: Store<boolean>;
  /**
   * The error of the LAST failure in one direction, so a feed can tell "the first page
   * failed, show a full-screen error" from "page N+1 failed, keep the list and show an
   * inline retry". Each clears when that direction is retried, and on `start` / `reset`.
   * `$error` stays the aggregate of all of them (plus the window reload).
   */
  $initialError: Store<Error | null>;
  $nextPageError: Store<Error | null>;
  $previousPageError: Store<Error | null>;

  finished: {
    done: Event<{ params: Params; page: Page; pageParam: PageParam; direction: InfiniteDirection }>;
    fail: Event<{ params: Params; error: Error; direction: InfiniteFailDirection }>;
  };

  /** Write seam for `update`/`optimisticUpdate` — patches the accumulated pages. */
  __: { setData: EventCallable<Page[] | null> };

  '@@unitShape': () => OperationShape<Params, Page[], Error, Page[]> &
    InfiniteAsync<Params, Page, Error> & {
      pages: Store<Page[]>;
      hasNextPage: Store<boolean>;
      hasPreviousPage: Store<boolean>;
      isInitialLoading: Store<boolean>;
      isFetchingNextPage: Store<boolean>;
      isFetchingPreviousPage: Store<boolean>;
      isRefetching: Store<boolean>;
      isPrefetching: Store<boolean>;
      initialError: Store<Error | null>;
      nextPageError: Store<Error | null>;
      previousPageError: Store<Error | null>;
      fetchNext: EventCallable<void>;
      fetchPrevious: EventCallable<void>;
      refetchAll: EventCallable<void>;
      prefetch: EventCallable<Params>;
    };
}

interface PageReq<Params, PageParam> extends WithCaller {
  params: Params;
  pageParam: PageParam;
  mode: 'reset' | 'append' | 'prepend';
  anchor?: PageParam;
}

/** Which load produced a page: the first load, or an end of the window. */
export type InfiniteDirection = 'initial' | 'next' | 'previous';
/** `finished.fail` also reports the window reload, which belongs to no single direction. */
export type InfiniteFailDirection = InfiniteDirection | 'refetchAll';

const DIRECTION_OF: Record<PageReq<unknown, unknown>['mode'], InfiniteDirection> = {
  reset: 'initial',
  append: 'next',
  prepend: 'previous',
};
interface InfiniteState<PageParam, Page> {
  pages: Page[];
  pageParams: PageParam[];
  nextPageParam: PageParam | null;
  hasNextPage: boolean;
  previousPageParam: PageParam | null;
  hasPreviousPage: boolean;
}

// TypeScript initially skips generic calls returning a function, including createEffect.
// A non-generic first overload resolves the nested effect before checking callbacks.
// The impossible cursor keeps real calls on the generic overloads. Retain the config
// shape here so editors can still suggest properties in an empty object literal.
export function createInfiniteQuery(
  config: (
    | CreateInfiniteQueryConfig<unknown, unknown, unknown>
    | CreateInfiniteQueryHandlerConfig<unknown, unknown, unknown>
  ) & { initialPageParam: never },
): never;

/**
 * Cursor/offset pagination that accumulates pages. `start` loads the first page
 * (resetting), `fetchNext` appends and (with `getPreviousPageParam`) `fetchPrevious`
 * prepends. `maxPages` caps the window. Built on `createQuery`.
 */
// Infer the raw failure from the page effect with or without a mapper. The legacy
// overload also accepts an explicit error type on loosely typed effects.
export function createInfiniteQuery<Params, PageParam, Page, Error, MappedError>(
  config: BaseInfiniteConfig<Params, PageParam, Page, Error, MappedError> & {
    effect: Effect<{ params: Params; pageParam: PageParam }, Page, Error>;
    mapError: (ctx: { error: ProcessingError<Error>; params: Params }) => MappedError;
  },
): InfiniteQuery<Params, PageParam, Page, PageFailure<Error, MappedError>>;
export function createInfiniteQuery<Params, PageParam, Page, Error>(
  config: BaseInfiniteConfig<Params, PageParam, Page, Error> & {
    effect: Effect<{ params: Params; pageParam: PageParam }, Page, Error>;
    mapError?: never;
  },
): InfiniteQuery<Params, PageParam, Page, ProcessingError<Error>>;
export function createInfiniteQuery<
  Params,
  PageParam,
  Page,
  Error = unknown,
  MappedError = ProcessingError<Error>,
>(
  config:
    | CreateInfiniteQueryConfig<Params, PageParam, Page, Error, MappedError>
    | CreateInfiniteQueryHandlerConfig<Params, PageParam, Page, Error, MappedError>,
): InfiniteQuery<Params, PageParam, Page, PageFailure<Error, MappedError>>;
export function createInfiniteQuery<
  Params,
  PageParam,
  Page,
  Error = unknown,
  MappedError = ProcessingError<Error>,
>(
  config:
    | CreateInfiniteQueryConfig<Params, PageParam, Page, Error, MappedError>
    | CreateInfiniteQueryHandlerConfig<Params, PageParam, Page, Error, MappedError>,
): InfiniteQuery<Params, PageParam, Page, PageFailure<Error, MappedError>> {
  const { initialPageParam, getNextPageParam, getPreviousPageParam, maxPages, mapError } = config;

  // devtools labelling: name the public units when a `name` (or `debug`) is given.
  // The inner page query is prefixed `<name>.page` so its units (start/runFx/$data/…)
  // don't collide with this query's own `<name>.start` etc.
  const ns = config.name ?? (config.debug ? 'infinite' : undefined);
  const { evName, ign, ser } = storeOptions(ns, config.name);

  type Window = InfiniteState<PageParam, Page>;
  type Load = { page: Page } | { restored: Window };
  const cache = config.cache && createWindowCache<Window>(config.cache.maxEntries);
  type Request = PageReq<Params, PageParam>;
  type Cursor = Pick<Request, 'params' | 'pageParam' | 'caller'>;
  type Reload = Cursor & { retained: PageParam[]; pages: Page[]; pageParams: PageParam[] };
  const call = ({ params, pageParam }: Cursor) =>
    ('effect' in config ? config.effect : config.handler)({ params, pageParam });
  const load = async (req: Cursor): Promise<Load> => ({ page: await call(req) });
  const readWindow =
    cache &&
    ((req: Cursor & { mode?: Request['mode'] }): Load | undefined => {
      if (req.mode && req.mode !== 'reset') return;
      const restored = cache.read(req.params);
      if (restored) return { restored };
    });
  // Independent admission lets a real start interrupt either background path,
  // even when a foreground TAKE_FIRST or QUEUE strategy is configured.
  const worker = <Req extends Cursor, Result>(
    suffix: string,
    handler: (req: Req) => Result | Promise<Result>,
    retry: typeof config.retry,
    readWindow?: (req: Req) => Result | undefined,
    concurrency: ConcurrencyStrategy = 'TAKE_LATEST',
  ) =>
    buildQuery<Req, Result, Error, Result, MappedError>(
      {
        effect: createEffect<Req, Result, Error>({ name: evName(suffix + 'Fx'), handler }),
        // Event-only prefetch has no failure observer. Preserve its silent behavior.
        mapError: mapError
          ? ({ error, params }) =>
              suffix === 'warm' && !params.caller
                ? (undefined as MappedError)
                : mapError({ error, params: params.params })
          : undefined,
        concurrency,
        name: config.name ? `${config.name}.${suffix}` : undefined,
        debug: config.debug,
        barrier: config.barrier,
        retry,
        timeout: config.timeout,
      },
      { runtimeOnly: true, readWindow },
    );
  const pageQuery = worker<Request, Load>('page', load, config.retry, readWindow, config.concurrency);
  // Keep the same scheduler lane so a competing start can cancel, wait
  // for or be dropped by all outstanding pages, regardless of direction.
  configOf(pageQuery).parallel = (req) => req.mode !== 'reset';
  const reload = worker<Reload, Page>('reload', call, config.retry ?? 0);
  const warm = worker<Cursor, Load>('warm', load, 0, readWindow);

  const start = createEvent<Params>(evName('start'));
  const fetchNext = createEvent<void>(evName('fetchNext'));
  const fetchPrevious = createEvent<void>(evName('fetchPrevious'));
  const refetchAll = createEvent<void>(evName('refetchAll'));
  const prefetch = createEvent<Params>(evName('prefetch'));
  const cancel = createEvent<void>(evName('cancel'));
  const reset = createEvent<void>(evName('reset'));
  const stop = merge([cancel, reset]);

  const calls = createWindowCalls<Page, PageFailure<Error, MappedError>>(evName);
  const first = calls.bind<Params, Page[]>(start, 'startAsync');
  const next = calls.bind(fetchNext, 'fetchNextAsync');
  const previous = calls.bind(fetchPrevious, 'fetchPreviousAsync');
  const refresh = calls.bind(refetchAll, 'refetchAllAsync');
  const background = calls.bind(prefetch, 'prefetchAsync');
  const asyncEffects = {
    startAsync: first.fx,
    fetchNextAsync: next.fx,
    fetchPreviousAsync: previous.fx,
    refetchAllAsync: refresh.fx,
    prefetchAsync: background.fx,
  };

  // The scheduler may reject a start (TAKE_FIRST) or accept it before
  // dispatch (QUEUE). Only an accepted first page selects a new window.
  const accepted = pageQuery.__.runs.accepted.map(({ params }) => params);
  const selected = sample({ clock: accepted, filter: (req) => req.mode === 'reset' });
  sample({ clock: stop, fn: () => ({ reason: 'cancelled' as const }), target: calls.discard });
  sample({
    clock: selected,
    fn: ({ caller }) => ({ reason: 'superseded' as const, keep: caller }),
    target: calls.discard,
  });
  calls.reject(
    pageQuery.aborted.filterMap(({ params, reason }) =>
      reason === 'take-first-busy' ? (params.caller ?? undefined) : undefined,
    ),
    'take-first-busy',
  );
  // The public window lives outside the workers. Drop their private results
  // and any partially rebuilt chain on both cancel and reset.
  sample({ clock: stop, target: pageQuery.reset });
  sample({ clock: [stop, selected], fn: () => undefined, target: [reload.reset, warm.reset] });

  // A new selection disowns all earlier requests even in A -> B -> A.
  const $loading = createStore<Request[]>([], ign('$loading'))
    .on(accepted, (active, req) => (req.mode === 'reset' ? [req] : [...active, req]))
    .reset(stop);
  const current = <T extends { params: Request }>(clock: Event<T>) =>
    sample({
      clock,
      source: $loading,
      filter: (active, event) => active.includes(event.params),
      fn: (_, event) => event,
    });
  const completed = current(pageQuery.finished.done);
  const failed = current(pageQuery.finished.fail);
  $loading.on([completed, failed], (active, { params }) => active.filter((req) => req !== params));

  // write seam for update()/optimisticUpdate(): patch the accumulated pages
  const setData = createEvent<Page[] | null>(evName('setData'));
  const commit = cache ? createEvent<Page[] | null>() : setData;
  if (cache) sample({ clock: setData, target: commit });

  // rederive the window cursors from a pages/pageParams pair (shared by the
  // page-settle reducer and refetchAll)
  // user cursor fns run inside reducers — a throw must not kill the settle; it
  // degrades to "no page in that direction"
  const guardCursor = <T>(compute: () => T): T | undefined => {
    try {
      return compute();
    } catch {
      return undefined;
    }
  };
  const sameCursor = (a: PageParam, b: PageParam) =>
    Object.is(a, b) ||
    (typeof a === 'object' &&
      typeof b === 'object' &&
      guardCursor(() => stableStringify(a) === stableStringify(b)) === true);
  const unused = (params: PageParam[], cursor: PageParam | null | undefined) =>
    cursor == null || params.some((p) => sameCursor(p, cursor)) ? null : cursor;
  const nextCursor = (pages: Page[], pageParams: PageParam[]) =>
    unused(
      pageParams,
      guardCursor(() =>
        getNextPageParam({
          lastPage: pages[pages.length - 1],
          allPages: pages,
          lastPageParam: pageParams[pageParams.length - 1],
          allPageParams: pageParams,
        }),
      ),
    );
  const deriveState = (
    pages: Page[],
    pageParams: PageParam[],
    next = nextCursor(pages, pageParams),
  ): InfiniteState<PageParam, Page> => {
    const prev = unused(
      pageParams,
      getPreviousPageParam
        ? guardCursor(() =>
            getPreviousPageParam!({
              firstPage: pages[0],
              allPages: pages,
              firstPageParam: pageParams[0],
              allPageParams: pageParams,
            }),
          )
        : undefined,
    );
    return {
      pages,
      pageParams,
      nextPageParam: next,
      hasNextPage: next != null,
      previousPageParam: prev,
      hasPreviousPage: prev != null,
    };
  };

  const $params = paramsStore<Params>(ser('$params'), config.paramsSerialize)
    // `?? null`: void params arrive as undefined, which effector treats as "skip update"
    .on(selected, (_p, { params }) => params ?? null)
    .reset(reset);

  const initial: InfiniteState<PageParam, Page> = {
    pages: [],
    pageParams: [],
    nextPageParam: null,
    hasNextPage: false,
    previousPageParam: null,
    hasPreviousPage: false,
  };
  const accumulate = config.accumulate ?? true;
  const $infinite = createStore<InfiniteState<PageParam, Page>>(initial, ser('$infinite'));
  // An opposite completion can evict the boundary this cursor extended.
  // Its late sibling must then release its flag without creating a gap.
  const boundary = (params: PageParam[], mode: Request['mode']) =>
    params[mode === 'append' ? params.length - 1 : 0];
  const anchored = <T extends { params: Request }>(clock: Event<T>, terminal = true) => {
    const checked = sample({
      clock,
      source: $infinite,
      fn: ({ pageParams }, event) => {
        const req = event.params;
        const valid =
          !accumulate || req.mode === 'reset' || Object.is(req.anchor, boundary(pageParams, req.mode));
        return { valid, event };
      },
    });
    if (terminal) {
      calls.reject(
        checked.filterMap(({ valid, event }) => (valid ? undefined : (event.params.caller ?? undefined))),
        'superseded',
      );
    }
    return checked.filterMap(({ valid, event }) => (valid ? event : undefined));
  };
  const pageDone = anchored(completed);
  const pageFailed = anchored(failed);
  $infinite
    .on(pageDone, (state, { params: req, result }) => {
      if ('restored' in result) return result.restored;
      const { page } = result;
      // not accumulating: the window IS the last page — the consumer keeps the rest
      if (!accumulate) return deriveState([page], [req.pageParam]);

      let pages: Page[];
      let pageParams: PageParam[];
      if (req.mode === 'reset') {
        pages = [page];
        pageParams = [req.pageParam];
      } else if (req.mode === 'prepend') {
        pages = [page, ...state.pages];
        pageParams = [req.pageParam, ...state.pageParams];
      } else {
        pages = [...state.pages, page];
        pageParams = [...state.pageParams, req.pageParam];
      }

      if (maxPages != null && pages.length > maxPages) {
        if (req.mode === 'prepend') {
          pages = pages.slice(0, maxPages);
          pageParams = pageParams.slice(0, maxPages);
        } else {
          pages = pages.slice(-maxPages);
          pageParams = pageParams.slice(-maxPages);
        }
      }

      return deriveState(pages, pageParams);
    })
    // rederive cursors and trim pageParams so update()/optimisticUpdate() patches
    // can't desync pages from their params (a later refetchAll reloads the REAL window)
    .on(commit, (state, pages) => {
      const next = pages ?? [];
      return deriveState(next, state.pageParams.slice(0, next.length));
    })
    .reset([reset, selected]);

  // Keep the new chain private to the worker until the whole window is ready.
  // A cancelled or failed step cannot publish a prefix or schedule another page.
  type ReloadStep =
    | { request: Reload; state?: never }
    | { request?: never; state: InfiniteState<PageParam, Page>; caller: WithCaller['caller'] };
  const replayStored = config.refetchPageParams === 'stored';
  const step = reload.finished.done.map<ReloadStep>(({ params: req, result }) => {
    const pages = [...req.pages, result];
    const pageParams = [...req.pageParams, req.pageParam];
    const more = pages.length < req.retained.length;
    const follow = (pageParam: PageParam) => ({ request: { ...req, pages, pageParams, pageParam } });
    if (more && replayStored) return follow(req.retained[pages.length]);
    const next = nextCursor(pages, pageParams);
    if (more && next != null) return follow(next);
    return { state: deriveState(pages, pageParams, next), caller: req.caller };
  });
  sample({ clock: step.filterMap((s) => s.request), target: reload.start });
  const reloaded = step.filterMap((s) => s.state);
  $infinite
    .on(reloaded, (_, state) => state)
    .on(warm.finished.done, (_, { result }) =>
      'restored' in result ? result.restored : deriveState([result.page], [initialPageParam]),
    );
  $params.on(warm.finished.done, (_, { params }) => params.params ?? null);

  // The public state belongs to the selected window only. Keep the existing
  // window visible during reload and keep failed warm-ups entirely silent.
  const $pagePending = $loading.map((active) => active.length > 0);
  const { $status, $error } = lifecycle<PageFailure<Error, MappedError>>(ser, {
    start: accepted,
    pending: $pagePending,
    done: [pageDone, warm.finished.done, reloaded],
    fail: merge([pageFailed, reload.finished.fail]),
    intermediate: anchored(current(pageQuery.__.runs.intermediateFail), false),
    clear: [reset, selected],
    stop,
  });
  const loading = (mode: Request['mode']) =>
    $loading.map((active) => active.some((req) => req.mode === mode));
  const $isInitialLoading = loading('reset');
  const $isFetchingNextPage = loading('append');
  const $isFetchingPreviousPage = loading('prepend');
  // Hydrate each settled error independently. A retry only hides it in the active scope.
  const directionError = (mode: Request['mode'], suffix: string, $busy: Store<boolean>) => {
    const $settled = errorStore<PageFailure<Error, MappedError>>(ser(suffix))
      .on(pageFailed, (prev, { params, error }) => (params.mode === mode ? error : prev))
      .on(pageDone, (prev, { params }) => (params.mode === mode ? null : prev))
      .reset([reset, selected, warm.finished.done]);
    const $visible = combine($settled, $busy, (error, busy) => (busy ? null : error));
    if (ns) setStoreName($visible, evName(suffix)!);
    return $visible;
  };
  const $initialError = directionError('reset', '$initialError', $isInitialLoading);
  const $nextPageError = directionError('append', '$nextPageError', $isFetchingNextPage);
  const $previousPageError = directionError('prepend', '$previousPageError', $isFetchingPreviousPage);

  const layers = createLayers<Page[]>(
    $infinite.map((s) => s.pages),
    $params,
    setData,
    reset,
    stableStringify,
    cache && { commit, evict: cache.evict, namespace: () => undefined },
  );
  const $pages = layers.$data.map((pages) => pages ?? []);
  const $pageParams = $infinite.map((s) => s.pageParams);
  const $hasNextPage = $infinite.map((s) => s.hasNextPage);
  const $hasPreviousPage = $infinite.map((s) => s.hasPreviousPage);
  const $isPrefetching = warm.$pending;
  const $isRefetching = createStore(false, ign('$isRefetching'))
    .on(reload.start, () => true)
    .reset([reloaded, reload.finished.fail, reload.reset]);
  const $pending = combine($pagePending, $isRefetching, (page, all) => page || all);

  const committed = merge([
    pageDone.map(({ params }) => params.caller),
    warm.finished.done.map(({ params }) => params.caller),
    step.filterMap((s) => (s.state ? s.caller : undefined)),
  ]);
  sample({
    clock: committed.filterMap((c) => c ?? undefined),
    source: $pages,
    fn: (pages, caller) => ({ caller, value: pages, outcome: 'done' as const }),
    target: calls.settled,
  });
  sample({
    clock: merge([pageFailed, reload.finished.fail, warm.finished.fail]).filterMap(({ params, error }) =>
      params.caller ? { caller: params.caller, outcome: 'fail' as const, value: error } : undefined,
    ),
    target: calls.settled,
  });

  const reloadWindow = calls.admit<Reload>(
    sample({
      clock: refresh.input,
      source: { params: $params, pageParams: $pageParams, pending: $pending },
      fn: ({ params, pageParams, pending }, { caller }): Reload | Skipped =>
        pending || !pageParams.length
          ? { skip: true, caller }
          : {
              caller,
              params: params as Params,
              retained: pageParams,
              pageParams: [],
              pageParam: pageParams[0],
              pages: [],
            },
    }),
  );
  sample({ clock: reloadWindow, target: reload.start });
  const warming = calls.admit<Cursor>(
    sample({
      clock: background.input,
      source: { pages: $pages, pending: $pending, warming: $isPrefetching },
      fn: ({ pages, pending, warming }, { params, caller }): Cursor | Skipped =>
        pages.length || pending || warming
          ? { skip: true, caller }
          : { caller, params, pageParam: initialPageParam },
    }),
  );
  sample({ clock: warming, target: warm.start });

  sample({
    clock: first.input,
    fn: (input): Request => ({ ...input, pageParam: initialPageParam, mode: 'reset' }),
    target: pageQuery.start,
  });

  const loadEdge = (
    clock: Event<WithCaller>,
    mode: 'append' | 'prepend',
    key: 'nextPageParam' | 'previousPageParam',
  ) => {
    const edge = calls.admit<Request>(
      sample({
        clock,
        source: { params: $params, inf: $infinite, active: $loading, reloading: $isRefetching },
        fn: ({ params, inf, active, reloading }, { caller }): Request | Skipped => {
          const cursor = inf[key];
          if (
            reloading ||
            cursor == null ||
            active.some(
              (req) => req.mode === 'reset' || req.mode === mode || sameCursor(req.pageParam, cursor),
            )
          )
            return { skip: true, caller };
          return {
            caller,
            params: params as Params,
            pageParam: cursor,
            anchor: boundary(inf.pageParams, mode),
            mode,
          };
        },
      }),
    );
    sample({ clock: edge, target: pageQuery.start });
  };
  loadEdge(next.input, 'append', 'nextPageParam');
  loadEdge(previous.input, 'prepend', 'previousPageParam');

  const finishedDone = createEvent<{
    params: Params;
    page: Page;
    pageParam: PageParam;
    direction: InfiniteDirection;
  }>(evName('finished.done'));
  const finishedFail = createEvent<{
    params: Params;
    error: PageFailure<Error, MappedError>;
    direction: InfiniteFailDirection;
  }>(evName('finished.fail'));
  // Restoring an accumulated window is atomic, like refetchAll. A stream
  // still needs its single retained page to initialize the external list.
  sample({
    clock: pageDone.filterMap(({ params: req, result }) => {
      if ('restored' in result && accumulate) return;
      return {
        params: req.params,
        page: 'page' in result ? result.page : result.restored.pages[0],
        pageParam: 'page' in result ? req.pageParam : result.restored.pageParams[0],
        direction: DIRECTION_OF[req.mode],
      };
    }),
    target: finishedDone,
  });
  sample({
    clock: pageFailed,
    fn: ({ params: req, error }) => ({
      params: req.params,
      error,
      direction: DIRECTION_OF[req.mode],
    }),
    target: finishedFail,
  });
  // a failed refetchAll keeps the current window intact and surfaces the error
  sample({
    clock: reload.finished.fail,
    fn: ({ params, error }) => ({
      params: params.params,
      error,
      direction: 'refetchAll' as const,
    }),
    target: finishedFail,
  });

  const invalidateCurrent: Event<unknown>[] = [setData];
  if (config.tags?.length) {
    const tags = config.tags;
    const invalidated = invalidateTag.filterMap((payload) => tagPolicy(payload, tags));
    if (cache) {
      invalidateCurrent.push(invalidated.filter({ fn: (policy) => policy.keys === 'current' }));
      sample({
        clock: invalidated,
        filter: (policy) => policy.keys !== 'current',
        fn: () => undefined,
        target: cache.clear,
      });
    }
    sample({
      clock: invalidated,
      filter: (policy) => policy.revalidate !== false,
      fn: () => undefined,
      target: refetchAll,
    });
  }
  cache?.connect({
    params: $params,
    window: $infinite,
    reset,
    invalidateCurrent,
    begin: [selected, warm.start],
    complete: [pageDone, warm.finished.done],
    reload: reloadWindow,
    reloaded,
  });

  return {
    ...asyncEffects,
    start,
    fetchNext,
    fetchPrevious,
    refetchAll,
    prefetch,
    cancel,
    reset,

    $pages,
    selectItems<Item>(getItems: (page: Page) => readonly Item[], options?: ItemOptions<Item>) {
      const dedupeBy = options?.dedupeBy;
      return $pages.map((pages) => {
        if (!dedupeBy) return pages.flatMap((page) => getItems(page));
        // A prepend, eviction or rollback can change which copy wins.
        const seen = new Set<PropertyKey>();
        const items: Item[] = [];
        for (const page of pages) {
          for (const item of getItems(page)) {
            const key = dedupeBy(item);
            if (seen.has(key)) continue;
            seen.add(key);
            items.push(item);
          }
        }
        return items;
      });
    },
    $data: $pages,
    $pageParams,
    $hasNextPage,
    $hasPreviousPage,
    $status,
    $pending,
    $isInitialLoading,
    $isFetchingNextPage,
    $isFetchingPreviousPage,
    $isRefetching,
    $isPrefetching,
    $error,
    $initialError,
    $nextPageError,
    $previousPageError,
    $params,

    finished: { done: finishedDone, fail: finishedFail },

    __: { setData },

    '@@unitShape': () => ({
      ...asyncEffects,
      pages: $pages,
      data: $pages,
      hasNextPage: $hasNextPage,
      hasPreviousPage: $hasPreviousPage,
      status: $status,
      pending: $pending,
      isInitialLoading: $isInitialLoading,
      isFetchingNextPage: $isFetchingNextPage,
      isFetchingPreviousPage: $isFetchingPreviousPage,
      isRefetching: $isRefetching,
      isPrefetching: $isPrefetching,
      error: $error,
      initialError: $initialError,
      nextPageError: $nextPageError,
      previousPageError: $previousPageError,
      start,
      fetchNext,
      fetchPrevious,
      refetchAll,
      prefetch,
      cancel,
      reset,
    }),
  };
}
