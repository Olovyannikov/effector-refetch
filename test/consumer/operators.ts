// The consumer project resolves the package's exports without the root tsconfig's source paths.
import { createEffect, createStore, type Effect, type Event, type EventCallable, type Store } from 'effector';
import {
  type QueryInspect,
  type MappingError,
  type TimeoutError,
  isTimeoutError,
  type RunStarted,
  type RunSettled,
  applyBarrier,
  attachQueryLogger,
  cache,
  combineQueries,
  concurrency,
  connectQuery,
  createBarrier,
  createMutation,
  createQuery,
  debounce,
  fallback,
  getQueryData,
  keepFresh,
  optimisticUpdate,
  retry,
  setQueryData,
  timeout,
  update,
} from 'effector-refetch';
import { useQuery as useReactQuery, useSuspenseQuery } from 'effector-refetch/react';
import { useQuery as useVueQuery } from 'effector-refetch/vue';
import { useQuery as useSolidQuery } from 'effector-refetch/solid';

type User = { id: number; name: string };
type Domain = { code: number };
type Failure = Domain | TimeoutError;
declare function expectAssignable<T>(value: T): void;

const fetchUserFx = createEffect<number, User, Domain>();
const guest = { id: 0, name: 'guest' };
const user = createQuery({ effect: fetchUserFx, initialData: guest });
const empty = createQuery({ effect: fetchUserFx });
expectAssignable<User>(getQueryData(user));
setQueryData(user, guest);
setQueryData(user, (prev) => ({ ...prev, id: prev.id + 1 }));
// @ts-expect-error a seeded query cannot be cleared with null
setQueryData(user, null);
// @ts-expect-error returning null must not widen the target
setQueryData(user, () => null);
// @ts-expect-error updater must return a User
setQueryData(user, () => 123);
setQueryData(empty, null);
setQueryData(empty, (prev) => prev ?? guest);
// @ts-expect-error no initial value
expectAssignable<User>(getQueryData(empty));

const byId = createQuery({
  effect: fetchUserFx,
  mapParams: (key: string) => Number(key),
  initialData: guest,
});
expectAssignable<Store<User>>(byId.$data);
const name = createQuery({
  effect: fetchUserFx,
  source: createStore(10),
  mapParams: (key: string, offset) => Number(key) + offset,
  mapData: ({ result }) => result.name,
  initialData: '',
});
expectAssignable<string>(getQueryData(name));
setQueryData(name, (prev) => prev.toUpperCase());
// @ts-expect-error mapped data is a string
setQueryData(name, guest);
const [first, second, third] = combineQueries([byId, name, empty]).$data.getState();
expectAssignable<User>(first);
expectAssignable<string>(second);
expectAssignable<User | null>(third);
// @ts-expect-error third query is nullable
expectAssignable<User>(third);
const nullableFx = createEffect<number, User | null, Domain>();
const nullable = createQuery({ effect: nullableFx, mapParams: (id: string) => +id, initialData: null });
setQueryData(nullable, guest);
setQueryData(nullable, null);

fallback(user, guest);
fallback(user, null);
// @ts-expect-error a number cannot recover a User
fallback(user, 12345);
fallback(name, ({ error, params }) => ({
  id: isTimeoutError(error) ? 0 : error.code,
  name: params.toUpperCase(),
}));
// @ts-expect-error fallback runs before mapData
fallback(name, () => 'guest');
// @ts-expect-error callback gets the public params
fallback(name, ({ params }) => ({ id: params.missing, name: '' }));
cache(name, { key: (id) => id.toFixed() });
// @ts-expect-error cache uses the effect params
cache(name, { key: (id) => id.toUpperCase() });
concurrency(name, { key: (key) => key.toLowerCase() });
// @ts-expect-error lanes use the public params
concurrency(name, { key: (key) => key.toFixed() });
retry(name, { times: 1, filter: ({ error }) => !isTimeoutError(error) && error.code === 503 });
// @ts-expect-error only the declared error fields are available
retry(name, { times: 1, filter: ({ error }) => error.missing });

