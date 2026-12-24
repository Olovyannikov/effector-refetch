import { useEffect, useRef } from 'react';
import { createWatch, type Store } from 'effector';
import { stableStringify } from './utils';
import { useUnit, useProvidedScope } from 'effector-react';
import type { Caller, Query, QueryStatus, UseQueryOptions } from './types';

export type { UseQueryOptions };

export interface UseQueryResult<Params, Mapped, Error, Data = Mapped | null> {
  data: Data;
  error: Error | null;
  status: QueryStatus;
  pending: boolean;
  inFlight: number;
  fetching: boolean;
  /** A run is in flight and there's no real data yet — show a skeleton. */
  isInitialLoading: boolean;
  recovered: boolean;
  /** A run is in flight over existing data (refetch / polling) — show data + a spinner. */
  isRefetching: boolean;
  stale: boolean;
  enabled: boolean;
  params: Params | null;
  dataParams: Params | null;
  errorParams: Params | null;
  /** Derived convenience flags. */
  isInitial: boolean;
  isPending: boolean;
  isDone: boolean;
  isFail: boolean;
  // bound triggers (scope-aware via effector-react's Provider)
  start: (params: Params) => void;
  refresh: (params: Params) => void;
  refetch: (params: Params) => void;
  reset: () => void;
  cancel: () => void;
  setData: (value: Data) => void;
  updateData: (updater: (prev: Data) => Data) => void;
}

/**
 * React binding for a Query. Reads its stores and binds its triggers to the
 * current effector scope (effector-react <Provider>) via `useUnit`.
 *
 * It does NOT start the query — call `start`/`refresh` yourself (e.g. in an
 * effect), keeping the query explicit and SSR-friendly.
 */
export function useQuery<Params, Result, Error, Mapped, Data>(
  query: Query<Params, Result, Error, Mapped, Data, any, any>,
  options?: UseQueryOptions,
): UseQueryResult<Params, Mapped, Error, Data> {
  const state = useUnit({
    data: query.$data,
    error: query.$error,
    status: query.$status,
    pending: query.$pending,
    inFlight: query.$inFlight,
    fetching: query.$fetching,
    isInitialLoading: query.$isInitialLoading,
    recovered: query.$recovered,
    isRefetching: query.$isRefetching,
    stale: query.$stale,
    enabled: query.$enabled,
    params: query.$params,
    dataParams: query.$dataParams,
    errorParams: query.$errorParams,
  });

  const triggers = useUnit({
    start: query.start,
    refresh: query.refresh,
    refetch: query.refetch,
    reset: query.reset,
    cancel: query.cancel,
    setData: query.setData,
    updateData: query.updateData,
  });

  // refetch-stale-on-mount (with the last params), opt-in.
  // The ref guard keeps StrictMode's double effect-run from firing 'always' twice.
  const mountRefetched = useRef(false);
  useEffect(() => {
    const mode = options?.refetchOnMount;
    // has run ⇔ status !== 'initial' — see the $params reducer in base-query.ts
    if (mountRefetched.current || !mode || state.status === 'initial' || !state.enabled) return;
    mountRefetched.current = true;
    if (mode === 'always' || state.stale) triggers.refetch((state.params ?? undefined) as Params);
    // mount-only: read the values as they are when the component first subscribes
  }, []);

  return {
    ...state,
    isInitial: state.status === 'initial',
    isPending: state.status === 'pending',
    isDone: state.status === 'done',
    isFail: state.status === 'fail',
    ...triggers,
  };
}

interface Entry {
  promise?: Promise<void>;
  result?: { ok: boolean; value: unknown };
  users: number;
  // Browser timers are numbers. Node timers can also release the event loop.
  expiry?: ReturnType<typeof setTimeout> & { unref?: () => void };
}

// Reset replaces the query's generation. Forks and generations can both be collected.
const root = {};
const gates = new WeakMap<object, Promise<void>>();
const byScope = new WeakMap<object, WeakMap<object, Map<string, Entry>>>();

function resources(scope: object, generation: object) {
  let queries = byScope.get(scope);
  if (!queries) byScope.set(scope, (queries = new WeakMap()));
  let entries = queries.get(generation);
  if (!entries) queries.set(generation, (entries = new Map()));
  return entries;
}

