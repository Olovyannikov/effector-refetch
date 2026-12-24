import { computed, onMounted, type Ref } from 'vue';
import { useUnit } from 'effector-vue/composition';
import type { Query, QueryStatus, UseQueryOptions } from './types';

export type { UseQueryOptions };

export interface UseQueryVueResult<Params, Mapped, Error, Data = Mapped | null> {
  data: Ref<Data>;
  error: Ref<Error | null>;
  status: Ref<QueryStatus>;
  pending: Ref<boolean>;
  inFlight: Ref<number>;
  fetching: Ref<boolean>;
  /** A run is in flight and there's no real data yet — show a skeleton. */
  isInitialLoading: Ref<boolean>;
  recovered: Ref<boolean>;
  /** A run is in flight over existing data (refetch / polling) — show data + a spinner. */
  isRefetching: Ref<boolean>;
  stale: Ref<boolean>;
  enabled: Ref<boolean>;
  params: Ref<Params | null>;
  dataParams: Ref<Params | null>;
  errorParams: Ref<Params | null>;
  isInitial: Ref<boolean>;
  isPending: Ref<boolean>;
  isDone: Ref<boolean>;
  isFail: Ref<boolean>;
  start: (params: Params) => void;
  refetch: (params: Params) => void;
  refresh: (params: Params) => void;
  reset: () => void;
  cancel: () => void;
  setData: (value: Data) => void;
  updateData: (updater: (prev: Data) => Data) => void;
}

/**
 * Vue binding for a Query. Wraps effector-vue's `useUnit` (scope-aware via the
 * EffectorScope plugin) and adds derived status flags. Does not auto-start.
 */
export function useQuery<Params, Result, Error, Mapped, Data>(
  query: Query<Params, Result, Error, Mapped, Data, any, any>,
  options?: UseQueryOptions,
): UseQueryVueResult<Params, Mapped, Error, Data> {
  const u = useUnit(query) as unknown as {
    data: Ref<Data>;
    error: Ref<Error | null>;
    status: Ref<QueryStatus>;
    pending: Ref<boolean>;
    inFlight: Ref<number>;
    fetching: Ref<boolean>;
    isInitialLoading: Ref<boolean>;
    recovered: Ref<boolean>;
    isRefetching: Ref<boolean>;
    stale: Ref<boolean>;
    enabled: Ref<boolean>;
    params: Ref<Params | null>;
    dataParams: Ref<Params | null>;
    errorParams: Ref<Params | null>;
    start: (params: Params) => void;
    refetch: (params: Params) => void;
    refresh: (params: Params) => void;
    reset: () => void;
    cancel: () => void;
    setData: (value: Data) => void;
    updateData: (updater: (prev: Data) => Data) => void;
  };

  // refetch-stale-on-mount (with the last params), opt-in
  onMounted(() => {
    const mode = options?.refetchOnMount;
    // has run ⇔ status !== 'initial' — see the $params reducer in base-query.ts
    if (!mode || u.status.value === 'initial' || !u.enabled.value) return;
    if (mode === 'always' || u.stale.value) u.refetch((u.params.value ?? undefined) as Params);
  });

  return {
    data: u.data,
    error: u.error,
    status: u.status,
    pending: u.pending,
    inFlight: u.inFlight,
    fetching: u.fetching,
    isInitialLoading: u.isInitialLoading,
    recovered: u.recovered,
    isRefetching: u.isRefetching,
    stale: u.stale,
    enabled: u.enabled,
    params: u.params,
    dataParams: u.dataParams,
    errorParams: u.errorParams,
    isInitial: computed(() => u.status.value === 'initial'),
    isPending: computed(() => u.status.value === 'pending'),
    isDone: computed(() => u.status.value === 'done'),
    isFail: computed(() => u.status.value === 'fail'),
    start: u.start,
    refetch: u.refetch,
    refresh: u.refresh,
    reset: u.reset,
    cancel: u.cancel,
    setData: u.setData,
    updateData: u.updateData,
  };
}