const save = createMutation({ effect: fetchUserFx });
const gated = applyBarrier(save, createBarrier());
gated.mutate(1);
applyBarrier(gated, null);
const $strategy = createStore<'TAKE_FIRST' | 'TAKE_EVERY'>('TAKE_FIRST');
concurrency(name, { strategy: $strategy });
concurrency(save, { strategy: $strategy }).mutate(1);
// @ts-expect-error a store must contain a supported strategy
concurrency(save, { strategy: createStore('unknown') });
concurrency(save, { key: (id) => id.toFixed() });
retry(save, { times: 1, filter: ({ error }) => !isTimeoutError(error) && error.code === 503 });
timeout(save, 1000);
debounce(save, 100);
// @ts-expect-error mutation params must survive composition
gated.mutate('1');
// @ts-expect-error writes cannot be served from cache
cache(save);
// @ts-expect-error a failed write cannot be recovered as a successful read
fallback(save, guest);
// @ts-expect-error mutations cannot auto-refetch
keepFresh(save, { source: createStore(false) });

update({ query: name, on: save, fn: ({ data, result }) => data.toUpperCase() + result.name });
optimisticUpdate({ query: user, on: save, update: ({ data, params }) => ({ name: data.name, id: params }) });

optimisticUpdate({
  query: user,
  on: save,
  applyOn: 'execute',
  update: ({ data, params }) => ({ ...data, id: params }),
});
optimisticUpdate({ query: name, on: save, applyOn: 'accept', update: ({ data }) => data });
// @ts-expect-error only acceptance and execution are supported
optimisticUpdate({ query: name, on: save, applyOn: 'settle', update: ({ data }) => data });

// @ts-expect-error a patch cannot clear seeded data
update({ query: name, on: save, fn: () => null });
// @ts-expect-error an optimistic patch cannot clear seeded data
optimisticUpdate({ query: name, on: save, update: () => null });
// @ts-expect-error invalid initialData must not invent a new mapped type
createQuery({ effect: fetchUserFx, mapParams: (key: string) => +key, initialData: 42 });
const unseeded = createQuery({
  effect: fetchUserFx,
  mapParams: (key: string) => +key,
  mapData: ({ result }) => result.name,
});
expectAssignable<Store<string | null>>(unseeded.$data);
// @ts-expect-error mapParams alone does not guarantee initial data
expectAssignable<string>(getQueryData(unseeded));

const names = createQuery({
  effect: fetchUserFx,
  mapParams: (key: string) => +key,
  mapData: ({ result }) => [result.name],
  initialData: [],
});
setQueryData(names, (list) => [...list, 'Ada']);
// @ts-expect-error a numeric element cannot be appended to string[]
setQueryData(names, [1]);
// @ts-expect-error a wider callback must not widen the data type
setQueryData(user, (_prev: User | null) => null);
// @ts-expect-error the error context must not be any
fallback(name, ({ error }) => ({ id: error.missing, name: '' }));
// @ts-expect-error the mutation key gets a number
concurrency(save, { key: (id) => id.toUpperCase() });

connectQuery({ source: name, target: byId, fn: ({ result }) => ({ params: result.toLowerCase() }) });
expectAssignable<Store<number>>(name.$inFlight);
expectAssignable<Store<boolean>>(name.$fetching);
expectAssignable<Store<number>>(save.$inFlight);
expectAssignable<Store<boolean>>(save.$fetching);
expectAssignable<number>(useReactQuery(name).inFlight);
expectAssignable<boolean>(useReactQuery(name).fetching);
expectAssignable<number>(useVueQuery(name).inFlight.value);
expectAssignable<boolean>(useVueQuery(name).fetching.value);
expectAssignable<number>(useSolidQuery(name).inFlight());
expectAssignable<boolean>(useSolidQuery(name).fetching());
expectAssignable<Store<string | null>>(name.$dataParams);
expectAssignable<Store<string | null>>(name.$errorParams);
expectAssignable<Store<number | null>>(save.$dataParams);
expectAssignable<Store<number | null>>(save.$errorParams);
// @ts-expect-error data belongs to a public string input, even when the effect accepts a number
expectAssignable<Store<number | null>>(name.$dataParams);
expectAssignable<string | null>(useReactQuery(name).dataParams);
expectAssignable<string | null>(useVueQuery(name).errorParams.value);
expectAssignable<string | null>(useSolidQuery(name).dataParams());
expectAssignable<string>(useReactQuery(name).data);
expectAssignable<string>(useSuspenseQuery(name, '1'));
expectAssignable<string>(useSuspenseQuery<string, User, Failure | MappingError, string>(name, '1'));
// @ts-expect-error Suspense takes the public key, not the mapped effect params
useSuspenseQuery(name, 1);
expectAssignable<boolean>(useReactQuery(name).recovered);
expectAssignable<boolean>(useVueQuery(name).recovered.value);
expectAssignable<boolean>(useSolidQuery(name).recovered());
expectAssignable<string>(useVueQuery(name).data.value);
expectAssignable<string>(useSolidQuery(name).data());

