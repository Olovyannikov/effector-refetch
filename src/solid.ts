import { bindingUnits, shouldRefetchOnMount } from './engine/binding';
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
  const { expiry, ...state } = useUnit(bindingUnits(query));

  // refetch-stale-on-mount (with the last params), opt-in
  onMount(() => {
    if (shouldRefetchOnMount(options?.refetchOnMount, state.status(), state.enabled(), expiry())) {
      state.refetch((state.params() ?? undefined) as Params);
    }
  });

  return {
    ...state,
    isInitial: () => state.status() === 'initial',
    isPending: () => state.status() === 'pending',
    isDone: () => state.status() === 'done',
    isFail: () => state.status() === 'fail',
  };
}
