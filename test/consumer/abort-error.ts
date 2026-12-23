import { createEffect, type Effect, type Event, type Store } from 'effector';
import { AbortError, type AbortReason, createMutation, createQuery, isAbortError } from 'effector-refetch';

type Failure = { code: number };
declare function expectAssignable<T>(value: T): void;
const effect = createEffect<number, { name: string }, Failure>();
const q = createQuery({
  effect,
  mapParams: (key: string) => Number(key),
  mapData: ({ result }) => result.name,
});
const m = createMutation({ effect });
expectAssignable<Effect<string, string, Failure | AbortError>>(q.startAsync);
expectAssignable<Event<Failure | AbortError>>(q['@@unitShape']().startAsync.failData);
expectAssignable<Effect<number, { name: string }, Failure | AbortError>>(m.mutateAsync);
expectAssignable<typeof m.mutateAsync>(m.startAsync);
expectAssignable<typeof m.mutateAsync>(m['@@unitShape']().mutateAsync);
expectAssignable<typeof m.mutateAsync>(m['@@unitShape']().startAsync);
expectAssignable<Store<Failure | null>>(q.$error);
expectAssignable<Store<Failure | null>>(m.$error);
q.startAsync.failData.watch((error) => {
  if (isAbortError(error)) {
    expectAssignable<AbortReason>(error.reason);
    // @ts-expect-error a discard is not a domain error
    error.code;
  } else {
    expectAssignable<Failure>(error);
  }
});
declare const caught: unknown;
if (isAbortError(caught)) {
  expectAssignable<AbortError>(caught);
  expectAssignable<'cancelled' | 'superseded' | 'disabled' | 'take-first-busy'>(caught.reason);
  // @ts-expect-error immutable reason
  caught.reason = 'disabled';
}
// @ts-expect-error a deadline is a failure, not a discard
new AbortError('timeout');