// mapData can use public params even when two inputs map to the same effect params.
const readKey = (params: unknown, mapped: unknown) => stableStringify({ params, mapped });

/** Client Suspense reads share pending work within a fork and parameter key. */
export function useSuspenseQuery<Params, Result, Error, Mapped>(
  query: Query<Params, Result, Error, Mapped, any, any, any>,
  ...args: [Params] extends [void] ? [] : [Params]
): Mapped {
  const scope = useProvidedScope();
  const engine = query.__.suspense;
  const gate = engine.$locked;
  const { state, active, snapshot, src, register, start, locked } = useUnit({
    ...(gate && { locked: gate }),
    state: query.$state,
    active: engine.$activeRuns,
    snapshot: engine.$snapshot,
    src: engine.$mapSrc,
    register: engine.registerCaller,
    start: query.start,
  });
  const entries = resources(scope ?? root, snapshot.generation);
  const params = args[0] as Params;
  const key = locked ? '' : readKey(params, engine.mapOf(params, src));
  const entry: Entry = entries.get(key) ?? { users: 0 };
  const release = () => {
    if (!entry.users && !entry.promise && entries.get(key) === entry) entries.delete(key);
  };
  // React may abandon a suspended tree without running effect cleanup. Keep
  // outcomes long enough for a retry, including siblings in the same boundary.
  const retain = () => {
    entries.set(key, entry);
    if (!entry.users && !entry.expiry) {
      entry.expiry = setTimeout(release, 30_000);
      entry.expiry.unref?.();
    }
  };
  useEffect(() => {
    clearTimeout(entry.expiry);
    entry.expiry = undefined;
    entries.set(key, entry);
    entry.users++;
    return () => {
      entry.users--;
      release();
    };
  }, [entries, key, entry]);

  if (entry.promise) throw entry.promise;

  const matchesKey = (run: { params: Params; mapped: unknown }) => readKey(run.params, run.mapped) === key;
  const running = active.find(matchesKey);
  if (!locked && !running && (state.status === 'done' || state.status === 'fail')) {
    const { owner } = snapshot;
    const settled = state.status === 'done' ? state.dataParams : state.errorParams;
    const matches = owner
      ? matchesKey(owner)
      : engine.canHydrate && stableStringify(settled ?? undefined) === stableStringify(params);
    if (matches)
      entry.result =
        state.status === 'done' ? { ok: true, value: state.data } : { ok: false, value: state.error };
  }
  if (!running && entry.result) {
    retain();
    if (!entry.result.ok) throw entry.result.value;
    return entry.result.value as Mapped;
  }

  // Share one scoped wake-up across keys. A locked render cannot read the
  // source to build a key or reuse a previous user's Suspense resource.
  if (locked || (!running && !state.enabled)) {
    let wake = gates.get(entries);
    if (!wake) {
      wake = new Promise<void>((resolve) => {
        const stop = createWatch<unknown>({
          unit: [(locked ? gate! : query.$enabled).updates, query.reset],
          scope: scope ?? undefined,
          fn: () => {
            stop();
            gates.delete(entries);
            resolve();
          },
        });
      });
      gates.set(entries, wake);
    }
    throw wake;
  }

  clearTimeout(entry.expiry);
  entry.expiry = undefined;
  entries.set(key, entry);
  const promise = new Promise<void>((wake) => {
    const settle: Caller = (outcome, value) => {
      entry.promise = undefined;
      if (outcome !== 'discarded') {
        entry.result = { ok: outcome === 'done', value };
        retain();
      } else release();
      wake();
    };
    if (running) {
      running.callers.push(settle);
      return;
    }
    // Starting synchronously here would update subscribed siblings during render.
    // Retry if a reset, new result, source change or matching start raced us.
    queueMicrotask(() => {
      const read = <T>(store: Store<T>) => (scope ? scope.getState(store) : store.getState());
      if (
        read(engine.$snapshot) !== snapshot ||
        !Object.is(read(engine.$mapSrc), src) ||
        read(engine.$activeRuns).some(matchesKey)
      ) {
        settle('discarded', null);
        return;
      }
      register({ callers: [settle], lane: Symbol() });
      start(params);
    });
  });
  entry.promise = promise;
  throw promise;
}
