import type { TimeoutError } from './request';
import type { MappingError } from './mapping-error';
import type { Effect, Event, EventCallable, Store } from 'effector';
import type { Contract, ParserContract, ValidationError } from './validation';
import type { AbortError } from './abort';
import type { Barrier } from './barrier';

export type QueryStatus = 'initial' | 'pending' | 'done' | 'fail';

export type ConcurrencyStrategy = 'TAKE_LATEST' | 'TAKE_FIRST' | 'TAKE_EVERY' | 'QUEUE';

/** Why a run ended without producing a result (payload of the `aborted` event). */
export type AbortReason =
  /** Explicit `cancel` / `reset` invalidated it. */
  | 'cancelled'
  /** A newer run in the same lane replaced it (TAKE_LATEST supersede / stale settle). */
  | 'superseded'
  /** TAKE_FIRST dropped it: its lane already had a run in flight. */
  | 'take-first-busy'
  /** The `enabled` gate was off (also emitted as `finished.skip`). */
  | 'disabled';

/**
 * Object form of the `concurrency` option: a strategy plus an optional lane key.
 * Runs whose params map to the same key compete with each other — supersede
 * (TAKE_LATEST) and drop (TAKE_FIRST) apply within a lane only; runs in different
 * lanes are independent. Note that `$data` stays single per query: lanes partition
 * cancellation, not data — the last lane to settle wins the store.
 */
export interface ConcurrencyConfig<Params> {
  strategy?: ConcurrencyStrategy | Store<ConcurrencyStrategy>;
  key?: (params: Params) => string;
}

/**
 * An abort-aware effect produced by `createRequestFx` / `createJsonRequestFx`. It is a
 * regular `Effect<Params, Result>` — the per-run AbortSignal reaches the handler through
 * a synchronous side channel, not through the params — so it can be called directly and
 * composed with a plain `attach` without losing real cancellation.
 */
export type AbortableEffect<Params, Result, Fail = unknown> = Effect<Params, Result, Fail> & {
  readonly __abortable: true;
};

/** Either a plain effect or an abort-aware one. */
export type QueryEffect<Params, Result, Fail> =
  | Effect<Params, Result, Fail>
  | AbortableEffect<Params, Result, Fail>;

/** A `Store` or an object of stores injected into `mapParams` at call time (like `attach`'s `source`). */
export type QuerySource = Store<unknown> | Record<string, Store<unknown>>;

/** The value `mapParams` receives for a given {@link QuerySource} shape. */
export type QuerySourceValue<S> =
  S extends Store<infer V>
    ? V
    : S extends Record<string, Store<unknown>>
      ? { [K in keyof S]: S[K] extends Store<infer V> ? V : never }
      : undefined;

/** Function computing the pause (ms) before retry attempt N (1-based). */
export type DelayFn = (attempt: number) => number;

export interface RetryConfig<Error = unknown> {
  /** Max retries after the first failure. */
  times: number | Store<number>;
  /** Pause in ms before each retry. A longer Retry-After takes precedence. */
  delay?: number | DelayFn;
  /** Override the default filter for HTTP and validation failures. Decoding errors and confirmed writes are never replayed. */
  filter?: (ctx: { error: Error; attempt: number }) => boolean;
  /** Hide intermediate failures from $error/$status until the final one. Default: true. */
  suppressIntermediateErrors?: boolean;
}

export interface CacheEntry {
  value: unknown;
  storedAt: number;
}

export interface QueryCacheEntry<Result> extends CacheEntry {
  /** Raw result before mapData. */
  value: Result;
  /** Whether a normal start can use this entry without revalidation. */
  fresh: boolean;
}

export interface QueryCache<Params, Result> {
  /** Inspect a record without fetching or selecting it. Misses return null. */
  readonly read: Effect<Params, QueryCacheEntry<Result> | null, unknown>;
  /** Validate and replace a raw response, using the current time as storedAt. */
  readonly write: Effect<{ params: Params; value: Result }, void, unknown>;
  /** Evict one record without changing the displayed value. */
  readonly remove: Effect<Params, void, unknown>;
}

export interface CacheAdapter {
  get(key: string): Promise<CacheEntry | null> | CacheEntry | null;
  set(key: string, value: unknown, storedAt: number): void | Promise<void>;
  remove(key: string): void | Promise<void>;
  purge(): void | Promise<void>;
  /** Remove all keys beginning with this exact prefix, including restored entries. */
  purgePrefix?(prefix: string): void | Promise<void>;
  /**
   * Optional: list every stored entry for {@link dehydrate}. Adapters that can't
   * enumerate (e.g. `voidCache`) omit it; web-storage adapters persist themselves
   * so they don't need it.
   */
  dump?(): Array<CacheEntry & { key: string }>;
}

