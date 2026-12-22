import {
  attach,
  combine,
  createEffect,
  createEvent,
  createStore,
  is,
  sample,
  scopeBind,
  type Effect,
  type EventCallable,
  type Event,
  type Store,
} from 'effector';
import { createLayers } from './engine/layers';
import { createQuery } from './create-query';
import { JsonResponseError } from './request';
import { invalidateTag, matchesTag } from './invalidate';
import type { ConcurrencyStrategy, DelayFn, Json, ParamsSerialize, QueryStatus, RetryConfig } from './types';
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

interface BaseInfiniteConfig<Params, PageParam, Page, Error = unknown> {
  initialPageParam: PageParam;
  /** Return the next page param, or `null` / `undefined` when there are no more pages. */
  getNextPageParam: (ctx: GetNextPageParamCtx<PageParam, Page>) => PageParam | null | undefined;
  /** Enable `fetchPrevious`: return the previous page param, or `null`/`undefined` at the start. */
  getPreviousPageParam?: (ctx: GetPreviousPageParamCtx<PageParam, Page>) => PageParam | null | undefined;
  /** Cap accumulated pages — drops from the opposite end when exceeded. */
  maxPages?: number;
  /**
   * Keep the loaded pages in `$pages` (default `true`). With `false` the query keeps only
   * the LAST page — enough to drive the cursors — and every page is delivered through
   * `finished.done` instead, for feeds that normalize pages into their own store. Cursor
   * callbacks then see that page alone as `lastPage` / `allPages`, `maxPages` is moot, and
   * `refetchAll` reloads just the current page.
   */
  accumulate?: boolean;
  concurrency?: ConcurrencyStrategy;
  /**
   * Retry a failed page fetch, same shape as `createQuery`'s. Applies to `start`,
   * `fetchNext`, `fetchPrevious` and to each page of a `refetchAll` window reload. With a
   * `barrier`, a retried attempt waits for it to open — that is what turns a 401 into
   * "refresh the token, then load the page again".
   */
  retry?: number | RetryConfig<Error>;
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
> extends BaseInfiniteConfig<Params, PageParam, Page, Error> {
  /** Effect fetching a single page. */
  effect: Effect<{ params: Params; pageParam: PageParam }, Page, unknown>;
}
export interface CreateInfiniteQueryHandlerConfig<
  Params,
  PageParam,
  Page,
  Error = unknown,
> extends BaseInfiniteConfig<Params, PageParam, Page, Error> {
  handler: (ctx: { params: Params; pageParam: PageParam }) => Promise<Page> | Page;
}

export interface InfiniteQuery<Params, PageParam, Page, Error = unknown> {
  /** Load the first page (resets accumulated pages). */
  start: EventCallable<Params>;
  /** Load and append the next page (no-op when there is none, or while loading). */
  fetchNext: EventCallable<void>;
  /** Load and prepend the previous page (needs `getPreviousPageParam`). */
  fetchPrevious: EventCallable<void>;
  /** Re-fetch every accumulated page with its stored pageParam, keeping the window (unlike `start`). */
  refetchAll: EventCallable<void>;
  /**
   * Load the first page in the background, for a feed that is not on screen yet. On success
   * the window is filled as `start` would fill it; on failure nothing is touched — no
   * `$error`, no `fail` status — so the next real `start` is still a cold first load.
   * A no-op once the feed has pages or while it is busy.
   */
  prefetch: EventCallable<Params>;
  reset: EventCallable<void>;

  $pages: Store<Page[]>;
  /** Alias of `$pages`. */
  $data: Store<Page[]>;
  $pageParams: Store<PageParam[]>;
  $hasNextPage: Store<boolean>;
  $hasPreviousPage: Store<boolean>;
  $status: Store<QueryStatus>;
  $pending: Store<boolean>;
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
  $error: Store<Error | null>;
  /**
   * The error of the LAST failure in one direction, so a feed can tell "the first page
   * failed, show a full-screen error" from "page N+1 failed, keep the list and show an
   * inline retry". Each clears when that direction is retried, and on `start` / `reset`.
   * `$error` stays the aggregate of all of them (plus the window reload).
   */
  $initialError: Store<Error | null>;
  $nextPageError: Store<Error | null>;
  $previousPageError: Store<Error | null>;
  $params: Store<Params | null>;

  finished: {
    done: Event<{ params: Params; page: Page; pageParam: PageParam; direction: InfiniteDirection }>;
    fail: Event<{ params: Params; error: Error; direction: InfiniteFailDirection }>;
  };