expectAssignable<Event<RunStarted<string>>>(name.started);
expectAssignable<Event<RunSettled<string, string, Failure | MappingError, Failure>>>(name.settled);
expectAssignable<Event<RunStarted<number>>>(save.started);
expectAssignable<Event<RunSettled<number, User, Failure>>>(save.settled);

name.settled.watch((outcome) => {
  expectAssignable<number>(outcome.runId);
  expectAssignable<string>(outcome.params);
  switch (outcome.status) {
    case 'done':
    case 'recovered':
      expectAssignable<string>(outcome.result);
      // @ts-expect-error mapData returns a name, not the underlying user
      outcome.result.id;
      break;
    case 'fail':
      expectAssignable<Failure | MappingError>(outcome.error);
      break;
    case 'skipped':
      expectAssignable<'disabled'>(outcome.reason);
      break;
    case 'aborted':
      expectAssignable<'cancelled' | 'superseded' | 'take-first-busy'>(outcome.reason);
      // @ts-expect-error an aborted run has no result
      outcome.result;
      break;
    default:
      expectAssignable<never>(outcome);
  }
});

// Raw effects and public events use different input and output types.
expectAssignable<Effect<number, User, Domain>>(name.effect);
expectAssignable<QueryInspect<string, string, Failure | MappingError, Failure>>(name.inspect);
expectAssignable<Promise<User>>(name.effect(1));
// @ts-expect-error mapParams converts the public string before the raw effect runs
name.effect('1');
// @ts-expect-error mapData applies to the operation, not the underlying effect
expectAssignable<Promise<string>>(name.effect(1));
name.inspect.done.watch(({ params, result }) => {
  expectAssignable<string>(params);
  expectAssignable<string>(result);
  // @ts-expect-error inspecting a success yields the mapped name
  result.id;
});
name.inspect.fail.watch(({ error }) => expectAssignable<Failure | MappingError>(error));
expectAssignable<Effect<number, User, Domain>>(save.effect);
expectAssignable<QueryInspect<number, User, Failure>>(save.inspect);
expectAssignable<typeof save.inspect>(save.__.inspect);
expectAssignable<typeof name.effect>(name.__.effect);
attachQueryLogger(name);
attachQueryLogger(save);
// @ts-expect-error assigning a new effect cannot replace the original unit
save.effect = fetchUserFx;
// @ts-expect-error the inspection stream belongs to the operation
name.inspect = name.__.inspect;

// Public writes use the confirmed mapped data type, including initialData.
expectAssignable<EventCallable<string>>(name.setData);
expectAssignable<EventCallable<(prev: string) => string>>(name.updateData);
name.updateData((prev) => prev.toUpperCase());
unseeded.setData(null);
unseeded.updateData((prev) => prev?.trim() ?? null);
nullable.setData(null);
names.updateData((prev) => [...prev, 'Grace']);
// @ts-expect-error a seeded query cannot be cleared with null
name.setData(null);
// @ts-expect-error a seeded updater cannot return null
name.updateData(() => null);
// @ts-expect-error the public write expects the mapped name
name.setData(guest);
// @ts-expect-error an unseeded updater must handle null
unseeded.updateData((prev) => prev.trim());
// @ts-expect-error an updater must return the mapped array
names.updateData(() => [1]);
update({ query: name, on: byId, fn: ({ result }) => result.name });
for (const bound of [useReactQuery(name), useVueQuery(name), useSolidQuery(name)]) {
  bound.setData('Grace');
  bound.updateData((prev) => prev.trim());
  // @ts-expect-error bound writes preserve non-null data
  bound.setData(null);
}