export interface CacheConfig<Params = unknown> {
  /** Opt a named query's automatic cache into serialize(scope). Use JSON-safe keys and raw results. */
  serialize?: boolean;
  /** Overrides the private entries store. Use dehydrate/hydrate for adapter snapshots. */
  adapter?: CacheAdapter;
  /** Share keys and invalidation across compatible queries on the same adapter. */
  namespace?: string;
  /** ms after which a cached entry is considered stale. Default: Infinity (never). Accepts a reactive `Store<number>`. */
  staleAfter?: number | Store<number>;
  /** Cache key from params. Default: stable JSON of params. */
  key?: (params: Params) => string;
  /**
   * Clear this cache namespace and prevent earlier runs from refilling it.
   * Pending adapter writes finish before removal. Pair with query.reset on
   * logout to cancel active runs and clear visible data as well.
   */
  purge?: Event<unknown>;
  /**
   * Stale-while-revalidate: serve a stale entry immediately, then refetch in the
   * background. `{ silent: true }` keeps a FAILED revalidation off `$error`/`$status`
   * (the stale data stays on screen); `finished.fail` still fires for observers.
   */
  swr?: boolean | { silent?: boolean };
  /**
   * Let a SUPERSEDED in-flight run finish so its response still lands in the cache —
   * the run is only detached from `$data`/status. Explicit `cancel`/`reset` still
   * abort for real. Off by default.
   */
  fillOnAbort?: boolean;
  /**
   * By default, overlapping start/startAsync calls share a run for the same
   * mapped cache key and lane. Set false to disable sharing, or true to include
   * compatible refresh/refetch calls. QUEUE always keeps each call separate.
   */
  dedupe?: boolean;
}

// A widened configuration can include both stages. Constructor overloads narrow
// them for object literals, including calls with explicit type arguments.
export type ProcessingFailure = ValidationError | MappingError;
export type Stages<Extra> = (MappingError extends Extra ? unknown : { mapData?: never }) &
  (ValidationError extends Extra ? unknown : { validate?: never; contract?: never });
// Deadlines can be enabled after construction by an operator or scoped default.
// Keep effects precise and avoid adding redundant subtypes to Error or RequestError.
export type ProcessingError<E, Extra = never> = E | Exclude<Extra | TimeoutError, E>;
// Mapping failures are terminal. An effect can itself throw any E, including MappingError.
type Recoverable<E, Extra> = ProcessingError<E, Extract<Extra, ValidationError>>;

export interface CreateQueryConfig<
  Params,
  Result,
  Error,
  Mapped = Result,
  Parsed = Result,
  MappedError = ProcessingError<Error, ProcessingFailure>,
  Extra extends ProcessingFailure = ProcessingFailure,
> {
  /** Primary input: a real effector Effect (plain or abort-aware). */
  effect: QueryEffect<Params, Result, Error>;
  /** Initial $data value before the first success. */
  initialData?: NoInfer<Mapped>;
  /** Placeholder shown while there's no real data (value or `(prev) => …`); flagged via `$isPlaceholderData`. */
  placeholderData?: Mapped | ((previousData: Mapped | null) => Mapped | null);
  /** Gate: while false, start/refresh are skipped. */
  enabled?: Store<boolean>;
  /** Map a successful result before writing it to $data. */
  mapData?: (ctx: { result: Parsed; params: Params }) => Mapped;
  /** Map raw failures for state, events and async callers. Retry and fallback receive the original. */
  mapError?: (ctx: { error: ProcessingError<Error, Extra>; params: Params }) => MappedError;
  /** Validate the response against a schema; failure -> ValidationError. */
  contract?: Contract<Parsed> | ParserContract<Parsed>;
  /** Custom validation: return true/void = ok, false or string[] = invalid. */
  validate?: (ctx: { result: Parsed; params: Params }) => boolean | string[] | void;

  retry?: number | RetryConfig<Recoverable<Error, Extra>>;
  cache?: boolean | CacheConfig<Params>;
  /** Accepts a reactive `Store<ConcurrencyStrategy>`, or the object form with a lane `key`. */
  concurrency?: ConcurrencyStrategy | Store<ConcurrencyStrategy> | ConcurrencyConfig<Params>;
  /** Poll: refetch every N ms after each settle, while enabled and started. `Store<number>` is reactive. 0 = off. */
  refetchInterval?: number | Store<number>;
  /** Per-attempt deadline in ms: abort the in-flight request and fail (retryable) if it exceeds it. `Store<number>` is reactive. 0 = off. */
  timeout?: number | Store<number>;
  /**
   * Wait N ms before executing a run; a newer run in the same lane started during the
   * wait supersedes it BEFORE it hits the network (true debounce for search-as-you-type
   * under TAKE_LATEST). `Store<number>` is reactive. 0 = off.
   */
  debounce?: number | Store<number>;
  /**
   * Recover a FINAL failure (after retries) into data: `$data` gets the value,
   * `$status` becomes 'done', `finished.recovered` fires. The value is NOT written to the
   * cache (it isn't server truth). Aborts/skips are exempt. A function form receives
   * `{ error, params }`.
   */
  fallback?: Result | ((ctx: { error: Recoverable<Error, Extra>; params: Params }) => Result);
  /** Preserve referential identity of unchanged parts of the result (fewer re-renders). */
  structuralSharing?: boolean;
  /** Wait for the barrier before mapping params, reading the cache and calling the effect. */
  barrier?: Barrier;

  /**
   * Invalidation tags: `invalidateTag('todos')` purges this query's cache namespace
   * and refetches it with its last params (if it has run). See {@link invalidateTag}.
   */
  tags?: string[];

  /**
   * How settled data and error params cross the SSR boundary. A hydrated
   * client replays the last settled input for `refetchOnMount`, `invalidate` and `keepFresh`,
   * so anything that is not JSON-shaped degrades on the way: a `Date` comes back a
   * `string`, silently, with the types still promising a `Date`. Cache keys then differ
   * across the boundary and the entries the server warmed are missed.
   *
   *   paramsSerialize: {
   *     write: (p) => ({ from: p.from.toISOString() }),
   *     read: (j) => ({ from: new Date(j.from) }),
   *   }
   *
   * The callbacks never see the empty store — the engine handles `null` itself.
   * `'ignore'` keeps the params out of the payload entirely, at the cost of a hydrated
   * client no longer knowing what to refetch with.
   */
  paramsSerialize?: ParamsSerialize<Params>;

  /** Devtools label and SSR identity. Use a unique, stable name to hydrate across bundles. */
  name?: string;
  /** Label units for the effector inspector even without a `name` (uses `query`). */
  debug?: boolean;
}

