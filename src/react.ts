import { bindingUnits } from './engine/binding';
import { checkedConfig } from './engine/config';
import { useEffect, useRef } from 'react';
import { clearNode, createNode, createWatch, scopeBind, step, type Store, type Unit } from 'effector';
import { useUnit, useProvidedScope } from 'effector-react';
import type { Caller, Query, QueryStatus, ReadSnapshot, UseQueryOptions } from './types';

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
  const { mount, ...state } = useUnit(bindingUnits(query));

  useEffect(() => {
    if (options?.refetchOnMount) mount(options.refetchOnMount);
  }, []);

  return {
    ...state,
    isInitial: state.status === 'initial',
    isPending: state.status === 'pending',
    isDone: state.status === 'done',
    isFail: state.status === 'fail',
  };
}

interface Waiter {
  promise?: Promise<void>;
  wake?: () => void;
}

interface Entry extends Waiter {
  join?: (callers: Caller[]) => void;
  overlap?: WeakSet<Caller[]>;
  result?: { ok: boolean; value: unknown };
  readers: Set<object>;
  // Browser timers are numbers. Node timers can also release the event loop.
  expiry?: ReturnType<typeof setTimeout> & { unref?: () => void };
}

// Reset replaces the query's generation. Forks and generations can both be collected.
type Entries = Map<string, Entry> &
  Waiter & {
    observer?: { stop: () => void; keys: Map<string, Entry> };
    waiting?: Set<Caller[]>;
    deferred?: Map<Entry, () => void>;
    stop?: () => void;
  };
const byScope = new WeakMap<object, WeakMap<object, Entries>>();

function resources(scope: object, generation: object) {
  let queries = byScope.get(scope);
  if (!queries) byScope.set(scope, (queries = new WeakMap()));
  let entries = queries.get(generation);
  if (!entries) queries.set(generation, (entries = new Map()));
  return entries;
}