  /** Write seam for `update`/`optimisticUpdate` — patches the accumulated pages. */
  __: { setData: EventCallable<Page[] | null> };

  '@@unitShape': () => {
    pages: Store<Page[]>;
    data: Store<Page[]>;
    hasNextPage: Store<boolean>;
    hasPreviousPage: Store<boolean>;
    status: Store<QueryStatus>;
    pending: Store<boolean>;
    isInitialLoading: Store<boolean>;
    isFetchingNextPage: Store<boolean>;
    isFetchingPreviousPage: Store<boolean>;
    isRefetching: Store<boolean>;
    isPrefetching: Store<boolean>;
    error: Store<Error | null>;
    initialError: Store<Error | null>;
    nextPageError: Store<Error | null>;
    previousPageError: Store<Error | null>;
    start: EventCallable<Params>;
    fetchNext: EventCallable<void>;
    fetchPrevious: EventCallable<void>;
    refetchAll: EventCallable<void>;
    prefetch: EventCallable<Params>;
    reset: EventCallable<void>;
  };
}

interface PageReq<Params, PageParam> {
  params: Params;
  pageParam: PageParam;
  mode: 'reset' | 'append' | 'prepend';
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

/**
 * Cursor/offset pagination that accumulates pages. `start` loads the first page
 * (resetting), `fetchNext` appends and (with `getPreviousPageParam`) `fetchPrevious`
 * prepends. `maxPages` caps the window. Built on `createQuery`.
 */
/** Fallback sid namespace for infinite queries without a `name`. */
let infiniteCounter = 0;

export function createInfiniteQuery<Params, PageParam, Page, Error = unknown>(
  config:
    | CreateInfiniteQueryConfig<Params, PageParam, Page, Error>
    | CreateInfiniteQueryHandlerConfig<Params, PageParam, Page, Error>,
): InfiniteQuery<Params, PageParam, Page, Error> {
  const { initialPageParam, getNextPageParam, getPreviousPageParam, maxPages } = config;

  // devtools labelling: name the public units when a `name` (or `debug`) is given.
  // The inner page query is prefixed `<name>.page` so its units (start/runFx/$data/…)
  // don't collide with this query's own `<name>.start` etc.
  const ns = config.name ?? (config.debug ? 'infinite' : undefined);
  const nm = (suffix: string) => (ns ? { name: `${ns}.${suffix}` } : undefined);
  // SSR: explicit stable sids for the public state (same approach and caveats as
  // the base engine — give the query a `name` for cross-bundle stability)
  const sidId = config.name ?? `inf${++infiniteCounter}`;
  const ser = (suffix: string) => ({ ...nm(suffix), sid: `er/${sidId}/${suffix}` });
  const ign = (suffix: string) => ({ ...nm(suffix), serialize: 'ignore' as const });
  const evName = (suffix: string): string | undefined => (ns ? `${ns}.${suffix}` : undefined);

  const call = (req: PageReq<Params, PageParam>): Promise<Page> =>
    'effect' in config
      ? (config.effect as (a: { params: Params; pageParam: PageParam }) => Promise<Page>)({
          params: req.params,
          pageParam: req.pageParam,
        })
      : Promise.resolve(config.handler({ params: req.params, pageParam: req.pageParam }));

  const pageFx = createEffect<PageReq<Params, PageParam>, Page, Error>({
    name: evName('pageFx'),
    handler: (req) => call(req) as Promise<Page>,
  });
  const pageQuery = createQuery<PageReq<Params, PageParam>, Page, Error>({
    effect: pageFx,
    concurrency: config.concurrency ?? 'TAKE_LATEST',
    name: config.name ? `${config.name}.page` : undefined,
    debug: config.debug,
    barrier: config.barrier,
    retry: config.retry,
    timeout: config.timeout,
  });

  const start = createEvent<Params>(evName('start'));
  const fetchNext = createEvent<void>(evName('fetchNext'));
  const fetchPrevious = createEvent<void>(evName('fetchPrevious'));
  const refetchAll = createEvent<void>(evName('refetchAll'));
  const prefetch = createEvent<Params>(evName('prefetch'));
  const reset = createEvent<void>(evName('reset'));
  // write seam for update()/optimisticUpdate(): patch the accumulated pages
  const setData = createEvent<Page[] | null>(evName('setData'));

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
  const deriveState = (pages: Page[], pageParams: PageParam[]): InfiniteState<PageParam, Page> => {
    const next = guardCursor(() =>
      getNextPageParam({
        lastPage: pages[pages.length - 1],
        allPages: pages,
        lastPageParam: pageParams[pageParams.length - 1],
        allPageParams: pageParams,
      }),
    );
    const prev = getPreviousPageParam
      ? guardCursor(() =>
          getPreviousPageParam!({
            firstPage: pages[0],
            allPages: pages,
            firstPageParam: pageParams[0],
            allPageParams: pageParams,
          }),
        )
      : undefined;
    return {
      pages,
      pageParams,
      nextPageParam: next ?? null,
      hasNextPage: next != null,
      previousPageParam: prev ?? null,
      hasPreviousPage: prev != null,
    };
  };

  const paramsSer = config.paramsSerialize;
  const $params = createStore<Params | null>(null, {
    ...ser('$params'),
    ...(paramsSer === 'ignore'
      ? { serialize: 'ignore' as const }
      : paramsSer
        ? {
            serialize: {
              write: (p: Params | null) => (p === null ? null : paramsSer.write(p)),
              read: (j: Json) => (j == null ? null : paramsSer.read(j)),
            },
          }
        : {}),
  })
    // `?? null`: void params arrive as undefined, which effector treats as "skip update"
    .on(start, (_p, params) => params ?? null)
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
  const $infinite = createStore<InfiniteState<PageParam, Page>>(initial, ser('$infinite'))
    .on(pageQuery.finished.done, (state, { params: req, result: page }) => {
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
    .on(setData, (state, pages) => {
      const next = pages ?? [];
      return deriveState(next, state.pageParams.slice(0, next.length));
    })
    .reset([reset, start]);

  // ---- refetchAll: reload every accumulated page, keep the window ----
  // token invalidation (like polling's $pollId): a start/reset during the refetch
  // makes the in-flight result stale, so it must not overwrite the new state
  const $refetchToken = createStore(0, ign('$refetchToken')).on([start, reset], (n) => n + 1);
  const replaceState = createEvent<InfiniteState<PageParam, Page>>(evName('replaceState'));
  $infinite.on(replaceState, (_s, state) => state);

  // retry knobs for the window reload. `times` may be a `Store<number>`, so it is read
  // through the effect's `source` (fork-correct) rather than `getState()`.
  const retryCfg = typeof config.retry === 'number' ? { times: config.retry } : config.retry;
  const $refetchRetryTimes = is.store(retryCfg?.times)
    ? retryCfg.times
    : createStore(retryCfg?.times ?? 0, ign('$refetchRetryTimes'));
  const retryDelay = retryCfg?.delay;
  const delayOf: DelayFn = typeof retryDelay === 'number' ? () => retryDelay : (retryDelay ?? (() => 0));
  const retryFilter = retryCfg?.filter ?? (() => true);
  const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

  const refetchAllFx = attach({
    name: evName('refetchAllFx'),
    source: $refetchRetryTimes,
    effect: async (
      times: number,
      { params, pageParams, token }: { params: Params; pageParams: PageParam[]; token: number },
    ) => {
      // bind the wait to THIS scope while the handler is still synchronous — after the
      // first `await` the scope context is gone, and later iterations would wait on the
      // scope-less barrier instead of their own
      const waitForBarrier = config.barrier ? scopeBind(config.barrier.__.waitFx, { safe: true }) : null;
      // same reason: bind the page effect now, so every page after the first still runs
      // in this scope (its own `source` stores, `$pending`, SSR isolation)
      const fetchOne =
        'effect' in config
          ? (() => {
              const bound = scopeBind(config.effect, { safe: true });
              return (pageParam: PageParam) => bound({ params, pageParam }) as Promise<Page>;
            })()
          : (pageParam: PageParam) => call({ params, pageParam, mode: 'append' });
      const pages: Page[] = [];
      for (const pageParam of pageParams) {
        // the page query's retry lives in the graph, which this loop bypasses — so the
        // attempts are run here, with the same `retry` config the page fetches use
        for (let attempt = 0; ; attempt++) {
          // gate EVERY attempt, not just the first page: a barrier that closes
          // mid-window (a 401 on page 3 kicking off a token refresh) must hold the rest
          // of the reload until it reopens, and the replay must pick up the fresh token
          if (waitForBarrier) await waitForBarrier();
          try {
            // sequential, straight through the effect (not pageQuery) — no intermediate
            // window states, no TAKE_LATEST self-cancellation
            pages.push(await fetchOne(pageParam));
            break;
          } catch (error) {
            if (
              error instanceof JsonResponseError ||
              attempt >= times ||
              !retryFilter({ error: error as Error, attempt: attempt + 1 })
            ) {
              throw error;
            }
            const ms = delayOf(attempt + 1);
            if (ms > 0) await sleep(ms);
          }
        }
      }
      return { pages, pageParams, token };
    },
  }) as unknown as Effect<
    { params: Params; pageParams: PageParam[]; token: number },
    { pages: Page[]; pageParams: PageParam[]; token: number },
    Error
  >;

  // a failed refetchAll must reach the exposed stores, not only finished.fail —
  // pageQuery's own $error/$status never see the window reload
  const $refetchAllError = createStore<Error | null>(null, ign('$refetchAllError'))
    .on(refetchAllFx.failData, (_e, error) => error)
    .reset([refetchAllFx, start, reset]);
  // per-direction errors: which END of the feed failed. The page query is shared by
  // start/fetchNext/fetchPrevious, so the direction comes from the failed request's mode.
  const byMode = <T extends { params: PageReq<Params, PageParam> }>(
    clock: Event<T>,
    mode: PageReq<Params, PageParam>['mode'],
  ) => sample({ clock, filter: ({ params: req }: T) => req.mode === mode });
  const directionError = (mode: PageReq<Params, PageParam>['mode'], suffix: string) =>
    createStore<Error | null>(null, ign(suffix))
      .on(byMode(pageQuery.finished.fail, mode), (_e, { error }) => error)
      // cleared by a retry in the SAME direction (the request, so the inline error goes
      // away as the spinner appears), and by a restart of the whole feed
      .reset([sample({ clock: pageQuery.start, filter: (req) => req.mode === mode }), start, reset]);
  const $initialError = directionError('reset', '$initialError');
  const $nextPageError = directionError('append', '$nextPageError');
  const $previousPageError = directionError('prepend', '$previousPageError');

  const $error = combine($refetchAllError, pageQuery.$error, (all, page) => all ?? page);
  // a background prefetch fills the window without going through the page query, so the
  // page query still reads 'initial' — the feed is loaded, and the status must say so
  const $prefetched = createStore(false, ign('$prefetched')).reset([start, reset]);
  const $status = combine(
    $refetchAllError,
    pageQuery.$status,
    $prefetched,
    (all, page, prefetched): QueryStatus => (all ? 'fail' : page === 'initial' && prefetched ? 'done' : page),
  );

  const layers = createLayers<Page[]>(
    $infinite.map((s) => s.pages),
    $params,
    setData,
    reset,
  );
  const $pages = layers.$data.map((pages) => pages ?? []);
  const $pageParams = $infinite.map((s) => s.pageParams);
  const $hasNextPage = $infinite.map((s) => s.hasNextPage);
  const $hasPreviousPage = $infinite.map((s) => s.hasPreviousPage);
  const $pending = combine(pageQuery.$pending, refetchAllFx.pending, (page, all) => page || all);

  // loading flavors: first load (no pages on screen) vs an end of the list vs a window reload
  const $isInitialLoading = combine($pending, $pages, (pending, pages) => pending && pages.length === 0);
  const modeLoading = (mode: PageReq<Params, PageParam>['mode']) =>
    combine(pageQuery.$pending, pageQuery.$params, (pending, req) => pending && req?.mode === mode);
  const $isFetchingNextPage = modeLoading('append');
  const $isFetchingPreviousPage = modeLoading('prepend');
  const $isRefetching = refetchAllFx.pending;

  // launch the refetch over the stored pageParams (no-op while busy or with no pages)
  sample({
    clock: refetchAll,
    source: { params: $params, inf: $infinite, pending: $pending, token: $refetchToken },
    filter: ({ inf, pending }) => !pending && inf.pageParams.length > 0,
    fn: ({ params, inf, token }) => ({
      params: params as Params,
      pageParams: inf.pageParams,
      token,
    }),
    target: refetchAllFx,
  });
  // apply the fresh window only if no start/reset happened meanwhile
  sample({
    clock: refetchAllFx.doneData,
    source: $refetchToken,
    filter: (current, { token }) => current === token,
    fn: (_current, { pages, pageParams }) => deriveState(pages, pageParams),
    target: replaceState,
  });

  // ---- prefetch: warm the first page without touching the public status/error ----
  // Straight through the effect (not pageQuery), so a failure stays invisible: a feed the
  // user has not opened must not render as failed. Shares `$refetchToken`, so a start/reset
  // during the warm-up discards the prefetched page instead of overwriting fresh state.
  const prefetchFx = attach({
    name: evName('prefetchFx'),
    source: $refetchToken,
    effect: async (token: number, params: Params) => {
      // bind while still synchronous — after the first await this scope's context is gone
      const waitForBarrier = config.barrier ? scopeBind(config.barrier.__.waitFx, { safe: true }) : null;
      const fetchOne =
        'effect' in config
          ? (() => {
              const bound = scopeBind(config.effect, { safe: true });
              return (pageParam: PageParam) => bound({ params, pageParam }) as Promise<Page>;
            })()
          : (pageParam: PageParam) => call({ params, pageParam, mode: 'reset' });
      if (waitForBarrier) await waitForBarrier();
      return { params, page: await fetchOne(initialPageParam), token };
    },
  }) as unknown as Effect<Params, { params: Params; page: Page; token: number }, Error>;

  sample({
    clock: prefetch,
    source: { inf: $infinite, pending: $pending, warming: prefetchFx.pending },
    // nothing to warm up once the feed has pages, and never race a real run
    filter: ({ inf, pending, warming }) => inf.pages.length === 0 && !pending && !warming,
    fn: (_s, params: Params) => params,
    target: prefetchFx,
  });

  // apply only if no start/reset happened while the page was in the air
  const prefetchApplied = sample({
    clock: prefetchFx.doneData,
    source: $refetchToken,
    filter: (current, { token }) => current === token,
    fn: (_current, data) => data,
  });
  sample({
    clock: prefetchApplied,
    fn: ({ page }) => deriveState([page], [initialPageParam]),
    target: replaceState,
  });
  // the feed must be usable afterwards: fetchNext reads $params
  $params.on(prefetchApplied, (_p, { params }) => params ?? null);
  $prefetched.on(prefetchApplied, () => true);
  const $isPrefetching = prefetchFx.pending;

  // load first page
  sample({
    clock: start,
    fn: (params): PageReq<Params, PageParam> => ({ params, pageParam: initialPageParam, mode: 'reset' }),
    target: pageQuery.start,
  });

  // append next page when available and idle (hasNextPage is only true after a page loaded)
  sample({
    clock: fetchNext,
    source: { params: $params, inf: $infinite, pending: $pending },
    filter: ({ inf, pending }) => inf.hasNextPage && !pending,
    fn: ({ params, inf }): PageReq<Params, PageParam> => ({
      params: params as Params,
      pageParam: inf.nextPageParam as PageParam,
      mode: 'append',
    }),
    target: pageQuery.start,
  });

  // prepend previous page when available and idle
  sample({
    clock: fetchPrevious,
    source: { params: $params, inf: $infinite, pending: $pending },
    filter: ({ inf, pending }) => inf.hasPreviousPage && !pending,
    fn: ({ params, inf }): PageReq<Params, PageParam> => ({
      params: params as Params,
      pageParam: inf.previousPageParam as PageParam,
      mode: 'prepend',
    }),
    target: pageQuery.start,
  });

  const finishedDone = createEvent<{
    params: Params;
    page: Page;
    pageParam: PageParam;
    direction: InfiniteDirection;
  }>(evName('finished.done'));
  const finishedFail = createEvent<{ params: Params; error: Error; direction: InfiniteFailDirection }>(
    evName('finished.fail'),
  );
  sample({
    clock: pageQuery.finished.done,
    fn: ({ params: req, result: page }) => ({
      params: req.params,
      page,
      pageParam: req.pageParam,
      direction: DIRECTION_OF[req.mode],
    }),
    target: finishedDone,
  });
  sample({
    clock: pageQuery.finished.fail,
    fn: ({ params: req, error }) => ({
      params: req.params,
      error,
      direction: DIRECTION_OF[req.mode],
    }),
    target: finishedFail,
  });
  // a failed refetchAll keeps the current window intact and surfaces the error
  sample({
    clock: refetchAllFx.fail,
    fn: ({ params, error }) => ({
      params: params.params,
      error,
      direction: 'refetchAll' as const,
    }),
    target: finishedFail,
  });

  // tag invalidation: a matching invalidateTag re-fetches the whole window
  if (config.tags?.length) {
    const tags = config.tags;
    sample({
      clock: invalidateTag,
      filter: (payload) => matchesTag(payload, tags),
      fn: () => undefined,
      target: refetchAll,
    });
  }

  return {
    start,
    fetchNext,
    fetchPrevious,
    refetchAll,
    prefetch,
    reset,

    $pages,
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
      reset,
    }),
  };
}
