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
  setStoreName,
  type Effect,
  type Event,
  type EventCallable,
  type Store,
} from 'effector';

import type {
  AbortReason,
  Caller,
  ReadSnapshot,
  Registration,
  RunOutcome,
  RunStarted,
  RunSettled,
  QueryState,
  CacheAdapter,
  ConcurrencyStrategy,
  CreateQueryConfig,
  CreateQueryHandlerConfig,
  Query,
  ResolvedCache,
  ResolvedRetry,
  SourcedConfig,
} from './types';
import { ValidationError } from './validation';
import {
  confirmedWrites,
  JsonResponseError,
  provideAbortSignal,
  RequestError,
  takeAbortSignal,
} from './request';
import { $queryCache, inMemoryCache } from './cache';
import { $queryDefaults, type QueryDefaults } from './defaults';
import { createLayers } from './engine/layers';
import { replaceEqualDeep, stableStringify } from './utils';
import { makeTrigger } from './trigger';
import { cachePrefix, purgeNamespace, rememberKey } from './engine/cache';
import { admit, complete, type Slot } from './engine/scheduler';
import { lifecycle, paramsStore, storeOptions } from './engine/snapshot';
import { setupPolling } from './engine/polling';
import { setupIntrospection } from './engine/introspection';

/** A never-aborted signal for runs that are not cancellable by design (prefetch). */
const NEVER_ABORTED = new AbortController().signal;

/** Fallback namespace id for queries without a `name` or an effect sid. */
let queryCounter = 0;