/** Client Suspense reads share pending work within a fork and parameter key. */
export function useSuspenseQuery<Params, Result, Error, Mapped>(
  query: Query<Params, Result, Error, Mapped, any, any, any>,
  ...args: [Params] extends [void] ? [] : [Params]
): Mapped {
  const { stringify, settled, trackScope } = checkedConfig(query, scopeBind);
  // mapData can use public params even when two inputs map to the same effect params.
  const readKey = (params: unknown, mapped: unknown) => stringify({ params, mapped });
  const scope = useProvidedScope();
  const {
    $locked: gate,
    $snapshot,
    $activeRuns,
    $mapSrc,
    registerCaller,
    mapOf,
    canHydrate,
  } = query.__.suspense;
  const { state, status, error, active, snapshot, src, register, start, locked, owner } = useUnit({
    // A sibling's pending state can mask the last settled status and error.
    ...settled,
    ...(gate && { locked: gate }),
    state: query.$state,
    active: $activeRuns,
    snapshot: $snapshot,
    src: $mapSrc,
    register: registerCaller,
    start: query.start,
  });
  const context = scope ?? query;
  const entries = resources(context, snapshot.generation);
  const params = args[0] as Params;
  const key = locked ? '' : readKey(params, mapOf(params, src));
  const reader = useRef(null);
  const entry: Entry = entries.get(key) ?? { readers: new Set() };
  const { readers } = entry;
  const deferred = (entries.deferred ??= new Map());
  // An unscoped createWatch sees updates from every fork. Match the exact
  // execution context, including the root when there is no Provider.
  const observe = <T>(units: Unit<T>[], fn: (value: T) => void) => {
    const node = createNode({
      parent: units,
      family: { owners: units },
      node: [
        step.compute({
          priority: 'effect',
          fn: (value, _, stack) => {
            // Effector and effector-react may use null or undefined for the root.
            if (stack.scope == scope) fn(value);
          },
        }),
      ],
    });
    return () => clearNode(node);
  };
  const watch = <T>(unit: Unit<T>[], fn: (value: T) => void) =>
    scope ? createWatch({ unit, scope, fn }) : observe(unit, fn);
  const release = () => {
    deferred.delete(entry);
    clearTimeout(entry.expiry);
    entry.expiry = undefined;
    if (readers.size || entries.get(key) !== entry) return;
    entries.delete(key);
    const observer = entries.observer;
    if (observer?.keys.delete(key) && !observer.keys.size) {
      observer.stop();
      entries.observer = undefined;
    }
  };
  // React may abandon a suspended tree without running effect cleanup. Keep
  // outcomes long enough for a retry, including siblings in the same boundary.
  const retain = () => {
    if (!readers.size) deferred.delete(entry);
    entries.set(key, entry);
    // A new reader can suspend on a later hook while another component
    // already displays this key. Its read must survive that component leaving.
    if (!readers.has(reader) && !entry.expiry) {
      entry.expiry = setTimeout(release, 30_000);
      entry.expiry.unref?.();
    }
    // A sibling can suspend the render after this read succeeds. Observe
    // retained keys immediately and share the same node after commit.
    const observer = (entries.observer ??= {
      keys: new Map<string, Entry>(),
      stop: observe([$snapshot.updates], ({ generation, owner }: ReadSnapshot<Params>) => {
        if (generation !== snapshot.generation) {
          // Reset makes every retry in this generation obsolete, including
          // renders React abandoned without running effect cleanup.
          observer.keys.forEach(({ expiry }) => clearTimeout(expiry));
          observer.stop();
          byScope.get(context)?.delete(snapshot.generation);
          return;
        }
        if (!owner) return;
        const target = observer.keys.get(readKey(owner.params, owner.mapped));
        if (!target) return;
        const ok = settled.status.getState() === 'done';
        target.result = { ok, value: (ok ? query.$data : settled.error).getState() };
      }),
    });
    observer.keys.set(key, entry);
  };
  // A render can finish by committing or by throwing to its Error Boundary.
  // Keep the retry window open if a different key is still suspended.
  const flushDeferred = () => {
    if (!entries.stop && !entries.promise) deferred.forEach((dispose) => dispose());
  };
  useEffect(() => {
    readers.add(reader);
    retain();
    deferred.set(entry, release);
    flushDeferred();
    return () => {
      readers.delete(reader);
      if (!entry.expiry) release();
    };
  }, [entries, key, entry]);

  // Before commit React has no store subscription. Waking a render must
  // leave the underlying transport and its other callers alone.
  const suspend = (waiter: Waiter, unit: Unit<unknown>[]): never => {
    waiter.promise ??= new Promise<void>((resolve) => {
      waiter.wake = () => {
        stop();
        waiter.wake = waiter.promise = undefined;
        resolve();
      };
      const stop = watch(unit, waiter.wake);
    });
    throw waiter.promise;
  };

  if (!entry.join) {
    const matchesKey = (run: { params: Params; mapped: unknown }) =>
      typeof run.mapped !== 'symbol' && readKey(run.params, run.mapped) === key;
    // An older run can outlive both a failure and its retry. Only a matching
    // run that started after the retained result should block reuse.
    const running = active.some((run) => matchesKey(run) && !entry.overlap?.has(run.callers));
    const done = status === 'done';
    if (!locked && !running && (done || status === 'fail')) {
      const matches = snapshot.owner
        ? matchesKey(snapshot.owner)
        : canHydrate && stringify(owner) === stringify(params);
      if (matches) entry.result = { ok: done, value: done ? state.data : error };
    }
    if (entry.result && (!running || readers.size)) {
      retain();
      if (!entry.result.ok) {
        // This reader will not commit. Leave its own failure available for retry.
        flushDeferred();
        throw entry.result.value;
      }
      return entry.result.value as Mapped;
    }

    // All keys share this wait. A disabled reader can return to a loaded
    // key when its source changes. Behind a lock only unlock or reset matters.
    if (locked || (!running && !state.enabled)) {
      const clocks: Unit<unknown>[] = [query.reset];
      if (gate) clocks.push(gate.updates);
      if (!locked) clocks.push(query.$enabled.updates, $mapSrc.updates);
      return suspend(entries, clocks);
    }

    if (entry.expiry) release();
    entries.set(key, entry);
    const joined: Caller[][] = [];
    const waiting = (entries.waiting ??= new Set());
    const settle: Caller = (outcome, value) => {
      // Each execution owns its caller list. Detach just this read from
      // the slower runs, leaving their transports and manual callers alone.
      for (const list of joined) {
        waiting.delete(list);
        const index = list.indexOf(settle);
        if (index >= 0) list.splice(index, 1);
      }
      if (!waiting.size) {
        entries.stop?.();
        entries.stop = undefined;
      }
      entry.join = undefined;
      if (outcome !== 'discarded') {
        // A later refresh must still suspend a new reader. Only runs that
        // overlapped this result can remain pending on the retry render.
        entry.overlap = joined.length > 1 ? new WeakSet(joined) : undefined;
        entry.result = { ok: outcome === 'done', value };
        retain();
      } else release();
      entry.wake?.();
    };
    entry.join = (list) => {
      waiting.add(list);
      joined.push(list);
      list.push(settle);
    };
    // Share one watch across suspended keys in this scope.
    entries.stop ??= watch([$activeRuns.updates], (runs) => {
      if (runs.length < 2 || !runs.some((run) => waiting.has(run.callers))) return;
      for (const run of runs) {
        // A barrier can defer mapping until unlock.
        if (!waiting.has(run.callers) && typeof run.mapped !== 'symbol')
          entries.get(readKey(run.params, run.mapped))?.join?.(run.callers);
      }
    });
    if (running) {
      for (const run of active) if (matchesKey(run)) entry.join(run.callers);
      // Capture the outer context before a response retries this render
      // and starts another key while the same fork is still busy.
      if (scope) queueMicrotask(() => trackScope(scope));
    } else {
      const callers: Caller[] = [];
      entry.join(callers);
      // Starting synchronously here would update subscribed siblings during render.
      // A gate can close after render. Registering now could attach a result
      // mapped on unlock to the key we computed before the lock.
      queueMicrotask(() => {
        const read = <T>(store: Store<T>) => (scope ? scope.getState(store) : store.getState());
        if (
          (gate && read(gate)) ||
          !read(query.$enabled) ||
          read($snapshot) !== snapshot ||
          !Object.is(read($mapSrc), src) ||
          read($activeRuns).some(matchesKey)
        ) {
          settle('discarded', null);
          return;
        }
        register({ callers, lane: Symbol() });
        // This microtask starts work outside the graph. Restore the ambient
        // fork on settlement just like a browser event or a polling tick.
        start(params);
        if (scope) trackScope(scope);
      });
    }
  }
  return suspend(entry, [$mapSrc.updates]);
}
