import { createEffect, createStore, type EffectError, type EventPayload, type StoreValue } from 'effector';
import {
  createBarrier,
  createQuery,
  createQueryFactory,
  createInfiniteQuery,
  createMutation,
  isTimeoutError,
  timeout,
  retry,
  fallback,
  type RequestError,
  type TimeoutError,
  type AbortError,
  type ErrorOf,
} from 'effector-refetch';

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
type Check<T extends true> = T;
type Domain = { code: string };
type Deadline = RequestError & { readonly kind: 'timeout'; readonly reason: 'timeout' };
type Timeout = Check<Equal<Deadline, TimeoutError>>;
type Failure = Domain | TimeoutError;
const effect = createEffect<void, number, Domain>();
const api = createQueryFactory();
const read = createQuery({ effect, timeout: 1 });
const byStore = api.createQuery({ effect, timeout: createStore(1) });
const original = createQuery({ effect });
const late = timeout(original, 1);
const scoped = createMutation({ effect });
const blocked = api.createMutation({ effect, barrier: createBarrier({ active: true }) });
for (const error of [
  read.$error.getState(),
  byStore.$error.getState(),
  original.$error.getState(),
  late.$error.getState(),
  scoped.$error.getState(),
  blocked.$error.getState(),
]) {
  // @ts-expect-error a deadline failure has no domain code
  error?.code.toUpperCase();
  if (isTimeoutError(error)) {
    type Narrow = Check<Equal<typeof error, Deadline>>;
  } else {
    type Other = Check<Equal<typeof error, Domain | null>>;
  }
}
type Raw = Check<Equal<EffectError<typeof scoped.effect>, Domain>>;
type Direct = Check<Equal<ErrorOf<typeof read>, Failure>>;
type Factory = Check<Equal<StoreValue<typeof byStore.$error>, Failure | null>>;
type Late = Check<Equal<ErrorOf<typeof late>, Failure>>;
type Original = Check<Equal<ErrorOf<typeof original>, Failure>>;
type Scoped = Check<Equal<EffectError<typeof scoped.mutateAsync>, Failure | AbortError>>;
type Blocked = Check<Equal<EventPayload<typeof blocked.finished.fail>['error'], Failure>>;
const feed = createInfiniteQuery({
  effect: createEffect<{ params: void; pageParam: number }, number, Domain>(),
  initialPageParam: 0,
  getNextPageParam: () => 1,
  timeout: 1,
  retry: {
    times: 1,
    filter: ({ error }) => {
      type Attempt = Check<Equal<typeof error, Failure>>;
      return isTimeoutError(error);
    },
  },
});
type Page = Check<Equal<ErrorOf<typeof feed>, Failure>>;
type Direction = Check<Equal<StoreValue<typeof feed.$nextPageError>, Failure | null>>;
type Reload = Check<Equal<EffectError<typeof feed.refetchAllAsync>, Failure | AbortError>>;
// @ts-expect-error page failures include deadline errors
feed.finished.fail.watch(({ error }) => error.code);
const mapped = createQuery({
  effect,
  mapError: ({ error }) => {
    // @ts-expect-error scoped defaults can introduce deadlines without inline timeout
    error.code;
    return isTimeoutError(error) ? 'expired' : error.code;
  },
});
type Public = Check<Equal<ErrorOf<typeof mapped>, string>>;
type Recovery = Check<Equal<EventPayload<typeof mapped.finished.recovered>['originalError'], Failure>>;
retry(mapped, {
  times: 1,
  filter: ({ error }) => {
    // @ts-expect-error retry sees the original attempt failure
    return error.code === 'temporary';
  },
});
fallback(mapped, ({ error }) => (isTimeoutError(error) ? -1 : error.code.length));
const neverFails = createQuery({ effect: createEffect<void, number, never>() });
type InfallibleEffect = Check<Equal<ErrorOf<typeof neverFails>, Deadline>>;
