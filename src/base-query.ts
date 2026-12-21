import {
  attach,
  combine,
  createEffect,
  createEvent,
  createStore,
  is,
  merge,
  sample,
  scopeBind,
  type Effect,
  type Event,
  type EventCallable,
  type Store,
} from 'effector';

import type {
  AbortReason,
  QueryState,
  CacheAdapter,
  ConcurrencyStrategy,
  CreateQueryConfig,
  CreateQueryHandlerConfig,
  Json,
  Query,
  QueryStatus,
  ResolvedCache,
  ResolvedRetry,
  SourcedConfig,
} from './types';
import { ValidationError } from './validation';
import { provideAbortSignal, RequestError, takeAbortSignal } from './request';
import { $queryCache, inMemoryCache } from './cache';
import { $queryDefaults, type QueryDefaults } from './defaults';
import { replaceEqualDeep } from './utils';
import { makeTrigger } from './trigger';
import { cachePrefix, purgeNamespace, rememberKey } from './engine/cache';
import { setupPolling } from './engine/polling';
import { setupIntrospection } from './engine/introspection';

/** A never-aborted signal for runs that are not cancellable by design (prefetch). */
const NEVER_ABORTED = new AbortController().signal;

/** Fallback namespace id for queries without a `name` or an effect sid. */
let queryCounter = 0;

// One group per request. A second caller joins only at the explicit dedupe gate.
// Optional for direct __.runFx calls and ordinary fire-and-forget starts.
type Caller = (ok: boolean, value: unknown) => void;
type Invocation = { callers?: Caller[] };

interface Run<P> extends Invocation {
  runId: number;
  params: P;
  /** Effect-level params: `mapParams(params, source)`, frozen at tag time (=== params without mapping). */
  mapped: unknown;
  /** Per-run deadline in ms (0 = off); resolved fork-correctly at tag time. */
  timeoutMs: number;
  /** Retries already performed for THIS run — per-run, so concurrent runs never share a budget. */
  attempts: number;
  /** This run is a background SWR revalidation (a stale entry is already on screen). */
  swr: boolean;
}
interface ExecDone<P, R> extends Run<P> {
  result: R;
}

/**
 * The engine. Contains ALL machinery (concurrency / retry / cache) always.
 *
 * Config is read fork-correctly through two layers:
 *  - reactive "sourced" stores ($strategySrc / $retryTimesSrc / $staleAfterSrc) —
 *    either the user's own Store (passed by `createQuery` for inline `Store` options)
 *    or a `createStore(null)` placeholder;
 *  - constant closures (strategyConst / retryTimesConst / staleAfterConst + retryRef /
 *    cacheRef) set by the standalone operators (post-hoc, fork-safe because config is
 *    global, not scoped state).
 *
 * Effective value = sourcedStoreValue ?? constant.
 */