// A scheduled run owns one caller group, also used to join an active run
// from Suspense. Direct __.runFx calls need no group.
type Invocation = { callers?: Caller[]; runId?: number };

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
  confirmedWrite: boolean;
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
  runtimeOnly = false,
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
  const { nm, evName, ign, ser } = storeOptions(ns, runtimeOnly ? undefined : storeId);

  // ---- config: reactive sourced stores (fork-correct) + constant closures ----
  const $strategySrc: Store<ConcurrencyStrategy | null> =
    sourced.strategy ?? createStore<ConcurrencyStrategy | null>(null);
  const $retryTimesSrc: Store<number | null> = sourced.retryTimes ?? createStore<number | null>(null);
  const $staleAfterSrc: Store<number | null> = sourced.staleAfter ?? createStore<number | null>(null);
  const $timeoutSrc: Store<number | null> = sourced.timeout ?? createStore<number | null>(null);
  const $debounceSrc: Store<number | null> = sourced.debounce ?? createStore<number | null>(null);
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
  // Every accepted call counts, even without a promise callback. Suspense
  // listeners can also join callers[] without starting a separate request.
  type Scheduled = Run<Params> &
    Slot & { callers: Caller[]; participants: RunStarted<Params>[]; fetching?: boolean };
  type Active = readonly Scheduled[];
  const currentIn = (s: { active: Active }, run: Run<Params>) =>
    s.active.some((item) => item.runId === run.runId);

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
  const $base = createStore<Mapped | null>(initialData ?? null, ser('$data'));
  const $isPlaceholderData = createStore(
    config.placeholderData != null && config.initialData == null,
    ser('$isPlaceholderData'),
  );
  const $latest = createStore<{ params: Params | null } | null>(null, ign('$latest')).reset(reset);

  const aborted = createEvent<{ params: Params; reason: AbortReason }>(evName('aborted'));
  type Discard = Invocation &
    RunStarted<Params> & { reason: AbortReason; participants?: RunStarted<Params>[] };
  const discarded = createEvent<Discard>(evName('discarded'));
  // farfetched-compatible `finished.skip`: the `enabled` gate prevented execution.
  const skipped = createEvent<{ params: Params }>(evName('finished.skip'));
  // ---- internal units ----
  const $runId = createStore(0, ign('$runId'));
  const $activeRuns = createStore<Active>([], ign('$activeRuns'));
  const updateRun = (active: Active, run: Run<Params>, patch: Partial<Scheduled>) =>
    active.map((item) => (item.runId === run.runId ? { ...item, ...patch } : item));
  const $inFlight = $activeRuns.map((runs) =>
    runs.reduce((total, run) => total + run.participants.length, 0),
  );
  const $pending = $inFlight.map((count) => count > 0);
  const $fetching = $activeRuns.map((runs) => runs.some((run) => run.fetching));
  const $cancelledThrough = createStore(0, ign('$cancelledThrough'));
  const runState = { active: $activeRuns, cancelledThrough: $cancelledThrough, defs: $queryDefaults };

  // Mutable handles are scoped separately from the immutable admission list.
  // A run has only one active phase at a time.
  type RunRegistry = Map<number, { controller: AbortController; transport: boolean }>;
  const $runRegistry = createStore<RunRegistry | null>(null, ign('$runRegistry'));
  const occupy = (reg: RunRegistry | null, runId: number, transport = false) => {
    const controller = new AbortController();
    reg?.set(runId, { controller, transport });
    return { controller, release: () => reg?.delete(runId) };
  };

  const abortError = (reason: AbortReason | 'timeout') => new DOMException(reason, 'AbortError');
  const discardFx = attach({
    name: evName('discardFx'),
    source: $runRegistry,
    effect(reg, { runs, reason }: { runs: Active; reason: AbortReason }) {
      // Cancel also reaches detached fillOnAbort requests. Supersession only
      // lets a transport already in flight finish, never a timer or waiter.
      if (reason === 'cancelled' && reg) {
        const handles = [...reg.values()];
        reg.clear();
        for (const { controller } of handles) controller.abort(abortError(reason));
      }
      for (const run of runs) {
        const handle = reg?.get(run.runId);
        if (reason === 'superseded' && !(handle?.transport && cacheRef?.fillOnAbort)) {
          handle?.controller.abort(abortError(reason));
        }
        discarded({ ...run, reason });
      }
    },
  });
  const sleepFx = attach({
    name: evName('sleepFx'),
    source: $runRegistry,
    effect: async (reg, { ms, run }: { ms: number; run: Run<Params> }) => {
      const { controller, release } = occupy(reg, run.runId);
      try {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(finish, ms);
          function finish() {
            clearTimeout(timer);
            controller.signal.removeEventListener('abort', finish);
            resolve();
          }
          controller.signal.addEventListener('abort', finish);
        });
        return run;
      } finally {
        release();
      }
    },
  });

  // `reg` is non-null on every engine path (`requested` initializes it, and
  // effects read their attached source only after that pure update applies); the guards
  // only cover direct `__.runFx` escape-hatch calls, which skip run tracking.
  const runFx = attach({
    name: ns ? `${ns}.runFx` : undefined,
    source: $runRegistry,
    effect: async (reg, run: Run<Params>) => {
      const { mapped, timeoutMs } = run;
      const { controller, release } = occupy(reg, run.runId, true);
      const done = (result: Result) => ({
        ...run,
        result,
        confirmedWrite: confirmedWrites.has(controller.signal),
      });
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const exec = callEffect(mapped, controller.signal);
        if (!timeoutMs || timeoutMs <= 0) {
          return done(await exec);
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
        return done(result);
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
  const dispatch = createEvent<Run<Params>>(evName('dispatch'));
  const barrierWaitFx = attach({
    name: evName('barrierWaitFx'),
    source: $runRegistry,
    effect: async (reg, run: Run<Params>) => {
      const { controller, release } = occupy(reg, run.runId);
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
  sample({ clock: dispatch, filter: () => !barrierRef, target: runFx });
  sample({ clock: dispatch, filter: () => !!barrierRef, target: barrierWaitFx });
  sample({
    clock: barrierWaitFx.doneData,
    source: runState,
    filter: currentIn,
    fn: (_s, run) => run,
    target: runFx,
  });

  const requested = createEvent<
    Invocation & RunStarted<Params> & { mapped: unknown; fresh: boolean; broken?: unknown; lane?: symbol }
  >(evName('requested'));
  // lazily create this scope's run registry before anything can need it: effects read
  // their attached source at effect priority, after this pure update has applied
  $runRegistry.on(requested, (reg) => reg ?? new Map());
  // startAsync and Suspense bind exactly their next synchronous start in this
  // scope. Consume the binding before any mapping, cache read or user effect.
  const registerCaller = createEvent<Registration>(evName('registerCaller'));
  const $nextCaller = createStore<Registration | null>(null, ign('$nextCaller'))
    .on(registerCaller, (_, caller) => caller)
    .reset(requested);
  // Allocate before mapping and admission, including starts that never reach
  // the scheduler. Retries bypass this step and keep the original identity.
  // One Effector clock can target the same operation more than once.
  // Drain those inputs individually before the next batched sample.
  type Input = { params: Params; fresh: boolean };
  const $inputs = createStore<Input[]>([], ign('$inputs'))
    .on(start, (list, params) => [...list, { params, fresh: false }])
    .on(refresh, (list, params) => [...list, { params, fresh: true }])
    .on(requested, (list) => list.slice(1));
  const started = createEvent<RunStarted<Params>>(evName('started'));
  $runId.on(started, (_, run) => run.runId);
  sample({
    clock: started,
    source: { src: $mapSrc, caller: $nextCaller, inputs: $inputs },
    fn: ({ src, caller, inputs: [{ fresh }] }, run) => {
      const input = { ...run, fresh, ...(!fresh && caller) };
      try {
        return { ...input, mapped: mapOf(run.params, src) };
      } catch (error) {
        return { ...input, mapped: null, broken: error ?? new Error('mapParams failed') };
      }
    },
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
    fn: (run) => ({ ...run, reason: 'disabled' as const }),
    target: discarded,
  });

  // Decide ownership before a cache adapter or any other async work can
  // reorder requests. Retry attempts bypass admission and reuse the same id.
  const admission = sample({
    clock: allowed,
    source: {
      active: $activeRuns,
      strat: $strategySrc,
      timeout: $timeoutSrc,
      defs: $queryDefaults,
    },
    fn: ({ active, strat, timeout, defs }, r) => {
      const key = dedupeKey(r.mapped);
      return admit<Scheduled>(
        active,
        {
          runId: r.runId,
          // A Suspense sibling must not supersede another key or a manual run.
          lane: r.lane ?? laneOf(r.params),
          key,
          queued: false,
          skipLookup: r.fresh,
          callers: r.callers ?? [],
          participants: [{ params: r.params, runId: r.runId }],
          params: r.params,
          mapped: r.mapped,
          timeoutMs: timeoutOf(timeout, defs),
          attempts: 0,
          swr: false,
        },
        stratOf(strat, defs),
      );
    },
  });
  const joinFx = createEffect({
    name: evName('joinFx'),
    handler: ({ owner, run }: { owner: Scheduled; run: Scheduled }) => {
      owner.callers.push(...run.callers);
    },
  });
  sample({ clock: admission, filter: (a) => a.kind === 'join', target: joinFx });
  $activeRuns.on(joinFx, (active, { owner, run }) =>
    updateRun(active, owner, { participants: [...owner.participants, ...run.participants] }),
  );
  sample({
    clock: admission,
    filter: ({ kind }) => kind === 'busy',
    fn: ({ run }) => ({ ...run, reason: 'take-first-busy' as const }),
    target: discarded,
  });
  const accepted = sample({ clock: admission, filter: (a) => a.kind === 'accept', name: evName('toRun') });
  $activeRuns.on(accepted, (_, a) => a.active);
  const tagged = accepted.map(({ run }) => run);
  sample({
    clock: accepted,
    filter: ({ replaced }) => replaced.length > 0,
    fn: ({ replaced }) => ({ runs: replaced, reason: 'superseded' as const }),
    target: discardFx,
  });
  const proceed = createEvent<Scheduled>(evName('proceed'));
  sample({ clock: tagged, filter: (run) => !run.queued, target: proceed });
  const toExec = createEvent<Scheduled>(evName('toExec'));
  const cacheHit = createEvent<
    Invocation & { params: Params; mapped: unknown; result: Result; storedAt: number }
  >(evName('cacheHit'));
  // current-run success, before validation (carries runId for the retry path)
  const rawDone = createEvent<ExecDone<Params, Result>>(evName('rawDone'));
  // validated success — drives $data, cache write, finished.done
  const acceptedDone = createEvent<Invocation & { params: Params; mapped: unknown; result: Result }>(
    evName('acceptedDone'),
  );
  // SWR: a stale cache entry served immediately while a background refetch runs
  const staleServe = createEvent<{ params: Params; mapped: unknown; result: Result }>(evName('staleServe'));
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

  type Lookup = { params: Params; mapped: unknown; staleAfter: number; cacheSource: CacheSource };
  const lookup = async ({ params, mapped, staleAfter, cacheSource }: Lookup) => {
    const cfg = cacheRef;
    const storage = storageOf(cacheSource);
    if (!cfg || !storage) return { params, mapped, cacheSource, entry: null, fresh: false };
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
      entry: hit,
      fresh: hit !== null && Date.now() - hit.storedAt < staleAfter,
    };
  };
  const lookupFx = createEffect({
    name: evName('lookupFx'),
    handler: (request: Lookup & { run: Scheduled }) => lookup(request),
  });
  sample({ clock: proceed, filter: (r) => !cacheRef || r.skipLookup, target: toExec });
  sample({
    clock: proceed,
    source: { stale: $staleAfterSrc, cacheSource: $cacheSource, defs: $queryDefaults },
    filter: (_s, r) => !!cacheRef && !r.skipLookup,
    fn: ({ stale, cacheSource, defs }, run) => ({
      run,
      params: run.params,
      mapped: run.mapped,
      staleAfter: staleOf(stale, defs),
      cacheSource,
    }),
    target: lookupFx,
  });
  // An unreadable cache entry is a miss only while its run still owns the lane.
  const lookedUp = sample({
    clock: lookupFx.finally,
    source: runState,
    filter: (s, outcome) => currentIn(s, outcome.params.run),
    fn: (_, outcome) => {
      const result = outcome.status === 'done' ? outcome.result : null;
      return {
        run: outcome.params.run,
        entry: result?.entry,
        fresh: !!result?.fresh,
        swr: !!result?.entry && !result.fresh && swrOf(),
      };
    },
  });
  sample({
    clock: lookedUp,
    filter: ({ fresh }) => fresh,
    fn: ({ run, entry }) => ({ ...run, result: entry!.value as Result, storedAt: entry!.storedAt }),
    target: cacheHit,
  });
  sample({
    clock: lookedUp,
    filter: ({ swr }) => swr,
    fn: ({ run, entry }) => ({ params: run.params, mapped: run.mapped, result: entry!.value as Result }),
    target: staleServe,
  });
  sample({
    clock: lookedUp,
    filter: ({ fresh }) => !fresh,
    fn: ({ run, swr }) => ({ ...run, swr }),
    target: toExec,
  });

  // Once a miss is known, a forced refresh can join the same transport.
  $activeRuns.on(toExec, (active, run) =>
    run.key == null || run.skipLookup ? active : updateRun(active, run, { skipLookup: true }),
  );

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

  sample({
    clock: toExec,
    source: $debounceSrc,
    filter: (d) => debounceOf(d) <= 0,
    fn: (_, run) => run,
    target: dispatch,
  });
  sample({
    clock: toExec,
    source: $debounceSrc,
    filter: (d) => debounceOf(d) > 0,
    fn: (d, run) => ({ ms: debounceOf(d), run }),
    target: sleepFx,
  });

  // `?? null` because effector treats an `undefined` update as "skip" — which is why a VOID
  // query keeps `$params === null` forever, indistinguishable from "never ran". Anything
  // asking "has this query run?" must therefore read `$status !== 'initial'`, and anything
  // replaying the stored params must send `params ?? undefined` (a plain `start()` passes
  // `undefined`, and `null` is a DIFFERENT cache key).
  $latest.on(tagged, (_, { params }) => ({ params: params ?? null }));

  // ---- result acceptance (concurrency) ----
  sample({
    clock: runFx.done,
    source: runState,
    filter: (s, { result }) => currentIn(s, result),
    fn: (_s, { result }) => result,
    target: rawDone,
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
  const finalFail = createEvent<Invocation & { params: Params; mapped: unknown; error: Error }>(
    evName('finalFail'),
  );
  // unified failure stream: transport failures + validation failures
  const failed = createEvent<Run<Params> & { error: Error; confirmedWrite?: boolean }>(evName('failed'));

  // validation gate: a current-run success must pass the contract / validate fn,
  // otherwise it becomes a ValidationError. Run the check ONCE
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
    fn: ({ params, mapped, result, callers, runId }) => ({ runId, callers, params, mapped, result }),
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

  // Server barrier deadlines are terminal. Never send or replay a blocked write.
  sample({
    clock: barrierWaitFx.fail,
    source: runState,
    filter: (s, { params }) => currentIn(s, params),
    fn: (_, { params: run, error }) => ({ ...run, error: mapErrorSafe(error as Error, run.params) }),
    target: finalFail,
  });

  // a run whose mapParams threw fails immediately (it never started executing)
  sample({
    clock: requested,
    filter: (r) => r.broken != null,
    fn: (r) => ({ ...r, error: r.broken as Error }),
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
      if (!currentIn(s, f)) return {};
      const policy = retryOf(s.defs);
      // A write may already have taken effect when its response fails
      // decoding or validation. Guard every policy before calling its filter.
      if (
        policy &&
        !(f.error instanceof JsonResponseError) &&
        !f.confirmedWrite &&
        f.attempts < timesOf(s.timesSrc, s.defs) &&
        policy.filter({ error: f.error, attempt: f.attempts + 1 })
      )
        return { retry: f };

      const { runId, callers, params, mapped } = f;
      if (fallbackRef) {
        try {
          const result = fallbackRef({ error: f.error, params });
          return { recovered: { runId, callers, params, mapped, result, recovered: true } };
        } catch {
          // A throwing fallback surfaces the original failure, even for silent SWR.
        }
      }
      const failure = { runId, callers, params, mapped, error: mapErrorSafe(f.error, params) };
      return !fallbackRef && f.swr && cacheRef?.swrSilent ? { silent: failure } : { final: failure };
    },
  });
  const scheduleRetry = sample({
    clock: failVerdict.filterMap((v) => v.retry),
    name: evName('scheduleRetry'),
  });
  // Only an active attempt counts as fetching. Backoff keeps the reservation,
  // while completion, cancellation and supersession remove the whole slot.
  $activeRuns
    .on(runFx, (active, run) => updateRun(active, run, { fetching: true }))
    .on(scheduleRetry, (active, run) => updateRun(active, run, { fetching: false }));
  const recovered = failVerdict.filterMap((v) => v.recovered);
  sample({ clock: failVerdict.filterMap((v) => v.final), target: finalFail });
  // Silent revalidation errors still reach observers and startAsync.
  const silentFail = failVerdict.filterMap((v) => v.silent);
  // Retry the same reserved run. Only terminal outcomes advance a queue.
  sample({
    clock: scheduleRetry,
    source: $queryDefaults,
    fn: (defs, { error: _error, ...run }) => ({
      ms: (retryOf(defs)?.delay ?? (() => 0))(run.attempts + 1),
      run: { ...run, attempts: run.attempts + 1 },
    }),
    target: sleepFx,
  });
  sample({
    clock: sleepFx.doneData,
    source: runState,
    filter: currentIn,
    fn: (_, run) => run,
    target: dispatch,
  });

  // surface intermediate (retried) failures only when suppression is off
  const intermediateFail = sample({
    clock: scheduleRetry,
    filter: () => retryRef?.suppress === false,
    fn: ({ params, error }) => ({ params, error: mapErrorSafe(error, params) }),
    name: evName('intermediateFail'),
  });

  // ---- invalidation ----
  const invalidate = merge([reset, cancel]);
  sample({ clock: invalidate, source: $runId, target: $cancelledThrough });
  const cleared = sample({ clock: invalidate, source: $activeRuns });
  $activeRuns.reset(cleared);
  sample({ clock: cleared, fn: (runs) => ({ runs, reason: 'cancelled' as const }), target: discardFx });

  // ---- mapped-data stage ----
  // mapData runs ONCE per settle, under a guard: a throwing user mapper becomes a final
  // failure instead of a dead propagation, and $data / finished.done share the SAME
  // mapped object (they used to call mapData independently, losing identity equality).
  const mapDataSafe = (
    clock: Event<Invocation & { params: Params; mapped: unknown; result: Result; storedAt?: number }>,
  ): Event<Invocation & { params: Params; mapped: unknown; result: Mapped; storedAt?: number }> => {
    const outcome = clock.map(({ result, ...run }) => {
      try {
        return { done: { ...run, result: mapData({ result, params: run.params }) } };
      } catch (error) {
        return { fail: { ...run, error: error as Error } };
      }
    });
    sample({ clock: outcome.filterMap((value) => value.fail), target: finalFail });
    return outcome.filterMap((value) => value.done);
  };
  const dataAccepted = mapDataSafe(acceptedDone);
  const dataRecovered = mapDataSafe(recovered);
  const dataCacheHit = mapDataSafe(cacheHit);
  const dataStale = mapDataSafe(staleServe);

  // ---- state stores ----
  const snapshots = [dataAccepted, dataRecovered, dataCacheHit, dataStale];
  const { $status, $error, $stable, $active } = lifecycle<Error, Params>(ser, {
    start: proceed,
    done: snapshots,
    fail: finalFail,
    intermediate: intermediateFail,
    clear: [reset],
    stop: invalidate,
  });

  // Keep the existing success snapshot sid. A failure can coexist with
  // earlier data, so its public input needs a separate serialized slot.
  const owner = (_: Params | null, { params }: { params: Params }) => params ?? null;
  const $dataParams = paramsStore<Params>({ ...ser('$params'), ...nm('$dataParams') }, config.paramsSerialize)
    .on(snapshots, owner)
    .reset(reset);
  const $failedParams = paramsStore<Params>(ser('$errorParams'), config.paramsSerialize)
    .on(finalFail, owner)
    .reset([...snapshots, reset]);
  // Use the same overlay as $error, including unsuppressed retry failures.
  const $errorParams = combine($failedParams, $active, (failed, active) =>
    active ? (active.params ?? null) : failed,
  );
  // A fork restores only settled inputs. Live replay always follows start order.
  const $params = combine($latest, $stable, $dataParams, $failedParams, (latest, status, data, failed) =>
    latest ? latest.params : status === 'fail' ? failed : data,
  );
  if (ns) {
    setStoreName($params, evName('$params')!);
    setStoreName($errorParams, evName('$errorParams')!);
  }

  // Keep runtime identity separate from the public, serializable params.
  // A new source value must never relabel an earlier success or failure.
  const $snapshot = createStore<ReadSnapshot<Params>>({ generation: {} }, ign('$snapshot'))
    .on([...snapshots, finalFail], ({ generation }, { params, mapped }) => ({
      generation,
      owner: { params, mapped },
    }))
    .on(reset, () => ({ generation: {} }));

  const commitData = (prev: Mapped | null, value: Mapped): Mapped =>
    config.structuralSharing ? (replaceEqualDeep(prev, value) as Mapped) : value;

  // imperative writes (setQueryData): a value via setData, or a prev->next updater
  // via updateData. updateData applies the function in the reducer so `prev` is read
  // scope-correctly (no getState) in whatever scope the event fires.
  const setData = createEvent<Mapped | null>(evName('setData'));
  const updateData = createEvent<(prev: Mapped | null) => Mapped | null>(evName('updateData'));

  $base
    .on(snapshots, (prev, { result }) => commitData(prev, result))
    .on(setData, (_prev, value) => value)
    .on(updateData, (prev, fn) => fn(prev))
    .reset(reset);

  // The result on screen can belong to a different run than the last start.
  const $record = createStore<{ mapped: unknown } | null>(null, ign('$record'))
    .on(snapshots, (_, { mapped }) => ({ mapped }))
    .reset(reset);
  const layers = createLayers<Mapped>(
    $base,
    combine($record, $dataParams, (record, params) => (record ? record.mapped : (params ?? undefined)), {
      skipVoid: false,
    }),
    setData,
    reset,
    (mapped) => (cacheRef ? cacheRef.key(mapped as Params) : stableStringify(mapped)),
    purgeRequested,
  );
  const $data = layers.$data;
  if (ns) setStoreName($data, $base.shortName);

  // A finite TTL travels as an absolute expiry. Evaluate it once on hydration,
  // leaving live SWR transitions in charge of the flag after that.
  const $expiry = createStore<boolean | number, boolean | number>(false, {
    ...ser('$stale'),
    serialize: runtimeOnly
      ? 'ignore'
      : {
          write: (value) => value,
          read: (value) => (typeof value === 'number' && Date.now() >= value ? true : value),
        },
  })
    .on(dataStale, () => true)
    .reset([reset, dataRecovered]);
  sample({
    clock: [dataAccepted, dataCacheHit],
    source: { stale: $staleAfterSrc, defs: $queryDefaults },
    fn: ({ stale, defs }, { storedAt }) => {
      const ttl = staleOf(stale, defs);
      return cacheRef && Number.isFinite(ttl) ? (storedAt ?? Date.now()) + ttl : false;
    },
    target: $expiry,
  });
  const $stale = $expiry.map((value) => value === true);

  $isPlaceholderData.on(snapshots, () => false).reset(reset);

  // farfetched-compatible status flags — derived, so they need no sids to transfer
  const $succeeded = $status.map((s) => s === 'done');
  const $failed = $status.map((s) => s === 'fail');
  const $settled = combine($succeeded, $failed, (done, fail) => done || fail);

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
  const stateFields = {
    status: $status,
    data: $data,
    error: $error,
    pending: $pending,
    inFlight: $inFlight,
    fetching: $fetching,
    stale: $stale,
    isPlaceholderData: $isPlaceholderData,
    isInitialLoading: $isInitialLoading,
    isRefetching: $isRefetching,
    enabled: $enabled,
    params: $params,
    dataParams: $dataParams,
    errorParams: $errorParams,
  };
  const $state = combine(stateFields, (s) => s as QueryState<Params, Mapped, Error>);

  // ---- finished / lifecycle wiring ----
  // the mapped events carry the SAME object instance that landed in $data
  const succeeded = merge([dataAccepted, dataRecovered, dataCacheHit]);
  const rejected = merge([finalFail, silentFail]);
  const released = sample({
    clock: [succeeded, rejected],
    source: $activeRuns,
    filter: (_, result) => result.runId != null,
    fn: (active, result) => ({ ...complete(active, result.runId!), outcome: result }),
  });
  $activeRuns.on(released, (_, r) => r.active);
  sample({ clock: released, filter: (r) => !!r.next, fn: (r) => r.next!, target: proceed });
  const finishedDone = sample({
    clock: succeeded,
    fn: ({ params, result }) => ({ params, result }),
    name: evName('finished.done'),
  });
  const finishedFail = sample({
    clock: rejected,
    fn: ({ params, error }) => ({ params, error }),
    name: evName('finished.fail'),
  });
  sample({ clock: discarded, fn: ({ params, reason }) => ({ params, reason }), target: aborted });
  const finishedFinally = sample({
    clock: [finishedDone, finishedFail],
    fn: (outcome) => ({
      params: outcome.params,
      status: 'result' in outcome ? ('done' as const) : ('fail' as const),
    }),
    name: evName('finished.finally'),
  });

  // ---- polling (refetchInterval) ----
  if (config.refetchInterval)
    setupPolling(refresh, finishedFinally, [invalidate, tagged], {
      ms: is.store(config.refetchInterval) ? config.refetchInterval : createStore(config.refetchInterval),
      enabled: $enabled,
      params: $params,
      status: $status,
      pending: $pending,
    });

  // ---- introspection (devtools / logger) ----
  const inspect = {
    ...setupIntrospection<Params, Error>({
      requested,
      runFx,
      cacheHit,
      lookupDone: lookupFx.doneData,
      lookupFail: lookupFx.fail,
      scheduleRetry,
      evName,
    }),
    done: finishedDone,
    fail: finishedFail,
    aborted,
  };

  // ---- imperative start (startAsync) ----
  // eslint-disable-next-line effector/enforce-effect-naming-convention -- public API name
  const startAsync = createEffect<Params, Mapped>({
    name: evName('startAsync'),
    handler: (params) =>
      new Promise<Mapped>((resolve, reject) => {
        registerCaller({
          callers: [(outcome, value) => (outcome === 'done' ? resolve(value as Mapped) : reject(value))],
        });
        start(params);
      }),
  });

  // A shared execution has one legacy finished event, but every public
  // caller gets its own params and id. Suspense listeners add no extra runs.
  const settled = createEvent<RunSettled<Params, Mapped, Error>>(evName('settled'));
  type Terminal = Invocation & { params: Params } & (
      | { result: Mapped; recovered?: boolean }
      | { error: Error }
      | { reason: AbortReason }
    );
  const settleFx = createEffect({
    name: evName('settleFx'),
    handler: ({
      outcome,
      finished,
    }: {
      outcome: Terminal;
      finished?: { participants?: RunStarted<Params>[] };
    }) => {
      const { runId, params, callers } = outcome;
      if (runId == null) return;
      const notify = (kind: Parameters<Caller>[0], value: unknown) => {
        for (const callback of callers?.splice(0) ?? []) callback(kind, value);
      };
      let payload: RunOutcome<Mapped, Error>;
      if ('reason' in outcome) {
        const { reason } = outcome;
        if (callers?.length) notify('discarded', new Error(`startAsync: run discarded (${reason})`));
        payload = reason === 'disabled' ? { status: 'skipped', reason } : { status: 'aborted', reason };
      } else if ('error' in outcome) {
        notify('fail', outcome.error);
        payload = { status: 'fail', error: outcome.error };
      } else {
        notify('done', outcome.result);
        payload = { status: outcome.recovered ? 'recovered' : 'done', result: outcome.result };
      }
      for (const run of finished?.participants ?? [{ runId, params }]) settled({ ...run, ...payload });
    },
  });
  sample({ clock: released, target: settleFx });
  sample({ clock: discarded, fn: (outcome) => ({ outcome, finished: outcome }), target: settleFx });

  // Wire after admission so the previous call reaches the scheduler
  // before draining another start from the same clock.
  sample({
    clock: $inputs,
    source: $runId,
    filter: (_, list) => list.length > 0,
    fn: (id, list) => ({ params: list[0].params, runId: id + 1 }),
    target: started,
  });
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
    $inFlight,
    $fetching,
    $succeeded,
    $failed,
    $finished: $settled,
    $isInitialLoading,
    $isRefetching,
    $stale,
    $isPlaceholderData,
    $enabled,
    $params,
    $dataParams,
    $errorParams,

    effect: effectFx,
    inspect,
    started,
    settled,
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
      suspense: {
        $snapshot,
        $activeRuns,
        $mapSrc,
        mapOf,
        registerCaller,
        // Snapshots omit mapped params. A dynamic source could now be different.
        canHydrate: config.paramsSerialize !== 'ignore' && !(mapFn && mapCfg.source),
      },
      runs: { accepted: tagged, succeeded, rejected, discarded, intermediateFail },
      effect: effectFx,
      runFx,
      purgeFx: purgeRequested,
      setData,
      updateData,
      inspect,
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
      ...stateFields,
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