/** Same as CreateQueryConfig but with a plain async handler instead of an Effect. */

/**
 * {@link CreateQueryConfig} with `initialData` required and no `mapData` — selects the
 * non-null `$data` overload. Split from the mapData variant so `Mapped` inference gets
 * the right candidates: without mapData the initial value types against `Result` (a
 * bare `initialData: null` must not collapse the store type to `null`).
 */
export interface CreateQueryConfigWithInitial<
  Params,
  Result,
  Error,
  MappedError = ProcessingError<Error, ProcessingFailure>,
  Extra extends ProcessingFailure = ProcessingFailure,
> extends CreateQueryConfig<Params, Result, Error, Result, Result, MappedError, Extra> {
  mapData?: undefined;
  initialData: Result;
}

/** {@link CreateQueryConfig} with both `mapData` and `initialData` — non-null MAPPED `$data`. */
export interface CreateQueryConfigWithInitialMapped<
  Params,
  Result,
  Error,
  Mapped,
  MappedError = ProcessingError<Error, ProcessingFailure>,
  Extra extends ProcessingFailure = ProcessingFailure,
> extends CreateQueryConfig<Params, Result, Error, Mapped, Result, MappedError, Extra> {
  mapData: (ctx: { result: Result; params: Params }) => Mapped;
  initialData: Mapped;
}

/** {@link CreateQueryHandlerConfig} with `initialData` required and no `mapData`. */
export interface CreateQueryHandlerConfigWithInitial<
  Params,
  Result,
  Error,
  MappedError = ProcessingError<Error, ProcessingFailure>,
  Extra extends ProcessingFailure = ProcessingFailure,
> extends CreateQueryHandlerConfig<Params, Result, Error, Result, Result, MappedError, Extra> {
  mapData?: undefined;
  initialData: Result;
}

/** {@link CreateQueryHandlerConfig} with both `mapData` and `initialData`. */
export interface CreateQueryHandlerConfigWithInitialMapped<
  Params,
  Result,
  Error,
  Mapped,
  MappedError = ProcessingError<Error, ProcessingFailure>,
  Extra extends ProcessingFailure = ProcessingFailure,
> extends CreateQueryHandlerConfig<Params, Result, Error, Mapped, Result, MappedError, Extra> {
  mapData: (ctx: { result: Result; params: Params }) => Mapped;
  initialData: Mapped;
}

export interface CreateQueryHandlerConfig<
  Params,
  Result,
  Error,
  Mapped = Result,
  Parsed = Result,
  MappedError = ProcessingError<Error, ProcessingFailure>,
  Extra extends ProcessingFailure = ProcessingFailure,
> extends Omit<CreateQueryConfig<Params, Result, Error, Mapped, Parsed, MappedError, Extra>, 'effect'> {
  handler: (params: Params) => Promise<Result> | Result;
}

