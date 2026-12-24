import { useUnit } from 'effector-solid';
import { onMount, type Accessor } from 'solid-js';
import type { Query, QueryStatus, UseQueryOptions } from './types';

export type { UseQueryOptions };

export interface UseQuerySolidResult<Params, Mapped, Error, Data = Mapped | null> {
  data: Accessor<Data>;
  error: Accessor<Error | null>;
  status: Accessor<QueryStatus>;
  pending: Accessor<boolean>;
  inFlight: Accessor<number>;
  fetching: Accessor<boolean>;
  /** A run is in flight and there's no real data yet — show a skeleton. */
  isInitialLoading: Accessor<boolean>;
  recovered: Accessor<boolean>;
  /** A run is in flight over existing data (refetch / polling) — show data + a spinner. */
  isRefetching: Accessor<boolean>;
  stale: Accessor<boolean>;
  enabled: Accessor<boolean>;
  params: Accessor<Params | null>;
  dataParams: Accessor<Params | null>;
  errorParams: Accessor<Params | null>;
  /** Derived convenience flags. */
  isInitial: Accessor<boolean>;
  isPending: Accessor<boolean>;
  isDone: Accessor<boolean>;
  isFail: Accessor<boolean>;
  // bound triggers (scope-aware via effector-solid's <Provider>)
  start: (params: Params) => void;
  refresh: (params: Params) => void;
  refetch: (params: Params) => void;
  reset: () => void;
  cancel: () => void;
  setData: (value: Data) => void;
  updateData: (updater: (prev: Data) => Data) => void;
}

/**
 * Solid binding for a Query. Reads its stores as reactive accessors and binds
 * its triggers to the current effector scope (effector-solid `<Provider>`) via
 * `useUnit`. Mirrors the React/Vue bindings — values are Solid accessors
 * (call them), like Vue's refs.
 *
 * It does NOT start the query — call `start`/`refresh` yourself, keeping the
 * query explicit and SSR-friendly.
 */
export function useQuery<Params, Result, Error, Mapped, Data>(
  query: Query<Params, Result, Error, Mapped, Data, any, any>,
  options?: UseQueryOptions,
): UseQuerySolidResult<Params, Mapped, Error, Data> {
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

  // refetch-stale-on-mount (with the last params), opt-in
  onMount(() => {
    const mode = options?.refetchOnMount;
    // has run ⇔ status !== 'initial' — see the $params reducer in base-query.ts
    if (!mode || state.status() === 'initial' || !state.enabled()) return;
    if (mode === 'always' || state.stale()) triggers.refetch((state.params() ?? undefined) as Params);
  });

  return {
    data: state.data,
    error: state.error,
    status: state.status,
    pending: state.pending,
    inFlight: state.inFlight,
    fetching: state.fetching,
    isInitialLoading: state.isInitialLoading,
    recovered: state.recovered,
    isRefetching: state.isRefetching,
    stale: state.stale,
    enabled: state.enabled,
    params: state.params,
    dataParams: state.dataParams,
    errorParams: state.errorParams,
    // plain accessors (not memos): they read the reactive `status` accessor on
    // every call, so they stay correct in a tracked component scope.
    isInitial: () => state.status() === 'initial',
    isPending: () => state.status() === 'pending',
    isDone: () => state.status() === 'done',
    isFail: () => state.status() === 'fail',
    start: triggers.start,
    refresh: triggers.refresh,
    refetch: triggers.refetch,
    reset: triggers.reset,
    cancel: triggers.cancel,
    setData: triggers.setData,
    updateData: triggers.updateData,
  };
}
