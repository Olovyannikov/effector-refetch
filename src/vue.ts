import { bindingUnits, shouldRefetchOnMount } from './engine/binding';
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
  const { expiry, ...state } = useUnit(bindingUnits(query));

  // refetch-stale-on-mount (with the last params), opt-in
  onMounted(() => {
    if (
      shouldRefetchOnMount(options?.refetchOnMount, state.status.value, state.enabled.value, expiry.value)
    ) {
      state.refetch((state.params.value ?? undefined) as Params);
    }
  });

  return {
    ...state,
    isInitial: computed(() => state.status.value === 'initial'),
    isPending: computed(() => state.status.value === 'pending'),
    isDone: computed(() => state.status.value === 'done'),
    isFail: computed(() => state.status.value === 'fail'),
  } as UseQueryVueResult<Params, Mapped, Error, Data>;
}