/**
 * `createQuery` with params mapping: `start(params)` (+ optional `source` store
 * values, read fork-correctly per scope) is mapped into the effect's params
 * before every run — the `attach({ source, mapParams })` idiom as an inline
 * option, working for abortable (`createRequestFx`) effects too.
 *
 * The query's public params (`start` / `$params` / `finished.*` / `mapData` ctx)
 * stay as given; the effect — and the **cache key** — see the mapped params.
 * `mapParams` must be pure (it runs inside a sample `fn`).
 */
export interface CreateQueryMappedConfig<
  Params,
  EffectParams,
  Src extends QuerySource | undefined,
  Result,
  Error,
  Mapped = Result,
  Parsed = Result,
  MappedError = ProcessingError<Error, ProcessingFailure>,
  Extra extends ProcessingFailure = ProcessingFailure,
> extends Omit<
  CreateQueryConfig<Params, Result, Error, Mapped, Parsed, MappedError, Extra>,
  'effect' | 'cache'
> {
  effect: QueryEffect<EffectParams, Result, Error>;
  /** Cache key is computed from the *mapped* (effect-level) params. */
  cache?: boolean | CacheConfig<EffectParams>;
  /** Read these stores in the calling scope after the barrier opens. Retries reuse the mapping. */
  source?: Src;
  /** Pure mapping of public params (+ `source` values) into the effect's params. */
  mapParams: (params: Params, source: QuerySourceValue<Src>) => EffectParams;
}

export type WithMappedHandler<Config, EffectParams, Result> = Omit<Config, 'effect'> & {
  handler: (params: EffectParams) => Promise<Result> | Result;
  effect?: never;
};

/** A query whose inline handler receives the result of `mapParams`. */
export type CreateQueryMappedHandlerConfig<
  Params,
  EffectParams,
  Src extends QuerySource | undefined,
  Result,
  Error = unknown,
  Mapped = Result,
  Parsed = Result,
  MappedError = ProcessingError<Error, ProcessingFailure>,
  Extra extends ProcessingFailure = ProcessingFailure,
> = WithMappedHandler<
  CreateQueryMappedConfig<Params, EffectParams, Src, Result, Error, Mapped, Parsed, MappedError, Extra>,
  EffectParams,
  Result
>;

/** The native Error — the `Error` generics below shadow the global name. */
type NativeCacheError = Error;

/** JSON-shaped value — what `serialize(scope)` can carry. */
export type Json = null | undefined | boolean | string | number | Json[] | { [k: string]: Json };

/**
 * Codec for settled params across `serialize(scope)` / `fork({ values })`, or `'ignore'` to keep
 * them out of the payload. Mirrors effector's own per-store `serialize` option.
 */
export type ParamsSerialize<Params> =
  | 'ignore'
  | {
      // METHOD shorthand on purpose: its bivariant parameter check lets `read` declare the
      // exact shape `write` produces (`(j: { from: string }) => …`) instead of taking a wide
      // `Json` and casting. Sound in practice — the value read back IS what write emitted.
      write(params: Params): Json;
      read(json: Json): Params;
    };

/** Lifecycle event stream for devtools / logging. */
export interface QueryInspect<Params, Mapped, Error, RawError = Error> {
  start: Event<{ params: Params }>;
  run: Event<{ params: Params; attempt: number }>;
  done: Event<{ params: Params; result: Mapped }>;
  recovered: Event<{ params: Params; result: Mapped; originalError: RawError }>;
  fail: Event<{ params: Params; error: Error }>;
  aborted: Event<{ params: Params; reason: AbortReason }>;
  cacheHit: Event<{ params: Params }>;
  cacheMiss: Event<{ params: Params }>;
  /**
   * A cache READ rejected (a flaky adapter, a throwing `cache.key`). The run is not
   * lost — it falls through to the network as a miss — so this stream is the only
   * place the failure surfaces. Carries the NATIVE error the adapter threw, not the
   * query's `Error` type.
   */
  cacheError: Event<{ params: Params; error: NativeCacheError }>;
  retry: Event<{ params: Params; attempt: number; error: Error }>;
}

/** @internal Discards wake Suspense without surfacing a request error. */
export type Caller = (outcome: 'done' | 'fail' | 'discarded', value: unknown) => void;
/** @internal */
export type Registration = { callers: Caller[]; lane?: symbol };
/** @internal */
export type ReadSnapshot<P> = { generation: object; owner?: { params: P; mapped: unknown } };

interface RunEvents<P, R, E> {
  intermediateFail: Event<{ params: P; error: E }>;
  accepted: Event<{ runId: number; params: P }>;
  succeeded: Event<{ runId?: number; params: P; result: R }>;
  rejected: Event<{ runId?: number }>;
  discarded: Event<{ runId?: number }>;
}

/** One public call, identified within this operation and Effector scope. */
export type RunStarted<Params> = { runId: number; params: Params };

