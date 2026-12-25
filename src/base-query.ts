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
  ConcurrencyStrategy,
  CreateQueryConfig,
  CreateQueryHandlerConfig,
  QueryOutput,
  ExposedError,
  QueryCache,
  QueryCacheEntry,
  SourcedConfig,
} from './types';
import { AbortError } from './abort';
import { MappingError } from './mapping-error';
import { ValidationError, parseResponse, asValidationError } from './validation';
import { confirmedWrites, provideAbortSignal, RequestError, takeAbortSignal } from './request';
import { $queryCache } from './cache';
import { $queryDefaults, type QueryDefaults } from './defaults';
import { retryDelay } from './engine/retry';
import { createLayers } from './engine/layers';
import { replaceEqualDeep, stableStringify } from './utils';
import { makeTrigger } from './trigger';
import type { InvalidationPolicy } from './invalidate';
import { withConfig, type EngineConfig } from './engine/config';
import {
  writeEntry,
  namespaceOf,
  purgeNamespace,
  rememberKey,
  removeEntry,
  sameVersion,
  type CacheVersion,
} from './engine/cache';
import { admit, complete, resume, type Slot } from './engine/scheduler';
import { lifecycle, paramsStore, storeOptions } from './engine/snapshot';
import { setupPolling } from './engine/polling';
import { setupIntrospection } from './engine/introspection';

/** Private feed workers keep their runtime state out of snapshots. */
export interface WorkerOptions<P, R> {
  runtimeOnly?: boolean;
  readWindow?: (params: P) => R | undefined;
}

/** A never-aborted signal for runs that are not cancellable by design (prefetch). */
const NEVER_ABORTED = new AbortController().signal;

/** Fallback namespace id for queries without a `name` or an effect sid. */
let queryCounter = 0;

// A scheduled run owns one caller group, also used to join an active run
// from Suspense. Direct __.runFx calls need no group.
type Invocation = { callers?: Caller[]; runId?: number; cacheVersion?: CacheVersion };

interface Run<P> extends Invocation {
  runId: number;
  skipLookup?: boolean;
  params: P;
  /** Effect-level params: `mapParams(params, source)`, frozen after the initial barrier (=== params without mapping). */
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
  raw?: R;
  result: R;
}

/**
 * The engine. Contains ALL machinery (concurrency / retry / cache) always.
 *
 * Config is read fork-correctly through two layers:
 *  - reactive "sourced" stores ($strategySrc / $retryTimesSrc / $staleAfterSrc) —
 *    either the user's own Store (passed by `createQuery` for inline `Store` options)
 *    or a `createStore(null)` placeholder;
 *  - setup-time constants shared by all scopes of this operation.
 *
 * Effective value = sourced store ?? constant ?? query defaults ?? built-in.
 */