export function createBaseQuery<Params, Result, Error = unknown, Mapped = Result>(
  config:
    | CreateQueryConfig<Params, Result, Error, Mapped>
    | CreateQueryHandlerConfig<Params, Result, Error, Mapped>,
  sourced: SourcedConfig = {},
): Query<Params, Result, Error, Mapped> {
  const effectFx =
    'effect' in config ? config.effect : (createEffect(config.handler) as Effect<Params, Result, Error>);

  // The AbortSignal is staged in a synchronous side channel right before the call and
  // consumed by the createRequestFx handler on its first line — so it survives any
  // composition (attach, wrappers); plain effects simply never read it. The finally
  // clears an unconsumed slot so it can't leak into an unrelated later call.
  const callEffect = (
    params: unknown,
    signal: AbortSignal,
    invoke: (params: Params) => Promise<Result> = effectFx,
  ): Promise<Result> => {
    provideAbortSignal(signal);
    try {
      return invoke(params as Params);
    } finally {
      takeAbortSignal();
    }
  };

  // params mapping (createQuery's `source` / `mapParams`): public params -> effect params,
  // resolved in the graph with the source store so each scope sees its own value.
  const mapCfg = config as { source?: Store<unknown> | Record<string, Store<unknown>>; mapParams?: unknown };
  const mapFn = (mapCfg.mapParams ?? null) as ((params: Params, src: unknown) => unknown) | null;
  const $mapSrc: Store<unknown> = mapCfg.source
    ? is.store(mapCfg.source)
      ? mapCfg.source
      : combine(mapCfg.source)
    : createStore(null);
  const mapOf = (params: Params, src: unknown): unknown => (mapFn ? mapFn(params, src) : params);

  const mapData = config.mapData ?? (({ result }) => result as unknown as Mapped);
  const mapError = config.mapError ?? (({ error }) => error);
  // a throwing user mapError must not kill the failure flow — fall back to the raw error
  const mapErrorSafe = (error: Error, params: Params): Error => {
    try {
      return mapError({ error, params });
    } catch {
      return error;
    }
  };

  // Keep the existing public store sids independent of cache key migration.
  const storeId: string = config.name ?? (effectFx as { sid?: string | null }).sid ?? `q${++queryCounter}`;

  // devtools labelling: name the public units when a `name` (or `debug`) is given
  const ns = config.name ?? (config.debug ? 'query' : undefined);
  const nm = (suffix: string) => (ns ? { name: `${ns}.${suffix}` } : undefined);
  const evName = (suffix: string): string | undefined => (ns ? `${ns}.${suffix}` : undefined);
  // SSR: explicit stable sids make the public stores travel through effector's
  // `serialize(scope)` without the babel/SWC plugin (which never processes a
  // prebuilt node_modules dist). Stability across separate server/client bundles
  // requires a stable query name when module initialization order differs.
  const ser = (suffix: string) => ({ ...nm(suffix), sid: `er/${storeId}/${suffix}` });
  // runtime-only stores: never meaningful to transfer — silence serialize errors
  const ign = (suffix: string) => ({ ...nm(suffix), serialize: 'ignore' as const });

  // ---- config: reactive sourced stores (fork-correct) + constant closures ----
  const $strategySrc: Store<ConcurrencyStrategy | null> =
    sourced.strategy ?? createStore<ConcurrencyStrategy | null>(null);
  const $retryTimesSrc: Store<number | null> = sourced.retryTimes ?? createStore<number | null>(null);
  const $staleAfterSrc: Store<number | null> = sourced.staleAfter ?? createStore<number | null>(null);
  const $timeoutSrc: Store<number | null> = sourced.timeout ?? createStore<number | null>(null);
  const $debounceSrc: Store<number | null> = sourced.debounce ?? createStore<number | null>(null);
  const $intervalMs: Store<number> = is.store(config.refetchInterval)
    ? (config.refetchInterval as Store<number>)
    : createStore(typeof config.refetchInterval === 'number' ? config.refetchInterval : 0);

  // null = not explicitly configured -> the $queryDefaults layer (then built-ins) applies
  let strategyConst: ConcurrencyStrategy | null = null;
  let laneKeyConst: ((params: Params) => string) | null = null;
  let retryTimesConst = 0;
  let staleAfterConst: number | null = null;
  let timeoutConst: number | null = null;
  let debounceConst = 0;
  let fallbackRef: ((ctx: { error: Error; params: Params }) => Result) | null = null;
  let retryRef: {
    delay: ResolvedRetry<Error>['delay'];
    filter: ResolvedRetry<Error>['filter'];
    suppress: boolean;
  } | null = null;
  let cacheRef: (ResolvedCache<Params> & { prefix: string }) | null = null;
  const dedupeKey = (mapped: unknown): string | null => {
    try {
      return cacheRef?.dedupe ? cacheRef.key(mapped as Params) : null;
    } catch {
      return null; // Match lookup failure semantics: execute without sharing.
    }
  };
  let validateRef: ((result: unknown, params: Params) => string[] | null) | null = null;
  let barrierRef = config.barrier ?? null;

  const swrOf = () => !!cacheRef && cacheRef.swr;
  // effective config: inline Store ?? explicit constant ?? $queryDefaults ?? built-in
  const stratOf = (v: ConcurrencyStrategy | null, defs: QueryDefaults): ConcurrencyStrategy =>
    v ?? strategyConst ?? defs.concurrency ?? 'TAKE_LATEST';
  const timesOf = (v: number | null, defs: QueryDefaults): number =>
    v ?? (retryRef ? retryTimesConst : (defs.retry ?? 0));
  const staleOf = (v: number | null, defs: QueryDefaults): number =>
    v ?? staleAfterConst ?? defs.staleAfter ?? Infinity;
  const timeoutOf = (v: number | null, defs: QueryDefaults): number => v ?? timeoutConst ?? defs.timeout ?? 0;
  const debounceOf = (v: number | null): number => v ?? debounceConst;
  // retry behavior for runs relying on `$queryDefaults.retry` (no explicit retry config)
  const DEFAULT_RETRY = { delay: () => 0, filter: () => true, suppress: true };
  const retryOf = (defs: QueryDefaults) => retryRef ?? ((defs.retry ?? 0) > 0 ? DEFAULT_RETRY : null);
  // concurrency lanes: runs whose (public) params map to the same key compete with each
  // other; runs in different lanes are independent. No key -> one lane ('') = old behavior.
  const laneOf = (params: Params): string => {
    if (!laneKeyConst) return '';
    // a throwing user key must not kill the propagation — degrade to the single lane
    try {
      return laneKeyConst(params);
    } catch {
      return '';
    }
  };
  // An explicit cancel/reset invalidates every earlier run, even after a new
  // request has claimed the same lane. QUEUE and TAKE_EVERY only ignore supersession.
  type RunState = {
    cancelledThrough: number;
    laneIds: ReadonlyMap<string, number>;
    strat: ConcurrencyStrategy | null;
    defs: QueryDefaults;
  };
  type RunIdentity = Pick<Run<Params>, 'runId' | 'params'>;
  const currentIn = (s: RunState, run: RunIdentity) => {
    if (run.runId <= s.cancelledThrough) return false;
    const strategy = stratOf(s.strat, s.defs);
    return (
      strategy === 'TAKE_EVERY' || strategy === 'QUEUE' || s.laneIds.get(laneOf(run.params)) === run.runId
    );
  };
  const staleReason = (s: RunState, run: RunIdentity): AbortReason =>
    run.runId <= s.cancelledThrough ? 'cancelled' : 'superseded';
  const staleAbort = (s: RunState, run: RunIdentity & Invocation) => ({
    callers: run.callers,
    params: run.params,
    reason: staleReason(s, run),
  });

  // ---- public units ----
  const start = createEvent<Params>(evName('start'));
  const refresh = createEvent<Params>(evName('refresh'));
  const prefetch = createEvent<Params>(evName('prefetch'));
  const reset = createEvent<void>(evName('reset'));
  const cancel = createEvent<void>(evName('cancel'));

  const resolvePlaceholder = (prev: Mapped | null): Mapped | null => {
    const p = config.placeholderData;
    if (p == null) return null;
    return typeof p === 'function' ? (p as (prev: Mapped | null) => Mapped | null)(prev) : p;
  };
  const initialData = config.initialData ?? resolvePlaceholder(null);

  const $enabled = config.enabled ?? createStore(true, nm('$enabled'));
  const $data = createStore<Mapped | null>(initialData ?? null, ser('$data'));
  const $isPlaceholderData = createStore(
    config.placeholderData != null && config.initialData == null,
    ser('$isPlaceholderData'),
  );
  const $error = createStore<Error | null>(null, ser('$error'));
  const $status = createStore<QueryStatus>('initial', ser('$status'));
  const $stale = createStore(false, ser('$stale'));
  // the user's codec deals in Params; the empty store is ours to handle, so it never
  // reaches their callbacks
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
  });

  const aborted = createEvent<{ params: Params; reason: AbortReason }>(evName('aborted'));
  const discarded = createEvent<Invocation & { params: Params; reason: AbortReason }>(evName('discarded'));
  // farfetched-compatible `finished.skip`: the `enabled` gate prevented execution.
  const skipped = createEvent<{ params: Params }>(evName('finished.skip'));
  const finishedDone = createEvent<{ params: Params; result: Mapped }>(evName('finished.done'));
  const finishedFail = createEvent<{ params: Params; error: Error }>(evName('finished.fail'));
  const finishedFinally = createEvent<{ params: Params; status: 'done' | 'fail' }>(
    evName('finished.finally'),
  );

  // ---- internal units ----
  const $runId = createStore(0, ign('$runId'));
  // lane -> last tagged runId; currency checks compare against their own lane only.
  // Always replaced immutably, so the shared initial Map is never written to.
  const $laneIds = createStore<ReadonlyMap<string, number>>(new Map(), ign('$laneIds'));
  const $cancelledThrough = createStore(0, ign('$cancelledThrough'));
  const runState = {
    cancelledThrough: $cancelledThrough,
    laneIds: $laneIds,
    strat: $strategySrc,
    defs: $queryDefaults,
  };
  // count of runs currently in a retry pause; $retrying derives from it, so one run's
  // pause ending (or a debounce sleep, which has its own effect) can't clear another's
  const $retryWaits = createStore(0, ign('$retryWaits'));
  const $retrying = $retryWaits.map((n) => n > 0);

  const sleep = ({ ms, payload }: { ms: number; payload: unknown }) =>
    new Promise((res) => setTimeout(() => res(payload), ms));
  const debounceSleepFx = createEffect<{ ms: number; payload: unknown }, unknown>({
    name: evName('debounceSleepFx'),
    handler: sleep,
  });
  const retrySleepFx = createEffect<{ ms: number; payload: unknown }, unknown>({
    name: evName('retrySleepFx'),
    handler: sleep,
  });

  // ---- per-scope run registry (in-flight controllers + dedupe keys) ----
  // A mutable container held in a store — NOT in the closure — so that every scope (and
  // the scope-less world) lazily creates its OWN container via the reducer below. This is
  // what keeps cancel / TAKE_LATEST in one fork from aborting another fork's in-flight
  // runs, and dedupe from coalescing requests across scopes (parallel SSR requests).
  // Container mutation (add/delete) deliberately bypasses store updates: runs only need
  // scope-correct identity, not reactivity.
  interface RunRegistry {
    /** lane -> in-flight AbortControllers of that lane */
    controllers: Map<string, Set<AbortController>>;
    inflightKeys: Map<string, Run<Params>>;
  }
  const $runRegistry = createStore<RunRegistry | null>(null, ign('$runRegistry'));
  const ensureRegistry = createEvent(evName('ensureRegistry'));
  $runRegistry.on(ensureRegistry, (reg) => reg ?? { controllers: new Map(), inflightKeys: new Map() });

  // Both phases occupy a lane. Cancelling its controllers frees it immediately,
  // even when an effect ignores abort or a barrier never opens.
  const laneIsBusy = (reg: RunRegistry | null, params: Params): boolean =>
    !!reg?.controllers.get(laneOf(params))?.size;
  const occupy = (reg: RunRegistry | null, params: Params) => {
    const lane = laneOf(params);
    const controller = new AbortController();
    const active = reg?.controllers.get(lane) ?? new Set<AbortController>();
    reg?.controllers.set(lane, active);
    active.add(controller);
    const release = () => {
      active.delete(controller);
      if (!active.size && reg?.controllers.get(lane) === active) reg.controllers.delete(lane);
    };
    return { controller, release };
  };

  // abort in-flight runs of one lane (TAKE_LATEST supersede) or of all lanes (null:
  // cancel / reset) — always only within the acting scope's registry. The WHY rides on
  // the signal itself: handlers (and the errors their fetch throws) see
  // `signal.reason` as an AbortError whose message is the AbortReason.
  const abortError = (reason: AbortReason | 'timeout') => new DOMException(reason, 'AbortError');
  const abortSet = (reason: AbortReason) => (set?: Set<AbortController>) => {
    set?.forEach((c) => c.abort(abortError(reason)));
    set?.clear();
  };
  const abortInFlightFx = attach({
    name: evName('abortInFlightFx'),
    source: $runRegistry,
    effect(reg: RunRegistry | null, { lane, reason }: { lane: string | null; reason: AbortReason }) {
      if (!reg) return;
      // fillOnAbort: a superseded run keeps executing so its response can still land
      // in the cache (its settle is detached from $data by the currency check anyway);
      // explicit cancel/reset always aborts for real
      if (reason === 'superseded' && cacheRef?.fillOnAbort) return;
      const abort = abortSet(reason);
      if (lane == null) {
        reg.inflightKeys.clear();
        reg.controllers.forEach(abort);
      } else abort(reg.controllers.get(lane));
    },
  });

  // `reg` is non-null on every engine path (ensureRegistry fires on `requested`, and
  // effects read their attached source only after that pure update applies); the guards
  // only cover direct `__.runFx` escape-hatch calls, which skip run tracking.
  const runFx = attach({
    name: ns ? `${ns}.runFx` : undefined,
    source: $runRegistry,
    effect: async (reg, run: Run<Params>) => {
      const { params, mapped, timeoutMs } = run;
      const { controller, release } = occupy(reg, params);
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const exec = callEffect(mapped, controller.signal);
        if (!timeoutMs || timeoutMs <= 0) {
          return { ...run, result: await exec };
        }
        // race the request against a deadline; on timeout, abort it (abortable
        // effects actually stop) and reject — the normal fail/retry path handles it
        const timedOut = new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            controller.abort(abortError('timeout'));
            reject(new RequestError(`Request timed out after ${timeoutMs}ms`, { reason: 'timeout' }));
          }, timeoutMs);
        });
        const result = (await Promise.race([exec, timedOut])) as Result;
        return { ...run, result };
      } finally {
        if (timer) clearTimeout(timer);
        release();
      }
    },
  }) as unknown as Effect<Run<Params>, ExecDone<Params, Result>, Error>;

  // ---- barrier gate ----
  // A run waits on the barrier (e.g. a token refresh) BEFORE hitting the effect. The
  // wait lives in its own effect — not inside runFx — so that when the barrier opens we
  // re-check currency in the graph (fork-correct $runId) and drop a superseded/cancelled
  // run WITHOUT performing its request. Runs with no barrier attached skip this hop.
  const toRunFx = createEvent<Run<Params>>(evName('toRunFx'));
  // occupies the run's lane while waiting, so TAKE_FIRST sees barrier-gated runs as busy
  const barrierWaitFx = attach({
    name: evName('barrierWaitFx'),
    source: $runRegistry,
    effect: async (reg, run: Run<Params>) => {
      const { controller, release } = occupy(reg, run.params);
      try {
        // called synchronously, still inside this effect's scope context, so the
        // wait (and its release) belong to the scope that started the run
        if (barrierRef) await barrierRef.__.waitFx(controller.signal);
      } finally {
        release();
      }
      return run;
    },
  });
  // ---- QUEUE strategy: per-lane serialization ----
  // A QUEUE run dispatches only when its lane is free; otherwise it waits in a
  // per-lane FIFO. One run per propagation means the pure counters below are
  // race-free: a second start always reads the first one's updated count.
  const dispatch = createEvent<Run<Params>>(evName('dispatch'));
  /** settled or dropped dispatched run — frees its lane */
  const releaseLane = createEvent<Run<Params>>(evName('releaseLane'));
  // Invalidation already released old lanes. A late settle must not dequeue
  // a replacement request's successor while the replacement is still running.
  const laneFreed = sample({
    clock: releaseLane,
    source: $cancelledThrough,
    filter: (through, run) => run.runId > through,
    fn: (_, run) => run,
  });
  const $laneActive = createStore<ReadonlyMap<string, number>>(new Map(), ign('$laneActive'));
  const $laneQueue = createStore<ReadonlyMap<string, Array<Run<Params>>>>(new Map(), ign('$laneQueue'));
  const isQueue = (strat: ConcurrencyStrategy | null, defs: QueryDefaults) =>
    stratOf(strat, defs) === 'QUEUE';
  const activeOf = (map: ReadonlyMap<string, number>, lane: string) => map.get(lane) ?? 0;

  const queueGate = { active: $laneActive, strat: $strategySrc, defs: $queryDefaults };
  sample({
    clock: toRunFx,
    source: queueGate,
    filter: ({ active, strat, defs }, run) =>
      !isQueue(strat, defs) || activeOf(active, laneOf(run.params)) === 0,
    fn: (_s, run) => run,
    target: dispatch,
  });
  const enqueued = sample({
    clock: toRunFx,
    source: queueGate,
    filter: ({ active, strat, defs }, run) =>
      isQueue(strat, defs) && activeOf(active, laneOf(run.params)) > 0,
    fn: (_s, run) => run,
  });
  $laneQueue.on(enqueued, (map, run) => {
    const lane = laneOf(run.params);
    return new Map(map).set(lane, [...(map.get(lane) ?? []), run]);
  });

  // accounting (QUEUE lanes only): +1 on dispatch, -1 when the run settles or is dropped
  const dispatchCounted = sample({
    clock: dispatch,
    source: { strat: $strategySrc, defs: $queryDefaults },
    filter: ({ strat, defs }) => isQueue(strat, defs),
    fn: (_s, run) => run,
  });
  $laneActive
    .on(dispatchCounted, (map, run) => {
      const lane = laneOf(run.params);
      return new Map(map).set(lane, activeOf(map, lane) + 1);
    })
    .on(laneFreed, (map, run) => {
      const lane = laneOf(run.params);
      const n = map.get(lane);
      if (n == null) return map; // non-QUEUE runs were never counted
      const next = new Map(map);
      if (n <= 1) next.delete(lane);
      else next.set(lane, n - 1);
      return next;
    });

  // a freed lane pulls the next queued run (`<= 1`: the decrement above may apply
  // before or after this read within the same propagation — both mean "freeing")
  const dequeued = sample({
    clock: laneFreed,
    source: { queue: $laneQueue, active: $laneActive },
    filter: ({ queue, active }, run) => {
      const lane = laneOf(run.params);
      return (queue.get(lane)?.length ?? 0) > 0 && activeOf(active, lane) <= 1;
    },
    fn: ({ queue }, run) => (queue.get(laneOf(run.params)) ?? [])[0],
  });
  $laneQueue.on(dequeued, (map, run) => {
    const lane = laneOf(run.params);
    const rest = (map.get(lane) ?? []).slice(1);
    const next = new Map(map);
    if (rest.length === 0) next.delete(lane);
    else next.set(lane, rest);
    return next;
  });
  sample({ clock: dequeued, target: dispatch });

  // no barrier attached -> straight to the effect
  sample({ clock: dispatch, filter: () => !barrierRef, target: runFx });
  // barrier attached -> wait for it to open
  sample({ clock: dispatch, filter: () => !!barrierRef, target: barrierWaitFx });
  // lane bookkeeping for dispatched runs
  sample({ clock: runFx.finally, fn: ({ params }) => params, target: releaseLane });
  // barrier opened: only the still-current run proceeds; a superseded/cancelled one is
  // dropped here, so it never reaches the network
  sample({
    clock: barrierWaitFx.doneData,
    source: runState,
    filter: currentIn,
    fn: (_s, run) => run,
    target: runFx,
  });
  sample({
    clock: barrierWaitFx.doneData,
    source: runState,
    filter: (s, run) => !currentIn(s, run),
    fn: staleAbort,
    target: discarded,
  });
  sample({
    clock: barrierWaitFx.doneData,
    source: runState,
    filter: (s, run) => !currentIn(s, run),
    fn: (_s, run) => run,
    target: releaseLane,
  });

  const requested = createEvent<
    Invocation & { params: Params; mapped: unknown; fresh: boolean; broken?: unknown }
  >(evName('requested'));
  // lazily create this scope's run registry before anything can need it: effects read
  // their attached source at effect priority, after this pure update has applied
  sample({ clock: requested, target: ensureRegistry });
  // The startAsync handler binds exactly its next synchronous start in this
  // scope. Consume the binding before any mapping, cache read or user effect.
  const registerCaller = createEvent<Caller>(evName('registerCaller'));
  const $nextCaller = createStore<Caller | null>(null, ign('$nextCaller'))
    .on(registerCaller, (_, caller) => caller)
    .reset(requested);
  // mapParams is applied HERE, with the source store sampled fork-correctly. A throwing
  // mapParams must not kill the propagation: the run is converted into a final failure
  // (routed below) instead of silently never starting.
  const mapOfSafe = (params: Params, src: unknown, fresh: boolean) => {
    try {
      return { params, mapped: mapOf(params, src), fresh, broken: null as unknown };
    } catch (error) {
      return { params, mapped: null as unknown, fresh, broken: error ?? new Error('mapParams failed') };
    }
  };
  sample({
    clock: start,
    source: { src: $mapSrc, caller: $nextCaller },
    fn: ({ src, caller }, params) => ({
      ...mapOfSafe(params, src, false),
      callers: caller ? [caller] : undefined,
    }),
    target: requested,
  });
  sample({
    clock: refresh,
    source: $mapSrc,
    fn: (src, params) => mapOfSafe(params, src, true),
    target: requested,
  });

  // enabled gate (runs whose mapParams threw never reach it — they fail below)
  const allowed = sample({
    clock: requested,
    source: $enabled,
    filter: (enabled, r) => enabled && r.broken == null,
    fn: (_e, r) => r,
  });
  // blocked by the gate: `finished.skip` keeps its farfetched-compatible `{ params }`
  // payload; only `aborted` carries the reason
  const disabledBlock = sample({
    clock: requested,
    source: $enabled,
    filter: (enabled, r) => !enabled && r.broken == null,
    fn: (_e, r) => r,
  });
  sample({ clock: disabledBlock, fn: ({ params }) => ({ params }), target: skipped });
  sample({
    clock: disabledBlock,
    fn: ({ params, callers }) => ({ callers, params, reason: 'disabled' as const }),
    target: discarded,
  });

  // concurrency gate (TAKE_FIRST drops while its lane is busy) — strategy sourced;
  // "busy" covers waiting on the barrier and executing the effect
  const proceed = createEvent<Invocation & { params: Params; mapped: unknown; fresh: boolean }>(
    evName('proceed'),
  );
  sample({
    clock: allowed,
    source: { reg: $runRegistry, strat: $strategySrc, defs: $queryDefaults },
    filter: ({ reg, strat, defs }, r) =>
      !(stratOf(strat, defs) === 'TAKE_FIRST' && laneIsBusy(reg, r.params)),
    fn: (_s, r) => r,
    target: proceed,
  });
  sample({
    clock: allowed,
    source: { reg: $runRegistry, strat: $strategySrc, defs: $queryDefaults },
    filter: ({ reg, strat, defs }, r) => stratOf(strat, defs) === 'TAKE_FIRST' && laneIsBusy(reg, r.params),
    fn: (_s, r) => ({ callers: r.callers, params: r.params, reason: 'take-first-busy' as const }),
    target: discarded,
  });

  // cache lookup / exec branch — presence via cacheRef, staleAfter sourced
  const toExec = createEvent<Invocation & { params: Params; mapped: unknown; swr?: boolean }>(
    evName('toExec'),
  );
  const cacheHit = createEvent<Invocation & { params: Params; result: Result }>(evName('cacheHit'));
  // current-run success, before validation (carries runId for the retry path)
  const rawDone = createEvent<ExecDone<Params, Result>>(evName('rawDone'));
  // validated success — drives $data, cache write, finished.done
  const acceptedDone = createEvent<Invocation & { params: Params; mapped: unknown; result: Result }>(
    evName('acceptedDone'),
  );
  // SWR: a stale cache entry served immediately while a background refetch runs
  const staleServe = createEvent<{ params: Params; result: Result }>(evName('staleServe'));
  // fallback: a FINAL failure recovered into data (bypasses the cache write — the
  // fallback value is not server truth)
  const recovered = createEvent<Invocation & { params: Params; result: Result }>(evName('recovered'));

  // Invalid cache candidates are misses. Only a foreground request reports
  // validation failures through the public query lifecycle.
  const validForCache = (result: unknown, params: Params) => {
    try {
      return !validateRef || validateRef(result, params) === null;
    } catch {
      return false;
    }
  };

  // Allocate on first use, including prefetch and forced refresh. A mutable
  // adapter in a store's initial state would be shared by all forks.
  const $privateCache = createStore<CacheAdapter | null>(null, ign('$privateCache')).on(
    [proceed, prefetch],
    (local) => local ?? (cacheRef && !cacheRef.adapter ? inMemoryCache() : null),
  );
  const $cacheSource = combine({ override: $queryCache, local: $privateCache });
  type CacheSource = { override: CacheAdapter | null; local: CacheAdapter | null };
  const storageOf = (source: CacheSource) => source.override ?? cacheRef?.adapter ?? source.local;
  const cacheKeyOf = (cfg: NonNullable<typeof cacheRef>, mapped: unknown) =>
    cfg.prefix + cfg.key(mapped as Params);

  const lookup = async (
    request: Invocation & {
      params: Params;
      mapped: unknown;
      staleAfter: number;
      cacheSource: CacheSource;
    },
  ) => {
    const { params, mapped, staleAfter, cacheSource, callers } = request;
    const cfg = cacheRef;
    const storage = storageOf(cacheSource);
    if (!cfg || !storage) return { params, mapped, cacheSource, callers, entry: null, fresh: false };
    const key = cacheKeyOf(cfg, mapped);
    const entry = await storage.get(key);
    if (entry) rememberKey(storage, key);
    // A caller-supplied adapter (including a fork override) may contain
    // restored data. Only the private adapter has exclusively validated writes.
    const trusted = storage === cacheSource.local;
    const hit = entry && (trusted || validForCache(entry.value, params)) ? entry : null;
    return {
      params,
      mapped,
      cacheSource,
      callers,
      entry: hit,
      fresh: hit !== null && Date.now() - hit.storedAt < staleAfter,
    };
  };
  const lookupFx = createEffect({
    name: evName('lookupFx'),
    handler: (request: Parameters<typeof lookup>[0] & { through: number }) => lookup(request),
  });
  sample({
    clock: proceed,
    filter: (r) => !cacheRef || r.fresh,
    fn: (r) => ({ callers: r.callers, params: r.params, mapped: r.mapped }),
    target: toExec,
  });
  sample({
    clock: proceed,
    source: {
      stale: $staleAfterSrc,
      cacheSource: $cacheSource,
      defs: $queryDefaults,
      through: $cancelledThrough,
    },
    filter: (_s, r) => !!cacheRef && !r.fresh,
    fn: ({ stale, cacheSource, defs, through }, r) => ({
      through,
      callers: r.callers,
      params: r.params,
      mapped: r.mapped,
      staleAfter: staleOf(stale, defs),
      cacheSource,
    }),
    target: lookupFx,
  });
  // The cache read precedes tagging. An invalidated read must never enqueue
  // a new barrier wait after the caller cancelled. A read failure is a miss.
  const lookedUp = sample({
    clock: lookupFx.finally,
    source: $cancelledThrough,
    filter: (through, { params }) => params.through === through,
    fn: (_, outcome) =>
      outcome.status === 'done' ? outcome.result : { ...outcome.params, entry: null, fresh: false },
  });
  sample({
    clock: lookupFx.finally,
    source: $cancelledThrough,
    filter: (through, { params }) => params.through !== through,
    fn: (_, { params }) => ({ callers: params.callers, params: params.params, reason: 'cancelled' as const }),
    target: discarded,
  });
  sample({
    clock: lookedUp,
    filter: ({ fresh }) => fresh,
    fn: ({ entry, params, callers }) => ({ callers, params, result: (entry as { value: Result }).value }),
    target: cacheHit,
  });
  // SWR: stale entry present -> serve it now AND revalidate in the background
  sample({
    clock: lookedUp,
    filter: ({ fresh, entry }) => !fresh && entry != null && swrOf(),
    fn: ({ entry, params }) => ({ params, result: (entry as { value: Result }).value }),
    target: staleServe,
  });
  sample({
    clock: lookedUp,
    filter: ({ fresh, entry }) => !fresh && entry != null && swrOf(),
    fn: ({ params, mapped, callers }) => ({ callers, params, mapped, swr: true }),
    target: toExec,
  });
  // miss, or stale without SWR -> just execute
  sample({
    clock: lookedUp,
    filter: ({ fresh, entry }) => !fresh && !(entry != null && swrOf()),
    fn: ({ params, mapped, callers }) => ({ callers, params, mapped }),
    target: toExec,
  });
  const setFx = createEffect({
    name: evName('setFx'),
    handler: (p: { params: Params; mapped: unknown; result: Result; cacheSource: CacheSource }) => {
      const storage = storageOf(p.cacheSource);
      if (!cacheRef || !storage) return;
      const key = cacheKeyOf(cacheRef, p.mapped);
      rememberKey(storage, key);
      return storage.set(key, p.result, Date.now());
    },
  });
  sample({
    clock: acceptedDone,
    source: $cacheSource,
    filter: () => !!cacheRef,
    fn: (cacheSource, p) => ({ ...p, cacheSource }),
    target: setFx,
  });

  // prefetch: warm the cache without touching $data/$status (cache-only; skips if fresh)
  const prefetchLookupFx = createEffect({ name: evName('prefetchLookupFx'), handler: lookup });
  const prefetchRunFx = createEffect<
    { params: Params; mapped: unknown; cacheSource: CacheSource },
    { params: Params; mapped: unknown; result: Result; cacheSource: CacheSource },
    Error
  >({
    name: evName('prefetchRunFx'),
    handler: async ({ params, mapped, cacheSource }) => {
      // Prefetch bypasses dispatch. Bind the effect before waiting to retain this fork.
      const invoke = barrierRef ? scopeBind(effectFx, { safe: true }) : effectFx;
      if (barrierRef) await barrierRef.__.waitFx();
      return { params, mapped, cacheSource, result: await callEffect(mapped, NEVER_ABORTED, invoke) };
    },
  });
  sample({
    clock: prefetch,
    source: { src: $mapSrc, stale: $staleAfterSrc, cacheSource: $cacheSource, defs: $queryDefaults },
    filter: () => !!cacheRef,
    fn: ({ src, stale, cacheSource, defs }, params) => ({
      params,
      mapped: mapOf(params, src),
      staleAfter: staleOf(stale, defs),
      cacheSource,
    }),
    target: prefetchLookupFx,
  });
  sample({
    clock: prefetchLookupFx.doneData,
    filter: ({ fresh }) => !fresh,
    fn: ({ params, mapped, cacheSource }) => ({ params, mapped, cacheSource }),
    target: prefetchRunFx,
  });
  // same as the main path: an unreadable entry is unknown, not fresh
  sample({
    clock: prefetchLookupFx.fail,
    fn: ({ params: req }) => ({ params: req.params, mapped: req.mapped, cacheSource: req.cacheSource }),
    target: prefetchRunFx,
  });
  sample({
    clock: prefetchRunFx.doneData,
    filter: ({ result, params }) => validForCache(result, params),
    target: setFx,
  });

  const purgeRequested = createEvent<void>(evName('purge'));
  const purgeFx = createEffect({
    name: evName('purgeFx'),
    handler: (source: CacheSource) => {
      const storage = storageOf(source);
      if (!cacheRef || !storage) return;
      return storage === source.local ? storage.purge() : purgeNamespace(storage, cacheRef.prefix);
    },
  });
  sample({ clock: purgeRequested, source: $cacheSource, target: purgeFx });

  // Reserve the execution before the barrier, including for a plain start.
  // Only an explicit dedupe hit appends another caller to the same group.
  const dedupe = sample({
    clock: toExec,
    source: { ...runState, reg: $runRegistry },
    fn: (s, request) => {
      const key = dedupeKey(request.mapped);
      const owner = key == null ? undefined : s.reg?.inflightKeys.get(key);
      const group = owner && currentIn(s, owner) ? owner.callers : undefined;
      return { request, group, key };
    },
  });
  const joinFx = createEffect({
    name: evName('joinFx'),
    handler: ({ request, group }: { request: Invocation; group?: Caller[] }) => {
      if (request.callers) group?.push(...request.callers);
    },
  });
  sample({ clock: dedupe, filter: ({ group }) => !!group, target: joinFx });
  const toRun = sample({
    clock: dedupe,
    filter: ({ group }) => !group,
    fn: ({ request, key }) => ({ ...request, key }),
    name: evName('toRun'),
  });

  // tag with a fresh runId (attempts start at 0), then execute the real effect
  const tagged = sample({
    clock: toRun,
    source: { id: $runId, timeout: $timeoutSrc, defs: $queryDefaults },
    fn: ({ id, timeout, defs }, r): Run<Params> & { key: string | null } => ({
      runId: id + 1,
      key: r.key,
      callers: r.callers ?? (r.key == null ? undefined : []),
      params: r.params,
      mapped: r.mapped,
      timeoutMs: timeoutOf(timeout, defs),
      attempts: 0,
      swr: r.swr ?? false,
    }),
  });
  const reserveFx = attach({
    name: evName('reserveFx'),
    source: $runRegistry,
    effect: (reg, run: Run<Params> & { key: string | null }) => {
      const { key, callers } = run;
      if (!reg || key == null || !callers) return;
      const owners = reg.inflightKeys;
      owners.set(key, run);
      // Release on any terminal outcome. Stale completions cannot evict a
      // newer owner of the same key.
      callers.push(() => {
        if (owners.get(key) === run) owners.delete(key);
      });
    },
  });
  sample({ clock: tagged, filter: ({ key }) => key != null, target: reserveFx });
  $runId.on(tagged, (_id, t) => t.runId);
  $laneIds.on(tagged, (map, t) => new Map(map).set(laneOf(t.params), t.runId));
  // TAKE_LATEST: abort the superseded in-flight request OF THIS LANE before the new one starts
  sample({
    clock: tagged,
    source: { strat: $strategySrc, defs: $queryDefaults },
    filter: ({ strat, defs }) => stratOf(strat, defs) === 'TAKE_LATEST',
    fn: (_s, t) => ({ lane: laneOf(t.params), reason: 'superseded' as const }),
    target: abortInFlightFx,
  });
  // debounce: hold the tagged run in debounceSleepFx; the shared wake-up sample below
  // re-checks lane currency, so a newer run started during the wait drops this one BEFORE
  // the network (a true debounce under TAKE_LATEST). No debounce -> straight to the effect.
  sample({
    clock: tagged,
    source: $debounceSrc,
    filter: (d) => debounceOf(d) <= 0,
    fn: (_d, t) => t,
    target: toRunFx,
  });
  sample({
    clock: tagged,
    source: $debounceSrc,
    filter: (d) => debounceOf(d) > 0,
    fn: (d, t): { ms: number; payload: unknown } => ({ ms: debounceOf(d), payload: t }),
    target: debounceSleepFx,
  });

  // `?? null` because effector treats an `undefined` update as "skip" — which is why a VOID
  // query keeps `$params === null` forever, indistinguishable from "never ran". Anything
  // asking "has this query run?" must therefore read `$status !== 'initial'`, and anything
  // replaying the stored params must send `params ?? undefined` (a plain `start()` passes
  // `undefined`, and `null` is a DIFFERENT cache key).
  $params
    .on(tagged, (_p, t) => t.params ?? null)
    .on(cacheHit, (_p, h) => h.params ?? null)
    .on(staleServe, (_p, h) => h.params ?? null);

  // ---- result acceptance (concurrency) ----
  sample({
    clock: runFx.done,
    source: runState,
    filter: (s, { result }) => currentIn(s, result),
    fn: (_s, { result }) => result,
    target: rawDone,
  });
  sample({
    clock: runFx.done,
    source: runState,
    filter: (s, { result }) => !currentIn(s, result),
    fn: (s, { result }) => staleAbort(s, result),
    target: discarded,
  });
  // fillOnAbort: a superseded run that was allowed to finish still warms the cache
  // (validation permitting) — only its connection to $data/status was severed
  sample({
    clock: runFx.done,
    source: { ...runState, cacheSource: $cacheSource },
    filter: (s, { result }) => {
      if (!cacheRef?.fillOnAbort || currentIn(s, result) || result.runId <= s.cancelledThrough) return false;
      try {
        return validateRef ? validateRef(result.result, result.params) === null : true;
      } catch {
        return false;
      }
    },
    fn: ({ cacheSource }, { result }) => ({
      params: result.params,
      mapped: result.mapped,
      result: result.result,
      cacheSource,
    }),
    target: setFx,
  });

  // ---- failure / retry ----
  const scheduleRetry = createEvent<Run<Params> & { error: Error }>(evName('scheduleRetry'));
  const finalFail = createEvent<Invocation & { params: Params; error: Error }>(evName('finalFail'));
  const silentFail = createEvent<Invocation & { params: Params; error: Error }>(evName('silentFail'));
  const intermediateFail = createEvent<{ params: Params; error: Error }>(evName('intermediateFail'));
  // unified failure stream: transport failures + validation failures
  const failed = createEvent<Run<Params> & { error: Error }>(evName('failed'));

  // validation gate: a current-run success must pass the contract / validate fn,
  // otherwise it becomes a (retryable) ValidationError failure. Run the check ONCE
  // per result and carry its messages (null = ok), so the contract/schema isn't
  // re-evaluated across the two branches (and the error-message build).
  const checked = sample({
    clock: rawDone,
    fn: (r) => {
      // a throwing contract/validate is a validation failure, not a dead propagation
      let errors: string[] | null = null;
      if (validateRef) {
        try {
          errors = validateRef(r.result, r.params);
        } catch (e) {
          errors = [e instanceof globalThis.Error ? e.message : String(e)];
        }
      }
      return { ...r, errors };
    },
  });
  sample({
    clock: checked,
    filter: ({ errors }) => errors === null,
    fn: ({ params, mapped, result, callers }) => ({ callers, params, mapped, result }),
    target: acceptedDone,
  });
  sample({
    clock: checked,
    filter: ({ errors }) => errors !== null,
    fn: ({ result, errors, ...run }) => ({
      ...run,
      error: new ValidationError(errors ?? [], result) as unknown as Error,
    }),
    target: failed,
  });
  // transport failures into the same stream
  sample({
    clock: runFx.fail,
    fn: ({ params, error }) => ({ ...params, error }),
    target: failed,
  });

  // a run whose mapParams threw fails immediately (it never started executing)
  sample({
    clock: requested,
    filter: (r) => r.broken != null,
    fn: (r) => ({ callers: r.callers, params: r.params, error: r.broken as Error }),
    target: finalFail,
  });

  const failSource = { ...runState, timesSrc: $retryTimesSrc };
  // ONE atomic verdict per failure, split by filters below (deciding retry/final/stale
  // against a single snapshot avoids same-propagation races between the branches).
  // Attempts ride in the failure payload itself — per-run, never shared state.
  const failVerdict = sample({
    clock: failed,
    source: failSource,
    fn: (s, f) => {
      const current = currentIn(s, f);
      const policy = retryOf(s.defs);
      const retry =
        current &&
        policy &&
        f.attempts < timesOf(s.timesSrc, s.defs) &&
        policy.filter({ error: f.error, attempt: f.attempts + 1 });
      let kind = retry
        ? ('retry' as const)
        : current
          ? fallbackRef
            ? ('recover' as const)
            : f.swr && cacheRef?.swrSilent
              ? ('swrFail' as const) // silent SWR: keep serving stale, no $error/$status
              : ('final' as const)
          : ('stale' as const);
      // the fallback value is computed HERE, once, under a guard: a throwing fallback
      // demotes the verdict to a plain final failure with the ORIGINAL request error
      let recoveredValue: Result | null = null;
      if (kind === 'recover') {
        try {
          recoveredValue = fallbackRef!({ error: f.error, params: f.params });
        } catch {
          kind = 'final' as const;
        }
      }
      return {
        f,
        kind,
        reason: staleReason(s, f),
        recoveredValue,
        // mapError applied ONCE at construction; consumers use the payload as-is
        finalError: kind === 'final' || kind === 'swrFail' ? mapErrorSafe(f.error, f.params) : null,
      };
    },
  });
  sample({
    clock: failVerdict,
    filter: ({ kind }) => kind === 'retry',
    fn: ({ f }) => f,
    target: scheduleRetry,
  });
  sample({
    clock: failVerdict,
    filter: ({ kind }) => kind === 'final',
    fn: ({ f, finalError }) => ({ callers: f.callers, params: f.params, error: finalError as Error }),
    target: finalFail,
  });
  // silent SWR revalidation failure: the stale data stays on screen ($error/$status
  // untouched), but finished.fail still fires — observers and startAsync learn the truth
  sample({
    clock: failVerdict,
    filter: ({ kind }) => kind === 'swrFail',
    fn: ({ f, finalError }) => ({ callers: f.callers, params: f.params, error: finalError as Error }),
    target: silentFail,
  });
  // fallback recovers the final failure into data (aborts/skips never reach this stream)
  sample({
    clock: failVerdict,
    filter: ({ kind }) => kind === 'recover',
    fn: ({ f, recoveredValue }) => ({
      callers: f.callers,
      params: f.params,
      result: recoveredValue as Result,
    }),
    target: recovered,
  });
  sample({
    clock: failVerdict,
    filter: ({ kind }) => kind === 'stale',
    fn: ({ f, reason }) => ({ callers: f.callers, params: f.params, reason }),
    target: discarded,
  });

  // retry: wait, then re-run the same runId with attempts+1 (unless superseded meanwhile)
  $retryWaits.on(scheduleRetry, (n) => n + 1).on(retrySleepFx.finally, (n) => Math.max(0, n - 1));
  sample({
    clock: scheduleRetry,
    source: $queryDefaults,
    fn: (defs, s): { ms: number; payload: unknown } => ({
      // 1-based attempt number for the delay fn, from THIS run's own counter
      ms: (retryOf(defs)?.delay ?? (() => 0))(s.attempts + 1),
      payload: {
        callers: s.callers,
        runId: s.runId,
        params: s.params,
        mapped: s.mapped,
        timeoutMs: s.timeoutMs,
        attempts: s.attempts + 1,
        swr: s.swr,
      } as Run<Params>,
    }),
    target: retrySleepFx,
  });
  const sleepWake = merge([debounceSleepFx.doneData, retrySleepFx.doneData]);
  sample({
    clock: sleepWake,
    source: runState,
    filter: (s, payload) => currentIn(s, payload as Run<Params>),
    fn: (_s, payload) => payload as Run<Params>,
    target: toRunFx,
  });
  // a sleeping run (debounce wait / retry pause) that lost currency is DROPPED here —
  // emit aborted so observers (and startAsync deferreds) learn about it instead of
  // waiting forever
  sample({
    clock: sleepWake,
    source: runState,
    filter: (s, payload) => !currentIn(s, payload as Run<Params>),
    fn: (s, payload) => staleAbort(s, payload as Run<Params>),
    target: discarded,
  });

  // surface intermediate (retried) failures only when suppression is off
  sample({
    clock: scheduleRetry,
    filter: () => !!retryRef && retryRef.suppress === false,
    fn: ({ params, error }) => ({ params, error: mapErrorSafe(error, params) }),
    target: intermediateFail,
  });

  // ---- invalidation ----
  const invalidate = merge([reset, cancel]);
  $runId.on(invalidate, (id) => id + 1);
  sample({ clock: invalidate, source: $runId, target: $cancelledThrough });
  $laneIds.reset(invalidate);
  $retryWaits.reset(invalidate);
  sample({
    clock: invalidate,
    fn: () => ({ lane: null, reason: 'cancelled' as const }),
    target: abortInFlightFx,
  });
  // flush queued (never-started) QUEUE runs: each reports aborted('cancelled') so
  // observers and startAsync deferreds don't wait forever. `flushRuns` is a derived
  // event, so the store clear below is ordered by data dependency, not registration.
  const flushRuns = sample({
    clock: invalidate,
    source: $laneQueue,
    fn: (map) => Array.from(map.values()).flat(),
  });
  $laneQueue.on(flushRuns, () => new Map());
  $laneActive.reset(invalidate);
  const flushQueueFx = createEffect({
    name: evName('flushQueueFx'),
    handler: (runs: Array<Run<Params>>) => {
      // imperative event calls inside a handler are scope-bound (effector 23)
      for (const run of runs) discarded({ callers: run.callers, params: run.params, reason: 'cancelled' });
    },
  });
  sample({ clock: flushRuns, filter: (runs) => runs.length > 0, target: flushQueueFx });

  // ---- mapped-data stage ----
  // mapData runs ONCE per settle, under a guard: a throwing user mapper becomes a final
  // failure instead of a dead propagation, and $data / finished.done share the SAME
  // mapped object (they used to call mapData independently, losing identity equality).
  const mapDataSafe = (
    clock: Event<Invocation & { params: Params; result: Result }>,
  ): Event<Invocation & { params: Params; result: Mapped }> => {
    const outcome = sample({
      clock,
      fn: ({ params, result, callers }) => {
        try {
          return {
            callers,
            params,
            ok: true as const,
            value: mapData({ result, params }),
            error: null as unknown,
          };
        } catch (error) {
          return { callers, params, ok: false as const, value: null as never, error };
        }
      },
    });
    sample({
      clock: outcome,
      filter: (o) => !o.ok,
      fn: (o) => ({ callers: o.callers, params: o.params, error: o.error as Error }),
      target: finalFail,
    });
    return sample({
      clock: outcome,
      filter: (o) => o.ok,
      fn: (o) => ({ callers: o.callers, params: o.params, result: o.value as Mapped }),
    });
  };
  const dataAccepted = mapDataSafe(acceptedDone);
  const dataRecovered = mapDataSafe(recovered);
  const dataCacheHit = mapDataSafe(cacheHit);
  const dataStale = mapDataSafe(staleServe);

  // ---- state stores ----
  $status
    .on(dataStale, () => 'done' as const)
    .on(tagged, () => 'pending' as const)
    .on(dataAccepted, () => 'done' as const)
    .on(dataRecovered, () => 'done' as const)
    .on(dataCacheHit, () => 'done' as const)
    .on(finalFail, () => 'fail' as const)
    .reset(reset);
  // cancel leaves "pending" — restore the LAST SETTLED status (reatom-style), not a
  // guess from `data != null`: cancelling a refetch that followed a failure with stale
  // data must stay 'fail', not flip to 'done'. Only when actually in-flight: cancelling
  // an already-settled query is a no-op.
  const $lastSettled = createStore<QueryStatus>('initial', ser('$lastSettled'))
    .on([dataAccepted, dataRecovered, dataCacheHit, dataStale], () => 'done' as const)
    .on(finalFail, () => 'fail' as const)
    .reset(reset);
  sample({
    clock: cancel,
    source: { last: $lastSettled, status: $status },
    filter: ({ status }) => status === 'pending',
    fn: ({ last }): QueryStatus => last,
    target: $status,
  });

  const commitData = (prev: Mapped | null, value: Mapped): Mapped =>
    config.structuralSharing ? (replaceEqualDeep(prev, value) as Mapped) : value;

  // imperative writes (setQueryData): a value via setData, or a prev->next updater
  // via updateData. updateData applies the function in the reducer so `prev` is read
  // scope-correctly (no getState) in whatever scope the event fires.
  const setData = createEvent<Mapped | null>(evName('setData'));
  const updateData = createEvent<(prev: Mapped | null) => Mapped | null>(evName('updateData'));

  $data
    .on([dataAccepted, dataRecovered, dataCacheHit, dataStale], (prev, { result }) =>
      commitData(prev, result),
    )
    .on(setData, (_prev, value) => value)
    .on(updateData, (prev, fn) => fn(prev))
    .reset(reset);

  $error
    // finalFail / intermediateFail already carry the mapped error (mapped once, at construction)
    .on([finalFail, intermediateFail], (_e, { error }) => error)
    .reset([tagged, dataAccepted, dataRecovered, dataCacheHit, reset]);

  $stale
    .on(dataStale, () => true)
    .on([dataAccepted, dataRecovered, dataCacheHit], () => false)
    .reset(reset);

  $isPlaceholderData.on([dataAccepted, dataRecovered, dataCacheHit, dataStale], () => false).reset(reset);

  // Track the *current* run explicitly: a cancel/reset clears it immediately,
  // even if a non-abortable effect's promise is still resolving in the background.
  const $inflight = createStore(false, ign('$inflight'))
    .on(tagged, () => true)
    .on([dataAccepted, dataRecovered, finalFail, dataCacheHit], () => false)
    .on(invalidate, () => false);
  const $pending = combine($inflight, $retrying, (p, r) => p || r);

  // farfetched-compatible status flags — derived, so they need no sids to transfer
  const $succeeded = $status.map((s) => s === 'done');
  const $failed = $status.map((s) => s === 'fail');
  const $settled = $status.map((s) => s === 'done' || s === 'fail');

  // first load vs background refetch: a placeholder is not real data, initialData is
  const $isInitialLoading = combine(
    $pending,
    $data,
    $isPlaceholderData,
    (pending, data, placeholder) => pending && (data === null || placeholder),
  );
  const $isRefetching = combine($pending, $isInitialLoading, (p, initial) => p && !initial);

  // the whole state as ONE discriminated union — matching on `status` narrows
  // `data`/`error` (see QueryState); a plain combine over the granular stores
  const $state = combine(
    {
      status: $status,
      data: $data,
      error: $error,
      pending: $pending,
      stale: $stale,
      isPlaceholderData: $isPlaceholderData,
      isInitialLoading: $isInitialLoading,
      isRefetching: $isRefetching,
      enabled: $enabled,
      params: $params,
    },
    (s) => s as QueryState<Params, Mapped, Error>,
  );

  // ---- finished / lifecycle wiring ----
  // the mapped events carry the SAME object instance that landed in $data
  const succeeded = merge([dataAccepted, dataRecovered, dataCacheHit]);
  const rejected = merge([finalFail, silentFail]);
  sample({ clock: succeeded, fn: ({ params, result }) => ({ params, result }), target: finishedDone });
  sample({ clock: rejected, fn: ({ params, error }) => ({ params, error }), target: finishedFail });
  sample({ clock: discarded, fn: ({ params, reason }) => ({ params, reason }), target: aborted });
  sample({
    clock: finishedDone,
    fn: ({ params }) => ({ params, status: 'done' as const }),
    target: finishedFinally,
  });
  sample({
    clock: finishedFail,
    fn: ({ params }) => ({ params, status: 'fail' as const }),
    target: finishedFinally,
  });

  // ---- polling (refetchInterval) ----
  setupPolling<Params>({
    finishedDone,
    finishedFail,
    refresh,
    reset,
    $intervalMs,
    $enabled,
    $params,
    $status,
    nm,
    evName,
  });

  // ---- introspection (devtools / logger) ----
  const { inspectStart, inspectRun, inspectCacheHit, inspectCacheMiss, inspectCacheError, inspectRetry } =
    setupIntrospection<Params, Error>({
      requested,
      runFx,
      cacheHit,
      lookupDone: lookupFx.doneData,
      lookupFail: lookupFx.fail,
      scheduleRetry,
      evName,
    });

  // ---- imperative start (startAsync) ----
  // eslint-disable-next-line effector/enforce-effect-naming-convention -- public API name
  const startAsync = createEffect<Params, Mapped>({
    name: evName('startAsync'),
    handler: (params) =>
      new Promise<Mapped>((resolve, reject) => {
        registerCaller((ok, value) => (ok ? resolve(value as Mapped) : reject(value)));
        start(params);
      }),
  });

  const settleAsyncFx = createEffect({
    name: evName('settleAsyncFx'),
    handler: ({ callers, ok, value }: Invocation & { ok: boolean; value: unknown }) => {
      for (const settle of callers?.splice(0) ?? []) settle(ok, value);
    },
  });
  const wireSettle = <P extends Invocation>(clock: Event<P>, ok: boolean, value: (p: P) => unknown) => {
    sample({
      clock,
      filter: (p) => !!p.callers?.length,
      fn: (p) => ({ callers: p.callers, ok, value: value(p) }),
      target: settleAsyncFx,
    });
  };
  wireSettle(succeeded, true, (p) => p.result);
  wireSettle(rejected, false, (p) => p.error);
  wireSettle(discarded, false, (p) => new Error(`startAsync: run discarded (${p.reason})`));

  const refetch = refresh;

  return {
    start: start as EventCallable<Params>,
    startAsync,
    $state,
    refresh: refresh as EventCallable<Params>,
    refetch: refetch as EventCallable<Params>,
    prefetch: prefetch as EventCallable<Params>,
    reset,
    cancel,

    $data,
    $error,
    $status,
    $pending,
    $succeeded,
    $failed,
    $finished: $settled,
    $isInitialLoading,
    $isRefetching,
    $stale,
    $isPlaceholderData,
    $enabled,
    $params,

    finished: {
      done: finishedDone,
      fail: finishedFail,
      finally: finishedFinally,
      success: finishedDone,
      failure: finishedFail,
      skip: skipped,
    },
    aborted,

    __: {
      effect: effectFx,
      runFx,
      purgeFx: purgeRequested,
      setData,
      updateData,
      inspect: {
        start: inspectStart,
        run: inspectRun,
        done: finishedDone,
        fail: finishedFail,
        aborted,
        cacheHit: inspectCacheHit,
        cacheMiss: inspectCacheMiss,
        cacheError: inspectCacheError,
        retry: inspectRetry,
      },
      // INVARIANT: these setters mutate per-instance closure config (strategyConst /
      // retryRef / cacheRef / validateRef / timeoutConst / barrierRef) read inside pure
      // sample filter/fn stages. They are fork-safe ONLY because config is global and set
      // once (by the standalone operators / inline sugar) BEFORE any fork. Genuinely
      // per-scope/reactive config must go through the $...Src stores instead — do NOT wire
      // these constants to scoped/reactive state, or fork-correctness breaks silently.
      setStrategy: (s) => {
        strategyConst = s;
      },
      setLaneKey: (fn) => {
        laneKeyConst = fn;
      },
      setRetry: (cfg) => {
        if (!cfg) {
          retryRef = null;
          retryTimesConst = 0;
          return;
        }
        retryRef = { delay: cfg.delay, filter: cfg.filter, suppress: cfg.suppress };
        retryTimesConst = cfg.times;
      },
      setCache: (cfg) => {
        if (!cfg) {
          cacheRef = null;
          return;
        }
        cacheRef = { ...cfg, prefix: cachePrefix(config.name, cfg.namespace) };
        staleAfterConst = cfg.staleAfter;
      },
      setValidate: (fn) => {
        validateRef = fn;
      },
      setTimeout: (ms) => {
        timeoutConst = ms;
      },
      setDebounce: (ms) => {
        debounceConst = ms;
      },
      setFallback: (fn) => {
        fallbackRef = fn as ((ctx: { error: Error; params: Params }) => Result) | null;
      },
      setBarrier: (b) => {
        barrierRef = b;
      },
    },

    '@@unitShape': () => ({
      state: $state,
      data: $data,
      error: $error,
      status: $status,
      pending: $pending,
      isInitialLoading: $isInitialLoading,
      isRefetching: $isRefetching,
      stale: $stale,
      enabled: $enabled,
      params: $params,
      isPlaceholderData: $isPlaceholderData,
      start: start as EventCallable<Params>,
      startAsync,
      refetch: refetch as EventCallable<Params>,
      refresh: refresh as EventCallable<Params>,
      reset,
      cancel,
    }),

    '@@trigger': makeTrigger(finishedDone, evName('asTrigger')),
  };
}