export type RunOutcome<Result, Error, RawError = Error> =
  | { status: 'done'; result: Result }
  | { status: 'recovered'; result: Result; originalError: RawError }
  | { status: 'fail'; error: Error }
  | { status: 'skipped'; reason: 'disabled' }
  | { status: 'aborted'; reason: Exclude<AbortReason, 'disabled'> };

/** The terminal outcome for a single call, including callers sharing an execution. */
export type RunSettled<Params, Result, Error, RawError = Error> = RunStarted<Params> &
  RunOutcome<Result, Error, RawError>;

export interface QueryFinished<Params, Result, Error, RawError = Error> {
  done: Event<{ params: Params; result: Result }>;
  recovered: Event<{ params: Params; result: Result; originalError: RawError }>;
  fail: Event<{ params: Params; error: Error }>;
  finally: Event<{ params: Params; status: 'done' | 'recovered' | 'fail' }>;
  /** farfetched-compatible alias of `done` (same event, fires on success). */
  success: Event<{ params: Params; result: Result }>;
  /** farfetched-compatible alias of `fail` (same event, fires on failure). */
  failure: Event<{ params: Params; error: Error }>;
  /**
   * Fired when a run is skipped by the `enabled` gate (the query didn't execute) —
   * the farfetched `finished.skip`. Cancel/reset/TAKE_LATEST supersede surface via
   * the broader `aborted` event, not here.
   */
  skip: Event<{ params: Params }>;
}

/**
 * Public controls and state shared by queries, mutations and infinite queries.
 * Result is the successful startAsync value. Data is the exact current store type.
 */
export interface Operation<Params, Result, Error = unknown, Data = Result | null> {
  start: EventCallable<Params>;
  /** Resolves with the public result. A discarded call rejects with AbortError. */
  startAsync: Effect<Params, Result, Error | AbortError>;
  cancel: EventCallable<void>;
  reset: EventCallable<void>;

  $data: Store<Data>;
  $error: Store<Error | null>;
  $status: Store<QueryStatus>;
  $pending: Store<boolean>;
  /** Latest requested public input for replay, independent of completion order. */
  $params: Store<Params | null>;

  /** Infinite queries report individual pages here. Use startAsync for the committed window. */
  finished: {
    done: Event<{ params: Params }>;
    fail: Event<{ params: Params; error: Error }>;
  };

  '@@unitShape': () => OperationShape<Params, Result, Error, Data>;
}

// Keep a type alias for Effector's Record<string, Unit> overloads.
export type OperationShape<Params, Result, Error, Data> = {
  data: Store<Data>;
  error: Store<Error | null>;
  status: Store<QueryStatus>;
  pending: Store<boolean>;
  start: EventCallable<Params>;
  startAsync: Effect<Params, Result, Error | AbortError>;
  cancel: EventCallable<void>;
  reset: EventCallable<void>;
};

/**
 * The whole query state as ONE discriminated union (reatom-inspired): matching on
 * `status` narrows the other fields — `'done'` guarantees `data: Data` (non-null),
 * `'fail'` guarantees `error: Error`. The flags ride along in every variant.
 */
export type QueryState<Params, Data, Error> = {
  pending: boolean;
  inFlight: number;
  fetching: boolean;
  stale: boolean;
  isPlaceholderData: boolean;
  isInitialLoading: boolean;
  recovered: boolean;
  isRefetching: boolean;
  enabled: boolean;
  params: Params | null;
  dataParams: Params | null;
  errorParams: Params | null;
} & (
  | { status: 'initial'; data: Data | null; error: null }
  /** `error` may be a surfaced intermediate retry failure (suppressIntermediateErrors: false). */
  | { status: 'pending'; data: Data | null; error: Error | null }
  | { status: 'done'; data: Data; error: null }
  | { status: 'fail'; data: Data | null; error: Error }
);

type QueryWrites<Data> = {
  /** Replace the confirmed value and evict its cached raw response without fetching. */
  readonly setData: EventCallable<Data>;
  /** Edit the confirmed value before optimistic layers and evict its cached raw response. */
  readonly updateData: EventCallable<(prev: Data) => Data>;
};

export type QueryUnitShape<Params, Mapped, Error, Data = Mapped | null> = QueryWrites<Data> &
  OperationShape<Params, Mapped, Error, Data> & {
    /** The whole state as one discriminated union — see {@link QueryState}. */
    state: Store<QueryState<Params, Mapped, Error>>;
    inFlight: Store<number>;
    fetching: Store<boolean>;
    isInitialLoading: Store<boolean>;
    recovered: Store<boolean>;
    isRefetching: Store<boolean>;
    stale: Store<boolean>;
    enabled: Store<boolean>;
    params: Store<Params | null>;
    dataParams: Store<Params | null>;
    errorParams: Store<Params | null>;
    isPlaceholderData: Store<boolean>;
    refetch: EventCallable<Params>;
    refresh: EventCallable<Params>;
  };