export function createBaseQuery<Params, Result, Error = unknown, Mapped = Result, MappedError = Error>(
  config:
    | CreateQueryConfig<Params, Result, Error, Mapped, Result, MappedError>
    | CreateQueryHandlerConfig<Params, Result, Error, Mapped, Result, MappedError>,
  sourced: SourcedConfig = {},
  { runtimeOnly = false, readWindow }: WorkerOptions<Params, Result> = {},
): QueryOutput<Params, Result, Error, Mapped, MappedError> {
  type PublicError = ExposedError<Error, MappedError>;
  const effectFx =
    'effect' in config ? config.effect : (createEffect(config.handler) as Effect<Params, Result, Error>);

  // The AbortSignal is staged in a synchronous side channel right before the call and
  // consumed by the createRequestFx handler on its first line — so it survives any
  // composition (attach, wrappers); plain effects simply never read it. The finally
  // clears an unconsumed slot so it can't leak into an unrelated later call.
  const callEffect = (params: unknown, signal: AbortSignal): Promise<Result> => {
    provideAbortSignal(signal);
    try {
      return effectFx(params as Params);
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
  // The graph consumes a verdict. Imperative cache and Suspense reads throw.
  const mapInput = (params: Params, src: unknown) => {
    try {
      return { mapped: mapFn ? mapFn(params, src) : params };
    } catch (cause) {
      return { mapped: null, broken: new MappingError('mapParams', cause) };
    }
  };
  const mapOf = (params: Params, src: unknown): unknown => {
    const { mapped, broken } = mapInput(params, src);
    if (broken) throw broken;
    return mapped;
  };

  const parser = config.contract && 'parse' in config.contract ? config.contract : null;
  const mapData = config.mapData ?? (({ result }) => result as unknown as Mapped);
  // Keep policy decisions raw. Map each failure once at the observation boundary
  // so stores, inspection, lifecycle events and joined callers share its identity.
  const exposeFailure = <F extends { error: Error; params: Params }>(failure: F) => {
    const { error, params, ...run } = failure;
    let exposed: Error | MappedError = error;
    try {
      if (config.mapError) {
        const value = config.mapError({ error, params });
        if (value !== undefined) exposed = value;
      }
    } catch {
      // Preserve the original failure if user code throws.
    }
    return { ...run, params, error: exposed as PublicError };
  };

  // Keep the existing public store sids independent of cache key migration.
  const storeId: string = config.name ?? (effectFx as { sid?: string | null }).sid ?? `q${++queryCounter}`;

  // devtools labelling: name the public units when a `name` (or `debug`) is given
  const ns = config.name ?? (config.debug ? 'query' : undefined);
  const { nm, evName, ign, ser } = storeOptions(ns, runtimeOnly ? undefined : storeId);

  // ---- config: reactive sourced stores (fork-correct) + setup-time constants ----
  const $strategySrc: Store<ConcurrencyStrategy | null> =
    sourced.strategy ?? createStore<ConcurrencyStrategy | null>(null);
  const $retryTimesSrc: Store<number | null> = sourced.retryTimes ?? createStore<number | null>(null);
  const $staleAfterSrc: Store<number | null> = sourced.staleAfter ?? createStore<number | null>(null);
  const $timeoutSrc: Store<number | null> = sourced.timeout ?? createStore<number | null>(null);
  const $debounceSrc: Store<number | null> = sourced.debounce ?? createStore<number | null>(null);
  const $record = createStore<{ mapped: unknown; key?: string; namespace?: symbol } | null>(
    null,
    ign('$record'),
  );
  const options: EngineConfig<Params, Result, Error> = {
    name: config.name,
    invalidate: invalidateCache,
    barrier: config.barrier,
    $record,
  };
  // The token follows a run through queueing, retries and supersession. Never
  // join or populate a different cache after purge or an adapter change.
  const storageOf = () => $queryCache.getState() ?? options.cache?.adapter;
  const cacheVersion = () => {
    const cfg = options.cache;
    if (!cfg) return;
    const storage = storageOf();
    return storage ? namespaceOf(storage, cfg.prefix).version : cfg.local?.$version.getState();
  };
  const currentCache = (request: { cacheVersion?: CacheVersion }) =>
    !!options.cache && sameVersion(request.cacheVersion, cacheVersion());
  // An omitted option shares ordinary reads only. A forced refetch after a
  // write must be able to replace a transport started before that write.
  const sharedCache = (forced: boolean) => {
    const cfg = options.cache;
    return cfg && (cfg.dedupe ?? !forced) ? cfg : null;
  };
  const dedupeKey = (mapped: unknown, forced: boolean): string | null => {
    const cfg = sharedCache(forced);
    try {
      return cfg ? cacheKeyOf(cfg, mapped) : null;
    } catch {
      return null; // Match lookup failure semantics: execute without sharing.
    }
  };
  // effective config: inline Store ?? explicit constant ?? $queryDefaults ?? built-in
  const stratOf = (v: ConcurrencyStrategy | null, defs: QueryDefaults): ConcurrencyStrategy =>
    v ?? options.strategy ?? defs.concurrency ?? 'TAKE_LATEST';
  const timesOf = (v: number | null, defs: QueryDefaults): number =>
    v ?? options.retry?.times ?? defs.retry ?? 0;
  const staleOf = (v: number | null, defs: QueryDefaults): number =>
    v ?? options.cache?.staleAfter ?? defs.staleAfter ?? Infinity;
  const timeoutOf = (v: number | null, defs: QueryDefaults): number =>
    v ?? options.timeout ?? defs.timeout ?? 0;
  const debounceOf = (v: number | null): number => v ?? options.debounce ?? 0;
  // concurrency lanes: runs whose (public) params map to the same key compete with each
  // other; runs in different lanes are independent. No key -> one lane ('') = old behavior.
  const laneOf = (params: Params): string => {
    const { laneKey } = options;
    if (!laneKey) return '';
    // a throwing user key must not kill the propagation — degrade to the single lane
    try {
      return laneKey(params);
    } catch {
      return '';
    }
  };
  // Every accepted call counts, even without a promise callback. Suspense
  // listeners can also join callers[] without starting a separate request.
  type Scheduled = Run<Params> &
    Slot & {
      callers: Caller[];
      participants: RunStarted<Params>[];
      fetching?: boolean;
      deferred?: ConcurrencyStrategy;
    };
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

  const signalReason = (reason: AbortReason | 'timeout') => new DOMException(reason, 'AbortError');
  const discardFx = attach({
    name: evName('discardFx'),
    source: $runRegistry,
    effect(reg, { runs, reason }: { runs: Active; reason: AbortReason }) {
      // Cancel also reaches detached fillOnAbort requests. Supersession only
      // lets a transport already in flight finish, never a timer or waiter.
      if (reason === 'cancelled' && reg) {
        const handles = [...reg.values()];
        reg.clear();
        for (const { controller } of handles) controller.abort(signalReason(reason));
      }
      for (const run of runs) {
        const handle = reg?.get(run.runId);
        if (reason === 'superseded' && !(handle?.transport && options.cache?.fillOnAbort)) {
          handle?.controller.abort(signalReason(reason));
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
      // A forced refetch can be admitted on the same mutation clock as an
      // edit. Take the key version at dispatch, without crossing a full purge.
      const version =
        !run.attempts && run.skipLookup && currentCache(run) ? cacheVersion() : run.cacheVersion;
      const done = (result: Result) => ({
        ...run,
        cacheVersion: version,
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
            controller.abort(signalReason('timeout'));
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

  // Standalone applyBarrier can attach after the graph is built. Read the
  // selected stores synchronously inside the calling scope's graph.
  const locked = () => !!options.barrier?.$locked.getState();
  const cacheBarrier = () => (options.barrier?.__.allowOfflineCache ? null : options.barrier);
  const cacheLocked = () => !!cacheBarrier()?.$locked.getState();
  const epoch = () => cacheBarrier()?.__.$epoch?.getState();
  const unmapped = Symbol();

  // A run can wait before lookup or again before transport (e.g. on retry).
  // Recheck both ownership and the lock after each asynchronous wake-up.
  const dispatch = createEvent<Run<Params>>(evName('dispatch'));
  const proceed = createEvent<Scheduled>(evName('proceed'));
  type Wait = { run: Scheduled; phase: 'lookup' } | { run: Run<Params>; phase: 'dispatch' };
  const barrierWaitFx = attach({
    name: evName('barrierWaitFx'),
    source: $runRegistry,
    effect: async (reg, wait: Wait) => {
      const { controller, release } = occupy(reg, wait.run.runId);
      try {
        await options.barrier?.__.waitFx(controller.signal);
      } finally {
        release();
      }
      return wait;
    },
  });
  const awake = sample({
    clock: barrierWaitFx.doneData,
    source: runState,
    filter: (s, wait) => currentIn(s, wait.run),
    fn: (_s, wait) => wait,
  });
  sample({ clock: dispatch, filter: () => !locked(), target: runFx });
  sample({
    clock: dispatch,
    filter: locked,
    fn: (run): Wait => ({ run, phase: 'dispatch' }),
    target: barrierWaitFx,
  });
  sample({
    clock: proceed,
    filter: cacheLocked,
    fn: (run): Wait => ({ run: mapFn ? { ...run, mapped: unmapped } : run, phase: 'lookup' }),
    target: barrierWaitFx,
  });
  sample({
    clock: awake.filterMap((wait) => (wait.phase === 'dispatch' ? wait.run : undefined)),
    target: dispatch,
  });
  sample({
    clock: awake.filterMap((wait) => (wait.phase === 'lookup' ? wait.run : undefined)),
    target: proceed,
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
      const mapping = mapFn && cacheLocked() ? { mapped: unmapped } : mapInput(run.params, src);
      return { ...run, fresh, ...(!fresh && caller), ...mapping };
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
      const strategy = options.parallel?.(r.params) ? 'TAKE_EVERY' : stratOf(strat, defs);
      // A mapped dedupe key cannot be compared until login. Reserve all
      // candidates in start order and resolve their lane policy on wake.
      const deferred =
        r.mapped === unmapped && sharedCache(r.fresh) && strategy !== 'QUEUE' ? strategy : undefined;
      const key = r.mapped === unmapped ? null : dedupeKey(r.mapped, r.fresh);
      return admit<Scheduled>(
        active,
        {
          runId: r.runId,
          // A Suspense sibling must not supersede another key or a manual run.
          lane: r.lane ?? laneOf(r.params),
          key,
          cacheVersion: cacheVersion(),
          deferred,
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
        deferred ? 'TAKE_EVERY' : strategy,
      );
    },
  });
  const accepted = sample({ clock: admission, filter: (a) => a.kind === 'accept', name: evName('toRun') });
  $activeRuns.on(accepted, (_, a) => a.active);
  const tagged = accepted.map(({ run }) => run);
  sample({ clock: tagged, filter: (run) => !run.queued, target: proceed });
  const prepared = sample({
    clock: proceed,
    source: { active: $activeRuns, src: $mapSrc },
    filter: (s, run) => !cacheLocked() && currentIn(s, run),
    fn: ({ active, src }, run) => {
      if (run.mapped !== unmapped) return { kind: 'ready' as const, run, active };
      const mapping = mapInput(run.params, src);
      if (mapping.broken != null)
        return {
          kind: 'error' as const,
          active,
          run: { ...run, ...mapping, error: mapping.broken as unknown as Error },
        };
      // More callers may have joined during an interrupted cache read.
      const current = active.find((item) => item.runId === run.runId)!;
      const mapped = {
        ...current,
        ...mapping,
        key: dedupeKey(mapping.mapped, current.skipLookup),
        deferred: undefined,
      };
      return resume(active, mapped, run.deferred);
    },
  });
  $activeRuns.on(prepared, (_, decision) => decision.active);
  // Reuse the async gate to check ownership after competing waiters
  // have resolved their keys. The mapping is already frozen.
  sample({
    clock: prepared,
    filter: (a) => a.kind === 'recheck',
    fn: ({ run }): Wait => ({ run, phase: 'lookup' }),
    target: barrierWaitFx,
  });

  // The key may be known on admission or only after a barrier wait.
  const decisions = merge([admission, prepared]);
  const joinFx = createEffect({
    name: evName('joinFx'),
    handler: ({ owner, run }: { owner: Scheduled; run: Scheduled }) => {
      owner.callers.push(...run.callers);
    },
  });
  sample({ clock: decisions, filter: (a) => a.kind === 'join', target: joinFx });
  $activeRuns.on(joinFx, (active, { owner, run }) =>
    updateRun(active, owner, { participants: [...owner.participants, ...run.participants] }),
  );
  sample({
    clock: decisions,
    filter: ({ kind }) => kind === 'busy',
    fn: ({ run }) => ({ ...run, reason: 'take-first-busy' as const }),
    target: discarded,
  });
  sample({
    clock: decisions.filterMap((d) => ('replaced' in d && d.replaced?.length ? d.replaced : undefined)),
    fn: (runs) => ({ runs, reason: 'superseded' as const }),
    target: discardFx,
  });
  const toExec = createEvent<Scheduled>(evName('toExec'));
  const cacheHit = createEvent<
    Invocation & { params: Params; mapped: unknown; result: Result; storedAt: number }
  >(evName('cacheHit'));
  // current-run success, before validation (carries runId for the retry path)
  const rawDone = createEvent<ExecDone<Params, Result>>(evName('rawDone'));
  // validated success — drives $data, cache write, finished.done
  const acceptedDone = createEvent<ExecDone<Params, Result>>(evName('acceptedDone'));
  // Invalid cache candidates are misses. Only a foreground request reports
  // validation failures through the public query lifecycle.
  const validationError = (result: unknown, params: Params) => {
    try {
      const messages = options.validate?.(result, params);
      return messages ? new ValidationError(messages, result) : null;
    } catch (e) {
      return asValidationError(e, result);
    }
  };
  const validForCache = (result: unknown, params: Params) => validationError(result, params) === null;

  // The fork override and explicit adapters own their entries exclusively.
  // Read the automatic store inside the scoped effect before its first await.
  const cacheKeyOf = (cfg: NonNullable<typeof options.cache>, mapped: unknown) =>
    cfg.prefix + cfg.key(mapped as Params);

  type Lookup = {
    epoch?: number;
    params: Params;
    mapped: unknown;
    staleAfter: number;
    cacheVersion?: CacheVersion;
  };
  const cacheInputs = { stale: $staleAfterSrc, defs: $queryDefaults };
  const lookup = async (
    { params, mapped, staleAfter, cacheVersion: version }: Lookup,
    signal = NEVER_ABORTED,
  ) => {
    const miss = { params, entry: null, fresh: false, key: undefined };
    const cfg = options.cache;
    const storage = storageOf();
    if (!cfg || !sameVersion(version, cacheVersion())) return miss;
    const state = storage && namespaceOf(storage, cfg.prefix);
    if (state?.pending) {
      // Re-enter the scoped graph before accessing storage. A barrier may
      // have locked, the source changed or the run been cancelled meanwhile.
      await state.pending;
      return null;
    }
    if (state?.blocked) return miss;
    const key = cacheKeyOf(cfg, mapped);
    if (state?.failedKeys?.has(key) || !sameVersion(version, cacheVersion(), key)) return miss;
    const local = storage ? null : cfg.local?.$entries.getState().get(key);
    // A purge can start during the very first get on an opaque adapter.
    if (storage) rememberKey(storage, key);
    const entry = storage ? await storage.get(key) : (local ?? null);
    if (state && !sameVersion(version, state.version, key)) return miss;
    const trusted = local && !local.restored;
    if (!entry) return miss;
    // Keep storage and explicit reads raw. Each visible hit decodes the wire
    // value, including trusted local entries that have already been validated.
    let decoded = entry.value;
    if (parser) {
      try {
        decoded = await parseResponse(parser, entry.value, signal);
      } catch {
        return miss;
      }
    }
    const hit = (trusted && !parser) || validForCache(decoded, params) ? { ...entry, decoded } : null;
    return {
      params,
      key,
      entry: hit,
      fresh: hit !== null && Date.now() - hit.storedAt < staleAfter,
    };
  };
  const lookupFx = createEffect({
    name: evName('lookupFx'),
    handler: (request: Lookup & { run: Scheduled }) => {
      if (!parser) return lookup(request);
      const { controller, release } = occupy($runRegistry.getState(), request.run.runId);
      return lookup(request, controller.signal).finally(release);
    },
  });
  // The cache barrier has admitted this run. A local window can settle
  // synchronously here, while a miss still passes through the transport gate.
  let ready = prepared.filterMap((a) => (a.kind === 'ready' ? a.run : undefined));
  if (readWindow) {
    const checked = ready.map((run) => ({ run, result: readWindow(run.params) }));
    sample({
      clock: checked.filterMap(({ run, result }) =>
        result === undefined ? undefined : { ...run, result, storedAt: Date.now() },
      ),
      target: cacheHit,
    });
    ready = checked.filterMap(({ run, result }) => (result === undefined ? run : undefined));
  }
  sample({ clock: ready, filter: (r) => !options.cache || r.skipLookup, target: toExec });
  sample({
    clock: ready,
    source: cacheInputs,
    filter: (_s, r) => !!options.cache && !r.skipLookup,
    fn: ({ stale, defs }, run) => ({
      run,
      epoch: epoch(),
      params: run.params,
      mapped: run.mapped,
      staleAfter: staleOf(stale, defs),
      cacheVersion: run.cacheVersion,
    }),
    target: lookupFx,
  });
  // An unreadable cache entry is a miss only while its run still owns the lane.
  const lookupFinished = sample({
    clock: lookupFx.finally,
    source: runState,
    filter: (s, outcome) => currentIn(s, outcome.params.run),
    fn: (_, outcome) => outcome,
  });
  const interrupted = (outcome: { params: Lookup; result?: unknown }) =>
    outcome.result === null || cacheLocked() || outcome.params.epoch !== epoch();
  sample({
    clock: lookupFinished,
    filter: interrupted,
    fn: ({ params: { run } }) => ({ ...run, mapped: unmapped }),
    target: proceed,
  });
  const lookedUp = sample({
    clock: lookupFinished,
    filter: (outcome) => !interrupted(outcome),
    fn: (outcome) => {
      const result =
        outcome.status === 'done' &&
        sameVersion(outcome.params.cacheVersion, cacheVersion(), outcome.result?.key)
          ? outcome.result
          : null;
      const { run } = outcome.params;
      const hit = { run, entry: result?.entry, fresh: !!result?.fresh };
      // Only a usable preview can make the refresh silent. A bad stale
      // transformation is a miss, never a second terminal outcome.
      if (result?.entry && !result.fresh && options.cache?.swr) {
        const { params, mapped } = run;
        try {
          const value = mapData({ result: result.entry.decoded as Result, params });
          return { ...hit, preview: { params, mapped, result: value } };
        } catch {
          // Continue with the foreground request.
        }
      }
      return { ...hit, preview: undefined };
    },
  });
  sample({
    clock: lookedUp,
    filter: ({ fresh }) => fresh,
    fn: ({ run, entry }) => ({ ...run, result: entry!.decoded as Result, storedAt: entry!.storedAt }),
    target: cacheHit,
  });
  const dataStale = lookedUp.filterMap(({ preview }) => preview);
  sample({
    clock: lookedUp,
    filter: ({ fresh }) => !fresh,
    fn: ({ run, preview }) => ({ ...run, swr: !!preview }),
    target: toExec,
  });

  // Once a miss is known, a forced refresh can join the same transport.
  $activeRuns.on(toExec, (active, run) =>
    run.key == null || run.skipLookup ? active : updateRun(active, run, { skipLookup: true }),
  );

  const writeKey = (key: string, value: Result, replace = false) => {
    const cfg = options.cache!;
    const storage = storageOf();
    const storedAt = Date.now();
    if (storage) return writeEntry(storage, cfg.prefix, key, { value, storedAt }, replace);
    cfg.local?.put({ key, value, storedAt, replace });
  };
  const removeKey = (key: string) => {
    const cfg = options.cache!;
    const storage = storageOf();
    if (storage) return removeEntry(storage, cfg.prefix, key);
    cfg.local?.remove(key);
  };
  const setFx = createEffect({
    name: evName('setFx'),
    handler: (p: { mapped: unknown; result: Result; raw?: Result; cacheVersion?: CacheVersion }) => {
      if (!options.cache) return;
      const key = cacheKeyOf(options.cache, p.mapped);
      if (sameVersion(p.cacheVersion, cacheVersion(), key))
        return writeKey(key, 'raw' in p ? (p.raw as Result) : p.result);
    },
  });
  sample({
    clock: acceptedDone,
    filter: () => !!options.cache,
    target: setFx,
  });

  // These effects never enter request admission or the visible query lifecycle.
  // Keep the units lazy for operations that never need explicit cache access.
  function createCacheAccess(): QueryCache<Params, Result> {
    type Hit = QueryCacheEntry<Result> | null;
    type Read = { request: Lookup; result: Awaited<ReturnType<typeof lookup>>; source: unknown };
    const finishReadFx = createEffect(({ request, result, source }: Read): Hit | Promise<Hit> => {
      if (
        cacheLocked() ||
        request.epoch !== epoch() ||
        !Object.is(source, $mapSrc.getState()) ||
        !sameVersion(request.cacheVersion, cacheVersion(), result?.key)
      )
        return null;
      // A pending adapter write completed. Retry inside the original scope.
      if (!result) return read(request.params);
      if (!result.entry) return null;
      return { value: result.entry.value as Result, storedAt: result.entry.storedAt, fresh: result.fresh };
    });
    async function read(params: Params): Promise<Hit> {
      if (!options.cache || cacheLocked()) return null;
      const source = $mapSrc.getState();
      const request: Lookup = {
        params,
        mapped: mapOf(params, source),
        epoch: epoch(),
        cacheVersion: cacheVersion(),
        staleAfter: staleOf($staleAfterSrc.getState(), $queryDefaults.getState()),
      };
      const finish = scopeBind(finishReadFx, { safe: true });
      return finish({ request, source, result: await lookup(request) });
    }
    const keyOf = (params: Params) => {
      if (!options.cache || cacheLocked()) throw new Error('Query cache is disabled or locked');
      return cacheKeyOf(options.cache, mapOf(params, $mapSrc.getState()));
    };
    const readFx = createEffect<Params, Hit, unknown>(read);
    const writeFx = createEffect<{ params: Params; value: Result }, void, unknown>(({ params, value }) => {
      const key = keyOf(params);
      const commit = (decoded: Result) => {
        const error = validationError(decoded, params);
        if (error) throw error;
        return writeKey(key, value, true);
      };
      if (!parser) return commit(value);
      const version = cacheVersion();
      const source = $mapSrc.getState();
      const token = epoch();
      const finish = scopeBind(
        (decoded: Result) => {
          if (
            cacheLocked() ||
            token !== epoch() ||
            !Object.is(source, $mapSrc.getState()) ||
            !sameVersion(version, cacheVersion(), key)
          )
            throw new Error('Cache write invalidated');
          return commit(decoded);
        },
        { safe: true },
      );
      return parseResponse(parser, value, NEVER_ABORTED).then(finish);
    });
    const removeFx = createEffect<Params, void, unknown>((params) => removeKey(keyOf(params)));
    return { read: readFx, write: writeFx, remove: removeFx };
  }
  let cacheAccess: QueryCache<Params, Result> | undefined;

  // prefetch: warm the cache without touching $data/$status (cache-only; skips if fresh)
  type Warm = { params: Params; cacheVersion?: CacheVersion };
  const warm = createEvent<Warm>();
  // A purge invalidates waiting prefetches. Release their barrier waits in
  // this fork immediately, even when logout keeps the barrier locked.
  const $prefetchWaiters = createStore<Set<AbortController> | null>(null, ign('$prefetchWaiters'));
  const prefetchWaitFx = createEffect<Warm, void>(async () => {
    const waiters = $prefetchWaiters.getState();
    const controller = new AbortController();
    waiters?.add(controller);
    try {
      await options.barrier?.__.waitFx(controller.signal);
    } finally {
      waiters?.delete(controller);
    }
  });
  $prefetchWaiters.on(prefetchWaitFx, (waiters) => waiters ?? new Set());
  sample({ clock: prefetch, fn: (params) => ({ params, cacheVersion: cacheVersion() }), target: warm });
  sample({ clock: prefetchWaitFx.done, fn: ({ params }) => params, target: warm });
  const currentWarm = warm.filter({ fn: currentCache });
  sample({ clock: currentWarm, filter: cacheLocked, target: prefetchWaitFx });
  const prefetchLookupFx = createEffect({
    name: evName('prefetchLookupFx'),
    handler: (req: Lookup) => lookup(req),
  });
  const prefetchRunFx = createEffect({
    name: evName('prefetchRunFx'),
    handler: async (req: Lookup) => {
      const raw = await callEffect(req.mapped, NEVER_ABORTED);
      const result = parser ? await parseResponse(parser, raw, NEVER_ABORTED) : raw;
      return { ...req, raw, result };
    },
  });
  const warmRequest = sample({
    clock: currentWarm,
    source: { src: $mapSrc, ...cacheInputs },
    filter: () => !cacheLocked(),
    fn: ({ src, stale, defs }, req) => ({
      ...req,
      ...mapInput(req.params, src),
      epoch: epoch(),
      staleAfter: staleOf(stale, defs),
    }),
  });
  sample({ clock: warmRequest, filter: (r) => !r.broken, target: prefetchLookupFx });
  sample({
    clock: prefetchLookupFx.finally,
    filter: interrupted,
    fn: ({ params }) => params,
    target: warm,
  });
  // An offline cache miss still waits for the network. After reconnect
  // check again with the current source, in case another caller filled it.
  const cold = sample({
    clock: prefetchLookupFx.finally,
    filter: (outcome) =>
      !interrupted(outcome) &&
      currentCache(outcome.params) &&
      (outcome.status === 'fail' || !outcome.result?.fresh),
    fn: ({ params }) => params,
  });
  sample({ clock: cold, filter: locked, target: prefetchWaitFx });
  sample({ clock: cold, filter: () => !locked(), target: prefetchRunFx });
  sample({
    clock: prefetchRunFx.doneData,
    filter: ({ result, params }) => validForCache(result, params),
    target: setFx,
  });

  const purgeRequested = createEvent<void>(evName('purge'));
  const purgeFx = createEffect({
    name: evName('purgeFx'),
    handler: (preserveNamespace: boolean) => {
      if (!options.cache) return;
      const storage = storageOf();
      $prefetchWaiters.getState()?.forEach((controller) => controller.abort());
      if (storage) return purgeNamespace(storage, options.cache.prefix, preserveNamespace);
      options.cache.local?.clear(preserveNamespace);
    },
  });
  sample({ clock: purgeRequested, fn: () => false, target: purgeFx });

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

  // ---- failure / retry ----
  const terminalFailure = createEvent<Invocation & { params: Params; mapped: unknown; error: Error }>(
    evName('finalFail'),
  );
  const finalFail = terminalFailure.map(exposeFailure);
  // unified failure stream: transport failures + validation failures
  const failed = createEvent<Run<Params> & { error: Error; confirmedWrite?: boolean }>(evName('failed'));

  // ---- result acceptance (concurrency) ----
  // Parsing holds the run's queue slot but is no longer a transport attempt.
  // Keep the original value alongside the decoded result for cache writes.
  type Recovery = ExecDone<Params, Result> & { originalError: Error };
  type Candidate = ExecDone<Params, Result> | Recovery;
  const recovery = createEvent<Recovery>();
  const recovered = createEvent<Recovery>();
  const decoded = createEvent<ExecDone<Params, Result>>(evName('decoded'));
  if (parser) {
    const parseFx = attach({
      source: $runRegistry,
      name: evName('parseFx'),
      effect: async (reg, run: Candidate) => {
        const { controller, release } = occupy(reg, run.runId);
        try {
          const result = await parseResponse(parser, run.result, controller.signal);
          return { ...run, raw: run.result, result };
        } finally {
          release();
        }
      },
    });
    $activeRuns.on(parseFx, (active, run) => updateRun(active, run, { fetching: false }));
    sample({
      clock: runFx.doneData,
      source: runState,
      filter: (s, run) =>
        currentIn(s, run) || (!!options.cache?.fillOnAbort && run.runId > s.cancelledThrough),
      fn: (_, run) => run,
      target: parseFx,
    });
    sample({ clock: recovery, target: parseFx });
    sample({ clock: parseFx.doneData, filter: (run) => !('originalError' in run), target: decoded });
    sample({
      clock: parseFx.doneData.filterMap((run) => ('originalError' in run ? run : undefined)),
      source: runState,
      filter: (s, run) => currentIn(s, run),
      fn: (_, run) => run,
      target: recovered,
    });
    sample({
      clock: parseFx.fail,
      filter: ({ params }) => !('originalError' in params),
      fn: ({ params: { result, ...run }, error }) => ({
        ...run,
        error: asValidationError(error, result) as unknown as Error,
      }),
      target: failed,
    });
    // A bad fallback must not recursively trigger the retry/fallback policy.
    sample({
      clock: parseFx.fail.filterMap(({ params }) => ('originalError' in params ? params : undefined)),
      source: runState,
      filter: (s, run) => currentIn(s, run),
      fn: (_, { result: _result, originalError, ...run }) => ({ ...run, error: originalError }),
      target: terminalFailure,
    });
  } else {
    sample({ clock: runFx.doneData, target: decoded });
    sample({ clock: recovery, target: recovered });
  }

  sample({
    clock: decoded,
    source: runState,
    filter: (s, result) => currentIn(s, result),
    fn: (_s, result) => result,
    target: rawDone,
  });
  // fillOnAbort: a superseded run that was allowed to finish still warms the cache
  // (validation permitting) — only its connection to $data/status was severed
  sample({
    clock: decoded,
    source: runState,
    filter: (s, result) =>
      !!options.cache?.fillOnAbort &&
      !currentIn(s, result) &&
      result.runId > s.cancelledThrough &&
      validForCache(result.result, result.params),
    fn: (_, result) => result,
    target: setFx,
  });

  // validation gate: a current-run success must pass the contract / validate fn,
  // otherwise it becomes a ValidationError. Run the check ONCE
  // per result and carry the error so neither branch repeats user callbacks.
  const checked = sample({
    clock: rawDone,
    fn: (r) => ({ ...r, invalid: validationError(r.result, r.params) }),
  });
  sample({
    clock: checked,
    filter: ({ invalid }) => invalid === null,
    target: acceptedDone,
  });
  sample({
    clock: checked,
    filter: ({ invalid }) => invalid !== null,
    fn: ({ result: _result, invalid, ...run }) => ({
      ...run,
      error: invalid as unknown as Error,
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
    filter: (s, { params }) => currentIn(s, params.run),
    fn: (_, { params: { run }, error }) => ({ ...run, error: error as Error }),
    target: terminalFailure,
  });

  sample({
    clock: prepared.filterMap((a) => (a.kind === 'error' ? a.run : undefined)),
    target: terminalFailure,
  });

  // a run whose mapParams threw fails immediately (it never started executing)
  sample({
    clock: requested,
    filter: (r) => r.broken != null,
    fn: (r) => ({ ...r, error: r.broken as Error }),
    target: terminalFailure,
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
      if (!f.confirmedWrite && f.attempts < timesOf(s.timesSrc, s.defs)) {
        const ms = retryDelay(options.retry, f.error, f.attempts + 1);
        if (ms !== null) return { retry: { ...f, ms } };
      }

      const { runId, callers, params, mapped } = f;
      const { fallback } = options;
      if (fallback) {
        try {
          const result = fallback({ error: f.error, params });
          const { error: originalError, ...rest } = f;
          return {
            recovered: {
              ...rest,
              confirmedWrite: !!f.confirmedWrite,
              result,
              originalError,
            },
          };
        } catch {
          // A throwing fallback surfaces the original failure, even for silent SWR.
        }
      }
      const failure = { runId, callers, params, mapped, error: f.error };
      return !fallback && f.swr && options.cache?.swrSilent ? { silent: failure } : { final: failure };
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
  sample({ clock: failVerdict.filterMap((v) => v.recovered), target: recovery });
  sample({ clock: failVerdict.filterMap((v) => v.final), target: terminalFailure });
  // Silent revalidation errors still reach observers and startAsync.
  const silentFail = failVerdict.filterMap((v) => v.silent).map(exposeFailure);
  // Retry the same reserved run. Only terminal outcomes advance a queue.
  sample({
    clock: scheduleRetry,
    fn: ({ error: _error, ms, ...run }) => ({
      ms,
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

  const exposedRetry = scheduleRetry.map(exposeFailure);
  // surface intermediate (retried) failures only when suppression is off
  const intermediateFail = sample({
    clock: exposedRetry,
    filter: () => options.retry?.suppress === false,
    fn: ({ params, error }) => ({ params, error }),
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
  type DataRun<R> = Invocation & { params: Params; mapped: unknown; result: R; storedAt?: number };
  const mapDataSafe = <T extends DataRun<Result>>(
    clock: Event<T>,
  ): Event<Omit<T, 'result'> & DataRun<Mapped>> => {
    const outcome = clock.map(({ result, ...run }) => {
      try {
        return { done: { ...run, result: mapData({ result, params: run.params }) } };
      } catch (cause) {
        return { fail: { ...run, error: new MappingError('mapData', cause) as unknown as Error } };
      }
    });
    const failure: Event<Invocation & { params: Params; mapped: unknown; error: Error }> = outcome.filterMap(
      (value) => value.fail,
    );
    sample({ clock: failure, target: terminalFailure });
    return outcome.filterMap((value) => value.done);
  };
  const dataAccepted = mapDataSafe(acceptedDone);
  const dataRecovered = mapDataSafe(recovered);
  const dataCacheHit = mapDataSafe(cacheHit);

  // ---- state stores ----
  const snapshots = [dataAccepted, dataRecovered, dataCacheHit, dataStale];
  // A sibling may finish after hydration. Only serialize the provenance flag.
  const $recovered = createStore(false, ser('$recovered'))
    .on(dataRecovered, () => true)
    .reset([dataAccepted, dataCacheHit, dataStale, reset]);
  const { $status, $error, $stable, $active } = lifecycle<PublicError, Params>(ser, {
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
  $record
    .on(snapshots, (_, { mapped, cacheVersion: version }: Invocation & { mapped: unknown }) => {
      try {
        return {
          mapped,
          namespace: (version ?? cacheVersion())?.namespace,
          key: options.cache ? cacheKeyOf(options.cache, mapped) : undefined,
        };
      } catch {
        return { mapped };
      }
    })
    .reset(reset);
  // The mapped value cannot be written back as a raw response. Keep
  // optimistic reconciliation separate from explicit writes, including rollback.
  const commit = createEvent<Mapped | null>();
  $base.on(commit, (_, value) => value);
  const namespace = () =>
    $record.getState()?.namespace ?? options.cache?.local?.$version.getState().namespace;
  const evictFx = createEffect(({ key, namespace }: { key: unknown; namespace?: symbol }) => {
    const cfg = options.cache;
    if (
      !cfg ||
      namespace !== cacheVersion()?.namespace ||
      typeof key !== 'string' ||
      !key.startsWith(cfg.prefix)
    )
      return;
    return removeKey(key);
  });
  const ownerKey = () => {
    const record = $record.getState();
    if (record) return record.key;
    if (!storageOf()) return options.cache?.$selected?.getState();
  };
  sample({
    clock: [setData, updateData],
    filter: () => !!options.cache,
    fn: () => ({ key: ownerKey(), namespace: namespace() }),
    target: evictFx,
    batch: false,
  });
  const layers = createLayers<Mapped>(
    $base,
    combine($record, $dataParams, (record, params) => (record ? record.mapped : (params ?? undefined)), {
      skipVoid: false,
    }),
    setData,
    reset,
    (mapped) => (options.cache ? ownerKey() : stableStringify(mapped)),
    { commit, evict: evictFx, namespace },
  );
  const $data = layers.$data;
  if (ns) setStoreName($data, $base.shortName);

  const markStale = createEvent();
  function invalidateCache({ keys, revalidate }: InvalidationPolicy) {
    const current = keys === 'current';
    const params =
      current && ($record.getState() || ownerKey() != null) ? $dataParams.getState() : $params.getState();
    // Invalidate before admitting the refresh so it owns the new cache version.
    if (current) evictFx({ key: ownerKey(), namespace: namespace() });
    else purgeFx(true);
    if ($status.getState() === 'initial') return;
    markStale();
    if (revalidate !== false) refresh((params ?? undefined) as Params);
  }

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
    .on([dataStale, markStale], () => true)
    .reset([reset, dataRecovered]);
  sample({
    clock: [dataAccepted, dataCacheHit],
    source: { stale: $staleAfterSrc, defs: $queryDefaults, expiry: $expiry },
    fn: ({ stale, defs, expiry }, { storedAt, cacheVersion: version }) => {
      // An older response cannot make an invalidated key fresh again.
      if (expiry === true && !sameVersion(version, cacheVersion(), ownerKey())) return true;
      const ttl = staleOf(stale, defs);
      return options.cache && Number.isFinite(ttl) ? (storedAt ?? Date.now()) + ttl : false;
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
    recovered: $recovered,
    isRefetching: $isRefetching,
    enabled: $enabled,
    params: $params,
    dataParams: $dataParams,
    errorParams: $errorParams,
  };
  const $state = combine(stateFields, (s) => s as QueryState<Params, Mapped, PublicError>);

  // ---- finished / lifecycle wiring ----
  // the mapped events carry the SAME object instance that landed in $data
  const succeeded = merge([dataAccepted, dataCacheHit]);
  const rejected = merge([finalFail, silentFail]);
  const released = sample({
    clock: [succeeded, dataRecovered, rejected],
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
  const finishedRecovered = sample({
    clock: dataRecovered,
    fn: ({ params, result, originalError }) => ({ params, result, originalError }),
    name: evName('finished.recovered'),
  });
  const finishedFail = sample({
    clock: rejected,
    fn: ({ params, error }) => ({ params, error }),
    name: evName('finished.fail'),
  });
  sample({ clock: discarded, fn: ({ params, reason }) => ({ params, reason }), target: aborted });
  const finishedFinally = sample({
    clock: [finishedDone, finishedRecovered, finishedFail],
    fn: (outcome) => ({
      params: outcome.params,
      status:
        'originalError' in outcome
          ? ('recovered' as const)
          : 'result' in outcome
            ? ('done' as const)
            : ('fail' as const),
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
    ...setupIntrospection<Params, PublicError>({
      requested,
      runFx,
      cacheHit,
      lookupDone: lookupFx.doneData.filterMap((value) => value ?? undefined),
      lookupFail: lookupFx.fail,
      scheduleRetry: exposedRetry,
      evName,
    }),
    done: finishedDone,
    recovered: finishedRecovered,
    fail: finishedFail,
    aborted,
  };

  // ---- imperative start (startAsync) ----
  // eslint-disable-next-line effector/enforce-effect-naming-convention -- public API name
  const startAsync = createEffect<Params, Mapped, PublicError | AbortError>({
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
  const settled = createEvent<RunSettled<Params, Mapped, PublicError, Error>>(evName('settled'));
  type Terminal = Invocation & { params: Params } & (
      | { result: Mapped }
      | { result: Mapped; originalError: Error }
      | { error: PublicError }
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
      let payload: RunOutcome<Mapped, PublicError, Error>;
      if ('reason' in outcome) {
        const { reason } = outcome;
        if (callers?.length) notify('discarded', new AbortError(reason));
        payload = reason === 'disabled' ? { status: 'skipped', reason } : { status: 'aborted', reason };
      } else if ('error' in outcome) {
        notify('fail', outcome.error);
        payload = { status: 'fail', error: outcome.error };
      } else {
        notify('done', outcome.result);
        payload =
          'originalError' in outcome
            ? { status: 'recovered', result: outcome.result, originalError: outcome.originalError }
            : { status: 'done', result: outcome.result };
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
  const triggers = {
    start: start as EventCallable<Params>,
    startAsync,
    refresh: refresh as EventCallable<Params>,
    refetch: refresh as EventCallable<Params>,
    setData,
    updateData,
    reset,
    cancel,
  };

  return {
    ...triggers,
    get cache() {
      return (cacheAccess ??= createCacheAccess());
    },
    prefetch: prefetch as EventCallable<Params>,
    $state,
    $data,
    $error,
    $status,
    $pending,
    $inFlight,
    $fetching,
    $succeeded,
    $recovered,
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
      recovered: finishedRecovered,
      fail: finishedFail,
      finally: finishedFinally,
      success: finishedDone,
      failure: finishedFail,
      skip: skipped,
    },
    aborted,

    __: withConfig(
      {
        suspense: {
          $snapshot,
          $activeRuns,
          $mapSrc,
          get $locked() {
            return cacheBarrier()?.$locked;
          },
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
      },
      options,
    ),

    '@@unitShape': () => ({
      state: $state,
      ...stateFields,
      ...triggers,
    }),

    '@@trigger': makeTrigger(finishedDone, evName('asTrigger')),
  };
}