/**
 * `Data` is the `$data` value type: `Mapped | null` by default, narrowed to `Mapped`
 * by `createQuery({ initialData })` to `Mapped`, which can itself include `null`.
 * With `mapParams`, the effect and cache key receive `EffectParams` while the
 * public triggers, lane key and lifecycle events keep `Params`.
 * `RawError` describes the effect. `RecoveryError` also covers deadlines
 * and validation failures that can reach retry or fallback.
 */
export interface Query<
  Params,
  Result,
  Error,
  Mapped = Result,
  Data = Mapped | null,
  EffectParams = Params,
  RawError = Error,
  RecoveryError = RawError,
>
  extends Operation<Params, Mapped, Error, Data>, QueryWrites<Data> {
  // triggers
  /**
   * Resolve with the mapped result. Reject with the operation error on failure
   * or an {@link AbortError} carrying the {@link AbortReason} on discard.
   * `useUnit(query.startAsync)` gives a scope-bound promise-returning function; in tests,
   * `(await allSettled(query.startAsync, { scope, params })).value` is the data.
   * Overlapping cached reads share the first caller's mapped outcome by default.
   * Set cache.dedupe to false for independent calls. Cancelling a barrier wait
   * rejects its callers without opening the barrier.
   */
  startAsync: Effect<Params, Mapped, Error | AbortError>;
  /** Re-run, bypassing cache freshness. */
  refresh: EventCallable<Params>;
  /** Alias of `refresh`, for the familiar `refetch` name. */
  refetch: EventCallable<Params>;
  /** Warm the cache for `params` without touching `$data`/`$status` (no-op without cache). */
  prefetch: EventCallable<Params>;
  /** Access cached raw results by public params in the calling scope. */
  readonly cache: QueryCache<Params, Result>;

  // state
  /**
   * The whole state as ONE discriminated union: `if (state.status === 'done')` narrows
   * `state.data` to non-null `Data`, `'fail'` narrows `state.error`. Derived from the
   * individual stores below — subscribe to whichever granularity fits.
   */
  $state: Store<QueryState<Params, Mapped, Error>>;
  /** Accepted calls including queue entries and deduplicated callers. Retries reuse their reservation. */
  $inFlight: Store<number>;
  /** At least one active run is executing its effect. Excludes waits, prefetch and discarded attempts. */
  $fetching: Store<boolean>;
  /** `$status === 'done'` (farfetched-compatible flag). */
  $succeeded: Store<boolean>;
  /** The latest data snapshot came from fallback. Cleared by a real result or reset. */
  $recovered: Store<boolean>;
  /** `$status === 'fail'` (farfetched-compatible flag). */
  $failed: Store<boolean>;
  /** Settled either way: `$status` is `'done'` or `'fail'` (farfetched-compatible flag). */
  $finished: Store<boolean>;
  /** A run is in flight and there's no real data yet (placeholder doesn't count) — show a skeleton. */
  $isInitialLoading: Store<boolean>;
  /** A run is in flight over existing real data (refetch / polling / SWR) — show data + a corner spinner. */
  $isRefetching: Store<boolean>;
  $stale: Store<boolean>;
  /** True while `$data` is the configured placeholder (no real result yet). */
  $isPlaceholderData: Store<boolean>;
  $enabled: Store<boolean>;
  /** Public input of the accepted result, including retained data after a failure. */
  $dataParams: Store<Params | null>;
  /** Public input of the visible error, including a surfaced retry failure. */
  $errorParams: Store<Params | null>;

  /** Original or handler-backed effect. Calling it directly bypasses operation policies and state. */
  readonly effect: QueryEffect<EffectParams, Result, RawError>;
  /** Execution events with public params and mapped results. */
  readonly inspect: QueryInspect<Params, Mapped, Error, RecoveryError>;

  started: Event<RunStarted<Params>>;
  settled: Event<RunSettled<Params, Mapped, Error, RecoveryError>>;
  finished: QueryFinished<Params, Mapped, Error, RecoveryError>;
  aborted: Event<{ params: Params; reason: AbortReason }>;

  /** Compatibility aliases and engine internals used by operators. */
  __: {
    /** @internal Scoped inputs for parameter-specific Suspense reads. */
    suspense: {
      $snapshot: Store<ReadSnapshot<Params>>;
      $activeRuns: Store<readonly { params: Params; mapped: unknown; callers: Caller[] }[]>;
      $mapSrc: Store<unknown>;
      readonly $locked?: Store<boolean>;
      mapOf: (params: Params, source: unknown) => unknown;
      canHydrate: boolean;
      registerCaller: EventCallable<Registration>;
    };
    runs: RunEvents<Params, Mapped, Error>;
    /** @deprecated Use `effect` directly on the operation. */
    effect: QueryEffect<EffectParams, Result, RawError>;
    /** Purge cache entries for this query in the current scope. */
    purgeFx: EventCallable<void>;
    runFx: Effect<
      { runId: number; params: Params; mapped: unknown; timeoutMs: number; attempts: number; swr: boolean },
      any,
      ProcessingError<RawError>
    >;
    /** @deprecated Use `inspect` directly on the operation. */
    inspect: QueryInspect<Params, Mapped, Error, RecoveryError>;
    /** @deprecated Use `query.setData` directly. */
    setData: EventCallable<Mapped | null>;
    /** @deprecated Use `query.updateData` directly. */
    updateData: EventCallable<(prev: Mapped | null) => Mapped | null>;
  };

  /**
   * effector `useUnit` protocol: `useUnit(query)` returns
   * Includes the public state fields, such as `pending`, `inFlight` and `fetching`, and bound triggers.
   * Works with both effector-react and effector-vue.
   */
  '@@unitShape': () => QueryUnitShape<Params, Mapped, Error, Data>;

  /**
   * `@@trigger` protocol — the query as a reactive trigger (`fired` = `finished.done`),
   * usable in farfetched's `keepFresh({ triggers })` and our own {@link keepFresh}.
   */
  '@@trigger': () => {
    fired: Event<{ params: Params; result: Mapped }>;
    setup: EventCallable<void>;
    teardown: EventCallable<void>;
  };
}

// ---- mutations ----

export interface CreateMutationConfig<
  Params,
  Result,
  Error,
  Mapped = Result,
  Parsed = Result,
  MappedError = ProcessingError<Error, ProcessingFailure>,
  Extra extends ProcessingFailure = ProcessingFailure,
> {
  /** Primary input: a real effector Effect (plain or abort-aware). */
  effect: QueryEffect<Params, Result, Error>;
  enabled?: Store<boolean>;
  mapData?: (ctx: { result: Parsed; params: Params }) => Mapped;
  mapError?: (ctx: { error: ProcessingError<Error, Extra>; params: Params }) => MappedError;
  /** Validate the response against a schema; failure -> ValidationError. */
  contract?: Contract<Parsed> | ParserContract<Parsed>;
  /** Custom validation: return true/void = ok, false or string[] = invalid. */
  validate?: (ctx: { result: Parsed; params: Params }) => boolean | string[] | void;
  retry?: number | RetryConfig<Recoverable<Error, Extra>>;
  /** Default: 'TAKE_EVERY' — independent mutations should not cancel each other. Accepts a reactive `Store<ConcurrencyStrategy>`, or the object form with a lane `key`. */
  concurrency?: ConcurrencyStrategy | Store<ConcurrencyStrategy> | ConcurrencyConfig<Params>;
  /** Gate execution on a barrier (e.g. token refresh). */
  barrier?: Barrier;
  /** How data and error params cross the SSR boundary, as on `createQuery`. */
  paramsSerialize?: ParamsSerialize<Params>;
  /** Devtools label and SSR identity. Use a unique, stable name to hydrate across bundles. */
  name?: string;
  debug?: boolean;
}

export interface CreateMutationHandlerConfig<
  Params,
  Result,
  Error,
  Mapped = Result,
  Parsed = Result,
  MappedError = ProcessingError<Error, ProcessingFailure>,
  Extra extends ProcessingFailure = ProcessingFailure,
> extends Omit<CreateMutationConfig<Params, Result, Error, Mapped, Parsed, MappedError, Extra>, 'effect'> {
  handler: (params: Params) => Promise<Result> | Result;
}

export type MutationUnitShape<Params, Mapped, Error> = OperationShape<
  Params,
  Mapped,
  Error,
  Mapped | null
> & {
  inFlight: Store<number>;
  fetching: Store<boolean>;
  params: Store<Params | null>;
  dataParams: Store<Params | null>;
  errorParams: Store<Params | null>;
  mutate: EventCallable<Params>;
  mutateAsync: Effect<Params, Mapped, Error | AbortError>;
};

export interface Mutation<
  Params,
  Result,
  Error,
  Mapped = Result,
  RawError = Error,
  RecoveryError = RawError,
> extends Operation<Params, Mapped, Error> {
  /** Alias of `start`, reads better for writes: `userMutation.mutate(payload)`. */
  mutate: EventCallable<Params>;
  /** Alias of `startAsync`: `await userMutation.mutateAsync(payload)`. */
  mutateAsync: Effect<Params, Mapped, Error | AbortError>;

  /** Accepted calls including queue entries and deduplicated callers. Retries reuse their reservation. */
  $inFlight: Store<number>;
  /** At least one active run is executing its effect. Excludes waits, prefetch and discarded attempts. */
  $fetching: Store<boolean>;
  /** `$status === 'done'` (farfetched-compatible flag). */
  $succeeded: Store<boolean>;
  /** `$status === 'fail'` (farfetched-compatible flag). */
  $failed: Store<boolean>;
  /** Settled either way: `$status` is `'done'` or `'fail'` (farfetched-compatible flag). */
  $finished: Store<boolean>;
  /** Public input of the accepted result, including retained data after a failure. */
  $dataParams: Store<Params | null>;
  /** Public input of the visible error, including a surfaced retry failure. */
  $errorParams: Store<Params | null>;

  /** Original or handler-backed effect. Calling it directly bypasses operation policies and state. */
  readonly effect: QueryEffect<Params, Result, RawError>;
  /** Execution events with public params and mapped results. */
  readonly inspect: QueryInspect<Params, Mapped, Error, RecoveryError>;

  started: Event<RunStarted<Params>>;
  settled: Event<RunSettled<Params, Mapped, Error, RecoveryError>>;
  finished: QueryFinished<Params, Mapped, Error, RecoveryError>;
  aborted: Event<{ params: Params; reason: AbortReason }>;

  __: {
    runs: RunEvents<Params, Mapped, Error>;
    /** @deprecated Use `effect` directly on the operation. */
    effect: QueryEffect<Params, Result, RawError>;
    /** @deprecated Use `inspect` directly on the operation. */
    inspect: QueryInspect<Params, Mapped, Error, RecoveryError>;
    runFx: Effect<
      { runId: number; params: Params; mapped: unknown; timeoutMs: number; attempts: number; swr: boolean },
      any,
      ProcessingError<RawError>
    >;
  };

  '@@unitShape': () => MutationUnitShape<Params, Mapped, Error>;

  /**
   * `@@trigger` protocol — the mutation as a reactive trigger (`fired` = `finished.done`),
   * e.g. to refresh a query whenever a write succeeds.
   */
  '@@trigger': () => {
    fired: Event<{ params: Params; result: Mapped }>;
    setup: EventCallable<void>;
    teardown: EventCallable<void>;
  };
}

// A mapper that only throws (never) or returns nothing cannot replace the failure.
export type ExposedError<Raw, Mapped> = [Mapped] extends [void]
  ? Raw
  : undefined extends Mapped
    ? Exclude<Mapped, undefined> | Raw
    : Mapped;

// Keep raw transport and public failure types separate at the factory boundary.
export type QueryOutput<P, R, E, M, ME, Data = M | null, EP = P, Extra = never> = Query<
  P,
  R,
  ExposedError<ProcessingError<E, Extra>, ME>,
  M,
  Data,
  EP,
  E,
  Recoverable<E, Extra>
>;
export type MutationOutput<P, R, E, M, ME, Extra = never> = Mutation<
  P,
  R,
  ExposedError<ProcessingError<E, Extra>, ME>,
  M,
  E,
  Recoverable<E, Extra>
>;

// ---- type-level helpers ----

/** Public start input, before mapParams. */
export type ParamsOf<Q> = Q extends { start: Event<infer P> } ? P : never;

/** Effect result before contract parsing and mapData, or one infinite query page. */
export type RawResultOf<Q> = Q extends { effect: Effect<any, infer R, any> } ? R : PageOf<Q>;

/** Successful startAsync value, including the full window for infinite queries. */
export type ResultOf<Q> = Q extends { startAsync: Effect<any, infer R, any> } ? R : never;

/** Exact $data value, including any nullability retained with initialData. */
export type DataOf<Q> = Q extends { $data: Store<infer D> } ? D : never;

/** Public failure after mapError. Discarding an async call adds no failure here. */
export type ErrorOf<Q> = Q extends { finished: { fail: Event<infer Failure> } }
  ? Failure extends { error: infer E }
    ? E
    : never
  : never;

/** One page in an infinite query window. */
export type PageOf<Q> = Q extends { $pages: Store<readonly (infer P)[]> } ? P : never;

/** Cursor or offset of one infinite query page. */
export type PageParamOf<Q> = Q extends { $pageParams: Store<readonly (infer P)[]> } ? P : never;

type ListItem<T> = T extends readonly (infer I)[] ? I : T extends { items: readonly (infer I)[] } ? I : never;

/** Element of an array or items list. For custom pages pass the store from selectItems. */
export type ItemOf<Q> =
  Q extends Store<readonly (infer I)[]>
    ? I
    : Q extends { $pages: Store<readonly unknown[]> }
      ? ListItem<PageOf<Q>>
      : ListItem<ResultOf<Q>>;

/** Options for the `useQuery` binding helpers (React / Vue / Solid). */
export interface UseQueryOptions {
  /**
   * Refetch on subscribe/mount with the query's last params:
   *  - `true` — only if `$stale` is set or the cache deadline has passed;
   *  - `'always'` — on mount regardless of freshness.
   * Both modes reuse a pending request for this query in the current scope.
   * No-op until the query has run at least once (`status !== 'initial'`) and is enabled.
   */
  refetchOnMount?: boolean | 'always';
}
